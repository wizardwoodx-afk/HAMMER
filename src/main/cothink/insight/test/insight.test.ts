import { describe, expect, it } from 'vitest';
import {
  DistilleryEngine,
  DISTILLERY_TRENDS_MODULES,
  DISTILLERY_DIGESTS_MODULES,
  DISTILLERY_PATTERNS_MODULES,
  DISTILLERY_ANOMALIES_MODULES,
  DISTILLERY_METRICS_MODULES,
  distilleryTrendsDiagnostics,
  distilleryDigestsDiagnostics,
  distilleryPatternsDiagnostics,
  distilleryAnomaliesDiagnostics,
  distilleryMetricsDiagnostics,
  type Observation,
} from '@co-think/insight';
import { activityTrendRun } from '../src/trends/activity-trend';
import { weeklyDigestRun } from '../src/digests/weekly-digest';
import { scoreScribeRun } from '../src/anomalies/score-scribe';
import { spoonsMetricRun } from '../src/metrics/spoons-metric';
import {
  INSIGHT_EXPANDED_MODULES,
  INSIGHT_EXPANDED_COUNT,
  expandedInstances,
  findExpandedModule,
  insightExpandedDiagnostics,
} from '../src/expanded/registry';
import { INSIGHT_EXPANDED2_COUNT, insightExpanded2Diagnostics } from '../src/expanded/registry2';
import { CoreAtlasModule, coreAtlasConstants } from '../src/expanded/core-atlas';
import { BurstAperturePolicy, burstApertureConstants } from '../src/expanded/burst-aperture';

const AT = new Date(2026, 5, 10, 9, 0, 0).getTime();

function obs(id: string, system: string, magnitude: number, note: string): Observation {
  return { id, at: AT, system, subject: system, magnitude, note };
}

describe('distillery registry catalogs', () => {
  it('registers every real module family and every diagnostic is ready', () => {
    const families = [
      DISTILLERY_TRENDS_MODULES,
      DISTILLERY_DIGESTS_MODULES,
      DISTILLERY_PATTERNS_MODULES,
      DISTILLERY_ANOMALIES_MODULES,
      DISTILLERY_METRICS_MODULES,
    ];
    for (const family of families) expect(family.length).toBeGreaterThan(0);
    expect(DISTILLERY_TRENDS_MODULES).toContain('activity-trend');
    expect(DISTILLERY_DIGESTS_MODULES).toContain('weekly-digest');
    expect(DISTILLERY_ANOMALIES_MODULES).toContain('score-scribe');
    expect(DISTILLERY_METRICS_MODULES).toContain('spoons-metric');

    const diag = [
      ...distilleryTrendsDiagnostics(),
      ...distilleryDigestsDiagnostics(),
      ...distilleryPatternsDiagnostics(),
      ...distilleryAnomaliesDiagnostics(),
      ...distilleryMetricsDiagnostics(),
    ];
    expect(diag.length).toBe(families.reduce((n, f) => n + f.length, 0));
    expect(diag.every((d) => d.ready)).toBe(true);
  });
});

describe('DistilleryEngine ledger and composition', () => {
  it('pours observations and reports system coverage', () => {
    const e = new DistilleryEngine();
    expect(e.pourBatch([
      obs('1', 'focus', 0.6, 'deep work'),
      obs('2', 'focus', 0.8, 'deep work'),
      obs('3', 'calendar', 0.2, 'meeting'),
    ])).toBe(3);
    e.pour(obs('4', 'energy', 0.4, 'low spoons'));
    const c = e.coverage();
    expect(c.observations).toBe(4);
    expect(c.systems).toBe(3);
    expect(c.lastDigestAt).toBe(0);
  });

  it('builds a trend only with enough evidence and stores it as an insight', () => {
    const e = new DistilleryEngine();
    e.pourBatch([
      obs('1', 'focus', 0.5, 'a'),
      obs('2', 'focus', 0.6, 'b'),
    ]);
    expect(e.trend('focus', AT)).toBeNull();

    e.pour(obs('3', 'focus', 0.9, 'c'));
    const line = e.trend('focus', AT);
    expect(line).not.toBeNull();
    expect(line!.kind).toBe('trend');
    expect(line!.subject).toBe('focus');
    expect(line!.lines.length).toBeGreaterThanOrEqual(2);
    expect(e.recent(1)).toEqual([line]);
    expect(e.coverage().observations).toBe(3);
  });

  it('composes digests, patterns, anomalies and metrics through the facade', () => {
    const e = new DistilleryEngine();
    e.pourBatch([obs('1', 'focus', 0.7, 'deep work'), obs('2', 'chat', 0.3, 'reply')]);

    const digest = e.weeklyDigest(AT);
    expect(digest.kind).toBe('digest');
    expect(digest.lines.join(' ')).toContain('2 observation(s)');
    expect(digest.lines.join(' ')).toContain('Sections:');
    expect(e.coverage().lastDigestAt).toBe(AT);

    expect(e.narrate('switching', ['a', 'b', 'c'], AT).kind).toBe('pattern');
    expect(e.explain('latency', ['slow', 'slower'], AT).kind).toBe('anomaly');
    expect(e.metric('spoons', ['low'], AT).kind).toBe('metric');
    expect(e.recent(10).length).toBe(4);
    expect(e.diagnostics().insights).toBe(4);
    expect(e.diagnostics().ready).toBe(true);
    expect(e.diagnostics().modules).toBe(
      DISTILLERY_TRENDS_MODULES.length + DISTILLERY_DIGESTS_MODULES.length +
      DISTILLERY_PATTERNS_MODULES.length + DISTILLERY_ANOMALIES_MODULES.length +
      DISTILLERY_METRICS_MODULES.length,
    );
  });
});

