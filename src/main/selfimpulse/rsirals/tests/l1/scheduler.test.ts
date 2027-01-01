/**
 * Tests for the ReflectionScheduler: cron/interval schedules, episode
 * thresholds, failure streaks, debounce, and lifecycle.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  ReflectionScheduler,
  SCHEDULE_PRESETS,
  makeScheduler,
} from '../../src/l1/reflection/scheduler.js';
import { SchedulerFailureError } from '../../src/l1/errors.js';

describe('ReflectionScheduler', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('fires interval ticks', async () => {
    const onTick = vi.fn();
    const s = new ReflectionScheduler({ schedules: [{ kind: 'interval', ms: 50 }], debounceMs: 0 }, { onTick });
    s.start();
    await vi.advanceTimersByTimeAsync(160);
    expect(onTick.mock.calls.length).toBeGreaterThanOrEqual(2);
    const [source, signal] = onTick.mock.calls[0];
    expect(source).toBe('interval');
    expect(signal).toBeInstanceOf(AbortSignal);
    s.stop();
    expect(s.isRunning).toBe(false);
  });

  it('validates cron expressions eagerly', () => {
    const s = new ReflectionScheduler({ schedules: [{ kind: 'cron', expression: 'not-a-cron' }] });
    expect(() => s.start()).toThrow(SchedulerFailureError);
  });

  it('fires cron ticks', async () => {
    const onTick = vi.fn();
    const s = new ReflectionScheduler({ schedules: [{ kind: 'cron', expression: '* * * * *' }], debounceMs: 0 }, { onTick });
    s.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(onTick).toHaveBeenCalled();
    s.stop();
  });

  it('fires onEpisodeThreshold every N episodes', async () => {
    const onEpisodeThreshold = vi.fn();
    const s = makeScheduler({ schedules: [{ kind: 'every-episodes', count: 3 }], debounceMs: 0 }, { onEpisodeThreshold });
    s.start();
    for (let i = 0; i < 7; i++) s.onEpisodeCompleted('success');
    await vi.advanceTimersByTimeAsync(10);
    expect(onEpisodeThreshold.mock.calls.length).toBe(2); // at 3 and 6
    expect(onEpisodeThreshold.mock.calls[0][0]).toBe(3);
    expect(onEpisodeThreshold.mock.calls[1][0]).toBe(6);
    s.stop();
  });

  it('fires onFailureStreak and resets the streak counter', async () => {
    const onFailureStreak = vi.fn();
    const s = new ReflectionScheduler(
      { schedules: [{ kind: 'failure-streak', length: 3 }], debounceMs: 0 },
      { onFailureStreak },
    );
    s.start();
    s.onEpisodeCompleted('failure');
    s.onEpisodeCompleted('failure');
    expect(onFailureStreak).not.toHaveBeenCalled();
    s.onEpisodeCompleted('failure');
    await vi.advanceTimersByTimeAsync(10);
    expect(onFailureStreak).toHaveBeenCalledTimes(1);
    expect(s.status().failureStreak).toBe(0);
    s.onEpisodeCompleted('success');
    expect(s.status().failureStreak).toBe(0);
    s.stop();
  });

  it('success resets the failure streak before threshold', () => {
    const onFailureStreak = vi.fn();
    const s = new ReflectionScheduler({ schedules: [{ kind: 'failure-streak', length: 3 }] }, { onFailureStreak });
    s.start();
    s.onEpisodeCompleted('failure');
    s.onEpisodeCompleted('failure');
    s.onEpisodeCompleted('success');
    s.onEpisodeCompleted('failure');
    expect(onFailureStreak).not.toHaveBeenCalled();
    s.stop();
  });

  it('debounces rapid triggers', async () => {
    const onTick = vi.fn();
    const s = new ReflectionScheduler({ schedules: [{ kind: 'interval', ms: 10 }], debounceMs: 1000 }, { onTick });
    s.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(onTick).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('ignores episode events when stopped', () => {
    const onEpisodeThreshold = vi.fn();
    const s = new ReflectionScheduler({ schedules: [{ kind: 'every-episodes', count: 1 }] }, { onEpisodeThreshold });
    s.onEpisodeCompleted('success'); // not running
    expect(onEpisodeThreshold).not.toHaveBeenCalled();
    s.start();
    s.onEpisodeCompleted('success');
    expect(s.status().episodeCount).toBe(1);
    s.stop();
  });

  it('tickNow triggers a manual tick', async () => {
    const onTick = vi.fn();
    const s = new ReflectionScheduler({ schedules: [], debounceMs: 0 }, { onTick });
    s.start();
    await s.tickNow();
    expect(onTick).toHaveBeenCalledTimes(1);
    s.stop();
  });

  it('swallows handler errors without crashing', async () => {
    const onTick = vi.fn().mockRejectedValue(new Error('boom'));
    const s = new ReflectionScheduler({ schedules: [], debounceMs: 0 }, { onTick });
    s.start();
    await expect(s.tickNow()).resolves.toBeUndefined();
    s.stop();
  });

  it('ships sensible presets', () => {
    expect(SCHEDULE_PRESETS.conservative.length).toBe(2);
    expect(SCHEDULE_PRESETS.aggressive[0].kind).toBe('cron');
    expect(SCHEDULE_PRESETS.hourly[0].kind).toBe('interval');
  });
});
