"use client";

import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import "./emotion.css";

/* ============================================================================
   SELFIMPULSE — Celebration
   A completion deserves one held breath, not a parade: a hairline of light
   drawn across the upper third, and beneath it a small pill that names what
   happened, stays a quiet moment, and lets itself go.
   ========================================================================= */

/** the two moods a ceremony may carry */
export type CelebrationTone = "success" | "primary";

/** what `celebrate` accepts */
export interface CelebrateOptions {
  /** the line the pill carries; house copy when left unsaid */
  label?: string;
  /** success (green) or primary (ink) — success by default */
  tone?: CelebrationTone;
}

/** one held moment on stage */
interface CelebrationMoment {
  id: string;
  label: string;
  tone: CelebrationTone;
  /** hold — play the full enter/hold/exit timeline; exit — a newer moment
      has taken the stage and this one steps aside early */
  phase: "hold" | "exit";
}

const CELEBRATE_EVENT = "selfimpulse:celebrate";
/** moments share the stage at most two deep — the oldest steps aside */
const MAX_ON_STAGE = 2;
/** the copy when the caller has nothing more specific to say */
const QUIET_DEFAULT = "Done — quiet as kept";

/** the moment counter — ids only need to be unique, not poetic */
let momentSeq = 0;

/**
 * celebrate — imperative, callable from anywhere in the client tree.
 * Dispatches on the window; the mounted `CelebrationLayer` hears and answers.
 */
export function celebrate(options?: CelebrateOptions): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<CelebrateOptions>(CELEBRATE_EVENT, {
      detail: { label: options?.label, tone: options?.tone },
    }),
  );
}

/**
 * CelebrationLayer — mount once, high in the tree (the shell is a fine
 * home). Fixed, silent to the pointer, and deaf except to its own event.
 */
export function CelebrationLayer() {
  const [moments, setMoments] = useState<CelebrationMoment[]>([]);

  /* the listening — one subscription for the layer's whole life */
  useEffect(() => {
    const onCelebrate = (event: Event) => {
      const detail = (event as CustomEvent<CelebrateOptions>).detail;
      const label = detail?.label?.trim();
      const next: CelebrationMoment = {
        id: `emotion-${(momentSeq += 1)}`,
        label: label ? label : QUIET_DEFAULT,
        tone: detail?.tone === "primary" ? "primary" : "success",
        phase: "hold",
      };
      setMoments((prev) => {
        /* the new moment takes the stage; if two are already up, the
           oldest is asked to leave early */
        const kept = [...prev];
        if (kept.length >= MAX_ON_STAGE) {
          const last = kept.length - 1;
          kept[last] =
            kept[last].phase === "exit" ? kept[last] : { ...kept[last], phase: "exit" };
        }
        return [next, ...kept];
      });
    };
    window.addEventListener(CELEBRATE_EVENT, onCelebrate);
    return () => window.removeEventListener(CELEBRATE_EVENT, onCelebrate);
  }, []);

  /* the retiring — a finished timeline leaves the state quietly */
  const retire = useCallback((id: string) => {
    setMoments((prev) => prev.filter((m) => m.id !== id));
  }, []);

  if (moments.length === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[90]">
      {moments.map((moment) => {
        /* the moment's tone, poured into the sweep's light */
        const toneVar = {
          ["--emotion-tone" as string]:
            moment.tone === "success" ? "var(--success)" : "var(--primary)",
        } as CSSProperties;
        return (
          <div
            key={moment.id}
            role="status"
            aria-live="polite"
            style={toneVar}
            className="absolute inset-x-0 top-[26%] flex flex-col items-center gap-4 px-6"
          >
            {/* the sweep — a hairline of light drawn out from its center */}
            <div className="w-[min(560px,72vw)]">
              <div className="os-emotion-sweep" />
            </div>
            {/* the pill — names the moment, holds it, lets it go */}
            <div
              onAnimationEnd={(e) => {
                /* only the pill's own curtain call retires the moment */
                if (e.target === e.currentTarget) retire(moment.id);
              }}
              className={cn(
                "os-emotion-pill inline-flex items-center gap-2 rounded-full border bg-card/90 px-4 py-2 text-[length:var(--t-12)] text-foreground/90 shadow-sm backdrop-blur",
                moment.phase === "exit" && "os-emotion-pill-exit",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "os-emotion-dot size-1.5 shrink-0 rounded-full bg-current",
                  moment.tone === "success" ? "text-success" : "text-primary",
                )}
              />
              {moment.label}
            </div>
          </div>
        );
      })}
    </div>
  );
}
