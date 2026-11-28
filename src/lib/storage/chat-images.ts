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

import { setStoredFile } from "@/lib/conversations/store";
import type { Message, StoredFile } from "@/lib/conversations/types";
import { fetchMedia } from "@/lib/whatsapp";

export const CHAT_IMAGES_BUCKET = "chat-images";

/** What the bucket accepts, and the file extension each type gets. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/heic": "heic",
  "image/heif": "heif",
};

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

/** A photo, however it was sent: as a picture or as a file. */
function isImage(message: Message): boolean {
  return message.kind === "media" && baseType(message.media?.mimeType ?? "").startsWith("image/");
}

/** Throws with the reason when the object could not be stored. */
async function upload(
  config: StorageConfig,
  path: string,
  data: ArrayBuffer,
  contentType: string,
): Promise<void> {
  const object = path.split("/").map(encodeURIComponent).join("/");
  const endpoint = `${config.url}/storage/v1/object/${CHAT_IMAGES_BUCKET}/${object}`;

  for (let attempt = 0; ; attempt++) {
    const last = attempt >= RETRY_DELAYS_MS.length;
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          // Both, as Supabase's own client sends them: an sb_secret_ key counts
          // in `apikey`, a legacy service_role key in `authorization`.
          apikey: config.secretKey,
          authorization: `Bearer ${config.secretKey}`,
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

async function store(message: Message): Promise<StoredFile> {
  const failed = (error: string): StoredFile => ({ state: "failed", error });

  const config = storageConfig();
  if (!config) return failed("SUPABASE_URL or SUPABASE_SECRET_KEY is not set");

  const contentType = baseType(message.media?.mimeType ?? "");
  const extension = EXTENSIONS[contentType];
  if (!extension) return failed(`unsupported image format ${contentType}`);

  const media = await fetchMedia(message);
  if (!media.ok) return failed(media.error);

  // Only our own ids go into the path. The tenant chooses the file name.
  const path = `${message.conversationId}/${message.id}.${extension}`;
  await upload(config, path, media.data, contentType);
  return { state: "saved", bucket: CHAT_IMAGES_BUCKET, path };
}

/** Saves the photo of an inbound message, if it is one. Never throws. */
export async function saveIfImage(message: Message): Promise<void> {
  if (!isImage(message)) return;

  let outcome: StoredFile;
  try {
    outcome = await store(message);
  } catch (cause) {
    outcome = { state: "failed", error: String(cause) };
  }

  if (outcome.state === "failed") {
    console.error(`[storage] photo of ${message.id} not saved: ${outcome.error}`);
  }
  try {
    await setStoredFile(message.id, outcome);
  } catch (cause) {
    console.error(`[storage] could not record the photo of ${message.id}:`, cause);
  }
}
