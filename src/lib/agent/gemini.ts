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
  type Schema,
} from "@google/genai";

import { functionDeclarations } from "./tools/registry";

import type { Conversation, Message } from "@/lib/conversations/types";
import { isReaction } from "@/lib/whatsapp/normalize";

import { SYSTEM_PROMPT } from "./prompt";

/** Override with GEMINI_MODEL. A fast model, because tenants wait on it. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.8-flash";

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

/** What the model reads for one message. Media arrives as a description only. */
function messageText(message: Message): string | undefined {
  switch (message.kind) {
    case "text":
      return message.text;
    case "media": {
      if (message.media?.transcription) return voiceText(message);
      const what = message.media?.mimeType?.startsWith("image/")
        ? "a photo"
        : "a file";
      const caption = message.media?.caption;
      return caption
        ? `[The guest sent ${what} with the caption: ${caption}]`
        : `[The guest sent ${what}]`;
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
export function toContents(conversation: Conversation): Content[] {
  const contents: Content[] = [];

  for (const message of conversation.messages.slice(-HISTORY_LIMIT)) {
    if (message.direction === "outbound" && message.status === "failed")
      continue;
    if (isReaction(message)) continue;
    const text = messageText(message);
    if (!text) continue;

    const role = message.direction === "inbound" ? "user" : "model";
    const previous = contents.at(-1);
    if (previous?.role === role) {
      previous.parts!.push({ text });
    } else {
      contents.push({ role, parts: [{ text }] });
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
  { withTools = true }: { withTools?: boolean } = {},
): Promise<GenerateContentResponse> {
  return getClient().models.generateContent({
    model: geminiModel(),
    contents,
    config: {
      systemInstruction: SYSTEM_PROMPT,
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

/** The first turn's contents, or throws if there is nothing to answer. */
export function openingContents(conversation: Conversation): Content[] {
  const contents = toContents(conversation);
  if (contents.at(-1)?.role !== "user") {
    throw new Error(
      "nothing to reply to: the last message is not from the tenant",
    );
  }
  return contents;
}
