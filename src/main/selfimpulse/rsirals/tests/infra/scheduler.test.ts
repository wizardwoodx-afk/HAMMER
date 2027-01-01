/** Scheduler: cron parsing, FakeClock firing, locks, run history, SchedulerService. */
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseCron, validateCron, nextFire, CronScheduler } from '../../src/infra/scheduler/cron.js';
import { JobLockManager } from '../../src/infra/scheduler/locking.js';
import { RunHistory } from '../../src/infra/scheduler/history.js';
import { SchedulerService } from '../../src/infra/scheduler/jobs.js';
import { JsonlStore } from '../../src/infra/persistence/jsonl-store.js';
import { FakeClock } from '../../src/core/utils/index.js';

describe('cron parsing', () => {
  it('parses 5-field expressions with names, steps, ranges, lists', () => {
    const f = parseCron('*/15 0-6 * Jan,Feb mon-fri');
    expect(f.minute.has(0) && f.minute.has(15) && f.minute.has(45)).toBe(true);
    expect(f.hour.has(6)).toBe(true);
    expect(f.month.has(1) && f.month.has(2)).toBe(true);
    expect(f.dayOfWeek.has(1) && f.dayOfWeek.has(5) && !f.dayOfWeek.has(6)).toBe(true);
    expect(validateCron('*/15 * * * *')).toBeNull();
    expect(validateCron('61 * * * *')).toContain('out of range');
    expect(validateCron('* * * *')).toContain('5 fields');
    expect(validateCron('a * * * *')).toContain('invalid cron token');
  });

  it('computes next fire times (UTC minute granularity)', () => {
    // 2024-01-15T10:30:05Z (Monday)
    const t0 = Date.UTC(2024, 0, 15, 10, 30, 5);
    const nextMinute = nextFire(parseCron('* * * * *'), t0);
    expect(nextMinute).toBe(Date.UTC(2024, 0, 15, 10, 31, 0));
    expect(nextFire(parseCron('0 12 * * *'), t0)).toBe(Date.UTC(2024, 0, 15, 12, 0, 0));
    // next occurrence of Sunday (dow 0): Jan 21
    expect(nextFire(parseCron('0 4 * * sun'), t0)).toBe(Date.UTC(2024, 0, 21, 4, 0, 0));
  });
});

describe('CronScheduler with FakeClock', () => {
  it('fires jobs at scheduled minutes as the clock advances', async () => {
    const clock = new FakeClock(Date.UTC(2024, 0, 15, 10, 0, 0));
    const scheduler = new CronScheduler(clock);
    const minuteFired: number[] = [];
    const hourlyFired: number[] = [];
    scheduler.schedule({ name: 'every-minute', expression: '* * * * *', onTick: (at) => void minuteFired.push(at) });
    scheduler.schedule({ name: 'hourly', expression: '0 * * * *', onTick: (at) => void hourlyFired.push(at) });
    // one advance + microtask settle drives all overdue minutes (catch-up loop)
    clock.advance(60_000 * 3);
    await new Promise((r) => setImmediate(r));
    expect(minuteFired).toEqual([
      Date.UTC(2024, 0, 15, 10, 1, 0),
      Date.UTC(2024, 0, 15, 10, 2, 0),
      Date.UTC(2024, 0, 15, 10, 3, 0),
    ]);
    expect(hourlyFired).toEqual([]);
    // advance to the 11:00 boundary: remaining minute ticks + the hourly job
    clock.advance(60_000 * 57);
    await new Promise((r) => setImmediate(r));
    expect(hourlyFired).toEqual([Date.UTC(2024, 0, 15, 11, 0, 0)]);
    expect(minuteFired.length).toBe(60); // 10:01 .. 11:00 inclusive
    scheduler.stopAll();
  });

  it('handler errors are caught via onError', async () => {
    const clock = new FakeClock();
    const scheduler = new CronScheduler(clock);
    const errors: unknown[] = [];
    scheduler.schedule({
      name: 'boom',
      expression: '* * * * *',
      onTick: () => {
        throw new Error('job exploded');
      },
      onError: (e) => errors.push(e),
    });
    clock.advance(120_000);
    await new Promise((r) => setImmediate(r));
    expect(errors.length).toBe(2);
    scheduler.stopAll();
  });
});

