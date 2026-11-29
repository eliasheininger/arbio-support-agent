/**
 * Postgres conversation store: one `complaints` row per WhatsApp message.
 *
 * Every message, inbound and outbound, is its own row, and all rows of one
 * conversation share a `conversation_id`. That id is a UUID generated here the
 * first time a tenant (by wa_id) appears; later messages from the same tenant
 * join the conversation of their most recent row. The classification columns
 * stay null until extraction fills them in. See
 * supabase/migrations/20261128175638_complaints_message_log.sql.
 */

import { randomUUID } from "node:crypto";

import type postgres from "postgres";

import { db, isLocalDatabase } from "@/lib/db/client";

import type { ConversationStore, InboundInput, InboundResult, OutboundInput } from "./store-types";
import { ResetRefusedError } from "./store-types";
import type {
  Conversation,
  DeliveryStatus,
  Message,
  MessageAuthor,
  MessageDirection,
  MessageKind,
  MessageMedia,
} from "./types";

/** A pool or a transaction: both run queries the same way. */
type Queryable = postgres.Sql | postgres.TransactionSql;

/** The columns of a message row, as the driver returns them. */
interface MessageRow {
  id: string;
  conversation_id: string;
  wa_id: string;
  profile_name: string | null;
  direction: MessageDirection;
  author: MessageAuthor;
  message_kind: MessageKind;
  message_text: string | null;
  media: MessageMedia | null;
  location: Message["location"] | null;
  provider_message_id: string | null;
  delivery_status: DeliveryStatus;
  delivery_error: string | null;
  raw: unknown;
  message_at: Date;
}

/** Message rows only; extraction-only rows (no direction) are not transcript. */
function selectMessages(sql: Queryable) {
  return sql`
    select id, conversation_id, wa_id, profile_name, direction, author,
           message_kind, message_text, media, location, provider_message_id,
           delivery_status, delivery_error, raw, message_at
    from public.complaints
  `;
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    direction: row.direction,
    author: row.author,
    kind: row.message_kind,
    providerMessageId: row.provider_message_id ?? undefined,
    text: row.message_text ?? undefined,
    media: row.media ?? undefined,
    location: row.location ?? undefined,
    status: row.delivery_status,
    createdAt: row.message_at.toISOString(),
    error: row.delivery_error ?? undefined,
    raw: row.raw ?? undefined,
  };
}

/** Builds conversations from rows sorted by conversation, then time. */
function toConversations(rows: readonly MessageRow[]): Conversation[] {
  const byId = new Map<string, Conversation>();
  for (const row of rows) {
    const message = toMessage(row);
    let conversation = byId.get(row.conversation_id);
    if (!conversation) {
      conversation = {
        id: row.conversation_id,
        waId: row.wa_id,
        messages: [],
        createdAt: message.createdAt,
        lastMessageAt: message.createdAt,
      };
      byId.set(row.conversation_id, conversation);
    }
    conversation.messages.push(message);
    conversation.lastMessageAt = message.createdAt;
    if (row.profile_name) conversation.profileName = row.profile_name;
    if (row.direction === "inbound") conversation.lastInboundAt = message.createdAt;
  }
  return [...byId.values()];
}

async function loadConversation(sql: Queryable, id: string) {
  const rows = await sql<MessageRow[]>`
    ${selectMessages(sql)}
    where conversation_id = ${id} and direction is not null
    order by message_at, created_at
  `;
  return toConversations(rows)[0];
}

/**
 * The tenant's conversation id, or a fresh one on first contact.
 *
 * Runs inside the insert's transaction, after an advisory lock on the wa_id:
 * two messages from a new tenant arriving at once would otherwise each see no
 * conversation and start two.
 */
async function conversationIdFor(tx: postgres.TransactionSql, waId: string): Promise<string> {
  await tx`select pg_advisory_xact_lock(hashtextextended(${waId}, 0))`;
  const [latest] = await tx<Array<{ conversation_id: string }>>`
    select conversation_id from public.complaints
    where wa_id = ${waId} and direction is not null
    order by message_at desc, created_at desc
    limit 1
  `;
  return latest?.conversation_id ?? randomUUID();
}

function json(sql: Queryable, value: unknown) {
  return value === undefined || value === null ? null : sql.json(value as postgres.JSONValue);
}

