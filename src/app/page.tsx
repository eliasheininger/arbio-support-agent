import { Workspace } from "@/components/dashboard/workspace";
import {
  CONVERSATIONS,
  DEFAULT_CONVERSATION_ID,
} from "@/lib/mock/conversations";

export default function DashboardPage() {
  return (
    <main className="h-full">
      <Workspace
        conversations={CONVERSATIONS}
        defaultConversationId={DEFAULT_CONVERSATION_ID}
      />
    </main>
  );
}
