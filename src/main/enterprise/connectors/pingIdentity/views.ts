/**
 * SelfImpulse Enterprise Agent Platform — Connector: pingIdentity
 * src/connectors/pingIdentity/views.ts
 *
 * Read-model analytics views over PingIdentity entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group PingUser rows by 'status' and count + sum numeric fields. */
export function pingUserGroupBy(rows: readonly Partial<import('./types.js').PingUser>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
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

/** Top-K PingUser rows by riskScore (descending). */
export function topPingUserByRiskScore(rows: readonly Partial<import('./types.js').PingUser>[], k: number): readonly Partial<import('./types.js').PingUser>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['riskScore'] ?? 0) - Number((a as unknown as Record<string, unknown>)['riskScore'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: PingUser rows where riskScore >= threshold. */
export function pingUserAboveThreshold(rows: readonly Partial<import('./types.js').PingUser>[], threshold: number): readonly Partial<import('./types.js').PingUser>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['riskScore'] ?? 0) >= threshold);
}

/** Summarize riskScore across all PingUser rows: total, average, min, max. */
export function pingUserSummary(rows: readonly Partial<import('./types.js').PingUser>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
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

/** Group TokenPolicy rows by 'policyId' and count + sum numeric fields. */
export function tokenPolicyGroupBy(rows: readonly Partial<import('./types.js').TokenPolicy>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['policyId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['tokenLifetimeSec'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K TokenPolicy rows by tokenLifetimeSec (descending). */
export function topTokenPolicyByTokenLifetimeSec(rows: readonly Partial<import('./types.js').TokenPolicy>[], k: number): readonly Partial<import('./types.js').TokenPolicy>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['tokenLifetimeSec'] ?? 0) - Number((a as unknown as Record<string, unknown>)['tokenLifetimeSec'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: TokenPolicy rows where tokenLifetimeSec >= threshold. */
export function tokenPolicyAboveThreshold(rows: readonly Partial<import('./types.js').TokenPolicy>[], threshold: number): readonly Partial<import('./types.js').TokenPolicy>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['tokenLifetimeSec'] ?? 0) >= threshold);
}

/** Summarize tokenLifetimeSec across all TokenPolicy rows: total, average, min, max. */
export function tokenPolicySummary(rows: readonly Partial<import('./types.js').TokenPolicy>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['tokenLifetimeSec'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