export const postgresStore: ConversationStore = {
  kind: "postgres",

  async listConversations() {
    const sql = db();
    const rows = await sql<MessageRow[]>`
      ${selectMessages(sql)}
      where direction is not null
      order by conversation_id, message_at, created_at
    `;
    return toConversations(rows).sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
  },

  async getConversation(id) {
    return loadConversation(db(), id);
  },

  async getConversationByWaId(waId) {
    const sql = db();
    const [latest] = await sql<Array<{ conversation_id: string }>>`
      select conversation_id from public.complaints
      where wa_id = ${waId} and direction is not null
      order by message_at desc, created_at desc
      limit 1
    `;
    return latest ? loadConversation(sql, latest.conversation_id) : undefined;
  },

  async recordInbound(input: InboundInput): Promise<InboundResult> {
    return db().begin(async (tx) => {
      const conversationId = await conversationIdFor(tx, input.waId);

      // The unique provider id makes a webhook Meta retries a no-op.
      const inserted = await tx<Array<{ id: string }>>`
        insert into public.complaints (
          conversation_id, wa_id, profile_name, direction, author, message_kind,
          message_text, media, location, provider_message_id, delivery_status,
          raw, message_at
        ) values (
          ${conversationId}, ${input.waId}, ${input.profileName ?? null}, 'inbound', 'tenant',
          ${input.kind}, ${input.text ?? null}, ${json(tx, input.media)},
          ${json(tx, input.location)}, ${input.providerMessageId},
          -- Inbound messages are, by definition, delivered to us.
          'delivered', ${json(tx, input.raw)}, ${new Date(input.createdAt)}
        )
        on conflict (provider_message_id) do nothing
        returning id
      `;

      if (inserted.length === 0) {
        return { status: "duplicate", providerMessageId: input.providerMessageId } as const;
      }

      const conversation = await loadConversation(tx, conversationId);
      const message = conversation.messages.find((m) => m.id === inserted[0].id)!;
      return { status: "recorded", message, conversation } as const;
    });
  },

  async recordOutbound(input: OutboundInput): Promise<Message> {
    return db().begin(async (tx) => {
      const conversationId = await conversationIdFor(tx, input.waId);
      const [row] = await tx<MessageRow[]>`
        insert into public.complaints (
          conversation_id, wa_id, direction, author, message_kind, message_text,
          delivery_status, message_at
        ) values (
          ${conversationId}, ${input.waId}, 'outbound', ${input.author}, 'text',
          ${input.text}, 'pending', now()
        )
        returning id, conversation_id, wa_id, profile_name, direction, author,
                  message_kind, message_text, media, location, provider_message_id,
                  delivery_status, delivery_error, raw, message_at
      `;
      return toMessage(row);
    });
  },

  async markSent(messageId, providerMessageId) {
    await db()`
      update public.complaints
      set provider_message_id = ${providerMessageId},
          delivery_status = case when delivery_status = 'pending' then 'sent' else delivery_status end
      where id = ${messageId}
    `;
  },

  async markFailed(messageId, error) {
    await db()`
      update public.complaints
      set delivery_status = 'failed', delivery_error = ${error}
      where id = ${messageId}
    `;
  },

  /**
   * Meta sends sent, delivered and read, possibly out of order, so a status
   * only moves forward. `failed` ranks last and so always wins.
   */
  async applyDeliveryStatus(providerMessageId, status, error) {
    await db()`
      update public.complaints
      set delivery_status = ${status},
          delivery_error = coalesce(${error ?? null}, delivery_error)
      where provider_message_id = ${providerMessageId}
        and array_position(array['pending','sent','delivered','read','failed'], delivery_status)
          < array_position(array['pending','sent','delivered','read','failed'], ${status}::text)
    `;
  },

  async setTranscription(messageId, transcription, text) {
    const sql = db();
    await sql`
      update public.complaints
      set media = coalesce(media, '{}'::jsonb) || ${json(sql, { transcription })}::jsonb,
          message_text = coalesce(${text ?? null}, message_text)
      where id = ${messageId}
    `;
  },

  async setStoredFile(messageId, stored) {
    const sql = db();
    await sql`
      update public.complaints
      set media = coalesce(media, '{}'::jsonb) || ${json(sql, { stored })}::jsonb
      where id = ${messageId}
    `;
  },

  async deleteConversation(id) {
    const deleted = await db()<Array<{ id: string }>>`
      delete from public.complaints
      where conversation_id = ${id} and direction is not null
      returning id
    `;
    return deleted.length > 0;
  },

  async reset() {
    if (!isLocalDatabase()) {
      throw new ResetRefusedError(
        "reset only wipes the local Supabase stack; DATABASE_URL points at a shared database",
      );
    }
    await db()`delete from public.complaints where direction is not null`;
  },
};
