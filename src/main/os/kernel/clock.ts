/**
 * SelfImpulse OS — kernel/clock
 *
 * Injectable time. Deterministic seeds, schedule simulation and expiry tests
 * run against FixedClock; production runs SystemClock. All timestamps in the
 * data model are ISO-8601 UTC strings — never epoch millis in payloads.
 */

export interface Clock {
  now(): Date;
  iso(): string;
  epochMs(): number;
}

export const systemClock: Clock = {
  now: () => new Date(),
  iso: () => new Date().toISOString(),
  epochMs: () => Date.now(),
};

export function fixedClock(at: Date | string): Clock {
  const base = typeof at === "string" ? new Date(at) : at;
  let current = base.getTime();
  return {
    now: () => new Date(current),
    iso: () => new Date(current).toISOString(),
    epochMs: () => current,
    /** Test affordance: advance virtual time. */
    advance: (ms: number) => {
      current += ms;
    },
  } as Clock & { advance(ms: number): void };
}

/** Parse an ISO string to epoch ms; returns null for junk (never throws). */
export function parseIsoMs(value: string): number | null {
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/** Add days to an ISO string (calendar-ish, DST-tolerant enough for expiry). */
export function isoPlusDays(iso: string, days: number): string {
  return new Date(parseIsoMs(iso)! + days * 86_400_000).toISOString();
}

/** Human-friendly relative time for UI ("3 days ago", "in 2 weeks"). */
export function relativeFrom(nowIso: string, targetIso: string): string {
  const nowMs = parseIsoMs(nowIso)!;
  const tMs = parseIsoMs(targetIso);
  if (tMs === null) return "unknown";
  const diff = tMs - nowMs;
  const days = Math.round(diff / 86_400_000);
  if (Math.abs(days) < 1) {
    const hours = Math.round(diff / 3_600_000);
    return hours >= 0 ? `in ${hours}h` : `${-hours}h ago`;
  }
  return days >= 0 ? `in ${days}d` : `${-days}d ago`;
}
