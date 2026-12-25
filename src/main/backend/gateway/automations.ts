/**
 * The local gateway — automations.
 *
 * A job is a
 * row in the store: an agent, a session, a prompt and a schedule. Jobs can be
 * grouped into a family so the family can be replaced as a unit.
 */
import type { CronJob } from "./types";

export type CronStoreFile = {
  version: number;
  jobs: CronJob[];
};

function fieldMatches(f: string, v: number): boolean {
  if (f === "*") return true;
  for (const part of f.split(",")) {
    const [range, stepRaw] = part.split("/");
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isFinite(step) || step <= 0) return false;
    if (range === "*") {
      if (v % step === 0) return true;
      continue;
    }
    if (range.includes("-")) {
      const [a, b] = range.split("-").map(Number);
      if (v >= a && v <= b && (v - a) % step === 0) return true;
      continue;
    }
    const start = Number(range);
    if (!Number.isFinite(start)) continue;
    if (stepRaw) {
      /* "0/15" is start..maximum stepping, not the single value 0. */
      if (v >= start && (v - start) % step === 0) return true;
      continue;
    }
    if (start === v) return true;
  }
  return false;
}

/**
 * Standard cron day semantics: when BOTH day-of-month and day-of-week are
 * restricted, a date matches when EITHER matches ("the 1st, or a Monday").
 * When one is `*`, the other alone decides. (This was AND before, which
 * made "1st or Monday" jobs fire almost never.)
 */
function dayMatches(dom: string, dow: string, date: Date): boolean {
  const domRestricted = dom.trim() !== "*";
  const dowRestricted = dow.trim() !== "*";
  const domOk = fieldMatches(dom, date.getDate());
  /* Standard cron numbers days 0-7 with BOTH 0 and 7 meaning Sunday. Matching
   * only getDay() (0) made "0 9 * * 7" a schedule that never fires. */
  const dowOk = fieldMatches(dow, date.getDay()) || (date.getDay() === 0 && fieldMatches(dow, 7));
  if (domRestricted && dowRestricted) return domOk || dowOk;
  return domOk && dowOk;
}

/** A five-field cron expression: minute hour day-of-month month day-of-week. */
export function matchesCron(expression: string, date: Date): boolean {
  if (typeof expression !== "string") return false;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const [min, hour, dom, mon, dow] = fields;
  return (
    fieldMatches(min, date.getMinutes()) &&
    fieldMatches(hour, date.getHours()) &&
    fieldMatches(mon, date.getMonth() + 1) &&
    dayMatches(dom, dow, date)
  );
}

/** When a job should next fire. */
export function nextRunAt(job: CronJob, from = new Date()): number | undefined {
  if (!job?.enabled) return undefined;
  /* Persisted/HTTP-supplied jobs are untrusted: a non-string schedule used to
   * throw `schedule.trim is not a function` from the 30s tick (an unhandled
   * rejection) and from reschedule() during startup. */
  if (typeof job.schedule !== "string") return undefined;
  const seconds = Number(job.schedule);
  if (Number.isFinite(seconds) && /^\d+$/.test(job.schedule.trim())) {
    return from.getTime() + seconds * 1000;
  }
  const fields = job.schedule.trim().split(/\s+/);
  if (fields.length !== 5) return undefined;
  const [minF, hourF, domF, monF, dowF] = fields;
  const minutes = Array.from({ length: 60 }, (_, m) => m).filter((m) => fieldMatches(minF, m));
  const hours = Array.from({ length: 24 }, (_, h) => h).filter((h) => fieldMatches(hourF, h));
  if (minutes.length === 0 || hours.length === 0) return undefined;

  /* Walk day by day up to ~4 years (covers Feb-29 schedules). The old
   * 48-hour minute scan made weekly/monthly jobs permanently unfireable:
   * evaluated more than 48h before their slot they returned undefined
   * forever. Day-walking is O(days × candidate times), not O(minutes). */
  const fromMs = from.getTime();
  const startDay = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let offset = 0; offset < 366 * 4 + 2; offset++) {
    const day = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + offset);
    if (!fieldMatches(monF, day.getMonth() + 1)) continue;
    if (!dayMatches(domF, dowF, day)) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m, 0, 0).getTime();
        if (candidate > fromMs) return candidate;
      }
    }
  }
  return undefined;
}

/** Replace every job of a family with the given set. */
export function replaceCronRows(jobs: CronJob[], family: string, next: CronJob[]): CronJob[] {
  const kept = jobs.filter((j) => j.family !== family);
  return [...kept, ...next];
}

/** Insert or update one job. */
export function upsertCronJobRow(jobs: CronJob[], job: CronJob): CronJob[] {
  const i = jobs.findIndex((j) => j.id === job.id);
  if (i === -1) return [...jobs, job];
  const copy = [...jobs];
  copy[i] = job;
  return copy;
}

/** Remove a job. */
export function deleteCronJobRow(jobs: CronJob[], id: string): CronJob[] {
  return jobs.filter((j) => j.id !== id);
}

/** A stable fingerprint of the job rows, used to detect drift. */
export function fingerprintCronJobRows(jobs: CronJob[]): string {
  return jobs
    .map((j) => `${j.id}:${j.agentId}:${j.sessionKey}:${j.schedule}:${j.enabled ? 1 : 0}`)
    .sort()
    .join("|");
}
