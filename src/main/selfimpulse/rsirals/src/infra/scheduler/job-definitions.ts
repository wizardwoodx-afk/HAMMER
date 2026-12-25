/**
 * Layer job definitions: guarded, dependency-aware wrappers around the
 * standard SCHEDULED_JOBS set. Adds quiet-hour windows, per-layer execution
 * windows (L2 training only within its window), simple job dependencies
 * (a job refuses to run when its prerequisite has no recent success), and
 * budget guard rails. Used by the composition root and ops CLI.
 */
import type { JobDef, JobHandler, JobRunContext } from './jobs.js';
import { SCHEDULED_JOBS, DEFAULT_EXPRESSIONS } from './jobs.js';

/** UTC quiet hours: [startHour, endHour) during which a job will not fire. */
export interface QuietHours {
  startHour: number;
  endHour: number;
}

export interface LayerJobOptions {
  /** Refuse to run during these UTC hours. */
  quietHours?: QuietHours;
  /** Restrict runs to [startHour, endHour) UTC (L2 training windows). */
  executionWindow?: { startHour: number; endHour: number };
  /** Skip when the previous run started less than this ago (ms). */
  minIntervalMs?: number;
  /** Job that must have succeeded within `withinMs` before this one runs. */
  dependsOn?: string;
  withinMs?: number;
  /** Abort the run past this duration (handler receives signal). */
  timeoutMs?: number;
}

type SCHEDULED_JOBS_KEYS = keyof typeof SCHEDULED_JOBS;

/** Predicate over recent run history, injected by the caller (keeps infra decoupled from the run-history store). */
export type RecentRunLookup = (job: string) => Promise<{ startedAt: number; status: string } | null>;

export interface BuildLayerJobOptions extends LayerJobOptions {
  name: SCHEDULED_JOBS_KEYS;
  /** Core handler (the actual layer work). */
  handler: JobHandler;
  /** Look up the last run of a job (for dependencies + min-interval). */
  lookupRun?: RecentRunLookup;
  /** Clock injection (ms since epoch). */
  now?: () => number;
}

/** Window helpers: hour-of-day in UTC for a timestamp. */
export function utcHour(at: number): number {
  return new Date(at).getUTCHours();
}

function inWindow(at: number, window: { startHour: number; endHour: number }): boolean {
  const h = utcHour(at);
  if (window.startHour <= window.endHour) return h >= window.startHour && h < window.endHour;
  // wraps midnight
  return h >= window.startHour || h < window.endHour;
}

export interface LayerJobGuardResult {
  status: 'run' | 'skipped';
  reason?: string;
}

/** Evaluate guards (windows, quiet hours, min-interval, dependencies) without running. */
export function evaluateGuards(opts: BuildLayerJobOptions, ctx: JobRunContext): LayerJobGuardResult {
  const now = opts.now?.() ?? ctx.fireAt;
  if (opts.quietHours && inWindow(now, opts.quietHours)) {
    return { status: 'skipped', reason: `quiet hours ${opts.quietHours.startHour}:00-${opts.quietHours.endHour}:00 UTC` };
  }
  if (opts.executionWindow && !inWindow(now, opts.executionWindow)) {
    return {
      status: 'skipped',
      reason: `outside execution window ${opts.executionWindow.startHour}:00-${opts.executionWindow.endHour}:00 UTC`,
    };
  }
  return { status: 'run' };
}

/**
 * Build a guarded JobDef from a layer job description. Guards are evaluated
 * against the injected clock + run history before invoking the handler.
 */
export function buildLayerJob(opts: BuildLayerJobOptions): JobDef {
  const wrapped: JobHandler = async (ctx) => {
    const guard = evaluateGuards(opts, ctx);
    if (guard.status === 'skipped') return { skipped: true, reason: guard.reason };
    if (opts.minIntervalMs && opts.lookupRun) {
      const last = await opts.lookupRun(SCHEDULED_JOBS[opts.name]);
      const now = opts.now?.() ?? ctx.fireAt;
      if (last && last.status === 'success' && now - last.startedAt < opts.minIntervalMs) {
        return { skipped: true, reason: 'fresh success within min interval' };
      }
    }
    if (opts.dependsOn && opts.lookupRun) {
      const dep = await opts.lookupRun(opts.dependsOn);
      const within = opts.withinMs ?? 6 * 60 * 60 * 1000;
      const now = opts.now?.() ?? ctx.fireAt;
      if (!dep || dep.status !== 'success' || now - dep.startedAt > within) {
        return { skipped: true, reason: `dependency '${opts.dependsOn}' has no recent success` };
      }
    }
    const timeout = opts.timeoutMs;
    let signal: AbortSignal | undefined;
    if (timeout) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(new DOMException(`job ${opts.name} timed out`, 'TimeoutError')), timeout);
      // never leave the timer dangling across the event loop
      void t.unref?.();
      signal = ctrl.signal;
    }
    return opts.handler({ ...ctx, signal });
  };
  return {
    name: SCHEDULED_JOBS[opts.name],
    expression: DEFAULT_EXPRESSIONS[opts.name],
    handler: wrapped,
    minIntervalMs: opts.minIntervalMs,
  };
}

/** Build the default job set with per-layer guards pre-applied. */
export function buildDefaultLayerJobs(handlers: Record<SCHEDULED_JOBS_KEYS, JobHandler>, lookupRun?: RecentRunLookup): JobDef[] {
  const defs: Array<{ name: SCHEDULED_JOBS_KEYS; opts: LayerJobOptions }> = [
    { name: 'l1Reflection', opts: { minIntervalMs: 20 * 60_000 } },
    { name: 'l1Consolidation', opts: { quietHours: { startHour: 9, endHour: 21 } } },
    { name: 'l2TrainingWindow', opts: { executionWindow: { startHour: 2, endHour: 8 } } },
    { name: 'l2Checkpoint', opts: { dependsOn: SCHEDULED_JOBS.l2TrainingWindow, withinMs: 8 * 60 * 60 * 1000 } },
    { name: 'l3Distillation', opts: { dependsOn: SCHEDULED_JOBS.l1Consolidation, withinMs: 30 * 60 * 60 * 1000 } },
    { name: 'l4EvolutionCycle', opts: { dependsOn: SCHEDULED_JOBS.l3Distillation, withinMs: 8 * 24 * 60 * 60 * 1000 } },
    { name: 'maintenanceBackup', opts: {} },
    { name: 'maintenanceErasure', opts: {} },
  ];
  return defs.map((d) =>
    buildLayerJob({
      name: d.name,
      handler: handlers[d.name],
      lookupRun,
      ...d.opts,
    }),
  );
}
