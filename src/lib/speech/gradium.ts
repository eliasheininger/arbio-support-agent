/**
 * Speech to text with Gradium.
 *
 *   POST https://api.gradium.ai/api/speech/asr   raw audio in, NDJSON out
 *
 * The only file that knows Gradium. `transcribe.ts` decides what gets
 * transcribed and what happens with the result.
 */

const ENDPOINT = "https://api.gradium.ai/api/speech/asr";

/** What Gradium accepts. WhatsApp voice messages are Ogg/Opus. */
const SUPPORTED_TYPES: ReadonlySet<string> = new Set(["audio/ogg", "audio/opus", "audio/wav"]);

/**
 * Upper bound on one call. Gradium needs about two seconds plus 0.4 times the
 * length of the audio, so this covers messages of roughly six minutes.
 */
const REQUEST_TIMEOUT_MS = 150_000;

/** Pauses between attempts. Transcribing twice has no side effect. */
const RETRY_DELAYS_MS = [500, 2_000, 5_000, 10_000];

/**
 * Transcriptions at a time. Gradium's free plan allows three per organisation
 * and refuses the fourth, so the rest wait here. Other machines using the same
 * key count too, which is what the retry is for.
 */
const MAX_SESSIONS = 3;

let activeSessions = 0;
const waitingForSession: Array<() => void> = [];

async function withSession<T>(work: () => Promise<T>): Promise<T> {
  if (activeSessions >= MAX_SESSIONS) {
    // The session that ends hands its place over, so the count stays as it is.
    await new Promise<void>((resolve) => waitingForSession.push(resolve));
  } else {
    activeSessions += 1;
  }
  try {
    return await work();
  } finally {
    const next = waitingForSession.shift();
    if (next) next();
    else activeSessions -= 1;
  }
}

export function gradiumConfigured(): boolean {
  return Boolean(process.env.GRADIUM_API_KEY);
}

/** "audio/ogg; codecs=opus" -> "audio/ogg" */
function baseType(mimeType: string): string {
  return mimeType.split(";")[0].trim().toLowerCase();
}

export function isSupportedAudio(mimeType: string | undefined): boolean {
  return mimeType !== undefined && SUPPORTED_TYPES.has(baseType(mimeType));
}

export type SpeechResult =
  | { ok: true; text: string }
  | { ok: false; error: string };

interface StreamMessage {
  type: string;
  text?: string;
  message?: string;
}

/**
 * Reads the NDJSON body.
 *
 * A failure after the stream has started still has status 200. It shows as an
 * `error` line, or only as a missing `end_of_stream`: corrupt audio ends the
 * body early without saying why.
 */
function parseStream(body: string): SpeechResult {
  const words: string[] = [];
  let ended = false;

  for (const line of body.split("\n")) {
    if (line.trim().length === 0) continue;
    let message: StreamMessage;
    try {
      message = JSON.parse(line) as StreamMessage;
    } catch {
      return { ok: false, error: `Gradium sent an unreadable line: ${line.slice(0, 120)}` };
    }
    if (message.type === "error") {
      return { ok: false, error: `Gradium: ${message.message ?? "unknown error"}` };
    }
    if (message.type === "text" && message.text) words.push(message.text);
    if (message.type === "end_of_stream") ended = true;
  }

  if (!ended) return { ok: false, error: "Gradium could not read the audio" };
  const text = words.join(" ").trim();
  if (!text) return { ok: false, error: "no speech recognised" };
  return { ok: true, text };
}

/** Never throws: a failed transcription is a result the operator gets to see. */
export function transcribeAudio(audio: ArrayBuffer, mimeType: string): Promise<SpeechResult> {
  return withSession(() => requestTranscription(audio, mimeType));
}

async function requestTranscription(audio: ArrayBuffer, mimeType: string): Promise<SpeechResult> {
  const apiKey = process.env.GRADIUM_API_KEY;
  if (!apiKey) return { ok: false, error: "GRADIUM_API_KEY is not set" };

  // The language is required. "any" detects it: a guest may speak a different
  // one than their booking says, and the wrong language transcribes badly.
  const query = new URLSearchParams({ json_config: JSON.stringify({ language: "any" }) });

  for (let attempt = 0; ; attempt++) {
    let error: string;
    let retryable: boolean;
    try {
      const response = await fetch(`${ENDPOINT}?${query}`, {
        method: "POST",
        headers: { "x-api-key": apiKey, "content-type": baseType(mimeType) },
        body: audio,
        cache: "no-store",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      const body = await response.text();
      if (response.ok) return parseStream(body);
      error = `Gradium ${response.status}: ${body.slice(0, 200)}`;
      // A full plan is a 400, and Gradium documents a rejected key or bad audio
      // as a 500 with code 1008.
      retryable =
        response.status === 429 ||
        /concurrency limit/i.test(body) ||
        (response.status >= 500 && !body.includes("server 1008"));
    } catch (cause) {
      const reason = (cause as { cause?: { code?: string; message?: string } }).cause;
      error = [`could not reach Gradium: ${String(cause)}`, reason?.code ?? reason?.message]
        .filter(Boolean)
        .join(": ");
      // A timeout already took minutes; the guest should hear back instead.
      retryable = (cause as Error).name !== "TimeoutError";
    }

    if (!retryable || attempt >= RETRY_DELAYS_MS.length) return { ok: false, error };
    console.warn(`[speech] attempt ${attempt + 1}: ${error}`);
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
  }
}
