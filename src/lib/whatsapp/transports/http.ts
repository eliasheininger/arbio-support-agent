/** What every transport needs to talk to a provider over HTTP. */

import { MEDIA_MAX_BYTES } from "../types";
import type { MediaResult } from "./types";

/** Upper bound on each request a media download takes. */
export const MEDIA_TIMEOUT_MS = 30_000;

export const MEDIA_TOO_LARGE = `the file is larger than ${MEDIA_MAX_BYTES / 1024 / 1024} MB`;

/** Pauses between attempts when the provider cannot be reached. */
const RETRY_DELAYS_MS = [500, 2_000, 5_000];

interface NetworkCause {
  code?: string;
  syscall?: string;
  message?: string;
  /** One entry per address tried, when a host has several. */
  errors?: NetworkCause[];
}

/** `fetch` says only "fetch failed"; the reason is in its cause. */
function networkCause(error: unknown): NetworkCause {
  return ((error as { cause?: unknown } | undefined)?.cause ?? {}) as NetworkCause;
}

/**
 * Whether a send failed before a connection existed. Only then is trying again
 * safe: if the connection broke later, the provider may have accepted the
 * message, and a retry would deliver it twice.
 */
function neverConnected(error: unknown): boolean {
  const cause = networkCause(error);
  if (cause.code === "UND_ERR_CONNECT_TIMEOUT") return true;
  return (cause.errors?.length ? cause.errors : [cause]).every(
    (part) => part.syscall === "connect" || part.syscall === "getaddrinfo",
  );
}

export function describeNetworkError(error: unknown): string {
  const cause = networkCause(error);
  const parts = cause.errors?.length ? cause.errors : [cause];
  const reason = parts.map((part) => part.message || part.code).filter(Boolean).join("; ");
  return [String(error), cause.code, reason].filter(Boolean).join(": ");
}

/** `fetch`, trying again while no connection to the provider can be made. */
export async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fetch(url, init);
    } catch (error) {
      if (attempt >= RETRY_DELAYS_MS.length || !neverConnected(error)) throw error;
      console.warn(`[whatsapp] attempt ${attempt + 1}: ${describeNetworkError(error)}`);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAYS_MS[attempt]));
    }
  }
}

/** Whether a url is https and on one of these domains, or under them. */
export function isHostedBy(url: string, domains: readonly string[]): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    domains.some((host) => parsed.hostname === host || parsed.hostname.endsWith(`.${host}`))
  );
}

/** Reads a body up to the limit. The declared size is only a claim. */
async function readLimited(response: Response, limit: number): Promise<ArrayBuffer | undefined> {
  if (!response.body) return new ArrayBuffer(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data.buffer;
}

/** The last step of a media download. Throws when the network fails. */
export async function downloadMedia(url: string, init: RequestInit): Promise<MediaResult> {
  const download = await fetchWithRetry(url, init);
  if (!download.ok) {
    return { ok: false, error: `media download failed with ${download.status}` };
  }
  const data = await readLimited(download, MEDIA_MAX_BYTES);
  return data ? { ok: true, data } : { ok: false, error: MEDIA_TOO_LARGE };
}
