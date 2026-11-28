import Image from "next/image";
import { cn } from "cn";

import { Bubble, BubbleContent } from "@/components/ui/bubble";
import {
  Message as MessageRow,
  MessageContent,
  MessageFooter,
  MessageGroup,
} from "@/components/ui/message";
import type { Message } from "@/lib/domain/types";

/**
 * Read the wall-clock time straight off the ISO string.
 *
 * Deliberately not `toLocaleTimeString`: that resolves against the runtime's
 * timezone, which differs between the server render and the browser and would
 * trip a hydration mismatch.
 */
function timeOf(iso: string) {
  return iso.slice(11, 16);
}

/**
 * The conversation itself.
 *
 * Incoming on the left, outgoing on the right, as in any chat client: the
 * guest in grey on the left, the agent (or an operator who has taken over) in
 * blue on the right. The Figma frame had these the other way round.
 */
export function MessageThread({ messages }: { messages: Message[] }) {
  return (
    <MessageGroup className="gap-4">
      {messages.map((message) => {
        const align = message.author === "tenant" ? "start" : "end";

        return (
          <MessageRow key={message.id} align={align}>
            <MessageContent className="gap-1">
              {message.kind === "text" ? (
                <Bubble
                  align={align}
                  variant={message.author === "tenant" ? "muted" : "agent"}
                >
                  <BubbleContent className="rounded-md px-3 py-2.5">
                    {message.body}
                  </BubbleContent>
                </Bubble>
              ) : (
                <Image
                  src={message.url}
                  alt={message.alt}
                  width={message.width}
                  height={message.height}
                  className={cn(
                    "h-auto w-full max-w-[402px] rounded-md object-cover",
                    align === "end" && "self-end",
                  )}
                />
              )}
              <MessageFooter className="px-0 text-[10px] font-normal text-timestamp">
                {timeOf(message.sentAt)}
              </MessageFooter>
            </MessageContent>
          </MessageRow>
        );
      })}
    </MessageGroup>
  );
}
