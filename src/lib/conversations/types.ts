/**
 * The domain model for conversations.
 *
 * Deliberately not the WhatsApp wire format — see whatsapp/types.ts for that.
 * The agent, the dashboard, and the store all speak these types, so a change
 * of provider does not ripple outwards.
 */

export type MessageDirection = "inbound" | "outbound";

/** Who or what produced an outbound message. Inbound messages are always the tenant. */
export type MessageAuthor = "tenant" | "agent" | "operator" | "system";

/**
 * Delivery state, mirroring Meta's status webhooks.
 *
 *   pending   accepted by us, not yet handed to the provider
 *   sent      the provider accepted it
 *   delivered it reached the tenant's device
 *   read      the tenant opened it
 *   failed    the provider rejected it, or delivery gave up
 */
export type DeliveryStatus = "pending" | "sent" | "delivered" | "read" | "failed";

export type MessageKind = "text" | "media" | "location" | "unsupported";

/** Where a voice message is on its way to text. The text itself is `Message.text`. */
export interface Transcription {
  state: "pending" | "done" | "failed";
  provider?: "gradium";
  /** Why it failed, shown to the operator. */
  error?: string;
}

/** Our own copy of a file a tenant sent, or why there is none. */
export type StoredFile =
  | {
      state: "saved";
      bucket: string;
      path: string;
      /**
       * What the stored object is, which is not always what the guest sent: a
       * HEIC is saved as JPEG so browsers and the model can read it. Absent on
       * photos saved before this existed; those are what `mimeType` says.
       */
      contentType?: string;
    }
  | { state: "failed"; error: string };

/** Where the browser loads a saved photo from. Undefined when there is none. */
export function photoUrl(message: Message): string | undefined {
  if (message.media?.stored?.state !== "saved") return undefined;
  return `/api/conversations/${message.conversationId}/photos/${message.id}`;
}

export interface MessageMedia {
  /** Where the provider keeps the binary: a media id at Meta, a url at Vonage. */
  providerId: string;
  mimeType?: string;
  caption?: string;
  filename?: string;
  /** Set for audio only. */
  transcription?: Transcription;
  /** Set for photos only, once saving one has ended. See storage/chat-images.ts. */
  stored?: StoredFile;
}

export interface Message {
  /** Our id. Stable across retries, unlike the provider's. */
  id: string;
  conversationId: string;
  direction: MessageDirection;
  author: MessageAuthor;
  kind: MessageKind;
  /** Provider message id ("wamid.…" at Meta, a UUID at Vonage). Absent until the provider accepts an outbound message. */
  providerMessageId?: string;
  text?: string;
  media?: MessageMedia;
  location?: { latitude: number; longitude: number; name?: string; address?: string };
  status: DeliveryStatus;
  /** ISO 8601. For inbound, the provider's timestamp; for outbound, when we created it. */
  createdAt: string;
  /** Why a send failed, surfaced to the operator rather than swallowed. */
  error?: string;
  /**
   * The original provider payload for this message.
   *
   * "The transcript is complete" (AGENTS.md): an operator should never have to
   * guess why the agent acted, and that includes what actually arrived on the
   * wire. Unsupported message types are only legible through this.
   */
  raw?: unknown;
}

export interface Conversation {
  /** The tenant's wa_id — their phone number without a leading plus. */
  id: string;
  waId: string;
  profileName?: string;
  messages: Message[];
  createdAt: string;
  lastMessageAt: string;
  /** When the tenant last wrote. Drives the 24-hour service window. */
  lastInboundAt?: string;
}

/** A voice message nobody can read yet. */
export function isPendingTranscription(message: Pick<Message, "media">): boolean {
  return message.media?.transcription?.state === "pending";
}

/** Meta's customer service window: 24 hours from the tenant's last message. */
export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ServiceWindow {
  open: boolean;
  /** ISO 8601, absent when the tenant has never written. */
  expiresAt?: string;
}

/**
 * Whether free-form replies are currently allowed.
 *
 * Outside the window Meta only accepts pre-approved template messages, so this
 * is a real constraint on what the agent and operators can send — not advisory.
 * Each inbound message resets the 24 hours.
 */
export function serviceWindow(
  conversation: Pick<Conversation, "lastInboundAt">,
  now: number = Date.now(),
): ServiceWindow {
  if (!conversation.lastInboundAt) return { open: false };
  const expiresAt = new Date(conversation.lastInboundAt).getTime() + SERVICE_WINDOW_MS;
  return { open: now < expiresAt, expiresAt: new Date(expiresAt).toISOString() };
}
