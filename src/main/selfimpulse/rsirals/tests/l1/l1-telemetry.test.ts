/**
 * Tests for L1Telemetry: subsystem bucketing, gauge accumulation, latency
 * histograms, bus wrapping and snapshot/summary output.
 */
import { describe, it, expect } from 'vitest';
import { L1Telemetry, LatencyHistogram, subsystemOf } from '../../src/l1/l1-telemetry.js';
import type { L1EventBus } from '../../src/l1/ports.js';

class RecordingBus implements L1EventBus {
  readonly events: Array<{ type: string; payload: unknown }> = [];
  emit(type: string, payload: unknown): void {
    this.events.push({ type, payload });
  }
}

describe('LatencyHistogram', () => {
  it('buckets observations and computes mean/max', () => {
    const h = new LatencyHistogram();
    h.observe(2);
    h.observe(40);
    h.observe(10_000);
    expect(h.observationCount).toBe(3);
    expect(h.pMax).toBe(10_000);
    expect(h.mean).toBeGreaterThan(3000);
    const snap = h.snapshot();
    expect(snap['<=5ms']).toBe(1);
    expect(snap['<=50ms']).toBe(2);
    expect(snap.overflow).toBe(1);
    expect(snap.total).toBe(3);
  });

  it('ignores invalid observations', () => {
    const h = new LatencyHistogram();
    h.observe(-5);
    h.observe(Number.NaN);
    expect(h.observationCount).toBe(0);
  });
});

describe('subsystemOf', () => {
  it('maps topics onto subsystem buckets', () => {
    expect(subsystemOf('l1.episode.recorded')).toBe('episodes');
    expect(subsystemOf('l1.reflection.completed')).toBe('reflection');
    expect(subsystemOf('l1.skills.created')).toBe('skills');
    expect(subsystemOf('l1.edge.actions')).toBe('skills');
    expect(subsystemOf('l1.memory.written')).toBe('memory');
    expect(subsystemOf('l1.replay.pushed')).toBe('memory');
    expect(subsystemOf('l1.error')).toBe('errors');
    expect(subsystemOf('agent.event')).toBe('other');
  });
});

describe('L1Telemetry', () => {
  it('accumulates gauges and error rates per subsystem', () => {
    const t = new L1Telemetry();
    t.observe('l1.episode.recorded', { outcome: 'success' });
    t.observe('l1.episode.recorded', { outcome: 'failure' });
    t.observe('l1.skills.created', { count: 2, names: ['a'] });
    t.observe('l1.skills.created', { count: 1, names: ['b'] });
    t.observe('l1.memory.written', { count: 3 });
    t.observe('l1.error', { where: 'reflect', message: 'x' });
    const s = t.snapshot();
    expect(s.totalEvents).toBe(6);
    expect(s.totalErrors).toBe(1);
    expect(s.errorRate).toBeCloseTo(1 / 6);
    expect(s.episode.recorded).toBe(2);
    expect(s.episode.byOutcome).toEqual({ success: 1, failure: 1 });
    expect(s.subsystems.skills!.gauges.skillsCreated).toBe(3);
    expect(s.subsystems.memory!.gauges.memoriesWritten).toBe(3);
    expect(s.subsystems.errors!.errors).toBe(1);
  });

  it('wraps a bus so events are observed while still delivered', () => {
    const bus = new RecordingBus();
    const t = new L1Telemetry(bus);
    bus.emit('l1.skills.updated', { count: 4 });
    expect(bus.events).toHaveLength(1);
    const s = t.snapshot();
    expect(s.totalEvents).toBe(1);
    expect(s.subsystems.skills!.gauges.skillsUpdated).toBe(4);
    // Detach stops observation but keeps delivery.
    t.detach();
    bus.emit('l1.skills.updated', { count: 1 });
    expect(bus.events).toHaveLength(2);
    expect(t.snapshot().totalEvents).toBe(1);
  });

  it('observeLatency feeds subsystem histograms and token counters', () => {
    const t = new L1Telemetry();
    t.observeLatency('reflection', 120, { in: 100, out: 40 });
    const s = t.snapshot();
    expect(s.subsystems.reflection!.meanLatencyMs).toBe(120);
    expect(s.tokens.estimatedIn).toBe(100);
    expect(s.tokens.estimatedOut).toBe(40);
  });

  it('summary is a compact key=value line', () => {
    const t = new L1Telemetry();
    t.observe('l1.skills.created', { count: 1 });
    const summary = t.summary();
    expect(summary).toContain('events=1');
    expect(summary).toContain('skills[skillsCreated=1]');
  });
});
