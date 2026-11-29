/**
 * Photos from chats, kept in Supabase Storage.
 *
 * WhatsApp holds an inbound file for seven days and then it is gone, so every
 * photo is copied into our own private bucket when it arrives. How that went
 * is stored on the message (AGENTS.md, rule 2): a path, or why there is none.
 *
 * Bucket: supabase/migrations/20261128220040_chat_images_bucket.sql. Its limits
 * on size and type are enforced by Supabase as well.
 */

import convertHeic from "heic-convert";

import { getConversation, setStoredFile } from "@/lib/conversations/store";
import type { Conversation, Message, StoredFile } from "@/lib/conversations/types";
import { fetchMedia } from "@/lib/whatsapp";

export const CHAT_IMAGES_BUCKET = "chat-images";

/**
 * What ends up in the bucket, and the file extension each type gets.
 *
 * Three formats, because those are the ones every browser draws and the model
 * reads. Anything else a phone produces is converted to one of them on the way
 * in — see `readable` — rather than stored as it came and left for each
 * reader to fail on separately.
 */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Older photos were stored as they arrived. Still served, as what they are. */
const LEGACY_TYPES: ReadonlySet<string> = new Set(["image/heic", "image/heif"]);

/** `ftyp` brands of HEIC and HEIF files, the format iPhones shoot in. */
const HEIF_BRANDS: ReadonlySet<string> = new Set([
  "heic", "heix", "heim", "heis", "hevc", "hevx", "hevm", "hevs", "mif1", "msf1", "heif",
]);

function ascii(bytes: Uint8Array, start: number, end: number): string {
  return String.fromCharCode(...bytes.subarray(start, end));
}

/**
 * What the file is, read from its first bytes.
 *
 * The name and the declared type come from the sender. A photo sent "as a
 * document" arrives as `IMG_0412.HEIC`, or with no extension at all, or as a
 * JPEG that was renamed; what was said about the file decides nothing here.
 */
function sniff(data: ArrayBuffer): string | undefined {
  const bytes = new Uint8Array(data, 0, Math.min(data.byteLength, 16));
  if (bytes.length < 12) return undefined;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii(bytes, 1, 4) === "PNG" && bytes[0] === 0x89) return "image/png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  if (ascii(bytes, 4, 8) === "ftyp" && HEIF_BRANDS.has(ascii(bytes, 8, 12))) return "image/heic";
  return undefined;
}

/** JPEG at a quality nobody can tell from the original on a support screen. */
const HEIC_JPEG_QUALITY = 0.9;

/**
 * The photo in a format everything downstream can read, or why there is none.
 *
 * HEIC is decoded here because nothing after this point can do it: Chrome and
 * Firefox draw a broken image, and an operator who cannot see the leak is no
 * better off than one who was never sent the photo.
 */
async function readable(
  data: ArrayBuffer,
): Promise<{ data: ArrayBuffer; contentType: string } | { error: string }> {
  const type = sniff(data);
  if (!type) return { error: "the file is not a JPEG, PNG, WebP or HEIC image" };
  if (type !== "image/heic") return { data, contentType: type };
  try {
    const jpeg = await convertHeic({
      buffer: new Uint8Array(data),
      format: "JPEG",
      quality: HEIC_JPEG_QUALITY,
    });
    return { data: jpeg, contentType: "image/jpeg" };
  } catch (cause) {
    return { error: `the HEIC image could not be decoded: ${String(cause)}` };
  }
}

const DOWNLOAD_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 30_000;

/** Pauses between attempts. The path is fixed, so uploading twice is harmless. */
const RETRY_DELAYS_MS = [500, 2_000, 5_000];

interface StorageConfig {
  url: string;
  secretKey: string;
}

/** Undefined when Supabase Storage is not set up; nothing here is required. */
function storageConfig(): StorageConfig | undefined {
  const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "");
  const secretKey = process.env.SUPABASE_SECRET_KEY?.trim();
  return url && secretKey ? { url, secretKey } : undefined;
}

/** "image/jpeg; foo=bar" -> "image/jpeg" */
function baseType(mimeType: string): string {
  return mimeType.split(";")[0].trim().toLowerCase();
}

