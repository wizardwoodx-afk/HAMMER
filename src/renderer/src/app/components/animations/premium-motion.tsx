"use client";

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

/* ============================================================================
   PREMIUM MOTION — the 2026 wave
   ----------------------------------------------------------------------------
   A second generation of micro-interactions, tuned for the Apple-grade
   register: ripples that follow the press, headlines that sweep with light,
   equalizers that prove liveness, and words that arrive one character at a
   time. Every piece is pointer-aware, reduced-motion aware, and cheap.
   ========================================================================= */

/* ——— reduced motion: the whole wave stands down.
      One source of truth: the app's motion mode wins over the OS setting
      (lib/use-app-reduced-motion). The old local matchMedia hook is kept as
      an alias so existing imports keep their name. ——— */

export function usePrefersReducedMotion(): boolean {
  return useAppReducedMotion();
}

/* ============================================================================
   Ripple — the touch inheritance. One expanding ring per press, born where
   the pointer landed, gone before it can overstay. Apple's oldest trick,
   done with tokens.
   ============================================================================ */

export interface RippleProps {
  /** the color of the ring; defaults to currentColor at low alpha */
  color?: string;
  className?: string;
  children?: ReactNode;
  /** where the ripple is allowed to live (border radius follows) */
  radiusClass?: string;
}

interface RippleDrop {
  id: number;
  x: number;
  y: number;
  size: number;
}

export function Ripple({
  color,
  className,
  children,
  radiusClass = "rounded-[inherit]",
}: RippleProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [drops, setDrops] = useState<RippleDrop[]>([]);
  const nextId = useRef(0);
  const reduced = usePrefersReducedMotion();

  const spawn = useCallback(
    (e: React.PointerEvent<HTMLSpanElement>) => {
      if (reduced) return;
      const host = ref.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 2.1;
      const drop: RippleDrop = {
        id: nextId.current++,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        size,
      };
      setDrops((d) => [...d.slice(-3), drop]);
    },
    [reduced],
  );

  return (
    <span
      ref={ref}
      onPointerDown={spawn}
      className={cn("relative block", className)}
    >
      {children}
      {drops.map((d) => (
        <AnimatePresence key={d.id}>
          <motion.span
            aria-hidden
            initial={{ opacity: 0.45, scale: 0.35 }}
            animate={{ opacity: 0, scale: 1 }}
            transition={{ duration: 0.7, ease: [0.32, 0.72, 0, 1] }}
            onAnimationComplete={() =>
              setDrops((list) => list.filter((x) => x.id !== d.id))
            }
            className={cn("pointer-events-none absolute", radiusClass)}
            style={{
              left: d.x - d.size / 2,
              top: d.y - d.size / 2,
              width: d.size,
              height: d.size,
              borderRadius: "9999px",
              background:
                color ??
                "radial-gradient(circle, color-mix(in oklch, var(--primary) 32%, transparent) 0%, transparent 65%)",
            }}
          />
        </AnimatePresence>
      ))}
    </span>
  );
}

/* ============================================================================
   ShineHeadline — a light band that periodically sweeps a headline, as if
   the surface caught a glint. Gradient-clip text; inherits size and weight.
   ============================================================================ */

export interface ShineHeadlineProps {
  children: string;
  className?: string;
  /** sweep period in seconds — default 5.2 */
  period?: number;
  as?: "span" | "h1" | "h2" | "h3" | "p";
}

export function ShineHeadline({
  children,
  className,
  period = 5.2,
  as = "span",
}: ShineHeadlineProps) {
  const reduced = usePrefersReducedMotion();
  const Tag = as;
  return (
    <Tag
      className={cn(
        "relative inline-block bg-clip-text text-transparent",
        className,
      )}
      style={{
        backgroundImage: reduced
          ? undefined
          : "linear-gradient(110deg, var(--foreground) 38%, color-mix(in oklch, var(--ring) 85%, white) 50%, var(--foreground) 62%)",
        backgroundSize: "220% 100%",
        backgroundPosition: reduced ? "0% 0" : undefined,
        color: reduced ? "var(--foreground)" : undefined,
        animation: reduced
          ? undefined
          : `text-shine ${period}s var(--ease-smooth) infinite`,
      }}
    >
      {children}
    </Tag>
  );
}

/* ============================================================================
   Equalizer — four bars breathing at slightly different clocks; the
   universal glyph for "alive and working". For dots that would otherwise
   merely pulse.
   ============================================================================ */

export interface EqualizerProps {
  className?: string;
  /** bar color — defaults to currentColor */
  color?: string;
  /** overall height in px — default 12 */
  height?: number;
  /** true pauses the bars (a stopped stream) */
  paused?: boolean;
  label?: string;
}

const EQ_DELAYS = ["0ms", "180ms", "90ms", "260ms"];

