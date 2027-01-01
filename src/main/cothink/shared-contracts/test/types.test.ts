import { describe, expect, it } from 'vitest';
import {
  CognitiveLoad,
  DAY_MS,
  ErrorCode,
  HOUR_MS,
  Priority,
  clamp,
  clampTaskSpoons,
  dayKey,
  deepFreeze,
  engineError,
  flatMapResult,
  lerp,
  loadClassForSpoons,
  mapResult,
  ok,
  err,
  parsePriority,
  priorityCompare,
  priorityLabel,
  round,
  stableHash,
  toEngineError,
  unwrapOr,
  withinWindow,
} from '@co-think/shared-contracts';

describe('shared contracts', () => {
  it('provides result helpers that never cross a boundary by throwing', () => {
    const good = ok(2);
    expect(mapResult(good, (n) => n * 3)).toEqual(ok(6));
    expect(flatMapResult(good, (n) => (n > 0 ? ok(n + 1) : err(new Error('x'))))).toEqual(ok(3));
    expect(unwrapOr(err(new Error('x')), 42)).toBe(42);
    expect(engineError('test', ErrorCode.InvalidInput, 'bad').code).toBe('INVALID_INPUT');
    expect(toEngineError('test', new Error('boom')).message).toBe('boom');
    expect(toEngineError('test', 'raw').message).toBe('raw');
  });

  it('keeps the five-level priority ladder consistent', () => {
    expect(Priority.Critical).toBe(1);
    expect(Priority.Background).toBe(5);
    expect(priorityLabel(Priority.High)).toBe('high');
    expect(parsePriority('LOW')).toBe(Priority.Low);
    expect(parsePriority('nope')).toBeNull();
    expect(priorityCompare(Priority.Critical, Priority.High)).toBeLessThan(0);
  });

  it('implements energy accounting and numeric helpers', () => {
    expect(clampTaskSpoons(99)).toBe(3);
    expect(clampTaskSpoons(-5)).toBe(1);
    expect(clamp(5, 0, 1)).toBe(1);
    expect(lerp(0, 10, 0.25)).toBe(2.5);
    expect(round(1.2345, 2)).toBe(1.23);
    expect(loadClassForSpoons(3)).toBe(CognitiveLoad.Heavy);
    expect(HOUR_MS).toBe(3_600_000);
    expect(DAY_MS).toBe(86_400_000);
    expect(withinWindow(5, { start: 5, end: 10 })).toBe(true);
    expect(withinWindow(10, { start: 5, end: 10 })).toBe(false);
    expect(dayKey(new Date(2026, 10, 20, 12).getTime())).toBe('2026-11-20');
    expect(stableHash('abc')).toBe(stableHash('abc'));
    expect(stableHash('abc')).not.toBe(stableHash('abd'));
  });

  it('deep-freezes plain object graphs', () => {
    const value = deepFreeze({ a: { b: 1 } });
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.a)).toBe(true);
  });
});