/** A photo by its own account: sent as a picture, or as a file named like one. */
function isImage(message: Message): boolean {
  return message.kind === "media" && baseType(message.media?.mimeType ?? "").startsWith("image/");
}

/**
 * A file that says nothing about itself: no type, and not a voice message.
 *
 * Worth a look, because a photo sent "as a document" can arrive without an
 * extension. What it is gets decided by its bytes; if it is not a picture
 * nothing is recorded, since nobody ever claimed it was one.
 */
function isUnlabelled(message: Message): boolean {
  return (
    message.kind === "media" &&
    !message.media?.mimeType &&
    !message.media?.transcription
  );
}

function objectUrl(config: StorageConfig, bucket: string, path: string): string {
  const object = path.split("/").map(encodeURIComponent).join("/");
  return `${config.url}/storage/v1/object/${bucket}/${object}`;
}

function authHeaders(config: StorageConfig): Record<string, string> {
  return {
    // Both, as Supabase's own client sends them: an sb_secret_ key counts
    // in `apikey`, a legacy service_role key in `authorization`.
    apikey: config.secretKey,
    authorization: `Bearer ${config.secretKey}`,
  };
}

/** Throws with the reason when the object could not be stored. */
async function upload(
  config: StorageConfig,
  path: string,
  data: ArrayBuffer,
  contentType: string,
): Promise<void> {
  const endpoint = objectUrl(config, CHAT_IMAGES_BUCKET, path);

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= RETRY_DELAYS_MS.length;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          ...authHeaders(config),
          "content-type": contentType,
          "x-upsert": "true",
        },
        body: data,
        cache: "no-store",
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (response.ok) return;
      const reason = `Supabase Storage ${response.status}: ${(await response.text()).slice(0, 300)}`;
      // Anything else (wrong key, missing bucket, refused type) stays wrong.
      if (last || (response.status < 500 && response.status !== 429)) throw new UploadError(reason);
      console.warn(`[storage] attempt ${attempt + 1}: ${reason}`);
    } catch (cause) {
      if (cause instanceof UploadError) throw cause;
      if (last) throw new UploadError(`network error reaching Supabase Storage: ${String(cause)}`);
      console.warn(`[storage] attempt ${attempt + 1}: ${String(cause)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}

class UploadError extends Error {
  override toString() {
    return this.message;
  }
}

/** Undefined when the file turned out not to be a picture and never said it was. */
async function store(message: Message): Promise<StoredFile | undefined> {
  const failed = (error: string): StoredFile => ({ state: "failed", error });

  const config = storageConfig();
  if (!config) return failed("SUPABASE_URL or SUPABASE_SECRET_KEY is not set");

  const media = await fetchMedia(message);
  if (!media.ok) return failed(media.error);

  const photo = await readable(media.data);
  if ("error" in photo) return isImage(message) ? failed(photo.error) : undefined;

  // Only our own ids go into the path. The tenant chooses the file name.
  const path = `${message.conversationId}/${message.id}.${EXTENSIONS[photo.contentType]}`;
  await upload(config, path, photo.data, photo.contentType);
  return { state: "saved", bucket: CHAT_IMAGES_BUCKET, path, contentType: photo.contentType };
}

/** Saves the photo of an inbound message, if it is one. Never throws. */
export async function saveIfImage(message: Message): Promise<void> {
  if (!isImage(message) && !isUnlabelled(message)) return;

  let outcome: StoredFile | undefined;
  try {
    outcome = await store(message);
  } catch (cause) {
    outcome = { state: "failed", error: String(cause) };
  }
  if (!outcome) return;

  if (outcome.state === "failed") {
    console.error(`[storage] photo of ${message.id} not saved: ${outcome.error}`);
  }
  try {
    await setStoredFile(message.id, outcome);
  } catch (cause) {
    console.error(`[storage] could not record the photo of ${message.id}:`, cause);
  }
}

/**
 * The type of the object in the bucket. Recorded when it was saved; for photos
 * from before that, the declared type, checked again because the browser is
 * told to trust it.
 */
function storedType(message: Message): string | undefined {
  const stored = message.media?.stored;
  if (stored?.state !== "saved") return undefined;
  const type = stored.contentType ?? baseType(message.media?.mimeType ?? "");
  return EXTENSIONS[type] || LEGACY_TYPES.has(type) ? type : undefined;
}

/** How long a turn waits for a photo that is still being saved. */
const PHOTO_WAIT_MS = 25_000;
const PHOTO_POLL_MS = 400;

/**
 * Resolves once no recent photo in the conversation is still on its way into
 * the bucket.
 *
 * The agent answers a photo by looking at it, and saving runs beside the turn
 * rather than before it. Without this the turn wins the race almost every
 * time and the model is told a photo exists that it then cannot see. Bounded,
 * like the wait for a transcription: a save that hangs must not hold the reply.
 */
export async function waitForPhotos(conversationId: string): Promise<void> {
  const deadline = Date.now() + PHOTO_WAIT_MS;
  while (Date.now() < deadline) {
    const conversation = await getConversation(conversationId);
    const waiting = conversation?.messages.some(
      (message) =>
        message.direction === "inbound" &&
        isImage(message) &&
        message.media?.stored === undefined &&
        Date.now() - new Date(message.createdAt).getTime() < PHOTO_WAIT_MS,
    );
    if (!waiting) return;
    await new Promise((resolve) => setTimeout(resolve, PHOTO_POLL_MS));
  }
}

/**
 * A saved photo as bytes, for the model. Undefined when there is none, when it
 * is larger than `limit`, or when it cannot be read — the caller says so to
 * the model rather than failing the turn over a picture.
 */
export async function loadPhotoBytes(
  message: Message,
  limit: number,
): Promise<{ data: Buffer; contentType: string } | undefined> {
  try {
    const photo = await loadPhoto(message);
    if (!photo) return undefined;
    const data = Buffer.from(await new Response(photo.body).arrayBuffer());
    return data.byteLength > 0 && data.byteLength <= limit
      ? { data, contentType: photo.contentType }
      : undefined;
  } catch (cause) {
    console.error(`[storage] photo of ${message.id} could not be read for the agent:`, cause);
    return undefined;
  }
}

/** The saved photo of a message. Undefined when there is none; throws when it cannot be read. */
export async function loadPhoto(
  message: Message,
): Promise<{ body: ReadableStream<Uint8Array>; contentType: string } | undefined> {
  const stored = message.media?.stored;
  if (stored?.state !== "saved") return undefined;
  const contentType = storedType(message);
  if (!contentType) return undefined;

  const config = storageConfig();
  if (!config) throw new Error("SUPABASE_URL or SUPABASE_SECRET_KEY is not set");

  const response = await fetch(objectUrl(config, stored.bucket, stored.path), {
    headers: authHeaders(config),
    cache: "no-store",
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Supabase Storage ${response.status}: ${(await response.text()).slice(0, 300)}`);
  }
  return { body: response.body, contentType };
}

/**
 * Best-effort removal of every photo stored for a conversation.
 *
 * Called when a chat is deleted so orphaned images do not linger in the
 * bucket. Never throws: storage may be unconfigured or a file already gone.
 */
export async function deleteConversationPhotos(
  conversation: Conversation,
): Promise<void> {
  const config = storageConfig();
  if (!config) return;

  const saved = conversation.messages.flatMap((message) => {
    const stored = message.media?.stored;
    return stored?.state === "saved" ? [stored] : [];
  });
  if (saved.length === 0) return;

  await Promise.allSettled(
    saved.map(async (stored) => {
      try {
        const response = await fetch(
          objectUrl(config, stored.bucket, stored.path),
          {
            method: "DELETE",
            headers: authHeaders(config),
            cache: "no-store",
            signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
          },
        );
        if (!response.ok && response.status !== 404) {
          console.warn(
            `[storage] could not delete photo ${stored.path}: Supabase Storage ${response.status}`,
          );
        }
      } catch (cause) {
        console.warn(`[storage] could not delete photo ${stored.path}:`, cause);
      }
    }),
  );
}
