import { describe, expect, it } from 'vitest';
import {
  ALL_COLLECTORS,
  COLLECTOR_COUNT,
  CycleCounterCollector,
  DeviceFanoutTimeCollector,
  TelemetryCollectorsXRegistry,
  telemetryCollectorsXCount,
  telemetryCollectorsXKeys,
  telDevicePresenceDetect,
  telDevicePresenceExtract,
  telDevicePresenceInvariants,
  telLoopCyclesDetect,
  telLoopCyclesExtract,
  telLoopCyclesInvariants,
} from '@co-think/telemetry';

describe('telemetry collectors', () => {
  it('aggregates window statistics and health deterministically', () => {
    const collector = new CycleCounterCollector();
    [1, 2, 3, 4, 5].forEach((v, i) => collector.push(v, undefined, i));
    const stats = collector.stats();
    expect(stats.count).toBe(5);
    expect(stats.mean).toBe(3);
    expect(stats.min).toBe(1);
    expect(stats.max).toBe(5);
    expect(stats.p50).toBe(3);
    expect(stats.p95).toBe(5);
    expect(stats.trend).toBe(2.5);
    expect(collector.normalized(3)).toBe(0.5);
    expect(collector.health()).toBe('bad');
    collector.reset();
    expect(collector.size).toBe(0);
    expect(collector.stats().count).toBe(0);
  });

  it('respects the configured ring-buffer window', () => {
    const collector = new CycleCounterCollector();
    const windowSize = collector.config.windowSize;
    for (let i = 0; i < windowSize + 10; i++) collector.push(i, undefined, i);
    expect(collector.size).toBe(windowSize);
    expect(collector.stats().min).toBe(10);
  });

  it('exposes every collector through the registry, with the device fan-out collector renamed', () => {
    expect(COLLECTOR_COUNT).toBe(30);
    expect(ALL_COLLECTORS).toHaveLength(30);
    const keys = ALL_COLLECTORS.map((c) => c.config.key);
    expect(keys).toContain('device-fanout-time');

    const fanout = new DeviceFanoutTimeCollector();
    expect(fanout.config.higherIsBetter).toBe(true);
    [1, 2, 3, 4, 5].forEach((v, i) => fanout.push(v, undefined, i));
    expect(fanout.health()).toBe('good');
    expect(fanout.stats().max).toBe(5);
  });
});

describe('telemetry adapters', () => {
  it('detects, extracts and validates the loop-cycles adapter', () => {
    const detection = telLoopCyclesDetect('cycles steps spoons');
    expect(detection.detected).toBe(true);
    expect(detection.hintHits).toHaveLength(3);
    expect(detection.score).toBe(1);

    const extraction = telLoopCyclesExtract({ cycles: '12', spoons: 3 });
    expect(extraction.values).toEqual({ cycles: 12, spoons: 3 });
    expect(extraction.valid).toBe(true);
    expect(telLoopCyclesInvariants({ cycles: 1, spoons: 1 })).toEqual([]);
    expect(telDevicePresenceInvariants({ machines: 'nope' })[0]).toContain('missing');
  });

  it('exposes device presence end to end', () => {
    const detection = telDevicePresenceDetect('device check-in');
    expect(detection.detected).toBe(true);
    expect(detection.hintHits).toEqual(['device', 'check-in']);

    const extraction = telDevicePresenceExtract({ machines: '4', stale: 1 });
    expect(extraction.values).toEqual({ machines: 4, stale: 1 });
    expect(extraction.valid).toBe(true);
    expect(telDevicePresenceInvariants({ machines: 2 })).toEqual([]);

    expect(telemetryCollectorsXCount()).toBe(10);
    expect(telemetryCollectorsXKeys()).toContain('tel-device-presence');
    expect(TelemetryCollectorsXRegistry['tel-device-presence'].meta.key).toBe('tel-device-presence');
  });
});
