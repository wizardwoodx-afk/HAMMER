// Deterministic top-N ranking over recorded activity facts.
//
// Cost-backed dimensions rank by rounded USD, the tool dimension ranks by
// call count. Ordering is value descending, then key ascending, so ties are
// stable across calls and snapshots. Facts with a null dimension are grouped
// under the unassigned key instead of being dropped.

import {
  METRIC_TABLE,
  TOP_METRIC_LIST,
  UNGROUPED_KEY,
  microsToUsd,
  type ActivityFact,
  type FactKind,
  type Millis,
  type TopMetric,
} from './types';

export interface TopEntry {
  readonly key: string;
  readonly value: number;
  readonly detail: Readonly<Record<string, unknown>>;
}

/** Round a USD value to micro-dollar precision. */
export function roundUsd(usd: number): number {
  return Math.round(usd * 1_000_000) / 1_000_000;
}

/** Deterministic sort: value descending, then key ascending. */
export function compareTopEntries(a: TopEntry, b: TopEntry): number {
  if (b.value !== a.value) return b.value - a.value;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/** Clamp a limit into `[1, maxLimit]`; non-finite input becomes 10. */
export function clampTopLimit(limit: number, maxLimit: number): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) return 10;
  return Math.min(maxLimit, Math.max(1, Math.floor(limit)));
}

interface GroupAccum {
  readonly key: string;
  micros: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  calls: number;
  objectives: Set<string>;
  okCalls: number;
  failedCalls: number;
  totalDurationMs: number;
}

function dimensionKey(fact: ActivityFact, metric: TopMetric): string {
  switch (metric) {
    case 'actors':
      return fact.actorId ?? UNGROUPED_KEY;
    case 'models':
      return fact.model ?? UNGROUPED_KEY;
    case 'objectives':
      return fact.objectiveId ?? UNGROUPED_KEY;
    case 'tools':
      return fact.tool ?? UNGROUPED_KEY;
  }
}

function kindsFor(metric: TopMetric): readonly FactKind[] {
  return metric === 'tools' ? METRIC_TABLE.tool_calls.kinds : METRIC_TABLE.cost.kinds;
}

/**
 * Rank facts for one dimension. Only facts in `[from, to]` and of the
 * dimension's source kinds are considered; the returned list is already
 * sorted and truncated to the clamped limit.
 */
export function rankTop(
  metric: TopMetric,
  facts: readonly ActivityFact[],
  from: Millis,
  to: Millis,
  limit: number,
  maxLimit: number,
): readonly TopEntry[] {
  const groups = new Map<string, GroupAccum>();
  const kinds = kindsFor(metric);
  for (const fact of facts) {
    if (fact.ts < from || fact.ts > to) continue;
    if (!kinds.includes(fact.kind)) continue;
    const key = dimensionKey(fact, metric);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        key,
        micros: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        calls: 0,
        objectives: new Set<string>(),
        okCalls: 0,
        failedCalls: 0,
        totalDurationMs: 0,
      };
      groups.set(key, group);
    }
    group.micros += fact.costUsdMicros;
    group.inputTokens += fact.inputTokens;
    group.outputTokens += fact.outputTokens;
    group.cacheReadTokens += fact.cacheReadTokens;
    group.calls += 1;
    if (fact.objectiveId !== null) group.objectives.add(fact.objectiveId);
    if (fact.ok === true) group.okCalls += 1;
    if (fact.ok === false) group.failedCalls += 1;
    group.totalDurationMs += fact.durationMs ?? 0;
  }

  const entries: TopEntry[] = [];
  for (const group of groups.values()) {
    const usd = roundUsd(microsToUsd(group.micros));
    const failedRate =
      group.calls > 0 ? Math.round((group.failedCalls / group.calls) * 10_000) / 10_000 : 0;
    const avgDuration = group.calls > 0 ? Math.round(group.totalDurationMs / group.calls) : 0;
    const avgMicros = group.calls > 0 ? Math.round(group.micros / group.calls) : 0;
    const detail: Record<string, unknown> = {
      calls: group.calls,
      tokens: group.inputTokens + group.outputTokens,
      inputTokens: group.inputTokens,
      outputTokens: group.outputTokens,
      cacheReadTokens: group.cacheReadTokens,
      objectives: group.objectives.size,
      okCalls: group.okCalls,
      failedCalls: group.failedCalls,
      failedRate,
      avgDurationMs: avgDuration,
      totalDurationMs: group.totalDurationMs,
      ...(metric === 'tools'
        ? {}
        : { usd, avgCostPerCallUsd: roundUsd(microsToUsd(avgMicros)) }),
    };
    entries.push({
      key: group.key,
      value: metric === 'tools' ? group.calls : usd,
      detail,
    });
  }
  entries.sort(compareTopEntries);
  return Object.freeze(entries.slice(0, clampTopLimit(limit, maxLimit)));
}

/** True when a string names a supported top dimension. */
export function isTopMetric(value: unknown): value is TopMetric {
  return typeof value === 'string' && (TOP_METRIC_LIST as readonly string[]).includes(value);
}
