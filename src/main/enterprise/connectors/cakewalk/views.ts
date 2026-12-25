/**
 * SelfImpulse Enterprise Agent Platform — Connector: cakewalk
 * src/connectors/cakewalk/views.ts
 *
 * Read-model analytics views over Cakewalk entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group AgentPolicy rows by 'policyId' and count + sum numeric fields. */
export function agentPolicyGroupBy(rows: readonly Partial<import('./types.js').AgentPolicy>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['policyId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['anomalyAlerts'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AgentPolicy rows by anomalyAlerts (descending). */
export function topAgentPolicyByAnomalyAlerts(rows: readonly Partial<import('./types.js').AgentPolicy>[], k: number): readonly Partial<import('./types.js').AgentPolicy>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['anomalyAlerts'] ?? 0) - Number((a as unknown as Record<string, unknown>)['anomalyAlerts'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AgentPolicy rows where anomalyAlerts >= threshold. */
export function agentPolicyAboveThreshold(rows: readonly Partial<import('./types.js').AgentPolicy>[], threshold: number): readonly Partial<import('./types.js').AgentPolicy>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['anomalyAlerts'] ?? 0) >= threshold);
}

/** Summarize anomalyAlerts across all AgentPolicy rows: total, average, min, max. */
export function agentPolicySummary(rows: readonly Partial<import('./types.js').AgentPolicy>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['anomalyAlerts'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group AccessEvent rows by 'eventId' and count + sum numeric fields. */
export function accessEventGroupBy(rows: readonly Partial<import('./types.js').AccessEvent>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['eventId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['riskScore'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K AccessEvent rows by riskScore (descending). */
export function topAccessEventByRiskScore(rows: readonly Partial<import('./types.js').AccessEvent>[], k: number): readonly Partial<import('./types.js').AccessEvent>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['riskScore'] ?? 0) - Number((a as unknown as Record<string, unknown>)['riskScore'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: AccessEvent rows where riskScore >= threshold. */
export function accessEventAboveThreshold(rows: readonly Partial<import('./types.js').AccessEvent>[], threshold: number): readonly Partial<import('./types.js').AccessEvent>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['riskScore'] ?? 0) >= threshold);
}

/** Summarize riskScore across all AccessEvent rows: total, average, min, max. */
export function accessEventSummary(rows: readonly Partial<import('./types.js').AccessEvent>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['riskScore'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

