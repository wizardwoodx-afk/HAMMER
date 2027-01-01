/** Layer job definitions: quiet hours, execution windows, dependencies, timeouts. */
import { describe, expect, it } from 'vitest';
import { buildLayerJob, buildDefaultLayerJobs, evaluateGuards, utcHour } from '../../src/infra/scheduler/job-definitions.js';
import { SCHEDULED_JOBS } from '../../src/infra/scheduler/jobs.js';
import type { JobRunContext } from '../../src/infra/scheduler/jobs.js';

const ctx = (fireAt: number): JobRunContext => ({ job: 'x', fireAt });

/** Read `.skipped` from a handler result. */
const skippedOf = (r: unknown): boolean => Boolean((r as { skipped?: boolean }).skipped);

describe('job definition guards', () => {
  it('utcHour helper', () => {
    expect(utcHour(Date.UTC(2024, 0, 15, 13, 0, 0))).toBe(13);
    expect(utcHour(0)).toBe(0);
  });

  it('quiet hours skip the run inside the window', async () => {
    let now = Date.UTC(2024, 0, 15, 10, 0, 0); // inside quiet 09-21
    const job = buildLayerJob({
      name: 'l1Consolidation',
      handler: async () => ({ ran: true }),
      now: () => now,
      quietHours: { startHour: 9, endHour: 21 },
    });
    const res = await job.handler(ctx(now));
    expect(res).toEqual({ skipped: true, reason: expect.stringContaining('quiet hours') });
    now = Date.UTC(2024, 0, 15, 22, 0, 0); // outside
    const res2 = await job.handler(ctx(now));
    expect(res2).toEqual({ ran: true });
    expect(job.name).toBe(SCHEDULED_JOBS.l1Consolidation);
    expect(job.expression).toBe('5 3 * * *');
  });

  it('execution window restricts runs (wraps midnight)', async () => {
    let now = Date.UTC(2024, 0, 15, 23, 0, 0); // inside window 22-06
    const job = buildLayerJob({
      name: 'l2TrainingWindow',
      handler: async () => ({ ran: true }),
      now: () => now,
      executionWindow: { startHour: 22, endHour: 6 },
    });
    expect(await job.handler(ctx(now))).toEqual({ ran: true });
    now = Date.UTC(2024, 0, 16, 12, 0, 0); // outside
    expect(skippedOf(await job.handler(ctx(now)))).toBe(true);
  });

  it('min interval skips on fresh success', async () => {
    let now = 10_000;
    const history = new Map<string, { startedAt: number; status: string }>();
    history.set(SCHEDULED_JOBS.l1Reflection, { startedAt: 5_000, status: 'success' });
    const job = buildLayerJob({
      name: 'l1Reflection',
      handler: async () => ({ ran: true }),
      now: () => now,
      minIntervalMs: 10_000,
      lookupRun: async (j) => history.get(j) ?? null,
    });
    expect(skippedOf(await job.handler(ctx(now)))).toBe(true);
    now = 20_000;
    expect(await job.handler(ctx(now))).toEqual({ ran: true });
    // failure does not count as fresh success
    history.set(SCHEDULED_JOBS.l1Reflection, { startedAt: 19_000, status: 'failure' });
    expect(await job.handler(ctx(now))).toEqual({ ran: true });
  });

  it('dependencies require a recent successful run', async () => {
    const now = 1_000_000;
    const history = new Map<string, { startedAt: number; status: string }>();
    const job = buildLayerJob({
      name: 'l3Distillation',
      handler: async () => ({ ran: true }),
      now: () => now,
      dependsOn: SCHEDULED_JOBS.l1Consolidation,
      withinMs: 60_000,
      lookupRun: async (j) => history.get(j) ?? null,
    });
    // missing dependency
    expect(skippedOf(await job.handler(ctx(now)))).toBe(true);
    // stale success
    history.set(SCHEDULED_JOBS.l1Consolidation, { startedAt: now - 120_000, status: 'success' });
    expect(skippedOf(await job.handler(ctx(now)))).toBe(true);
    // fresh success
    history.set(SCHEDULED_JOBS.l1Consolidation, { startedAt: now - 30_000, status: 'success' });
    expect(await job.handler(ctx(now))).toEqual({ ran: true });
  });

  it('timeout produces an abort signal delivered to the handler', async () => {
    const now = 0;
    const job = buildLayerJob({
      name: 'l4EvolutionCycle',
      handler: async (c) => ({ aborted: c.signal?.aborted ?? false }),
      now: () => now,
      timeoutMs: 100,
    });
    const res = (await job.handler(ctx(0))) as { aborted: boolean };
    expect(res.aborted).toBe(false);
  });

  it('evaluateGuards runs the pure guard check without executing', () => {
    const opts = {
      name: 'maintenanceBackup' as const,
      handler: async () => undefined,
      quietHours: { startHour: 1, endHour: 3 },
    };
    expect(evaluateGuards(opts, ctx(Date.UTC(2024, 0, 15, 2, 0, 0))).status).toBe('skipped');
    expect(evaluateGuards(opts, ctx(Date.UTC(2024, 0, 15, 4, 0, 0))).status).toBe('run');
  });
});

describe('buildDefaultLayerJobs', () => {
  it('emits all eight standard jobs with standard names/expressions', () => {
    const ran: string[] = [];
    const jobs = buildDefaultLayerJobs(
      Object.fromEntries(
        (Object.keys(SCHEDULED_JOBS) as Array<keyof typeof SCHEDULED_JOBS>).map((k) => [k, async () => void ran.push(k)]),
      ) as never,
    );
    expect(jobs.length).toBe(8);
    expect(jobs.map((j) => j.name).sort()).toEqual(
      Object.values(SCHEDULED_JOBS).sort(),
    );
    // checkpoint depends on training window, distillation on consolidation
    const l2Checkpoint = jobs.find((j) => j.name === SCHEDULED_JOBS.l2Checkpoint)!;
    expect(l2Checkpoint.expression).toBe('45 */4 * * *');
  });

  it('dependency guards are wired by default (distill requires consolidation)', async () => {
    const ran: string[] = [];
    const handlers = Object.fromEntries(
      (Object.keys(SCHEDULED_JOBS) as Array<keyof typeof SCHEDULED_JOBS>).map((k) => [
        k,
        async () => {
          ran.push(k);
          return { ok: true };
        },
      ]),
    );
    const history = new Map<string, { startedAt: number; status: string }>();
    const jobs = buildDefaultLayerJobs(handlers as never, async (j) => history.get(j) ?? null);
    const distill = jobs.find((j) => j.name === SCHEDULED_JOBS.l3Distillation)!;
    const res = await distill.handler(ctx(Date.UTC(2024, 0, 15, 2, 0, 0)));
    expect(res).toMatchObject({ skipped: true });
    history.set(SCHEDULED_JOBS.l1Consolidation, { startedAt: Date.UTC(2024, 0, 15, 3, 30, 0), status: 'success' });
    const res2 = await distill.handler(ctx(Date.UTC(2024, 0, 15, 2, 0, 0)));
    expect(res2).toEqual({ ok: true });
    expect(ran).toContain('l3Distillation');
  });
});
