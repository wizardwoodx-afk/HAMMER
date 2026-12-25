// Behavioral tests for the long-horizon algorithms.

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DRIFT_THRESHOLDS,
  detectCycle,
  graphDepth,
  topologicalOrder,
  scanDrift,
  summarizeFindings,
  persistedFindingKey,
  scheduleOpen,
  recomputeDerivedStatus,
  decomposeGoal,
  goalClauses,
  missionTitleForGoal,
  buildRecoverySteps,
  orderRootCauseFirst,
  planTotals,
  buildRecoveryPlan,
  type LhMission,
  type LhTask,
  type LhTaskStatus,
  type LhHandoff,
} from './index';

function mission(overrides: Partial<LhMission> = {}): LhMission {
  return {
    id: 'm1',
    title: 'Quarterly rollout',
    status: 'active',
    linkedMissionId: null,
    horizonDays: 7,
    horizonStartAt: 0,
    horizonEndAt: 10_000,
    cadenceMs: 60_000,
    lastEvaluatedAt: 0,
    progress: 0,
    contextBrief: '',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function task(id: string, overrides: Partial<LhTask> = {}): LhTask {
  return {
    id,
    missionId: 'm1',
    title: `Node ${id}`,
    description: '',
    status: 'pending',
    kind: 'run',
    dependsOn: [],
    payload: {},
    result: {},
    attemptCount: 0,
    maxAttempts: 3,
    scheduledFor: null,
    startedAt: null,
    finishedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

function handoff(id: string, overrides: Partial<LhHandoff> = {}): LhHandoff {
  return {
    id,
    missionId: 'm1',
    taskId: null,
    question: 'Which option?',
    options: [],
    context: '',
    urgency: 'normal',
    status: 'open',
    escalationNote: null,
    answer: null,
    expiresAt: 0,
    resolvedAt: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  };
}

describe('dependency graph', () => {
  it('returns the closing cycle path and ignores dangling dependencies', () => {
    const cycle = detectCycle([
      { id: 'a', dependsOn: ['ghost'] },
      { id: 'b', dependsOn: ['a'] },
      { id: 'c', dependsOn: ['b'] },
      { id: 'b', dependsOn: ['c'] },
    ]);
    expect(cycle).not.toBeNull();
    expect(cycle?.[0]).toBe(cycle?.[cycle.length - 1]);
    expect(detectCycle([{ id: 'a', dependsOn: [] }, { id: 'b', dependsOn: ['a'] }])).toBeNull();
  });

  it('produces a stable topological order and the longest chain depth', () => {
    const nodes = [
      { id: 'a', dependsOn: [] },
      { id: 'b', dependsOn: [] },
      { id: 'c', dependsOn: ['a'] },
      { id: 'd', dependsOn: ['c', 'b'] },
    ];
    const order = topologicalOrder(nodes);
    expect(order).toEqual(['a', 'b', 'c', 'd']);
    expect(graphDepth(nodes)).toBe(3);
    expect(graphDepth([])).toBe(0);
    expect(topologicalOrder([{ id: 'a', dependsOn: ['b'] }, { id: 'b', dependsOn: ['a'] }])).toBeNull();
  });
});

describe('drift heuristics', () => {
  it('emits all four findings in a stable order with dedupe keys', () => {
    const now = 72 * 3_600_000;
    const findings = scanDrift(
      mission({ horizonEndAt: 1_000, progress: 20 }),
      [
        task('s', { status: 'ready', updatedAt: 0 }),
        task('b', { status: 'blocked', updatedAt: 0, dependsOn: ['gone'] }),
        task('done', { status: 'succeeded', updatedAt: 0 }),
      ],
      [handoff('h', { expiresAt: 1, createdAt: 0, taskId: 's' })],
      DEFAULT_DRIFT_THRESHOLDS,
      { newId: (() => { let n = 0; return () => `f${n++}`; })(), now },
    );
    expect(findings.map((f) => f.kind)).toEqual([
      'horizon_overrun',
      'stale_task',
      'dependency_starvation',
      'handoff_expiry',
    ]);
    expect(new Set(findings.map(persistedFindingKey)).size).toBe(4);
    expect(summarizeFindings(findings)).toContain('handoff_expiry x1');
    expect(summarizeFindings([])).toContain('No drift detected');
  });

  it('gates wake windows and recomputes derived statuses from dependencies', () => {
    const now = 5_000;
    expect(scheduleOpen(task('a', { scheduledFor: 4_000 }), now)).toBe(true);
    expect(scheduleOpen(task('a', { scheduledFor: 6_000 }), now)).toBe(false);
    const byId = new Map<string, LhTaskStatus>([
      ['dep', 'succeeded'],
      ['dead', 'failed'],
    ]);
    expect(recomputeDerivedStatus(task('a', { dependsOn: ['dep'] }), byId, 'active', now)).toBe('ready');
    expect(recomputeDerivedStatus(task('a', { dependsOn: ['dead'] }), byId, 'active', now)).toBe('blocked');
    expect(recomputeDerivedStatus(task('a', { dependsOn: ['dep'] }), byId, 'paused', now)).toBe('pending');
    expect(recomputeDerivedStatus(task('a', { status: 'running', dependsOn: ['dead'] }), byId, 'active', now)).toBe('running');
  });
});

describe('goal decomposition', () => {
  it('splits clauses and orders drafts so dependencies point backwards', () => {
    expect(goalClauses('Collect inputs. Draft outline then review results. Ship it now.')).toEqual([
      'Collect inputs.',
      'Draft outline',
      'review results.',
      'Ship it now.',
    ]);
    const specs = decomposeGoal('Collect inputs. Draft outline then ship the release.');
    expect(specs.length).toBeGreaterThanOrEqual(6);
    expect(specs[0]?.kind).toBe('run');
    expect(specs[1]?.kind).toBe('reason');
    for (let i = 0; i < specs.length; i++) {
      for (const dep of specs[i]?.dependsOnIndex ?? []) {
        expect(dep).toBeLessThan(i);
      }
    }
    expect(specs[specs.length - 1]?.kind).toBe('reflection');
  });

  it('derives a bounded wrapper title', () => {
    expect(missionTitleForGoal('Do the thing', 'Explicit')).toBe('Explicit');
    expect(missionTitleForGoal('  Do the thing  ')).toBe('Plan: Do the thing');
    expect(missionTitleForGoal('x'.repeat(500)).length).toBe(200);
  });
});

describe('recovery proposals', () => {
  it('orders root failures first and picks an action per failure', () => {
    const root = task('root', { status: 'failed', result: { lastError: 'boom' } });
    const dependent = task('down', { status: 'failed', dependsOn: ['root'] });
    const byId = new Map([[root.id, root], [dependent.id, dependent]]);
    expect(orderRootCauseFirst([dependent, root], byId).map((t) => t.id)).toEqual(['root', 'down']);

    const steps = buildRecoverySteps(mission({ progress: 50 }), [root, dependent]);
    expect(steps.map((s) => s.action)).toEqual(['retry_with_backoff', 'skip_with_rationale']);
    expect(planTotals(steps).estMinutes).toBe(17);
    expect(planTotals(steps).requiresHuman).toBe(false);
  });

  it('escalates exhausted low-progress failures and skips dead-ended nodes', () => {
    const dead = task('dead', { status: 'failed', attemptCount: 3 });
    const abandoned = task('abandoned', { status: 'cancelled' });
    const orphan = task('orphan', { status: 'blocked', dependsOn: ['abandoned'] });
    const steps = buildRecoverySteps(mission({ progress: 10 }), [dead, abandoned, orphan]);
    expect(steps.map((s) => s.action)).toEqual(['human_escalation', 'skip_with_rationale']);
    expect(planTotals(steps).requiresHuman).toBe(true);

    const broad = task('broad', { status: 'failed', attemptCount: 3 });
    const split = buildRecoverySteps(mission({ progress: 60 }), [broad]);
    expect(split[0]?.action).toBe('decompose');
    expect(split[0]?.subtaskTitles?.length).toBe(2);

    const plan = buildRecoveryPlan('rec1', mission(), steps, 999);
    expect(plan.status).toBe('proposed');
    expect(plan.generatedAt).toBe(999);
    expect(plan.estMinutes).toBe(planTotals(steps).estMinutes);
  });
});
