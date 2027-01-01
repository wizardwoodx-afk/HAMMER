import * as React from "react"
import {ChevronDownIcon} from "@/components/ui/icons"

import { cn } from "@/lib/utils"

/* The platform <select>, dressed to match the Radix one: used where the
   native menu (and its mobile behaviour) beats eight popover parts. */

function NativeSelect({
  className,
  options,
  size = "default",
  ...props
}: Omit<React.ComponentProps<"select">, "size"> & {
  options?: Array<{ value: string; label: string; disabled?: boolean }>
  size?: "sm" | "default"
}) {
  return (
    <div className={cn("group/native-select relative w-fit", className)}>
      <select
        data-slot="native-select"
        className={cn(
          "border-input selection:bg-primary selection:text-primary-foreground placeholder:text-muted-foreground w-full min-w-0 appearance-none rounded-[var(--shape-control)] border bg-secondary/40 px-3 py-1 pr-9 text-sm transition-[color,box-shadow,border-color,background-color] outline-none disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 hover:border-foreground/20 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20",
          size === "sm" ? "h-8" : "h-9",
        )}
        {...props}
      >
        {options
          ? options.map((option) => (
              <option key={option.value} value={option.value} disabled={option.disabled}>
                {option.label}
              </option>
            ))
          : props.children}
      </select>
      <ChevronDownIcon className="text-muted-foreground pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 select-none" aria-hidden />
    </div>
  )
}

export { NativeSelect }
