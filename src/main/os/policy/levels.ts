/**
 * SelfImpulse OS — policy/levels
 *
 * The five-level permission ladder and its algebra. Levels are the product's
 * vocabulary for how much human attention an action must cost:
 *
 * | level   | interaction needed         | semantics                                        |
 * |---------|----------------------------|--------------------------------------------------|
 * | free    | none                       | read / plan / draft inside the space              |
 * | notify  | none (silent write + note) | writes that only affect the user themselves      |
 * | confirm | one tap, EVERY time        | actions that touch the outside world             |
 * | unlock  | approval + PIN / biometric | destructive or financial actions                 |
 * | never   | refusal                    | structurally refused; unknown tools land here    |
 *
 * Default is deny: an unknown tool name is treated as 'never'. Escalation is
 * monotonic — exactly one level up, never down — and 'never' is absolute.
 */

import type { ApprovalStrength, PolicyLevel } from "./types";

/** Total order of severity: free < notify < confirm < unlock < never. */
export const LEVEL_ORDER: readonly PolicyLevel[] = ["free", "notify", "confirm", "unlock", "never"] as const;

/** Outcome of an escalation: the promoted level plus the reason it happened. */
export interface EscalationOutcome {
  level: PolicyLevel;
  reason: string;
}

/** Position of a level on the ladder (0..4); higher means more human attention. */
export function levelIndex(level: PolicyLevel): number {
  return LEVEL_ORDER.indexOf(level);
}

/**
 * Promote a level exactly one step up the ladder, carrying the caller's
 * reason (e.g. "untrusted provenance on an external side effect" — that is
 * what turns confirm into unlock). 'never' is absolute: it never moves. A
 * promoted 'unlock' becomes 'never': an irreversible external action fed by
 * untrusted content is refused outright rather than re-asked.
 */
export function escalate(level: PolicyLevel, reason: string): EscalationOutcome {
  if (level === "never") {
    return { level: "never", reason };
  }
  const next = LEVEL_ORDER[Math.min(levelIndex(level) + 1, LEVEL_ORDER.length - 1)];
  return { level: next, reason };
}

/**
 * The approval interaction strength a level demands: 'confirm' decisions
 * are answered with a single tap ('single'); 'unlock' decisions additionally
 * require the unlock itself, PIN or biometric ('with_unlock'). Levels that
 * need no approval at all (free/notify/never) return null.
 */
export function strengthFor(level: "confirm" | "unlock"): ApprovalStrength;
export function strengthFor(level: PolicyLevel): ApprovalStrength | null;
export function strengthFor(level: PolicyLevel): ApprovalStrength | null {
  if (level === "confirm") return "single";
  if (level === "unlock") return "with_unlock";
  return null;
}

/**
 * Levels that gate actions reaching outside the space (confirm / unlock) —
 * the tiers at which an approval interaction exists at all.
 */
export function isExternalLevel(level: PolicyLevel): boolean {
  return level === "confirm" || level === "unlock";
}

/** Levels the agent may run with no approval interaction (free / notify). */
export function isAutoLevel(level: PolicyLevel): boolean {
  return level === "free" || level === "notify";
}

/** True only for 'never' — the terminal refusal level unknown tools default to. */
export function isRefusalLevel(level: PolicyLevel): boolean {
  return level === "never";
}
