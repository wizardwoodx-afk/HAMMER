"use client";

/* ============================================================================
   SELFIMPULSE — Tour types
   ----------------------------------------------------------------------------
   The shapes a guided walk speaks. A tour is a list of steps; a step is a
   title, a body in the company's voice, and optionally a place to point at
   (a CSS selector resolved against the live DOM) and a module to route to
   before pointing. Steps without a target render as a centered, untethered
   card — and a step whose target never resolves falls back to the same, so
   the spotlight can never crash on an unmounted element.
   ========================================================================= */

import type { ModuleId } from "@/lib/types/selfimpulse";

/* ——— the step ——— */

export interface TourStep {
  /** stable id — unique within its tour; drives the spotlight's retry ledger */
  id: string;
  /** the headline — three or four words, no period */
  title: string;
  /** one honest paragraph in the confident ops voice */
  body: string;
  /**
   * CSS selector for the element this step spotlights. Resolved against the
   * live DOM after the step's module has routed; the first match with a real
   * on-screen rect wins, so hidden duplicates (the mobile twin of a desktop
   * control) never steal the spotlight. An unresolvable selector — malformed
   * included — falls back to the centered untethered card, never a crash.
   */
  target?: string;
  /** route the workspace to this module before showing the step */
  module?: ModuleId;
  /** the primary button's label, when the step wants a specific one */
  cta?: string;
}

/* ——— the tour ——— */

export interface Tour {
  /** stable id — the key persisted in localStorage when a tour completes */
  id: string;
  /** the human name shown in the Tours menu and the card's aria labels */
  name: string;
  steps: TourStep[];
}

/* ——— completion memory ——— */

/**
 * Where finished tours are remembered — the "selfimpulse." family, same prefix the
 * theme uses. A tour that ran all the way to its Finish button lands here and
 * is never auto-restarted; skipping is not finishing, so a skipped tour stays
 * available for another try.
 */
export const TOURS_DONE_KEY = "selfimpulse.tours.done";

/** The set of tour ids the operator has finished, read defensively. */
export function readCompletedTours(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(TOURS_DONE_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v): v is string => typeof v === "string"));
  } catch {
    /* private mode or a corrupt record — this page simply forgets */
    return new Set();
  }
}

/** Record a finished tour. Deterministic order, no duplicates, never throws. */
export function markTourCompleted(id: string): void {
  if (typeof window === "undefined") return;
  try {
    const done = readCompletedTours();
    done.add(id);
    window.localStorage.setItem(TOURS_DONE_KEY, JSON.stringify([...done]));
  } catch {
    /* private mode — the tour completes for this page only */
  }
}
