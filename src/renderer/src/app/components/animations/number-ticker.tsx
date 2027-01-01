"use client";

import { useEffect, useState } from "react";
import { useSpring, useTransform } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface NumberTickerProps {
  value: number;
  /** Custom formatter (receives the rounded value). */
  format?: (n: number) => string;
  /** Fixed decimals; omit for integer rounding. */
  decimals?: number;
  /** Spring travel time in seconds (default 0.9). */
  durationSec?: number;
  className?: string;
}

const compactFormatter = new Intl.NumberFormat("en", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function defaultFormat(n: number, decimals?: number): string {
  if (decimals !== undefined) return n.toFixed(decimals);
  if (Math.abs(n) >= 10000) return compactFormatter.format(n);
  return n.toLocaleString("en-US");
}

/**
 * Springy count-up — a duration-based spring feeds a transform that rounds,
 * formats and streams into state. Re-animates in both directions on change.
 */
export function NumberTicker({ value, format, decimals, durationSec = 0.9, className }: NumberTickerProps) {
  const reduced = useAppReducedMotion();
  const spring = useSpring(0, { duration: durationSec, bounce: 0 });

  const round = (n: number) => (decimals !== undefined ? Number(n.toFixed(decimals)) : Math.round(n));
  const fmt = format ?? ((n: number) => defaultFormat(n, decimals));
  const display = useTransform(spring, (v) => fmt(round(v)));

  const [text, setText] = useState(() => fmt(round(value)));

  useEffect(() => display.on("change", (v) => setText(v)), [display]);

  useEffect(() => {
    if (reduced) return;
    spring.set(value);
  }, [spring, value, reduced]);

  return <span className={cn("font-mono tabular-nums", className)}>{reduced ? fmt(round(value)) : text}</span>;
}
