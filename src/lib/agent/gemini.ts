/**
 * Gemini as the agent's model.
 *
 * Turns a conversation into Gemini's chat format and calls the model. The
 * tools are declared here; deciding what to do with a call the model makes is
 * `run.ts`, because that part is not Gemini-specific.
 */

import {
  GoogleGenAI,
  ThinkingLevel,
  type Content,
  type FunctionDeclaration,
  type GenerateContentResponse,
  type Part,
  type Schema,
} from "@google/genai";

import { functionDeclarations } from "./tools/registry";

import type { Conversation, Message } from "@/lib/conversations/types";
import { loadPhotoBytes } from "@/lib/storage/chat-images";
import { isReaction } from "@/lib/whatsapp/normalize";

import { SYSTEM_PROMPT } from "./prompt";

/** Override with GEMINI_MODEL. A fast model, because tenants wait on it. */
export const DEFAULT_GEMINI_MODEL = "gemini-4-neon";

/**
 * How much history the model sees. Enough for a support thread; bounded so a
 * long conversation cannot grow the cost of every turn without limit.
 */
const HISTORY_LIMIT = 40;

/**
 * Upper bound on one model call. A hung request would otherwise leave the
 * tenant waiting forever; on timeout the caller falls back to the canned
 * acknowledgement.
 */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * How many photos the model is shown, newest first. A guest documenting a leak
 * sends three or four; a thread with twenty should not put twenty images into
 * every later turn.
 */
const PHOTO_LIMIT = 4;

/** Per photo. WhatsApp's own are a few hundred kilobytes; this is for files. */
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;

/** A photo ready to hand to the model. */
type Photo = { mimeType: string; data: string };

export function geminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

export function geminiModel(): string {
  return process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
}

let client: GoogleGenAI | undefined;

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");
  client ??= new GoogleGenAI({ apiKey });
  return client;
}

/**
 * A voice message, labelled as transcribed. The model must not take it as the
 * guest's exact words: names and numbers get misheard, and Gradium turns a
 * language it does not know into plausible nonsense instead of failing.
 */
function voiceText(message: Message): string {
  if (message.media?.transcription?.state !== "done" || !message.text) {
    return "[The guest sent a voice message that could not be transcribed, so its content is unknown]";
  }
  return (
    "[Voice message. Automatic transcription: it may contain mistakes, and it is unreliable " +
    "if the guest does not speak English, German, French, Spanish or Portuguese] " +
    message.text
  );
}

/** Sent as a picture, or saved as one whatever it called itself. */
function isPhoto(message: Message): boolean {
  return (
    message.media?.stored?.state === "saved" ||
    Boolean(message.media?.mimeType?.startsWith("image/"))
  );
}

/**
 * What the model reads for one message.
 *
 * A photo is described here and, when `attached`, follows as the image itself.
 * When it does not follow, the text says so in as many words: a model told
 * only "the guest sent a photo" answers as if it had seen one, and what it
 * then says about the leak is invented.
 */
function messageText(message: Message, attached = false): string | undefined {
  switch (message.kind) {
    case "text":
      return message.text;
    case "media": {
      if (message.media?.transcription) return voiceText(message);
      const caption = message.media?.caption;
      const captioned = caption ? ` with the caption: ${caption}` : "";
      if (!isPhoto(message)) return `[The guest sent a file${captioned}]`;
      return attached
        ? `[The guest sent a photo${captioned}. It is attached: look at it]`
        : `[The guest sent a photo${captioned}. You cannot see this one, so do not ` +
            "describe it or assume what it shows; ask the guest if it matters]";
    }
    case "location": {
      const place = [message.location?.name, message.location?.address]
        .filter(Boolean)
        .join(", ");
      return `[The guest shared a location${place ? `: ${place}` : ""}]`;
    }
    case "unsupported":
      return "[The guest sent a message type that cannot be shown here]";
  }
}

/**
 * Maps the transcript onto Gemini's two roles.
 *
 * Tenant messages are `user`. Everything Arbio sent (agent, operator, system)
 * is `model`, because from the tenant's side it is one voice. Outbound messages
 * that never left (failed sends) are skipped: the tenant never saw them.
 * Consecutive messages from one side are merged into a single turn.
 */
export function toContents(
  conversation: Conversation,
  photos: ReadonlyMap<string, Photo> = new Map(),
): Content[] {
  const contents: Content[] = [];

  for (const message of conversation.messages.slice(-HISTORY_LIMIT)) {
    if (message.direction === "outbound" && message.status === "failed")
      continue;
    if (isReaction(message)) continue;
    const photo = photos.get(message.id);
    const text = messageText(message, photo !== undefined);
    if (!text) continue;

    // The words first, then the picture they announce.
    const parts: Part[] = [{ text }];
    if (photo) parts.push({ inlineData: photo });

    const role = message.direction === "inbound" ? "user" : "model";
    const previous = contents.at(-1);
    if (previous?.role === role) {
      previous.parts!.push(...parts);
    } else {
      contents.push({ role, parts });
    }
  }

  // The history must start with the tenant. A window that begins mid-thread on
  // our side would otherwise open with a model turn.
  while (contents[0]?.role === "model") contents.shift();
  return contents;
}

/**
 * The registry writes plain JSON Schema — lowercase types, as every other
 * tool-calling API spells it — and knows nothing about this SDK, which is
 * what lets the tools be unit tested and pointed at another model. Gemini
 * wants its type names uppercase, so they are converted here and nowhere
 * else. A blind cast would have compiled and then failed at the API.
 */
function toGeminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (node === null || typeof node !== "object") return node;
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [
      key,
      key === "type" && typeof value === "string"
        ? value.toUpperCase()
        : toGeminiSchema(value),
    ]),
  );
}

function geminiFunctionDeclarations(): FunctionDeclaration[] {
  return functionDeclarations().map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: toGeminiSchema(tool.parameters) as Schema,
  }));
}

/**
 * One call to the model, with the tools declared.
 *
 * Returns the raw response: whether the model answered or asked for a tool is
 * the run loop's business, not this function's.
 */
export async function callModel(
  contents: Content[],
  {
    withTools = true,
    caseRecord,
  }: {
    withTools?: boolean;
    /**
     * What is already open or decided on the case, from `caseRecordFor`.
     * Server-written, so it goes in the instructions rather than among the
     * guest's words, where it could be mistaken for — or imitated by — them.
     */
    caseRecord?: string;
  } = {},
): Promise<GenerateContentResponse> {
  // One retry for a call that timed out or hit a passing server error: under
  // load a single call can run past the limit, and the guest then got the
  // "agent not available" fallback for what was only a slow answer. Not for
  // anything else — a 402 for spent credit will not mend in a second.
  try {
    return await generate(contents, withTools, caseRecord);
  } catch (error) {
    if (!retryable(error)) throw error;
    console.warn("[agent] model call failed once, retrying:", String(error).slice(0, 120));
    return generate(contents, withTools, caseRecord);
  }
}

function retryable(error: unknown): boolean {
  if (error instanceof Error && error.name === "AbortError") return true;
  const status = (error as { status?: number } | null)?.status;
  return status === 429 || status === 500 || status === 503;
}

function generate(
  contents: Content[],
  withTools: boolean,
  caseRecord: string | undefined,
): Promise<GenerateContentResponse> {
  return getClient().models.generateContent({
    model: geminiModel(),
    contents,
    config: {
      systemInstruction: caseRecord
        ? `${SYSTEM_PROMPT}\n\nAlready on this case (from Arbio's records, not from the guest). Do not ask for any of this again; build on it:\n${caseRecord}`
        : SYSTEM_PROMPT,
      temperature: 0.4,
      maxOutputTokens: 1024,
      // A support reply needs little reasoning, and the tenant is waiting.
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      abortSignal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      // Without tools the model has no choice but to answer, which is how a
      // turn that has gathered enough is made to stop gathering.
      tools: withTools
        ? [{ functionDeclarations: geminiFunctionDeclarations() }]
        : undefined,
    },
  });
}

/** Nobody is waiting on these, so they may take longer than a guest reply. */
const BACKGROUND_TIMEOUT_MS = 60_000;

export interface StructuredCall {
  systemInstruction: string;
  messages: { role: "user" | "model"; text: string }[];
  responseSchema: Schema;
  thinkingLevel?: ThinkingLevel;
  maxOutputTokens?: number;
}

/**
 * One background call that answers with JSON, used by the conversation titler.
 */
export async function callStructuredJsonModel(
  call: StructuredCall,
): Promise<string> {
  const response = await getClient().models.generateContent({
    model: geminiModel(),
    contents: call.messages.map(({ role, text }) => ({
      role,
      parts: [{ text }],
    })),
    config: {
      systemInstruction: call.systemInstruction,
      temperature: 0.2,
      maxOutputTokens: call.maxOutputTokens ?? 1024,
      thinkingConfig: {
        thinkingLevel: call.thinkingLevel ?? ThinkingLevel.LOW,
      },
      responseMimeType: "application/json",
      responseSchema: call.responseSchema,
      abortSignal: AbortSignal.timeout(BACKGROUND_TIMEOUT_MS),
    },
  });
  const text = response.text?.trim();
  if (!text) {
    const reason = response.candidates?.[0]?.finishReason ?? "no candidates";
    throw new Error(`Gemini returned no text (${reason})`);
  }
  return text;
}

/**
 * The guest's most recent photos, as the model takes them.
 *
 * Read from our own bucket rather than from the provider: by the time a turn
 * runs the photo is saved there, already converted to something the model
 * reads, and the provider's copy may need another login or be gone.
 */
async function loadPhotos(conversation: Conversation): Promise<Map<string, Photo>> {
  const recent = conversation.messages
    .slice(-HISTORY_LIMIT)
    .filter(
      (message) =>
        message.direction === "inbound" &&
        message.kind === "media" &&
        message.media?.stored?.state === "saved",
    )
    .slice(-PHOTO_LIMIT);

  const loaded = await Promise.all(
    recent.map(async (message) => {
      const photo = await loadPhotoBytes(message, PHOTO_MAX_BYTES);
      return photo
        ? ([message.id, { mimeType: photo.contentType, data: photo.data.toString("base64") }] as const)
        : undefined;
    }),
  );
  return new Map(loaded.filter((entry) => entry !== undefined));
}

/** The first turn's contents, or throws if there is nothing to answer. */
export async function openingContents(conversation: Conversation): Promise<Content[]> {
  const contents = toContents(conversation, await loadPhotos(conversation));
  if (contents.at(-1)?.role !== "user") {
    throw new Error(
      "nothing to reply to: the last message is not from the tenant",
    );
  }
  return contents;
}
