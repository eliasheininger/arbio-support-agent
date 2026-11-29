/**
 * The transport seam.
 *
 * Everything above this interface — the agent, the store, the dashboard — is
 * identical whether messages reach a real phone or the local simulator. Only
 * the implementation of `sendText` differs, which is what makes "no phone
 * number needed" a configuration choice rather than a parallel code path.
 */

import type { WhatsAppConfig, WhatsAppMode } from "../config";

export type SendResult =
  | { ok: true; providerMessageId: string }
  | { ok: false; error: string; retryable: boolean };

export type MediaResult =
  | { ok: true; data: ArrayBuffer }
  | { ok: false; error: string };

export interface WhatsAppTransport {
  readonly name: WhatsAppMode;
  /**
   * Hands a text message to the provider.
   *
   * Returns a result rather than throwing: a failed send is a normal outcome
   * that belongs in the transcript, not an exception to bubble up.
   */
  sendText(params: { to: string; body: string }): Promise<SendResult>;
  /** Downloads a file a tenant sent, by `MessageMedia.providerId`. Like `sendText`, returns failures. */
  fetchMedia(mediaId: string): Promise<MediaResult>;
}

export type TransportFactory = (config: WhatsAppConfig) => WhatsAppTransport;
