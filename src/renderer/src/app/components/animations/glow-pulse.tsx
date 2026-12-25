"use client";

import type { CSSProperties } from "react";


import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export type GlowPulseTone = "primary" | "success" | "warning" | "destructive";

export interface GlowPulseProps {
  tone?: GlowPulseTone;
  /** Dot diameter in px (default 8). */
  size?: number;
  /** Micro caption rendered beside the dot. */
  label?: string;
  className?: string;
}

const TONES: Record<GlowPulseTone, { dot: string; glow: string }> = {
  primary: { dot: "bg-primary", glow: "var(--accent-glow)" },
  success: { dot: "bg-success", glow: "color-mix(in oklch, var(--success) 16%, transparent)" },
  warning: { dot: "bg-warning", glow: "color-mix(in oklch, var(--warning) 16%, transparent)" },
  destructive: { dot: "bg-destructive", glow: "color-mix(in oklch, var(--destructive) 16%, transparent)" },
};

/**
 * THE status primitive — a breathing glow dot riding the global
 * `glow-breathe` box-shadow keyframes. The glow color tracks the tone via a
 * locally overridden `--accent-glow` custom property.
 */
export function GlowPulse({ tone = "primary", size = 8, label, className }: GlowPulseProps) {
  const reduced = useAppReducedMotion();
  const { dot, glow } = TONES[tone];

  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <span
        aria-hidden
        className={cn("relative rounded-full", dot, !reduced && "animate-glow-breathe")}
        style={
          {
            width: size,
            height: size,
            "--accent-glow": glow,
            ...(reduced ? { boxShadow: `0 0 0 2px ${glow}, 0 0 14px 1px ${glow}` } : null),
          } as CSSProperties
        }
      />
      {label && <span className="text-micro text-muted-foreground">{label}</span>}
    </span>
  );
}
