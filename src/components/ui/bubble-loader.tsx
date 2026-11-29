import { cn } from "cn"

/**
 * Three dots that say a reply is on its way, for the inside of a Bubble.
 *
 * ReUI's animated loading dots (`@reui/c-spinner-10`) made into a component:
 * the registry ships them as a pattern to copy, not as something to import.
 * Same bounce and stagger, but smaller and fainter than the registry's
 * (`size-1.5` at half opacity rather than `size-2` in `bg-primary`): it is a
 * hint that something is coming, not a control asking to be looked at. The
 * colour is `bg-current`, so the dots take the text colour around them.
 *
 * One line tall (`1lh`), so the space it holds is roughly the space a
 * one-line reply will take.
 *
 * Decorative on purpose: no live region here. A region inserted together
 * with its text is not announced, so whoever shows the loader keeps a
 * permanent `role="status"` and changes its words — `label` is only the
 * fallback for anyone reading the markup directly.
 *
 * Under reduced motion the dots pulse instead of bouncing: the rhythm still
 * says something is happening, without the movement.
 */
const DELAYS = ["[animation-delay:-0.3s]", "[animation-delay:-0.15s]", ""]

function BubbleLoader({
  label,
  className,
  ...props
}: React.ComponentProps<"span"> & { label?: string }) {
  return (
    <span
      data-slot="bubble-loader"
      className={cn("flex h-[1lh] items-center gap-1", className)}
      {...props}
    >
      {label && <span className="sr-only">{label}</span>}
      {DELAYS.map((delay) => (
        <span
          key={delay || "last"}
          aria-hidden
          className={cn(
            "size-1.5 animate-bounce rounded-full bg-current opacity-50 motion-reduce:animate-pulse",
            delay
          )}
        />
      ))}
    </span>
  )
}

export { BubbleLoader }
