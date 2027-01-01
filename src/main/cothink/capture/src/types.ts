/**
 * Primitives for multimodal life capture: identifiers, channels, day bundles,
 * derived facts, and the numeric/time helpers the engine uses. Failure values
 * use the workspace Result model so rejected input looks like any other.
 */

import { errCode, type Result } from "@co-think/contracts";

export type { Result } from "@co-think/contracts";
export { ok, err, errCode, CoWorkError, isErrorCode } from "@co-think/contracts";

/** Milliseconds since the UNIX epoch. */
export type EpochMs = number;

/** Branded id for a day-scoped capture bundle. */
export type CaptureId = string & { readonly __brand: "CaptureId" };

/** Milliseconds in one day. */
export const DAY_MS = 86_400_000;

/** Capture channels of the multimodal fabric. */
export const CaptureChannel = {
  Eyes: "eyes",
  Ears: "ears",
  Quick: "quick",
} as const;
export type CaptureChannelValue =
  (typeof CaptureChannel)[keyof typeof CaptureChannel];

/** A day-scoped bundle of captured context. */
export interface CaptureBundle {
  readonly id: CaptureId;
  readonly day: string;
  readonly channels: readonly CaptureChannelValue[];
  readonly createdAt: EpochMs;
  readonly summaries: readonly CaptureSummary[];
  /** Derived facts kept after raw reduction. */
  readonly derivedFacts: readonly DerivedFact[];
}

/** Structured summary of one capture segment. */
export interface CaptureSummary {
  readonly channel: CaptureChannelValue;
  readonly title: string;
  readonly detail: string;
  readonly at: EpochMs;
  readonly importance: number;
}

/** A fact distilled out of raw capture, kept findable. */
export interface DerivedFact {
  readonly id: string;
  readonly statement: string;
  readonly kind: string;
  readonly confidence: number;
  readonly sourceChannel: CaptureChannelValue;
  readonly extractedAt: EpochMs;
}

/** Configuration for the capture engine. */
export interface CaptureOptions {
  /** Days raw media survives before reduction. */
  readonly rawRetentionDays: number;
  readonly eyesEnabled: boolean;
  readonly earsEnabled: boolean;
  /** Apps the eyes channel must never read (title patterns). */
  readonly eyesExcludedApps: readonly RegExp[];
  /** Max derived facts kept per day bundle. */
  readonly maxFactsPerDay: number;
}

/** Clamp a number into [lo, hi]. */
export function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

/** Round to a fixed number of decimals. */
export function round(value: number, decimals = 2): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

/** Unique-enough local id generator. */
export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return `${prefix}_${time}${rand}`;
}

/** Day key ("YYYY-MM-DD") for a timestamp in local time. */
export function dayKey(t: EpochMs): string {
  const d = new Date(t);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}
