import { describe, expect, it } from 'vitest';
import {
  bestPlanFor,
  bestSlotFor,
  BreakerState,
  criticalProjections,
  dayLoadBalance,
  evaluateClass,
  HORIZON_PROJECTORS,
  HORIZON_RELIABILITY_POLICIES,
  HORIZON_RUNWAY_STRATEGIES,
  HORIZON_WORKSTYLE_STRATEGIES,
  HorizonEngine,
  HorizonScale,
  openBreakers,
  planDayFor,
  planWithStrategy,
  projectAll,
  projectionDigest,
  PROJECTOR_COUNT,
  RELIABILITY_POLICY_COUNT,
  reliabilityReview,
  RUNWAY_STRATEGY_COUNT,
  RUNWAY_REGISTRY,
  scoreClass,
  WORKSTYLE_STRATEGY_COUNT,
  AttemptOutcome,
} from '../index';
import type {
  RunwayConstraints,
  RunwayItem,
  WorkstyleCalendarBlock,
  WorkstyleWorkProfile,
} from '../index';

const NOW = 1_737_679_200_000;

function item(id: string, over: Partial<RunwayItem> = {}): RunwayItem {
  return {
    id,
    title: id,
    dueAt: null,
    spoonCost: 2,
    dependsOn: [],
    scale: HorizonScale.Week,
    progress: 0,
    ...over,
  };
}

const constraints: RunwayConstraints = {
  now: NOW,
  horizonEnd: NOW + 7 * 86_400_000,
  dailySpoons: 8,
  meetingLoadMinutes: 0,
};

const profile: WorkstyleWorkProfile = {
  dayStartHour: 9,
  dayEndHour: 18,
  peakHour: 10,
  deepBlockHours: [9, 10, 11],
  meetingHeavyDays: [],
};

const calendar: readonly WorkstyleCalendarBlock[] = [];

describe('horizon catalogs', () => {
  it('exposes full registries with a consistent default strategy', () => {
    expect(RUNWAY_STRATEGY_COUNT).toBe(HORIZON_RUNWAY_STRATEGIES.length);
    expect(RUNWAY_STRATEGY_COUNT).toBeGreaterThanOrEqual(30);
    expect(RELIABILITY_POLICY_COUNT).toBe(HORIZON_RELIABILITY_POLICIES.length);
    expect(PROJECTOR_COUNT).toBe(HORIZON_PROJECTORS.length);
    expect(WORKSTYLE_STRATEGY_COUNT).toBe(HORIZON_WORKSTYLE_STRATEGIES.length);
    expect(RUNWAY_REGISTRY['week-ladder']).toBeDefined();
  });

  it('defines scale, outcome, and breaker vocabularies', () => {
    expect(Object.values(HorizonScale).sort()).toEqual(['month', 'quarter', 'today', 'week']);
    expect(Object.values(AttemptOutcome).sort()).toEqual(['cancelled', 'failed', 'success', 'timeout']);
    expect(Object.values(BreakerState).sort()).toEqual(['closed', 'half-open', 'open']);
  });
});

describe('runway planning', () => {
  it('plans a runway with ordered items and attached warnings', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    const items = [item('b', { spoonCost: 5 }), item('a', { spoonCost: 1 }), item('c', { dependsOn: ['a'] })];
    const plan = engine.planRunway(HorizonScale.Week, items);
    expect(plan).not.toBeNull();
    expect(plan!.orderedItems.length).toBe(3);
    expect(Array.isArray(plan!.warnings)).toBe(true);
    expect(plan!.strategyId).toBe('week-ladder');
    expect(engine.latestPlan()).not.toBeNull();
  });

  it('selects a strategy by scale and switches the preferred strategy', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    const weeks = engine.strategiesFor(HorizonScale.Week);
    expect(weeks.length).toBeGreaterThan(0);
    expect(engine.setStrategy(weeks[0]!.id)).toBe(true);
    expect(engine.currentStrategy()).toBe(weeks[0]!.id);
    expect(engine.setStrategy('missing')).toBe(false);
  });

  it('compares strategies and plans with the registry helpers', () => {
    const items = [item('a'), item('b', { dueAt: NOW + 86_400_000 })];
    const direct = planWithStrategy('week-ladder', items, constraints, NOW);
    const best = bestPlanFor(items, constraints, NOW);
    expect(direct).not.toBeNull();
    expect(best).not.toBeNull();
    expect(direct!.orderedItems.length).toBe(items.length);
  });
});

