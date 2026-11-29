import { Mic } from "lucide-react";
import { cn } from "cn";

import { Photo } from "@/components/photo";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import { BubbleLoader } from "@/components/ui/bubble-loader";
import {
  Message as MessageRow,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
} from "@/components/ui/message";
import type { Message, MessageAuthor } from "@/lib/domain/types";
import { timeOf } from "@/lib/time";

/**
 * Who said it, in colour.
 *
 * The guest is neutral, the agent is blue and a colleague who typed it
 * themselves is orange — the same orange that marks their tasks everywhere
 * else, so a thread can be scanned for "where did a person step in?" without
 * reading a word of it. See the token block in globals.css.
 */
const BUBBLE: Record<MessageAuthor, "muted" | "agent" | "operator"> = {
  tenant: "muted",
  agent: "agent",
  operator: "operator",
};

export function MessageThread({
  messages,
  agentTyping = false,
}: {
  messages: Message[];
  /**
   * Close the thread with the agent's reply on its way. The caller owns the
   * question of whether one is actually owed — see `usePendingAgentReply`.
   */
  agentTyping?: boolean;
}) {
  return (
    <MessageGroup className="gap-4">
      {/* Always mounted, only its words change: a live region inserted with
          its text is not read out, so one that appears with the dots would
          say nothing. Only the start is announced — "the reply is here" is
          the reply itself. */}
      <span role="status" className="sr-only">
        {agentTyping ? "The agent is writing a reply" : ""}
      </span>
      {messages.map((message) => {
        const align = message.author === "tenant" ? "start" : "end";
        const variant = BUBBLE[message.author];

        return (
          <MessageRow key={message.id} align={align}>
            <MessageContent className="gap-1">
              {message.kind === "text" && message.voice && (
                <MessageHeader className="px-0 text-[10px] text-timestamp">
                  Voice message · automatic transcription
                </MessageHeader>
              )}
              {message.kind === "text" ? (
                <Bubble align={align} variant={variant}>
                  <BubbleContent className="rounded-md px-3 py-2.5">
                    {/* No visible label: the orange says a person wrote it.
                        Screen readers still need it in words. */}
                    {message.author === "operator" && (
                      <span className="sr-only">You said: </span>
                    )}
                    {message.voice ? (
                      <span className="flex items-start gap-2">
                        <Mic className="mt-0.5 size-4 shrink-0" aria-hidden />
                        <span className="min-w-0 italic">{message.body}</span>
                      </span>
                    ) : (
                      message.body
                    )}
                  </BubbleContent>
                </Bubble>
              ) : (
                <>
                  <Photo
                    src={message.url}
                    alt={message.alt}
                    className={cn(
                      "h-64 w-auto max-w-full rounded-md",
                      align === "end" ? "self-end" : "self-start",
                    )}
                  />
                  {message.caption && (
                    <Bubble align={align} variant={variant}>
                      <BubbleContent className="rounded-md px-3 py-2.5">
                        {message.caption}
                      </BubbleContent>
                    </Bubble>
                  )}
                </>
              )}
              <MessageFooter className="px-0 text-[10px] font-normal text-timestamp">
                {message.status === "failed" ? (
                  <span className="text-destructive">
                    Not delivered · {timeOf(message.sentAt)}
                  </span>
                ) : (
                  timeOf(message.sentAt)
                )}
              </MessageFooter>
            </MessageContent>
          </MessageRow>
        );
      })}

      {/* Where the reply will land, on the agent's side, so the dots are
          replaced by the message rather than followed by it. Bare, with no
          bubble around them: a bubble already reads as a message, and this
          is only a hint that one is coming. No footer either — a message that
          does not exist yet has no time to show. */}
      {agentTyping && (
        <MessageRow align="end">
          <MessageContent>
            <BubbleLoader className="self-end px-3 text-muted-foreground" />
          </MessageContent>
        </MessageRow>
      )}
    </MessageGroup>
  );
}
