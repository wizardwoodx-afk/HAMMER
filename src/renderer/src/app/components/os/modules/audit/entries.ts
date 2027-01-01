/* What the audit page counts and places. No React in here. */

import { kindOfTool, type WorkKind, type WorkRun } from "@/lib/work-record";
import type { OsAuditEvent } from "@/lib/types/selfimpulse";

export interface Entry {
  id: string;
  at: number;
  /** How long it took, when that is known. */
  took: number | null;
  agentId: string;
  /** Someone who is not an agent: you, a schedule, the app. */
  actor?: string;
  kind: WorkKind;
  title: string;
  context: string;
  failed: boolean;
  why?: string;
  run?: string;
}

export function entriesFromWork(runs: readonly WorkRun[]): Entry[] {
  return runs
    .flatMap((run) =>
      run.steps.map<Entry>((step) => ({
        id: `${run.id}:${step.id}`,
        at: step.at,
        took: step.end === null ? null : Math.max(0, step.end - step.at),
        agentId: run.agentId,
        kind: step.kind,
        title: step.title,
        context: run.title,
        failed: step.state === "error",
        ...(step.why ? { why: step.why } : {}),
        run: run.id,
      })),
    )
    .sort((a, b) => b.at - a.at);
}

export function entriesFromLedger(events: readonly OsAuditEvent[]): Entry[] {
  return events
    .map<Entry>((event) => ({
      id: event.id,
      at: Date.parse(event.at),
      took: null,
      agentId: event.actorKind === "agent" ? event.actorId : "",
      ...(event.actorKind === "agent" ? {} : { actor: event.actorId }),
      kind: kindOfTool(`${event.action} ${event.target ?? ""}`),
      title: event.action,
      context: [event.target, event.detail].filter(Boolean).join(" · "),
      failed: event.severity === "warning" || event.severity === "critical",
    }))
    .filter((entry) => Number.isFinite(entry.at))
    .sort((a, b) => b.at - a.at);
}

const DAY = 86_400_000;
export const dayStart = (at: number): number => new Date(at).setHours(0, 0, 0, 0);
/** Whole local days between two moments, right across a clock change. */
export const daysBetween = (from: number, to: number): number => Math.round((dayStart(to) - dayStart(from)) / DAY);

export interface Mark {
  entry: Entry;
  /** 0 is today, the outer ring. */
  ring: number;
  /** Turns, from midnight at the top. */
  from: number;
  sweep: number;
}

/** A day is a ring and its hours go round it, so a habit shows as a spoke. */
export function marksFor(entries: readonly Entry[], now: number, rings: number): Mark[] {
  const marks: Mark[] = [];
  for (const entry of entries) {
    const ring = daysBetween(entry.at, now);
    if (ring < 0 || ring >= rings) continue;
    const from = (entry.at - dayStart(entry.at)) / DAY;
    marks.push({ entry, ring, from, sweep: Math.min(1 - from, Math.max(0.0042, (entry.took ?? 0) / DAY)) });
  }
  return marks;
}

export function arc(radius: number, from: number, sweep: number): string {
  const point = (turn: number) => {
    const angle = turn * Math.PI * 2 - Math.PI / 2;
    return `${(Math.cos(angle) * radius).toFixed(2)} ${(Math.sin(angle) * radius).toFixed(2)}`;
  };
  return `M${point(from)}A${radius} ${radius} 0 ${sweep > 0.5 ? 1 : 0} 1 ${point(from + Math.min(sweep, 0.9999))}`;
}

export function dayName(at: number, now: number): string {
  const back = daysBetween(at, now);
  if (back === 0) return "Today";
  if (back === 1) return "Yesterday";
  return new Date(at).toLocaleDateString(undefined, back < 7 ? { weekday: "long" } : { day: "numeric", month: "long" });
}

/** The ledger's reason, in words for the person who owns the computer. */
export function sealReason(reason: string | undefined): string {
  if (!reason) return "The seal does not match what was recorded. Someone or something changed the file.";
  if (/keychain|safeStorage|encrypt/i.test(reason)) {
    return "This computer has no key store the app can use, so entries cannot be signed. They are still recorded.";
  }
  if (/chain|hash|signature|mismatch|tamper/i.test(reason)) {
    return "The seal does not match what was recorded. Someone or something changed the file.";
  }
  return reason;
}
