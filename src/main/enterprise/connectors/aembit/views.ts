/**
 * SelfImpulse Enterprise Agent Platform — Connector: aembit
 * src/connectors/aembit/views.ts
 *
 * Read-model analytics views over Aembit entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Workload rows by 'identityType' and count + sum numeric fields. */
export function workloadGroupBy(rows: readonly Partial<import('./types.js').Workload>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['identityType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Workload rows. */
export function workloadCount(rows: readonly Partial<import('./types.js').Workload>[]): { count: number } {
  return { count: rows.length };
}

/** Group AccessPolicy rows by 'mode' and count + sum numeric fields. */
export function accessPolicyGroupBy(rows: readonly Partial<import('./types.js').AccessPolicy>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['mode'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for AccessPolicy rows. */
export function accessPolicyCount(rows: readonly Partial<import('./types.js').AccessPolicy>[]): { count: number } {
  return { count: rows.length };
}

