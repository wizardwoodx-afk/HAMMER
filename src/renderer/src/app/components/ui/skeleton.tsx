import { cn } from "@/lib/utils"

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      aria-hidden
      className={cn("bg-accent animate-pulse rounded-[var(--shape-control)]", className)}
      {...props}
    />
  )
}

export { Skeleton }
