import { Mic } from "lucide-react";
import { cn } from "cn";

import { Photo } from "@/components/photo";
import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  Message as MessageRow,
  MessageContent,
  MessageFooter,
  MessageGroup,
  MessageHeader,
} from "@/components/ui/message";
import type { Message } from "@/lib/domain/types";
import { timeOf } from "@/lib/time";

export function MessageThread({ messages }: { messages: Message[] }) {
  return (
    <MessageGroup className="gap-4">
      {messages.map((message) => {
        const align = message.author === "tenant" ? "start" : "end";

        return (
          <MessageRow key={message.id} align={align}>
            <MessageContent className="gap-1">
              {message.author === "operator" && (
                <MessageHeader className="px-0 text-[10px] text-timestamp">
                  You
                </MessageHeader>
              )}
              {message.kind === "text" && message.voice && (
                <MessageHeader className="px-0 text-[10px] text-timestamp">
                  Voice message · automatic transcription
                </MessageHeader>
              )}
              {message.kind === "text" ? (
                <Bubble
                  align={align}
                  variant={message.author === "tenant" ? "muted" : "agent"}
                >
                  <BubbleContent className="rounded-md px-3 py-2.5">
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
                    <Bubble
                      align={align}
                      variant={message.author === "tenant" ? "muted" : "agent"}
                    >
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
    </MessageGroup>
  );
}
