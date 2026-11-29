import { cn } from "cn";

import { Skeleton } from "@/components/ui/skeleton";

/**
 * The dashboard's shape, drawn on the server before there is anything to put
 * in it.
 *
 * The transcript comes from a client poll, so the first paint has no
 * conversations to show. Prerendering the three panes means an operator opens
 * the dashboard onto the dashboard — settling into place — rather than onto a
 * blank page that abruptly becomes an application. It also keeps the layout
 * still: these blocks stand where the real ones will.
 *
 * No interactive parts and no "use client", so this renders on the server and
 * ships as markup rather than as another component in the browser bundle. It
 * is thrown away the moment the first response lands, which is why it does
 * not pay for the resizable panels and their listeners to draw a placeholder.
 * The cost of that is the geometry below repeating `Workspace`'s rather than
 * sharing it — the two have to move together.
 */

/** The side panes' `defaultSize` in `Workspace`. */
const NAV_WIDTH = "19%";
const CONTEXT_WIDTH = "24%";

/**
 * Two buckets of uneven rows. A placeholder list of identical bars reads as a
 * loading bar; uneven ones read as conversations that have not arrived yet.
 */
const NAV_SECTIONS = [["72%", "54%"], ["61%", "83%", "45%"]];

/** Alternating sides, so the shape says "a conversation" before it has words. */
const THREAD = [
  { end: false, width: "46%", height: "h-9" },
  { end: true, width: "72%", height: "h-16" },
  { end: false, width: "34%", height: "h-9" },
  { end: true, width: "58%", height: "h-14" },
];

/** Property, guest, stay — the three rows the context panel always shows. */
const DETAIL_ROWS = ["68%", "52%", "60%"];

function Pane({
  width,
  className,
  children,
}: {
  width: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("shrink-0", className)} style={{ width }}>
      {children}
    </div>
  );
}

export function WorkspaceSkeleton() {
  return (
    // aria-hidden with a live-region label on the wrapper: a screen reader
    // should hear "loading", not forty nested placeholder boxes.
    <div
      className="flex h-full bg-background"
      role="status"
      aria-label="Loading conversations"
    >
      <Pane width={NAV_WIDTH}>
        <div
          aria-hidden
          className="flex flex-col gap-6 pt-[39px] pr-3 pb-5 pl-[21px]"
        >
          {NAV_SECTIONS.map((rows, section) => (
            <div key={section}>
              {/* h-6: the heading's leading-6 line box, so the rows below
                  start where the real ones do. */}
              <div className="flex h-6 items-center gap-1.5 px-2">
                <Skeleton className="size-3.5 shrink-0 rounded-full" />
                <Skeleton className="h-4 w-20" />
              </div>
              <ul className="mt-[11px] flex flex-col">
                {rows.map((width, row) => (
                  <li key={row} className="flex h-[41px] items-center px-2">
                    <Skeleton className="h-4" style={{ width }} />
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Pane>

      <div className="min-w-0 flex-1 py-5">
        <div
          aria-hidden
          className="flex h-full min-h-0 flex-col rounded-md border border-border bg-card"
        >
          {/* The header bar: pane toggle, conversation title, pane toggle. */}
          <header className="flex items-center gap-2 px-6 pt-4 pb-2">
            <Skeleton className="size-7 shrink-0 rounded-md" />
            <Skeleton className="h-4 w-40" />
            <Skeleton className="ml-auto size-7 shrink-0 rounded-md" />
          </header>

          <div className="min-h-0 flex-1 px-6 pt-6">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
              {THREAD.map(({ end, width, height }, i) => (
                <div key={i} className={cn("flex", end && "justify-end")}>
                  <Skeleton
                    className={cn("rounded-xl", height)}
                    style={{ width }}
                  />
                </div>
              ))}
            </div>
          </div>

          {/* The composer, which sits pinned at the foot of the card. */}
          <div className="px-6 pb-5">
            <div className="mx-auto w-full max-w-3xl">
              <Skeleton className="h-[102px] w-full rounded-lg" />
            </div>
          </div>
        </div>
      </div>

      <Pane width={CONTEXT_WIDTH}>
        <div aria-hidden className="flex flex-col gap-4 py-5 pr-6 pl-3">
          {/* Card titles sit in a 24px line box and rows in 20px ones, as in
              ContextPanel, so both cards come out the height they will be. */}
          <div className="flex flex-col gap-3 rounded-md border border-border bg-card p-4.5">
            <div className="flex h-6 items-center">
              <Skeleton className="h-4 w-16" />
            </div>
            {DETAIL_ROWS.map((width, i) => (
              <div key={i} className="flex h-5 items-center gap-2">
                <Skeleton className="size-3.5 shrink-0 rounded" />
                <Skeleton className="h-4" style={{ width }} />
              </div>
            ))}
          </div>

          <div className="flex flex-col gap-3 rounded-md border border-border bg-card p-4.5">
            <div className="flex h-6 items-center">
              <Skeleton className="h-4 w-20" />
            </div>
            <div className="flex h-5 items-center">
              <Skeleton className="h-4 w-[72%]" />
            </div>
          </div>
        </div>
      </Pane>
    </div>
  );
}
