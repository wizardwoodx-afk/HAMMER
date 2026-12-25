// Turn scheduler + seed diversifier tests.

import { describe, it, expect } from 'vitest';
import { planTurnSlots, TurnSemaphore, executeTurns, truncateSlotsToBudget } from '../../src/l3/teams/turn-scheduler.js';
import { diversifySeedPopulation, broadcastVariant, diversityScore } from '../../src/l3/search/seed-diversifier.js';
import { buildStarTopology } from '../../src/l3/teams/topology.js';
import type { TeamMessage } from '../../src/l3/types.js';

const star = buildStarTopology();

describe('turn scheduler', () => {
  it('orders entry roles first and answer roles last', () => {
    const slots = planTurnSlots(star, 1);
    expect(slots[0]!.role).toBe('planner');
    expect(slots.at(-1)!.role).toBe('synthesizer');
    expect(new Set(slots.map((s) => s.role)).size).toBe(slots.length);
  });

  it('respects maxRounds and records dependencies', () => {
    const slots = planTurnSlots(star, 2, { maxRounds: 1 });
    expect(slots).toHaveLength(0);
    const r1 = planTurnSlots(star, 1);
    const executor = r1.find((s) => s.role === 'executor')!;
    expect(executor.priority).toBeGreaterThan(r1[0]!.priority);
  });

  it('semaphore bounds concurrency', async () => {
    const sem = new TurnSemaphore(2);
    let inFlightMax = 0;
    let inFlight = 0;
    const acq = async () => {
      const release = await sem.acquire();
      inFlight++;
      inFlightMax = Math.max(inFlightMax, inFlight);
      return release;
    };
    const r1 = await acq();
    const r2 = await acq();
    expect(inFlightMax).toBe(2);
    const p3 = acq();
    expect(sem.pending()).toBe(1);
    r1(); // frees a slot; the queued acquire runs
    const r3 = await p3;
    expect(sem.pending()).toBe(0);
    r2();
    r3();
    expect(sem.inFlight()).toBe(0);
  });

  it('executeTurns runs slots with bounded concurrency preserving order', async () => {
    const slots = planTurnSlots(star, 1);
    const order: string[] = [];
    const mkMsg = (role: string): TeamMessage => ({
      id: `m_${role}`, from: role, to: 'bus', kind: 'draft', content: 'x', round: 1, tokens: 1, at: 0,
    });
    const results = await executeTurns(slots, async (slot) => {
      order.push(slot.role);
      return mkMsg(slot.role);
    }, { maxConcurrentTurns: 1 });
    expect(results.map((m) => m!.from)).toEqual(slots.map((s) => s.role));
    expect(order[0]).toBe(slots[0]!.role);
  });

  it('truncates slots to token budget', () => {
    const slots = planTurnSlots(star, 1);
    expect(truncateSlotsToBudget(slots, 100_000, 100)).toHaveLength(slots.length);
    expect(truncateSlotsToBudget(slots, 250, 100)).toHaveLength(2);
    expect(truncateSlotsToBudget(slots, 0, 100)).toHaveLength(0);
    expect(truncateSlotsToBudget(slots, 100, 0)).toHaveLength(slots.length);
  });
});

describe('seed diversifier', () => {
  it('produces a fully distinct population of the target size', () => {
    const pop = diversifySeedPopulation({ targetSize: 8, seed: 7 });
    expect(pop.length).toBeGreaterThanOrEqual(8);
    expect(diversityScore(pop)).toBe(1);
  });

  it('is deterministic for a fixed seed', () => {
    const a = diversifySeedPopulation({ targetSize: 6, seed: 3 });
    const b = diversifySeedPopulation({ targetSize: 6, seed: 3 });
    expect(a.map((g) => g.id)).toEqual(b.map((g) => g.id));
    expect(a.map((g) => g.roles.map((r) => r.temperature))).toEqual(b.map((g) => g.roles.map((r) => r.temperature)));
  });

  it('broadcastVariant fully connects a genome and tracks lineage', () => {
    const base = diversifySeedPopulation({ targetSize: 4, seed: 1 })[0]!;
    const variant = broadcastVariant(base);
    expect(variant.edges.length).toBe(base.roles.length * (base.roles.length - 1));
    expect(variant.lineage).toContain(base.id);
    expect(variant.id).not.toBe(base.id);
  });

  it('temperature jitter stays within bounds', () => {
    const pop = diversifySeedPopulation({ targetSize: 8, seed: 11, temperatureJitter: 0.5 });
    for (const g of pop) {
      for (const r of g.roles) {
        expect(r.temperature ?? 0.5).toBeLessThanOrEqual(1.5);
        expect(r.temperature ?? 0.5).toBeGreaterThanOrEqual(0);
      }
    }
  });
});