describe('reliability and breakers', () => {
  it('records successful attempts and allows the class', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    const record = engine.recordAttempt('draft-follow-up', 'success', 120);
    expect(record.actionClass).toBe('draft-follow-up');
    expect(record.retries).toBe(0);
    const verdict = engine.canAttempt('draft-follow-up');
    expect(verdict.allowed).toBe(true);
    expect(scoreClass('draft-follow-up', [record]).successRate).toBe(1);
  });

  it('trips a breaker after repeated failures and blocks the class', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    for (let i = 0; i < 3; i++) engine.recordAttempt('flaky-action', 'failed', 50);
    expect(engine.blockedActionClasses()).toContain('flaky-action');
    expect(engine.canAttempt('flaky-action').allowed).toBe(false);
    expect(openBreakers(engine.snapshot().attempts).some((b) => b.actionClass === 'flaky-action')).toBe(true);
  });

  it('scores and evaluates a class under its guarding policy', () => {
    const records = [0, 1, 2, 3].map((i) => ({
      id: 'a' + i,
      actionClass: 'scored-class',
      at: NOW + i,
      outcome: 'success' as const,
      latencyMs: 10,
      retries: 0,
    }));
    const score = scoreClass('scored-class', records);
    expect(score.sampleSize).toBe(4);
    expect(score.successRate).toBe(1);
    expect(score.breaker).toBe('closed');
    expect(evaluateClass('scored-class', records).verdict).toBe('healthy');
    expect(reliabilityReview(records).length).toBeGreaterThan(0);
  });
});

describe('projection', () => {
  it('runs all projectors and ranks critical findings first', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    const items = [item('late', { dueAt: NOW - 86_400_000 })];
    const attempts = [engine.recordAttempt('flaky', 'failed', 10)];
    const findings = projectAll(items, attempts, NOW);
    expect(Array.isArray(findings)).toBe(true);
    const viaEngine = engine.project(items);
    const critical = criticalProjections(items, attempts, NOW);
    expect(critical.every((p) => p.severity === 'critical')).toBe(true);
    expect(viaEngine.length).toBeGreaterThanOrEqual(critical.length);
    expect(projectionDigest(items, attempts, NOW).length).toBeGreaterThan(0);
  });
});

describe('working-style scheduling', () => {
  it('places items into day slots and balances the load', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    const work = item('deep-work', { spoonCost: 4 });
    const slot = bestSlotFor(work, calendar, profile, NOW);
    expect(slot).not.toBeNull();
    expect(slot!.startAt).toBeLessThan(slot!.endAt);

    const slots = planDayFor([work, item('admin', { spoonCost: 1 })], calendar, profile, NOW);
    expect(slots.length).toBeGreaterThan(0);
    const balance = dayLoadBalance(slots);
    expect(['deep', 'admin', 'comms', 'rest', 'none']).toContain(balance.dominant);
    expect(engine.bestSlot(work, calendar, profile, NOW)).not.toBeNull();
  });
});

describe('pipeline and state', () => {
  it('runs the tick pipeline with reliability and projection stages', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    engine.recordAttempt('flaky-action', 'failed', 10);
    engine.recordAttempt('flaky-action', 'failed', 10);
    engine.recordAttempt('flaky-action', 'failed', 10);
    const report = engine.tickPipeline(NOW, [item('a')]);
    expect(report.at).toBe(NOW);
    expect(report.stages.map((s) => s.stage)).toEqual(['reliability', 'projection', 'plan-sweep']);
    expect(report.openBreakers).toBe(1);
  });

  it('round-trips a snapshot and reports diagnostics', () => {
    const engine = new HorizonEngine({ now: () => NOW });
    engine.planRunway(HorizonScale.Week, [item('a')]);
    engine.recordAttempt('a-class', 'success', 10);
    const snapshot = engine.snapshot();
    const restored = new HorizonEngine({ now: () => NOW });
    restored.restore(snapshot);
    expect(restored.diagnostics()).toEqual(engine.diagnostics());
    expect(restored.snapshot().attempts.length).toBe(snapshot.attempts.length);
  });
});
