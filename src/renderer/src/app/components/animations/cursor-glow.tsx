"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { motion, useSpring } from "framer-motion";

import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface CursorGlowProps {
  /** Spotlight diameter in px (default 480). */
  size?: number;
  className?: string;
}

/** Subscription snapshot for the `pointer: fine` media query (SSR-safe). */
function subscribePointerFine(onStoreChange: () => void) {
  const query = window.matchMedia("(pointer: fine)");
  query.addEventListener("change", onStoreChange);
  return () => query.removeEventListener("change", onStoreChange);
}
const readPointerFine = () => window.matchMedia("(pointer: fine)").matches;
const readPointerFineOnServer = () => false;

/**
 * Global cursor spotlight — a soft radial glow springing after the pointer.
 * Desktop only (`pointer: fine`), never rendered for touch or reduced-motion
 * users. Mount once at the app root.
 */
export function CursorGlow({ size = 480, className }: CursorGlowProps) {
  const reduced = useAppReducedMotion();
  const finePointer = useSyncExternalStore(
    subscribePointerFine,
    readPointerFine,
    readPointerFineOnServer,
  );
  const [visible, setVisible] = useState(false);
  const x = useSpring(0, { stiffness: 120, damping: 24 });
  const y = useSpring(0, { stiffness: 120, damping: 24 });

  useEffect(() => {
    if (!finePointer) return;
    const onMove = (event: PointerEvent) => {
      x.set(event.clientX);
      y.set(event.clientY);
      setVisible(true);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, [finePointer, x, y]);

  if (!finePointer || reduced) return null;

  return (
    <motion.div
      aria-hidden
      className={cn("pointer-events-none fixed left-0 top-0 z-40 rounded-full mix-blend-screen", className)}
      style={{
        x,
        y,
        width: size,
        height: size,
        marginLeft: -size / 2,
        marginTop: -size / 2,
        background: "radial-gradient(circle, var(--accent-glow), transparent 70%)",
      }}
      initial={{ opacity: 0 }}
      animate={{ opacity: visible ? 0.85 : 0 }}
      transition={{ duration: 0.5, ease: "easeOut" }}
    />
  );
}
