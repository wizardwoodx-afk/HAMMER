"use client";

/* ============================================================================
   ATELIER · MOTION COMPONENTS (round seventeen)
   ----------------------------------------------------------------------------
   Three small, honest machines:

     AtelierReveal — content rises into focus once, on a delay the parent
       controls. The animation lives in motion.css (.atelier-reveal).
     TiltSurface — a slab that turns a few degrees toward the pointer and
       springs home on leave (the CSS transition's overshoot curve is the
       spring). Pointer light is written as custom properties; reduced
       motion turns the whole machine off.
     Magnetic — content leans toward the pointer by a few pixels and
       settles back. For dock buttons and key actions, never for text.

   All three respect the app's motion setting through motionIsReduced()
   and the CSS reduced-motion law in motion.css / components.css.
   ========================================================================= */

import { useRef, type CSSProperties, type ReactNode } from "react";
import { motionIsReduced } from "@/lib/motion/reduced";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————————————————————
   AtelierReveal — the one-shot entrance
   ———————————————————————————————————————————————————————————————————————— */

export function AtelierReveal({
  children,
  delay = 0,
  className,
  style,
}: {
  children: ReactNode;
  /** milliseconds behind the parent's beat */
  delay?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <div
      className={cn("atelier-reveal", className)}
      style={{ "--atelier-delay": `${delay}ms`, ...style } as CSSProperties}
    >
      {children}
    </div>
  );
}

/* ————————————————————————————————————————————————————————————————————————
   TiltSurface — a slab with a front face, lit by the pointer
   ———————————————————————————————————————————————————————————————————————— */

export function TiltSurface({
  children,
  className,
  maxDeg = 6,
  glare = true,
  style,
}: {
  children: ReactNode;
  className?: string;
  /** most degrees of lean on either axis */
  maxDeg?: number;
  /** render the pointer-tracked light pool */
  glare?: boolean;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLDivElement>(null);

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== "mouse" || motionIsReduced()) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    el.style.setProperty("--tilt-x", `${((0.5 - py) * 2 * maxDeg).toFixed(2)}deg`);
    el.style.setProperty("--tilt-y", `${((px - 0.5) * 2 * maxDeg).toFixed(2)}deg`);
    if (glare) {
      el.style.setProperty("--glare-x", `${(px * 100).toFixed(1)}%`);
      el.style.setProperty("--glare-y", `${(py * 100).toFixed(1)}%`);
      el.style.setProperty("--glare-opacity", "1");
    }
  };

  const onLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty("--tilt-x", "0deg");
    el.style.setProperty("--tilt-y", "0deg");
    el.style.setProperty("--glare-opacity", "0");
  };

  return (
    <div className="atelier-tilt-wrap">
      <div
        ref={ref}
        className={cn("atelier-tilt", className)}
        style={style}
        onPointerMove={onMove}
        onPointerLeave={onLeave}
      >
        {children}
      </div>
    </div>
  );
}

/* ————————————————————————————————————————————————————————————————————————
   Magnetic — a gentle pull toward the pointer, sprung back on leave
   ———————————————————————————————————————————————————————————————————————— */

export function Magnetic({
  children,
  className,
  strength = 6,
}: {
  children: ReactNode;
  className?: string;
  /** maximum pull in pixels */
  strength?: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  const onMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    if (e.pointerType !== "mouse" || motionIsReduced()) return;
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const dx = (e.clientX - (rect.left + rect.width / 2)) / rect.width;
    const dy = (e.clientY - (rect.top + rect.height / 2)) / rect.height;
    el.style.transform = `translate(${(dx * strength).toFixed(1)}px, ${(dy * strength).toFixed(1)}px)`;
  };

  const onLeave = () => {
    const el = ref.current;
    if (el) el.style.transform = "";
  };

  return (
    <span
      ref={ref}
      className={cn("atelier-magnetic", className)}
      onPointerMove={onMove}
      onPointerLeave={onLeave}
    >
      {children}
    </span>
  );
}

/* ————————————————————————————————————————————————————————————————————————
   HeroOrbit — wraps the Home mark in its two slow glass orbits
   ———————————————————————————————————————————————————————————————————————— */

export function HeroOrbit({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={cn("atelier-orbit", className)} aria-hidden>
      {children}
    </div>
  );
}
