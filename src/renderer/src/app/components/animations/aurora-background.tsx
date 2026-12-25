"use client";



import { cn } from "@/lib/utils";
import { useAppReducedMotion } from "@/lib/use-app-reduced-motion";

export interface AuroraBackgroundProps {
  /** 0–1 presence dial that scales both blob opacities. */
  intensity?: number;
  className?: string;
}

/**
 * Two large blurred aurora blobs (primary / success) drifting out of phase,
 * melted at the corners by a vignette. Absolute inset-0, overflow hidden.
 */
export function AuroraBackground({ intensity = 0.6, className }: AuroraBackgroundProps) {
  const reduced = useAppReducedMotion();
  const scale = Math.min(1, Math.max(0, intensity));

  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0 overflow-hidden", className)}>
      <div
        className={cn(
          "absolute -left-24 -top-32 h-[38rem] w-[38rem] rounded-full mix-blend-screen blur-3xl",
          !reduced && "animate-aurora-drift",
        )}
        style={{
          opacity: scale,
          background: "radial-gradient(closest-side, color-mix(in oklch, var(--primary) 12%, transparent), transparent 72%)",
          animationDuration: "24s",
        }}
      />
      <div
        className={cn(
          "absolute -bottom-40 -right-20 h-[32rem] w-[32rem] rounded-full mix-blend-screen blur-3xl",
          !reduced && "animate-aurora-drift",
        )}
        style={{
          opacity: scale,
          background: "radial-gradient(closest-side, color-mix(in oklch, var(--success) 8%, transparent), transparent 72%)",
          animationDuration: "31s",
          animationDelay: "-9s",
        }}
      />
      <div className="bg-vignette absolute inset-0" />
    </div>
  );
}