export function Equalizer({
  className,
  color,
  height = 12,
  paused = false,
  label = "active",
}: EqualizerProps) {
  const reduced = usePrefersReducedMotion();
  return (
    <span
      role="img"
      aria-label={label}
      className={cn("inline-flex items-end gap-[2px]", className)}
      style={{ height }}
    >
      {EQ_DELAYS.map((delay, i) => (
        <span
          key={i}
          className="w-[2.5px] rounded-full"
          style={{
            height: "100%",
            background: color ?? "currentColor",
            transformOrigin: "bottom",
            animation: reduced
              ? undefined
              : paused
                ? "none"
                : `equalize ${1.05 + i * 0.13}s ease-in-out ${delay} infinite`,
            transform: paused ? "scaleY(0.3)" : undefined,
            opacity: paused ? 0.4 : 1,
            transition: "opacity 0.3s var(--ease-smooth)",
          }}
        />
      ))}
    </span>
  );
}

/* ============================================================================
   HoverLift — the Apple card physics: a shadow that deepens and a 2px rise
   on hover, a decisive settle on press. Wrap anything that should feel
   physical under the pointer.
   ============================================================================ */

export interface HoverLiftProps {
  children: ReactNode;
  className?: string;
  /** rise distance in px — default 2 */
  lift?: number;
  /** shadow color tint — pass a CSS color; defaults to ring at 20% */
  shadowColor?: string;
  /** disables the lift (lists inside scroll containers, etc.) */
  disabled?: boolean;
  as?: "div" | "li" | "section" | "article";
  style?: CSSProperties;
}

export function HoverLift({
  children,
  className,
  lift = 2,
  shadowColor,
  disabled = false,
  as = "div",
  style,
}: HoverLiftProps) {
  const Tag = as;
  return (
    <Tag
      className={cn(
        "transition-[transform,box-shadow] duration-300 ease-out will-change-transform",
        !disabled &&
          "hover:-translate-y-[var(--lift)] hover:shadow-[var(--lift-shadow)] active:translate-y-0",
        disabled && "hover:transform-none",
        className,
      )}
      style={
        {
          "--lift": `${lift}px`,
          "--lift-shadow": `0 ${lift * 4}px ${lift * 7}px -${lift}px ${
            shadowColor ??
            "color-mix(in oklch, var(--ring) 22%, transparent)"
          }`,
          ...style,
        } as CSSProperties
      }
    >
      {children}
    </Tag>
  );
}

/* ============================================================================
   StaggerWords — a headline whose words rise out of the baseline one after
   another. The arrival is 30ms per word, blur settling to sharp.
   ============================================================================ */

export interface StaggerWordsProps {
  text: string;
  className?: string;
  /** per-word delay in ms — default 32 */
  stepMs?: number;
  /** delay before the first word — default 0 */
  startMs?: number;
  as?: "span" | "h1" | "h2" | "h3" | "p";
}

export function StaggerWords({
  text,
  className,
  stepMs = 32,
  startMs = 0,
  as = "span",
}: StaggerWordsProps) {
  const reduced = usePrefersReducedMotion();
  const words = useMemo(() => text.split(/\s+/), [text]);
  const Tag = as;
  return (
    <Tag className={cn("inline-block", className)}>
      {words.map((w, i) => (
        <span key={`${w}-${i}`} className="inline-block overflow-hidden pb-[0.08em] align-bottom">
          <motion.span
            className="inline-block"
            initial={reduced ? undefined : { y: "108%", opacity: 0 }}
            animate={reduced ? undefined : { y: "0%", opacity: 1 }}
            transition={
              reduced
                ? undefined
                : {
                    duration: 0.62,
                    ease: [0.22, 1, 0.36, 1],
                    delay: (startMs + i * stepMs) / 1000,
                  }
            }
          >
            {w}
            {i < words.length - 1 ? "\u00A0" : ""}
          </motion.span>
        </span>
      ))}
    </Tag>
  );
}

/* ============================================================================
   MagneticGlow — a card that carries a soft radial glow which follows the
   pointer across its surface. For the one element on the page that should
   feel like it's watching the cursor.
   ============================================================================ */

export interface MagneticGlowProps {
  children: ReactNode;
  className?: string;
  /** glow size in px — default 220 */
  glowSize?: number;
  /** glow color — defaults to ring at 16% */
  glowColor?: string;
  style?: CSSProperties;
}

export function MagneticGlow({
  children,
  className,
  glowSize = 220,
  glowColor,
  style,
}: MagneticGlowProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  const reduced = usePrefersReducedMotion();

  const onMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (reduced) return;
      const host = ref.current;
      if (!host) return;
      const rect = host.getBoundingClientRect();
      setPos({ x: e.clientX - rect.left, y: e.clientY - rect.top });
    },
    [reduced],
  );

  return (
    <div
      ref={ref}
      onPointerMove={onMove}
      onPointerLeave={() => setPos(null)}
      className={cn("relative", className)}
      style={style}
    >
      {children}
      {/* the glow — one radial gradient, composited under the content */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-0 rounded-[inherit] transition-opacity duration-500",
          pos ? "opacity-100" : "opacity-0",
        )}
        style={{
          backgroundImage: `radial-gradient(${glowSize}px circle at ${pos?.x ?? 50}% ${pos?.y ?? 50}%, ${
            glowColor ?? "color-mix(in oklch, var(--ring) 16%, transparent)"
          }, transparent 70%)`,
        }}
      />
    </div>
  );
}
