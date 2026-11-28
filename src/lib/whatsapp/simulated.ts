/**
 * Tells simulated conversations apart from real ones.
 *
 * The simulator invents tenants, and their numbers may belong to real people.
 * So the simulator can run next to the live number only if a reply to an
 * invented tenant can never reach Meta. `sendText` decides that here, per
 * conversation, from the ids of the messages that arrived.
 *
 * The mark is in the message id: everything the simulator and the mock
 * transport create carries "MOCK". Meta assigns the ids of real messages, so a
 * tenant cannot choose one.
 */

import { randomBytes } from "node:crypto";

import type { Conversation } from "@/lib/conversations/types";

const PREFIX = "wamid.";
const MARK = "MOCK";

/** A message id shaped like Meta's (`wamid.` plus base64), with the mark in it. */
export function simulatedMessageId(): string {
  const payload = Buffer.concat([Buffer.from(MARK), randomBytes(18)]).toString("base64");
  return `${PREFIX}${payload}`;
}

export function isSimulatedMessageId(id: string | undefined): boolean {
  if (!id?.startsWith(PREFIX)) return false;
  const payload = Buffer.from(id.slice(PREFIX.length), "base64");
  return payload.subarray(0, MARK.length).toString("latin1") === MARK;
}

/**
 * Whether everything the tenant wrote came from the simulator.
 *
 * One real message makes the conversation real for good, so a real tenant's
 * reply is never swallowed by the mock transport. A conversation in which the
 * tenant never wrote is not simulated either.
 */
export function isSimulatedConversation(conversation: Pick<Conversation, "messages">): boolean {
  const inbound = conversation.messages.filter((message) => message.direction === "inbound");
  return (
    inbound.length > 0 &&
    inbound.every((message) => isSimulatedMessageId(message.providerMessageId))
  );
}
