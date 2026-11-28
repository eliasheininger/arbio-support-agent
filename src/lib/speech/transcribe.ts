/**
 * Voice messages to text.
 *
 * An inbound voice message is recorded as `pending` before this runs, and ends
 * as `done`, with the transcript as the message's text, or as `failed`, with
 * the reason. Either way it is in the transcript (AGENTS.md, rule 2), and so
 * everything that reads messages — agent, dashboard, classifier — reads voice
 * like any other message.
 *
 * The audio is fetched, transcribed, and dropped. Only the text is kept.
 */

import { getConversation, setTranscription } from "@/lib/conversations/store";
import { isPendingTranscription, type Message, type Transcription } from "@/lib/conversations/types";
import { fetchMedia } from "@/lib/whatsapp";
import { VOICE_MAX_BYTES } from "@/lib/whatsapp/types";

import { gradiumConfigured, isSupportedAudio, transcribeAudio } from "./gradium";

/**
 * How long a turn waits for other voice messages in its conversation, and how
 * old one may be to be worth waiting for. An older one belongs to a process
 * that died.
 */
const WAIT_MS = 180_000;
const POLL_MS = 1_000;

async function transcribe(message: Message): Promise<{ text?: string; transcription: Transcription }> {
  const failed = (error: string) => ({
    transcription: { state: "failed" as const, error },
  });

  if (!gradiumConfigured()) return failed("GRADIUM_API_KEY is not set");
  const mimeType = message.media?.mimeType;
  if (!mimeType || !isSupportedAudio(mimeType)) {
    return failed(`unsupported audio format ${mimeType ?? "unknown"}`);
  }

  const media = await fetchMedia(message);
  if (!media.ok) return failed(media.error);
  if (media.data.byteLength > VOICE_MAX_BYTES) {
    return failed(`the recording is larger than ${VOICE_MAX_BYTES / 1024 / 1024} MB`);
  }

  const result = await transcribeAudio(media.data, mimeType);
  if (!result.ok) return failed(result.error);
  return { text: result.text, transcription: { state: "done", provider: "gradium" } };
}

/**
 * Transcribes a voice message and stores the result. Returns the message as it
 * now is; any other message is returned unchanged.
 */
export async function transcribeIfVoice(message: Message): Promise<Message> {
  if (!isPendingTranscription(message)) return message;

  let outcome: Awaited<ReturnType<typeof transcribe>>;
  try {
    outcome = await transcribe(message);
  } catch (cause) {
    outcome = { transcription: { state: "failed", error: String(cause) } };
  }

  if (outcome.transcription.state === "failed") {
    console.error(`[speech] ${message.id} failed: ${outcome.transcription.error}`);
  }
  try {
    await setTranscription(message.id, outcome.transcription, outcome.text);
  } catch (cause) {
    // The turn still answers, from what it has in hand.
    console.error(`[speech] could not store the transcription of ${message.id}:`, cause);
  }
  return {
    ...message,
    text: outcome.text ?? message.text,
    media: message.media && { ...message.media, transcription: outcome.transcription },
  };
}

/**
 * Waits until no recent voice message in the conversation is still being
 * transcribed.
 *
 * A guest who sends a voice message and then "hello?" starts two turns, and
 * only the one for the newer message answers. Without waiting, that answer
 * would be written before the voice message can be read, and nothing would ever
 * answer what it says.
 */
export async function waitForTranscriptions(conversationId: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    const conversation = await getConversation(conversationId);
    const waiting = conversation?.messages.some(
      (message) =>
        isPendingTranscription(message) &&
        Date.now() - new Date(message.createdAt).getTime() < WAIT_MS,
    );
    if (!waiting) return;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
