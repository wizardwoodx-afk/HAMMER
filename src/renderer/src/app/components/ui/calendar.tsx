"use client"

import * as React from "react"
import { DayPicker, getDefaultClassNames, type DayPickerProps } from "react-day-picker"

import { cn } from "@/lib/utils"

/* react-day-picker v10 dressed in the house token language: every slot maps
   to the same borders, radii and focus rings as the rest of the system. */

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  captionLayout = "label",
  formatters,
  components,
  ...props
}: DayPickerProps & {
}) {
  const defaults = getDefaultClassNames()
  return (
    <DayPicker
      showOutsideDays={showOutsideDays}
      captionLayout={captionLayout}
      formatters={{
        formatMonthDropdown: (date) => date.toLocaleString("default", { month: "short" }),
        ...formatters,
      }}
      className={cn("group/calendar bg-background p-3 [--cell-size:2rem]", className)}
      classNames={{
        root: cn("w-fit", defaults.root),
        months: cn("flex gap-4 flex-col md:flex-row relative", defaults.months),
        month: cn("flex flex-col w-full gap-4", defaults.month),
        nav: cn("flex items-center gap-1 w-full absolute top-0 inset-x-0 justify-between", defaults.nav),
        button_previous: cn(
          defaults.button_previous,
          "size-7! bg-transparent! p-0! text-muted-foreground hover:text-foreground absolute left-0 top-0"
        ),
        button_next: cn(
          defaults.button_next,
          "size-7! bg-transparent! p-0! text-muted-foreground hover:text-foreground absolute right-0 top-0"
        ),
        month_caption: cn("flex items-center justify-center h-7 px-7 font-medium text-sm w-full", defaults.month_caption),
        dropdowns: cn("w-full flex items-center justify-center gap-1.5 text-sm font-medium", defaults.dropdowns),
        dropdown_root: cn("relative rounded-[var(--shape-control)] border border-input bg-secondary/40 shadow-xs has-focus:border-ring has-focus:ring-ring/50 has-focus:ring-[3px]", defaults.dropdown_root),
        dropdown: cn("absolute inset-0 opacity-0", defaults.dropdown),
        caption_label: cn("text-sm font-medium select-none", defaults.caption_label),
        month_grid: cn("w-full border-collapse space-x-1", defaults.month_grid),
        weekdays: cn("flex", defaults.weekdays),
        weekday: cn("text-muted-foreground flex-1 rounded-[var(--shape-control)] text-[0.8rem] font-normal select-none", defaults.weekday),
        week: cn("flex w-full mt-2", defaults.week),
        day: cn("group/day relative aspect-square h-full w-full p-0 text-center select-none first:[&:has(>[data-selected])]:rounded-l-[var(--shape-control)] last:[&:has(>[data-selected])]:rounded-r-[var(--shape-control)]", defaults.day),
        day_button: cn(
          "data-[selected-single=true]:bg-primary data-[selected-single=true]:text-primary-foreground data-[range-middle=true]:bg-accent data-[range-middle=true]:text-accent-foreground data-[range-start=true]:bg-primary data-[range-start=true]:text-primary-foreground data-[range-end=true]:bg-primary data-[range-end=true]:text-primary-foreground group-data-[focused=true]/day:relative group-data-[focused=true]/day:z-10 group-data-[focused=true]/day:border-ring group-data-[focused=true]/day:ring-ring/50 group-data-[focused=true]/day:ring-[3px] inline-flex size-[var(--cell-size)] items-center justify-center whitespace-nowrap rounded-[var(--shape-control)] border border-transparent text-sm font-normal transition-all disabled:pointer-events-none disabled:opacity-50 [&>span]:text-xs [&>span]:opacity-70 hover:bg-accent",
          defaults.day_button
        ),
        range_start: cn("rounded-l-[var(--shape-control)] bg-accent", defaults.range_start),
        range_middle: cn("rounded-none", defaults.range_middle),
        range_end: cn("rounded-r-[var(--shape-control)] bg-accent", defaults.range_end),
        today: cn("bg-accent text-accent-foreground rounded-[var(--shape-control)]", defaults.today),
        outside: cn("text-muted-foreground opacity-50 aria-selected:bg-accent/50 aria-selected:text-muted-foreground aria-selected:opacity-30", defaults.outside),
        disabled: cn("text-muted-foreground opacity-50", defaults.disabled),
        hidden: cn("invisible", defaults.hidden),
        ...classNames,
      }}
      components={{
        Chevron: ({ className, orientation, ...props }) => {
          if (orientation === "left") {
            return (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={cn("size-4", className)} {...props}><path d="m15 18-6-6 6-6" /></svg>
            )
          }
          return (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={cn("size-4", className)} {...props}><path d="m9 18 6-6-6-6" /></svg>
          )
        },
        ...components,
      }}
      {...props}
    />
  )
}

export { Calendar }