describe('real insight algorithms', () => {
  it('derives trend bands from observation counts deterministically', () => {
    const few = activityTrendRun({ subject: 'x', observations: ['a', 'b'], at: AT }, AT);
    const many = activityTrendRun({ subject: 'x', observations: ['a', 'b', 'c', 'd', 'e', 'f'], at: AT }, AT);
    expect(few).toEqual(activityTrendRun({ subject: 'x', observations: ['a', 'b'], at: AT }, AT));
    expect(few.lines.join(' ')).toContain('flat');
    expect(many.lines.join(' ')).toMatch(/rising|steady|flat/);
    expect(many.lines.join(' ')).toContain('Shape:');
  });

  it('runs digest, anomaly scribe and metric with subject-bearing lines', () => {
    const input = { subject: 'spoons', observations: ['low', 'declining'], at: AT };
    expect(weeklyDigestRun(input, AT).lines.join(' ')).toContain('spoons');
    expect(scoreScribeRun(input, AT).lines.join(' ')).toContain('spoons');
    expect(spoonsMetricRun(input, AT).lines.join(' ')).toContain('spoons');
    expect(scoreScribeRun(input, AT).moduleId).toBe('score-scribe');
    expect(spoonsMetricRun(input, AT).at).toBe(AT);
  });
});

describe('expanded policy catalogs', () => {
  it('instantiates every expanded module with a unique id', () => {
    expect(INSIGHT_EXPANDED_MODULES.length).toBe(INSIGHT_EXPANDED_COUNT);
    const instances = expandedInstances();
    expect(instances.length).toBe(INSIGHT_EXPANDED_COUNT);
    expect(new Set(instances.map((m) => m.id)).size).toBe(INSIGHT_EXPANDED_COUNT);
    expect(findExpandedModule(instances[0]!.id)).not.toBeNull();
    expect(findExpandedModule('no-such-module')).toBeNull();
    expect(insightExpandedDiagnostics().length).toBe(INSIGHT_EXPANDED_COUNT);
    expect(insightExpandedDiagnostics().every((d) => d.ready)).toBe(true);
  });

  it('keeps the second expanded catalog complete and ready', () => {
    expect(INSIGHT_EXPANDED2_COUNT).toBe(480);
    const diag = insightExpanded2Diagnostics();
    expect(diag.length).toBe(INSIGHT_EXPANDED2_COUNT);
    expect(diag.every((d) => d.ready)).toBe(true);
  });

  it('evaluates signals through a real stateful expanded module', () => {
    const m = new CoreAtlasModule();
    const base = { id: 's', at: AT, source: 'focus', ok: true };
    const first = m.evaluate({ ...base, magnitude: 0.5 }, AT);
    expect(first.moduleId).toBe('core-atlas');
    expect(first.score).toBeGreaterThanOrEqual(0);
    expect(first.score).toBeLessThanOrEqual(1);
    expect(coreAtlasConstants.windowSize).toBeGreaterThan(0);

    for (let i = 0; i < 30; i++) m.evaluate({ ...base, id: 's' + i, magnitude: i % 2 === 0 ? 0.01 : 0.99 }, AT + i * 1000);
    const stats = m.stats();
    expect(stats.evaluations).toBe(31);
    expect(stats.firings).toBeGreaterThanOrEqual(0);
    expect(stats.fireRate).toBeGreaterThanOrEqual(0);
    expect(stats.fireRate).toBeLessThanOrEqual(1);
  });

  it('judges requests through a real expanded policy with review bands', () => {
    const p = new BurstAperturePolicy();
    expect(burstApertureConstants.strictness).toBeGreaterThan(0);
    const low = p.judge({ id: 'a', at: AT, subject: 'x', load: 0.1 }, AT);
    const high = p.judge({ id: 'b', at: AT, subject: 'x', load: 1 }, AT);
    // strictness 0.33 keeps the score below the 0.85 deny line, so both pass.
    expect(low.allowed).toBe(true);
    expect(high.allowed).toBe(true);
    expect(high.score).toBeCloseTo(burstApertureConstants.strictness, 5);
    expect(low.score).toBeLessThan(high.score);
    expect(p.stats().decisions).toBe(2);
    expect(p.recent().length).toBe(2);
    expect(p.reviewDue(AT)).toBe(false);
    p.completeReview(AT);
    expect(p.reviewDue(AT + burstApertureConstants.reviewCadenceDays * 86_400_000)).toBe(true);
  });
});
