"use client"

import * as React from "react"

import { cn } from "@/lib/utils"

/* One-time code entry: one hidden input owns the value (IME, paste and
   autofill all land there), rendered as a row of character boxes. Partial
   filling, backspace-to-previous and auto-advance come free with the DOM. */

interface InputOtpProps {
  value: string
  onChange: (value: string) => void
  length?: number
  disabled?: boolean
  autoFocus?: boolean
  inputMode?: "numeric" | "text"
  pattern?: RegExp
  className?: string
  id?: string
  "aria-label"?: string
  onComplete?: (value: string) => void
}

function InputOTP({
  value,
  onChange,
  length = 6,
  disabled,
  autoFocus,
  inputMode = "numeric",
  pattern,
  className,
  id,
  onComplete,
  ...props
}: InputOtpProps) {
  const ref = React.useRef<HTMLInputElement>(null)
  const [focused, setFocused] = React.useState(false)

  const apply = (raw: string) => {
    let next = raw.slice(0, length)
    if (pattern) next = next.replace(new RegExp(`[^${pattern.source}]`, "g"), "")
    if (inputMode === "numeric") next = next.replace(/\D/g, "")
    onChange(next)
    if (next.length === length) onComplete?.(next)
  }

  const activeIndex = Math.min(value.length, length - 1)

  return (
    <div
      data-slot="input-otp"
      className={cn("flex items-center gap-2", className)}
      onClick={() => ref.current?.focus()}
    >
      <div className="relative">
        <input
          ref={ref}
          id={id}
          aria-label={props["aria-label"] ?? "One-time code"}
          value={value}
          disabled={disabled}
          autoFocus={autoFocus}
          inputMode={inputMode}
          autoComplete="one-time-code"
          autoCapitalize="off"
          spellCheck={false}
          onChange={(e) => apply(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPaste={(e) => {
            e.preventDefault()
            apply(e.clipboardData.getData("text"))
          }}
          className="absolute inset-0 h-full w-full opacity-0"
        />
        <div className="flex items-center" aria-hidden>
          {Array.from({ length }, (_, i) => (
            <span
              key={i}
              data-slot="input-otp-slot"
              data-active={focused && i === activeIndex ? "" : undefined}
              className={cn(
                "border-input bg-secondary/40 flex size-9 items-center justify-center border-y border-l text-sm transition-[border-color,box-shadow] first:rounded-l-[var(--shape-control)] first:border-l last:rounded-r-[var(--shape-control)] last:border-r",
                focused && i === activeIndex && "border-ring ring-ring/50 ring-[3px] z-10",
                value[i] && "border-foreground/20"
              )}
            >
              {value[i] ?? (focused && i === activeIndex ? "|" : "")}
            </span>
          ))}
        </div>
      </div>
    </div>
  )
}

function InputOTPSeparator() {
  return (
    <div data-slot="input-otp-separator" role="separator" aria-hidden className="text-muted-foreground">
      -
    </div>
  )
}

export { InputOTP, InputOTPSeparator }
