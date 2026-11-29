"use client";

/**
 * The simulator's interactive half.
 *
 * Two panes, deliberately:
 *
 *   left   what the tenant sees — a phone, with a composer
 *   right  what the system recorded — provider ids, delivery status, and the
 *          raw payload, which is what you actually need when a webhook misbehaves
 *
 * Everything on the left goes out as a signed Cloud API payload to the real
 * webhook. Nothing here writes to the store directly.
 */

import * as React from "react";
import {
  Check,
  CheckCheck,
  Clock,
  Copy,
  ImagePlus,
  MessageSquarePlus,
  Mic,
  RotateCcw,
  Send,
  Square,
  Trash2,
  TriangleExclamationPoint,
} from "lucide-react";

import { cn } from "cn";

import { Photo } from "@/components/photo";
import { Badge } from "@/components/ui/badge";
import { Bubble, BubbleContent, BubbleGroup } from "@/components/ui/bubble";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  photoUrl,
  type Conversation,
  type DeliveryStatus,
  type Message,
  type ServiceWindow,
} from "@/lib/conversations/types";
import { toWav } from "@/lib/wav";
import type { WhatsAppMode } from "@/lib/whatsapp";

interface ConversationWithWindow extends Conversation {
  serviceWindow: ServiceWindow;
  simulated: boolean;
}

interface TranscriptResponse {
  mode: WhatsAppMode;
  businessPhoneNumber: string;
  conversations: ConversationWithWindow[];
}

interface SimulatorProps {
  mode: WhatsAppMode;
  businessPhoneNumber: string;
  graphApiVersion: string;
}

/** A plausible German mobile number, since Arbio's tenants are in Europe. */
const DEFAULT_WA_ID = "4915112345678";
const DEFAULT_PROFILE_NAME = "Lena Fischer";

/**
 * Names to put against a new number. Only so a second conversation is
 * distinguishable from the first at a glance.
 */
const SAMPLE_NAMES = [
  "Lena Fischer",
  "Tomasz Lange",
  "Hannah Vogt",
  "Sofia Brandt",
  "Jonas Reimer",
  "Mira Jansen",
  "Luca Hofer",
  "Elena Sartori",
];

/**
 * A different tenant, which on WhatsApp means a different number.
 *
 * The store keys a conversation by wa_id and keeps one open per tenant, so a
 * fresh number is what makes the next message start a new conversation with
 * its own id. That is the same rule the real gateway follows — nothing here
 * is a simulator-only shortcut.
 */
function newTenant(currentName?: string): {
  waId: string;
  profileName: string;
} {
  const subscriber = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  // Never hand back the name already on screen — two conversations that look
  // identical defeat the point of starting a second one.
  const choices = SAMPLE_NAMES.filter((name) => name !== currentName);
  return {
    waId: `49151${subscriber}`,
    profileName: choices[Math.floor(Math.random() * choices.length)],
  };
}

const POLL_INTERVAL_MS = 1500;

