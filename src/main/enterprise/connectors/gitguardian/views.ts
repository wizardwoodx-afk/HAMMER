/**
 * SelfImpulse Enterprise Agent Platform — Connector: gitguardian
 * src/connectors/gitguardian/views.ts
 *
 * Read-model analytics views over Gitguardian entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group SecretIncident rows by 'secretKind' and count + sum numeric fields. */
export function secretIncidentGroupBy(rows: readonly Partial<import('./types.js').SecretIncident>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['secretKind'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['occurrences'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K SecretIncident rows by occurrences (descending). */
export function topSecretIncidentByOccurrences(rows: readonly Partial<import('./types.js').SecretIncident>[], k: number): readonly Partial<import('./types.js').SecretIncident>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['occurrences'] ?? 0) - Number((a as unknown as Record<string, unknown>)['occurrences'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: SecretIncident rows where occurrences >= threshold. */
export function secretIncidentAboveThreshold(rows: readonly Partial<import('./types.js').SecretIncident>[], threshold: number): readonly Partial<import('./types.js').SecretIncident>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['occurrences'] ?? 0) >= threshold);
}

/** Summarize occurrences across all SecretIncident rows: total, average, min, max. */
export function secretIncidentSummary(rows: readonly Partial<import('./types.js').SecretIncident>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['occurrences'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group MonitoredRepo rows by 'repoId' and count + sum numeric fields. */
export function monitoredRepoGroupBy(rows: readonly Partial<import('./types.js').MonitoredRepo>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['repoId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['branchCoverage'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K MonitoredRepo rows by branchCoverage (descending). */
export function topMonitoredRepoByBranchCoverage(rows: readonly Partial<import('./types.js').MonitoredRepo>[], k: number): readonly Partial<import('./types.js').MonitoredRepo>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['branchCoverage'] ?? 0) - Number((a as unknown as Record<string, unknown>)['branchCoverage'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: MonitoredRepo rows where branchCoverage >= threshold. */
export function monitoredRepoAboveThreshold(rows: readonly Partial<import('./types.js').MonitoredRepo>[], threshold: number): readonly Partial<import('./types.js').MonitoredRepo>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['branchCoverage'] ?? 0) >= threshold);
}

/** Summarize branchCoverage across all MonitoredRepo rows: total, average, min, max. */
export function monitoredRepoSummary(rows: readonly Partial<import('./types.js').MonitoredRepo>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['branchCoverage'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