describe('JobLockManager', () => {
  it('acquire/exclusive/release/renew with TTL staleness', async () => {
    let now = 1_000_000;
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-lock-'));
    const locks = new JobLockManager({ dir, owner: 'node-A', defaultTtlMs: 1000, now: () => now });
    const lock = await locks.acquire('job:l2');
    expect(lock).not.toBeNull();
    expect(await locks.acquire('job:l2')).toBeNull(); // held by live owner
    expect(await locks.isLocked('job:l2')).toBe(true);
    expect(await locks.lockOwner('job:l2')).toBe('node-A');
    // renew extends
    now += 900;
    expect(await lock!.renew()).toBe(true);
    now += 900;
    expect(await locks.isLocked('job:l2')).toBe(true); // renewed
    now += 1500;
    expect(await locks.isLocked('job:l2')).toBe(false); // expired
    // a second manager (node B) steals the stale lock
    const locksB = new JobLockManager({ dir, owner: 'node-B', defaultTtlMs: 1000, now: () => now });
    const stolen = await locksB.acquire('job:l2');
    expect(stolen).not.toBeNull();
    // original holder cannot release someone else's lock
    expect(await lock!.release()).toBe(false);
    expect(await stolen!.release()).toBe(true);
    expect(await locks.isLocked('job:l2')).toBe(false);
    // releaseStale sweeps expired locks
    await locksB.acquire('stale-job', 10);
    now += 100;
    expect(await locks.releaseStale()).toEqual(['stale-job']);
    rmSync(dir, { recursive: true, force: true });
  });

  it('withLock returns null when not acquired', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-lock-'));
    const locks = new JobLockManager({ dir, defaultTtlMs: 60_000 });
    const first = await locks.withLock('x', undefined, async () => 'ran');
    expect(first).toBe('ran');
    const holder = await locks.acquire('x');
    const second = await locks.withLock('x', undefined, async () => 'should-not-run');
    expect(second).toBeNull();
    await holder!.release();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('RunHistory', () => {
  it('records runs, last success, and stats', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-hist-'));
    let now = 1000;
    const history = new RunHistory({ store: new JsonlStore({ file: path.join(dir, 'runs.jsonl'), fsyncPerAppend: false }), now: () => now });
    await history.record({ job: 'l1', status: 'success', startedAt: now });
    now += 100;
    await history.record({ job: 'l1', status: 'failure', startedAt: now, error: 'oops' });
    now += 50;
    await history.record({ job: 'l1', status: 'success', startedAt: now });
    now += 200;
    await history.record({ job: 'l2', status: 'timeout', startedAt: now, error: 'took too long' });
    const runs = await history.forJob('l1');
    expect(runs.length).toBe(3);
    expect(await history.lastRun('l1')).toMatchObject({ status: 'success' });
    expect(await history.lastSuccess('l1')).toMatchObject({ status: 'success' });
    const stats = await history.stats('l1');
    expect(stats.total).toBe(3);
    expect(stats.successRate).toBeCloseTo(2 / 3);
    expect(stats.lastError).toBe('oops');
    expect(stats.p95Ms).toBeGreaterThanOrEqual(stats.p50Ms);
    // survives reopen via the store
    const history2 = new RunHistory({ store: new JsonlStore({ file: path.join(dir, 'runs.jsonl'), fsyncPerAppend: false }) });
    expect(await history2.forJob('l1').then((r) => r.length)).toBe(3);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('SchedulerService', () => {
  it('runs jobs with lock + history, skips when locked or fresh', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rsirals-sched-'));
    const clock = new FakeClock();
    const history = new RunHistory({ store: new JsonlStore({ file: path.join(dir, 'runs.jsonl'), fsyncPerAppend: false }) });
    const locks = new JobLockManager({ dir, defaultTtlMs: 60_000 });
    const service = new SchedulerService({ scheduler: new CronScheduler(clock), locks, history });
    const calls: string[] = [];
    const def = {
      name: 'l1.periodic-reflection',
      expression: '* * * * *',
      handler: async () => {
        calls.push('ran');
        return { insights: 1 };
      },
    };
    const summary = service.add(def);
    expect(summary.expression).toBe('* * * * *');
    // manual run succeeds and records history
    const result = await service.runJob(def);
    expect(result.status).toBe('success');
    expect(calls).toEqual(['ran']);
    const rec = await history.lastRun('l1.periodic-reflection');
    expect(rec).toMatchObject({ status: 'success' });
    // min-interval skipping
    const freshDef = { ...def, name: 'l3.distill-jobs', minIntervalMs: 60_000 };
    await service.runJob(freshDef);
    const second = await service.runJob(freshDef);
    expect(second.status).toBe('skipped');
    // while locked (another owner), the run reports locked
    const holder = await locks.acquire('job:l1.periodic-reflection');
    const lockedRun = await service.runJob(def);
    expect(lockedRun.status).toBe('locked');
    await holder!.release();
    expect(service.scheduledJobs().map((j) => j.job)).toContain('l1.periodic-reflection');
    service.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
});