export function Simulator({
  mode,
  businessPhoneNumber,
  graphApiVersion,
}: SimulatorProps) {
  const [waId, setWaId] = React.useState(DEFAULT_WA_ID);
  const [profileName, setProfileName] = React.useState(DEFAULT_PROFILE_NAME);
  const [draft, setDraft] = React.useState("");
  const [transcript, setTranscript] = React.useState<TranscriptResponse | null>(
    null,
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [lastPayload, setLastPayload] = React.useState<string | null>(null);
  const [activity, setActivity] = React.useState<ActivityEntry[]>([]);

  /** Refreshes on demand, after a mutation. */
  const refresh = React.useCallback(async () => {
    try {
      setTranscript(await fetchTranscript());
    } catch (cause) {
      setError(String(cause));
    }
  }, []);

  // Poll rather than stream: this is a dev tool, and a 1.5s interval is less
  // machinery than an SSE channel we would then have to keep working.
  React.useEffect(() => {
    let cancelled = false;

    async function tick() {
      try {
        // On the same interval as the transcript: one timer, and the reply and
        // the tool calls behind it never arrive a beat apart.
        const [next, calls] = await Promise.all([
          fetchTranscript(),
          fetchActivity(),
        ]);
        // The interval can outlive the component by one request.
        if (cancelled) return;
        setTranscript(next);
        setActivity(calls);
      } catch (cause) {
        if (!cancelled) setError(String(cause));
      }
    }

    void tick();
    const timer = setInterval(() => void tick(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const conversation = transcript?.conversations.find((c) => c.waId === waId);

  async function post(url: string, body: unknown): Promise<unknown> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json()) as Record<string, unknown>;
      if (!response.ok) {
        setError(
          typeof payload.error === "string"
            ? payload.error
            : `${response.status}`,
        );
        return null;
      }
      return payload;
    } catch (cause) {
      setError(String(cause));
      return null;
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  async function sendAsTenant() {
    const body = draft.trim();
    if (!body) return;
    setDraft("");
    const result = (await post("/api/dev/inbound", {
      waId,
      profileName,
      body,
      kind: "text",
    })) as { payload?: string } | null;
    if (result?.payload) setLastPayload(result.payload);
  }

  async function sendImageAsTenant() {
    const result = (await post("/api/dev/inbound", {
      waId,
      profileName,
      kind: "image",
      caption: draft.trim() || "The sink is blocked again",
    })) as { payload?: string } | null;
    setDraft("");
    if (result?.payload) setLastPayload(result.payload);
  }

  const recorder = React.useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = React.useState(false);

  // Leaving the page must not leave the microphone on.
  React.useEffect(
    () => () => recorder.current?.stream.getTracks().forEach((track) => track.stop()),
    [],
  );

  /** Starts a voice message, or stops and sends the one being recorded. */
  async function toggleRecording() {
    if (recorder.current) {
      recorder.current.stop();
      return;
    }

    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (cause) {
      setError(`no microphone: ${String(cause)}`);
      return;
    }

    const chunks: Blob[] = [];
    const current = new MediaRecorder(stream);
    current.ondataavailable = (event) => chunks.push(event.data);
    current.onstop = () => {
      stream.getTracks().forEach((track) => track.stop());
      recorder.current = null;
      setRecording(false);
      void sendVoiceAsTenant(new Blob(chunks, { type: current.mimeType }));
    };
    recorder.current = current;
    current.start();
    setRecording(true);
  }

  async function sendVoiceAsTenant(blob: Blob) {
    let audio: string;
    try {
      audio = await toBase64(await toWav(blob));
    } catch (cause) {
      setError(`could not read the recording: ${String(cause)}`);
      return;
    }
    const result = (await post("/api/dev/inbound", {
      waId,
      profileName,
      kind: "voice",
      audio,
      mimeType: "audio/wav",
    })) as { payload?: string } | null;
    if (result?.payload) setLastPayload(result.payload);
  }

  /** Replays the last inbound message id, which the webhook must ignore. */
  async function replayLastInbound() {
    const lastInbound = [...(conversation?.messages ?? [])]
      .reverse()
      .find((m) => m.direction === "inbound");
    if (!lastInbound?.providerMessageId) {
      setError("no inbound message to replay yet");
      return;
    }
    const result = (await post("/api/dev/inbound", {
      waId,
      profileName,
      body: lastInbound.text ?? "",
      kind: "text",
      messageId: lastInbound.providerMessageId,
    })) as { payload?: string } | null;
    if (result?.payload) setLastPayload(result.payload);
  }

  async function injectStatus(message: Message, status: DeliveryStatus) {
    if (!message.providerMessageId) return;
    await post("/api/dev/status", {
      providerMessageId: message.providerMessageId,
      waId,
      status,
    });
  }

  async function resetAll() {
    await post("/api/dev/reset", {});
    setLastPayload(null);
  }

  async function deleteConversation(id: string) {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/conversations/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        setError(
          typeof payload.error === "string"
            ? payload.error
            : `${response.status}`,
        );
        return;
      }
      setLastPayload(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setBusy(false);
      await refresh();
    }
  }

  const messages = conversation?.messages ?? [];

  // Keep the phone pinned to the newest message, the way a chat app does.
  const phoneRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const pane = phoneRef.current;
    if (pane) pane.scrollTop = pane.scrollHeight;
  }, [messages.length]);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6 p-6">
      <Header
        mode={mode}
        businessPhoneNumber={businessPhoneNumber}
        graphApiVersion={graphApiVersion}
        serviceWindow={conversation?.serviceWindow}
        onReset={resetAll}
        busy={busy}
      />

      {error ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <TriangleExclamationPoint
            className="mt-0.5 size-4 shrink-0"
            aria-hidden
          />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        {/* ---------------------------------------------------------------- */}
        {/* Tenant's phone                                                   */}
        {/* ---------------------------------------------------------------- */}
        <section
          aria-label="Tenant's phone"
          className="flex h-[36rem] flex-col overflow-hidden rounded-2xl border bg-card shadow-sm"
        >
          <div className="border-b px-4 py-3">
            <p className="text-sm font-medium">Arbio Support</p>
            <p className="text-xs text-muted-foreground">
              +{businessPhoneNumber}
            </p>
          </div>

          <div
            ref={phoneRef}
            className="flex-1 overflow-y-auto bg-muted/30 p-4"
          >
            {messages.length === 0 ? (
              <p className="text-center text-xs text-muted-foreground">
                No messages yet. Write something below.
              </p>
            ) : (
              <BubbleGroup>
                {messages.map((message) => (
                  <Bubble
                    key={message.id}
                    align={message.direction === "inbound" ? "end" : "start"}
                    // The guest's own side is neutral; what comes back is
                    // blue when the agent wrote it and orange when a
                    // colleague did, the same way the dashboard draws it.
                    variant={
                      message.direction === "inbound"
                        ? "tinted"
                        : message.author === "operator"
                          ? "operator"
                          : "agent"
                    }
                  >
                    <BubbleContent>
                      {message.media?.transcription ? (
                        <VoiceText message={message} />
                      ) : photoUrl(message) ? (
                        <span className="flex flex-col gap-1.5">
                          <Photo
                            src={photoUrl(message)!}
                            alt={message.media?.caption ?? "Photo"}
                            className="h-40 w-auto max-w-full rounded-md"
                          />
                          {message.media?.caption}
                        </span>
                      ) : message.kind === "media" ? (
                        <span className="flex items-center gap-1.5">
                          <ImagePlus
                            className="size-3.5 shrink-0"
                            aria-hidden
                          />
                          {message.media?.caption ?? message.text ?? "Photo"}
                        </span>
                      ) : (
                        message.text
                      )}
                    </BubbleContent>
                    <span className="px-1 text-[0.65rem] text-muted-foreground">
                      {formatTime(message.createdAt)}
                      {message.direction === "outbound" ? (
                        <> · {message.status}</>
                      ) : null}
                    </span>
                  </Bubble>
                ))}
              </BubbleGroup>
            )}
          </div>

          <form
            className="flex items-center gap-2 border-t px-3 py-2"
            onSubmit={(event) => {
              event.preventDefault();
              void sendAsTenant();
            }}
          >
            <Input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder="Message as the tenant…"
              aria-label="Message as the tenant"
              disabled={busy}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => void sendImageAsTenant()}
              disabled={busy}
              title="Send a photo"
              aria-label="Send a photo"
            >
              <ImagePlus aria-hidden />
            </Button>
            <Button
              type="button"
              variant={recording ? "destructive" : "ghost"}
              size="icon"
              onClick={() => void toggleRecording()}
              disabled={busy}
              title={recording ? "Stop and send" : "Record a voice message"}
              aria-label={recording ? "Stop and send" : "Record a voice message"}
            >
              {recording ? <Square aria-hidden /> : <Mic aria-hidden />}
            </Button>
            <Button
              type="submit"
              size="icon"
              disabled={busy || !draft.trim()}
              aria-label="Send"
            >
              <Send aria-hidden />
            </Button>
          </form>
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* What the system recorded                                         */}
        {/* ---------------------------------------------------------------- */}
        <section
          aria-label="Recorded transcript"
          className="flex flex-col gap-4"
        >
          <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Tenant number (wa_id)
              </span>
              <Input
                value={waId}
                onChange={(event) =>
                  setWaId(event.target.value.replace(/[^\d]/g, ""))
                }
                inputMode="numeric"
              />
            </label>
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Profile name
              </span>
              <Input
                value={profileName}
                onChange={(event) => setProfileName(event.target.value)}
              />
            </label>
            <Button
              variant="outline"
              onClick={() => {
                const tenant = newTenant(profileName);
                setWaId(tenant.waId);
                setProfileName(tenant.profileName);
                setDraft("");
                setError(null);
                setLastPayload(null);
              }}
              disabled={busy}
            >
              <MessageSquarePlus aria-hidden />
              New conversation
            </Button>
            <Button
              variant="outline"
              onClick={() => void replayLastInbound()}
              disabled={busy}
            >
              <RotateCcw aria-hidden />
              Replay last message
            </Button>
          </div>

          {(transcript?.conversations.length ?? 0) > 0 && (
            <div className="flex flex-col gap-2 rounded-xl border bg-card p-4">
              <span className="text-xs font-medium text-muted-foreground">
                Conversations ({transcript?.conversations.length}) — most
                recently active first
              </span>
              <div className="flex flex-wrap gap-2">
                {transcript?.conversations.map((entry) => {
                  const isCurrent = entry.waId === waId;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      onClick={() => {
                        setWaId(entry.waId);
                        setProfileName(entry.profileName ?? "");
                        setDraft("");
                        setError(null);
                      }}
                      aria-current={isCurrent ? "true" : undefined}
                      className={cn(
                        "flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors",
                        isCurrent
                          ? "border-foreground/30 bg-muted"
                          : "hover:bg-muted/60",
                      )}
                    >
                      <span className="font-medium">
                        {entry.profileName ?? `+${entry.waId}`}
                      </span>
                      <span className="font-mono text-muted-foreground">
                        {entry.waId.slice(-4)}
                      </span>
                      <span className="text-muted-foreground">
                        {entry.messages.length} msg
                      </span>
                      {!entry.serviceWindow.open && (
                        <span className="text-muted-foreground">· closed</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex-1 overflow-hidden rounded-xl border bg-card">
            <div className="flex items-center justify-between border-b px-4 py-2.5">
              <div className="flex min-w-0 items-baseline gap-2">
                <h2 className="text-sm font-medium">Recorded transcript</h2>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {conversation
                    ? `conversation ${conversation.id}`
                    : "no conversation yet — send a message to open one"}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs text-muted-foreground">
                  {messages.length} message{messages.length === 1 ? "" : "s"}
                </span>
                {conversation ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busy}
                    onClick={() => void deleteConversation(conversation.id)}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 aria-hidden />
                    Delete chat
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="max-h-[22rem] divide-y overflow-y-auto">
              {messages.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-muted-foreground">
                  The store is empty.
                </p>
              ) : (
                messages.map((message) => (
                  <MessageRow
                    key={message.id}
                    message={message}
                    onInjectStatus={injectStatus}
                    busy={busy}
                  />
                ))
              )}
            </div>
          </div>

          <AgentActivity entries={activity} />

          {lastPayload ? <PayloadInspector payload={lastPayload} /> : null}
        </section>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */

function Header({
  mode,
  businessPhoneNumber,
  graphApiVersion,
  serviceWindow,
  onReset,
  busy,
}: {
  mode: WhatsAppMode;
  businessPhoneNumber: string;
  graphApiVersion: string;
  serviceWindow?: ServiceWindow;
  onReset: () => void | Promise<void>;
  busy: boolean;
}) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold tracking-tight">
          WhatsApp simulator
        </h1>
        <p className="text-sm text-muted-foreground">
          Signed Cloud API payloads, delivered to the real webhook.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={mode === "mock" ? "secondary" : "default"}>
          {mode === "mock"
            ? "mock — no network"
            : `${mode} — simulated chats stay local`}
        </Badge>
        <Badge variant="outline">{graphApiVersion}</Badge>
        <Badge variant="outline">+{businessPhoneNumber}</Badge>
        {serviceWindow ? (
          <Badge variant={serviceWindow.open ? "outline" : "destructive"}>
            {serviceWindow.open ? "24h window open" : "24h window closed"}
          </Badge>
        ) : null}
        {/* A reset would delete real tenants' messages too. */}
        {mode === "mock" ? (
          <>
            <Separator orientation="vertical" className="h-6" />
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onReset()}
              disabled={busy}
            >
              Reset store
            </Button>
          </>
        ) : null}
      </div>
    </header>
  );
}

const STATUS_ICON: Record<DeliveryStatus, React.ReactNode> = {
  pending: <Clock className="size-3.5" aria-hidden />,
  sent: <Check className="size-3.5" aria-hidden />,
  delivered: <CheckCheck className="size-3.5" aria-hidden />,
  read: <CheckCheck className="size-3.5 text-primary" aria-hidden />,
  failed: (
    <TriangleExclamationPoint
      className="size-3.5 text-destructive"
      aria-hidden
    />
  ),
};

/** Statuses an operator can inject, in the order Meta would send them. */
const INJECTABLE: readonly DeliveryStatus[] = ["delivered", "read", "failed"];

function MessageRow({
  message,
  onInjectStatus,
  busy,
}: {
  message: Message;
  onInjectStatus: (
    message: Message,
    status: DeliveryStatus,
  ) => void | Promise<void>;
  busy: boolean;
}) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant={message.direction === "inbound" ? "secondary" : "outline"}
        >
          {message.author}
        </Badge>
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          {STATUS_ICON[message.status]}
          {message.status}
        </span>
        <span className="text-xs text-muted-foreground">
          {formatTime(message.createdAt)}
        </span>
        {message.kind !== "text" ? (
          <Badge variant="ghost" className="text-xs">
            {message.kind}
          </Badge>
        ) : null}
      </div>

      <p className="min-w-0 text-sm wrap-break-word">
        {message.media?.transcription ? (
          <VoiceText message={message} />
        ) : message.text ?? message.media?.caption ?? (
          <em className="text-muted-foreground">no text</em>
        )}
      </p>

      {message.error ? (
        <p className="text-xs text-destructive">{message.error}</p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        {message.providerMessageId ? (
          <code className="truncate rounded bg-muted px-1.5 py-0.5 font-mono text-[0.65rem] text-muted-foreground">
            {message.providerMessageId}
          </code>
        ) : null}

        {/* Delivery receipts only exist for messages we sent. */}
        {message.direction === "outbound" && message.providerMessageId
          ? INJECTABLE.map((status) => (
              <Button
                key={status}
                variant="ghost"
                size="xs"
                disabled={busy}
                onClick={() => void onInjectStatus(message, status)}
                title={`Inject a "${status}" status webhook`}
              >
                {status}
              </Button>
            ))
          : null}
      </div>
    </div>
  );
}

function PayloadInspector({ payload }: { payload: string }) {
  const [copied, setCopied] = React.useState(false);

  const pretty = React.useMemo(() => {
    try {
      return JSON.stringify(JSON.parse(payload), null, 2);
    } catch {
      return payload;
    }
  }, [payload]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard needs a secure context and permission; not worth an error here.
    }
  }

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="text-sm font-medium">
            Last payload sent to the webhook
          </h2>
          <p className="text-xs text-muted-foreground">
            The exact bytes that were signed. This is what Meta would have
            posted.
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void copy()}>
          <Copy aria-hidden />
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre className="max-h-64 overflow-auto px-4 py-3 font-mono text-[0.7rem] leading-relaxed">
        {pretty}
      </pre>
    </div>
  );
}

interface ActivityEntry {
  id: string;
  at: string;
  type: "tool" | "turn";
  turnId: string;
  waId: string;
  name: string;
  gate?: "auto" | "approval";
  args?: Record<string, unknown>;
  summary?: string;
}

async function fetchActivity(): Promise<ActivityEntry[]> {
  const response = await fetch("/api/dev/activity", { cache: "no-store" });
  if (!response.ok)
    throw new Error(`activity fetch failed: ${response.status}`);
  return ((await response.json()) as { activity: ActivityEntry[] }).activity;
}

async function fetchTranscript(): Promise<TranscriptResponse> {
  const response = await fetch("/api/conversations", { cache: "no-store" });
  if (!response.ok)
    throw new Error(`transcript fetch failed: ${response.status}`);
  const transcript = (await response.json()) as TranscriptResponse;
  // Real tenants belong in the dashboard. Nobody can write as them from here.
  return {
    ...transcript,
    conversations: transcript.conversations.filter((c) => c.simulated),
  };
}

/** What came of a voice message: its text, or where it is stuck. */
function VoiceText({ message }: { message: Message }) {
  const transcription = message.media?.transcription;
  return (
    <span className="flex items-start gap-1.5">
      <Mic className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      {transcription?.state === "done" ? (
        message.text
      ) : (
        <em className="opacity-70">
          {transcription?.state === "pending"
            ? "transcribing…"
            : `not transcribed: ${transcription?.error ?? "unknown reason"}`}
        </em>
      )}
    </span>
  );
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * What the agent did to produce the last few replies.
 *
 * Tool calls are the only part of a turn with no other witness: the guest sees
 * a sentence, the operator sees a card, and the lookups behind both happen on
 * the server. When a reply is wrong the first question is "what did it look
 * at?", and this is where that is answered.
 *
 * Grouped by turn, newest first, because a turn is the unit people reason in —
 * "it found the booking, read the flat, then proposed a plumber".
 */
function AgentActivity({ entries }: { entries: ActivityEntry[] }) {
  const turns = React.useMemo(() => {
    const byTurn = new Map<string, ActivityEntry[]>();
    // `entries` is newest first; each turn reads better oldest first.
    for (const entry of [...entries].reverse()) {
      const list = byTurn.get(entry.turnId) ?? [];
      list.push(entry);
      byTurn.set(entry.turnId, list);
    }
    return [...byTurn.values()].reverse();
  }, [entries]);

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <div className="flex items-center justify-between border-b px-4 py-2.5">
        <h2 className="text-sm font-medium">Agent activity</h2>
        <span className="text-xs text-muted-foreground">
          {entries.length === 0
            ? "nothing yet"
            : `${turns.length} turn${turns.length === 1 ? "" : "s"}`}
        </span>
      </div>

      {entries.length === 0 ? (
        <p className="px-4 py-6 text-sm text-muted-foreground">
          Send a message as the tenant. Every tool the agent calls shows up
          here, with what it asked for and what came back.
        </p>
      ) : (
        <div className="max-h-80 divide-y overflow-y-auto">
          {turns.map((turn) => (
            <div
              key={turn[0].turnId}
              className="flex flex-col gap-1.5 px-4 py-3"
            >
              {turn.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 text-xs">
                  <span className="w-10 shrink-0 font-mono text-muted-foreground">
                    {formatTime(entry.at)}
                  </span>
                  <Badge
                    variant={
                      entry.type === "turn"
                        ? "secondary"
                        : entry.gate === "approval"
                          ? "destructive"
                          : "outline"
                    }
                    className="shrink-0"
                  >
                    {entry.type === "turn"
                      ? entry.name
                      : (entry.gate ?? "tool")}
                  </Badge>
                  <div className="min-w-0 flex-1">
                    {entry.type === "tool" && (
                      <span className="font-mono font-medium">
                        {entry.name}
                      </span>
                    )}
                    {entry.args && Object.keys(entry.args).length > 0 && (
                      <span className="ml-1 text-muted-foreground">
                        (
                        {Object.entries(entry.args)
                          .map(([key, value]) => `${key}: ${String(value)}`)
                          .join(", ")
                          .slice(0, 120)}
                        )
                      </span>
                    )}
                    {entry.summary && (
                      <p className="mt-0.5 break-words text-muted-foreground">
                        {entry.summary}
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-muted-foreground">
                    {entry.waId.slice(-4)}
                  </span>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
