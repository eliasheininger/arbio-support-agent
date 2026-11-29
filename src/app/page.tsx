import { Workspace } from "@/components/dashboard/workspace";
import { WorkspaceSkeleton } from "@/components/dashboard/workspace-skeleton";

export default function DashboardPage() {
  return (
    <main className="h-full">
      {/* Rendered here rather than inside `Workspace` so the placeholder is a
          server component: it reaches the browser as markup in the prerendered
          page, not as another component the client bundle has to carry. */}
      <Workspace skeleton={<WorkspaceSkeleton />} />
    </main>
  );
}
