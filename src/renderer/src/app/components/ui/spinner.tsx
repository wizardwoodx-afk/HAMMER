import { Loader2 as LoaderCircle } from "@/components/ui/icons"
import type { IconProps } from "@/components/ui/icons"

import { cn } from "@/lib/utils"

function Spinner({ className, ...props }: IconProps) {
  return (
    <LoaderCircle
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn("size-4 animate-spin", className)}
      {...props}
    />
  )
}

export { Spinner }
