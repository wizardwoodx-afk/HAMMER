/**
 * Async scheduler verification: bounded concurrency, timeout, abort
 * propagation, partial salvage ordering.
 */
import { describe, expect, it } from 'vitest';
import { AsyncScheduler, withTimeout, linkAbortSignals, collectOrdered, type ScheduledTask } from '../../src/l2/rollouts/async-scheduler.js';
import { RolloutTimeoutError } from '../../src/l2/errors.js';

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('AsyncScheduler', () => {
  it('respects the concurrency cap', async () => {
    let inFlight = 0;
    let peak = 0;
    const tasks: ScheduledTask<number>[] = Array.from({ length: 10 }, (_, i) => ({
      id: `t${i}`,
      run: async () => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await delay(20);
        inFlight -= 1;
        return i;
      },
    }));
    const res = await new AsyncScheduler(3).run(tasks);
    expect(res.completed.size).toBe(10);
    expect(peak).toBeLessThanOrEqual(3);
    expect(res.aborted).toBe(false);
  });

  it('captures failures without killing the campaign', async () => {
    const tasks: ScheduledTask<string>[] = [
      { id: 'ok1', run: async () => 'a' },
      { id: 'bad', run: async () => { throw new Error('boom'); } },
      { id: 'ok2', run: async () => 'b' },
    ];
    const res = await new AsyncScheduler(2).run(tasks);
    expect(res.completed.get('ok1')).toBe('a');
    expect(res.completed.get('ok2')).toBe('b');
    expect((res.failed.get('bad') as Error).message).toBe('boom');
  });

  it('times out slow tasks and salvages partial results', async () => {
    const tasks: ScheduledTask<string>[] = [
      {
        id: 'slow',
        timeoutMs: 50,
        run: async () => { await delay(500); return 'full'; },
        salvage: (err) => (err instanceof RolloutTimeoutError ? 'partial' : undefined),
      },
      { id: 'fast', run: async () => 'done' },
    ];
    const res = await new AsyncScheduler(2).run(tasks);
    expect(res.salvaged.get('slow')).toBe('partial');
    expect(res.completed.get('fast')).toBe('done');
    expect(res.failed.size).toBe(0);
  });

  it('a per-task timeout aborts that task signal (no zombie work past the cap)', async () => {
    let aborted = false;
    const tasks: ScheduledTask<string>[] = [
      {
        id: 'slow',
        timeoutMs: 20,
        run: (signal) =>
          new Promise<string>((resolve) => {
            signal.addEventListener('abort', () => { aborted = true; }, { once: true });
            setTimeout(() => resolve('late'), 100);
          }),
      },
    ];
    const res = await new AsyncScheduler(1).run(tasks);
    expect(res.failed.has('slow')).toBe(true);
    expect(aborted).toBe(true);
  });

  it('abort signal stops queued tasks', async () => {
    const controller = new AbortController();
    const started: string[] = [];
    const tasks: ScheduledTask<string>[] = Array.from({ length: 8 }, (_, i) => ({
      id: `t${i}`,
      run: async (signal) => {
        started.push(`t${i}`);
        await delay(30);
        if (signal.aborted) throw new Error('aborted');
        return String(i);
      },
    }));
    const p = new AsyncScheduler(2).run(tasks, controller.signal);
    setTimeout(() => controller.abort('stop now'), 40);
    const res = await p;
    expect(res.aborted).toBe(true);
    expect(res.abortReason).toContain('stop');
    expect(started.length).toBeLessThan(8);
  });
});

describe('withTimeout', () => {
  it('resolves before the timeout', async () => {
    expect(await withTimeout(Promise.resolve(42), 100, 'x')).toBe(42);
  });
  it('rejects with RolloutTimeoutError after the timeout', async () => {
    await expect(withTimeout(delay(200).then(() => 1), 20, 'slow-op')).rejects.toBeInstanceOf(RolloutTimeoutError);
  });
});

describe('linkAbortSignals', () => {
  it('fires when any source aborts', async () => {
    const a = new AbortController();
    const b = new AbortController();
    const linked = linkAbortSignals(a.signal, b.signal);
    expect(linked.aborted).toBe(false);
    b.abort();
    expect(linked.aborted).toBe(true);
  });
  it('starts aborted when a source is already aborted', () => {
    const a = new AbortController();
    a.abort();
    expect(linkAbortSignals(a.signal).aborted).toBe(true);
  });
  it('returns a fresh signal when no sources given', () => {
    expect(linkAbortSignals().aborted).toBe(false);
  });
});

describe('collectOrdered', () => {
  it('preserves task order over completion order', async () => {
    const tasks: ScheduledTask<string>[] = [
      { id: 'a', run: async () => { await delay(50); return 'A'; } },
      { id: 'b', run: async () => 'B' },
    ];
    const res = await new AsyncScheduler(2).run(tasks);
    expect(collectOrdered(tasks, res)).toEqual(['A', 'B']);
  });
  it('missing entries come back as undefined', async () => {
    const tasks: ScheduledTask<string>[] = [{ id: 'a', run: async () => { throw new Error('x'); } }];
    const res = await new AsyncScheduler(1).run(tasks);
    expect(collectOrdered(tasks, res)).toEqual([undefined]);
  });
});
