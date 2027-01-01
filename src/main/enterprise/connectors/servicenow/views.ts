/**
 * SelfImpulse Enterprise Agent Platform — Connector: servicenow
 * src/connectors/servicenow/views.ts
 *
 * Read-model analytics views over Servicenow entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Incident rows by 'priority' and count + sum numeric fields. */
export function incidentGroupBy(rows: readonly Partial<import('./types.js').Incident>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['priority'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['reassignmentCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Incident rows by reassignmentCount (descending). */
export function topIncidentByReassignmentCount(rows: readonly Partial<import('./types.js').Incident>[], k: number): readonly Partial<import('./types.js').Incident>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['reassignmentCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['reassignmentCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Incident rows where reassignmentCount >= threshold. */
export function incidentAboveThreshold(rows: readonly Partial<import('./types.js').Incident>[], threshold: number): readonly Partial<import('./types.js').Incident>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['reassignmentCount'] ?? 0) >= threshold);
}

/** Summarize reassignmentCount across all Incident rows: total, average, min, max. */
export function incidentSummary(rows: readonly Partial<import('./types.js').Incident>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['reassignmentCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group ChangeRequest rows by 'type' and count + sum numeric fields. */
export function changeRequestGroupBy(rows: readonly Partial<import('./types.js').ChangeRequest>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['type'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for ChangeRequest rows. */
export function changeRequestCount(rows: readonly Partial<import('./types.js').ChangeRequest>[]): { count: number } {
  return { count: rows.length };
}

/** Group Problem rows by 'problemId' and count + sum numeric fields. */
export function problemGroupBy(rows: readonly Partial<import('./types.js').Problem>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['problemId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Problem rows. */
export function problemCount(rows: readonly Partial<import('./types.js').Problem>[]): { count: number } {
  return { count: rows.length };
}

/** Group CmdbItem rows by 'class' and count + sum numeric fields. */
export function cmdbItemGroupBy(rows: readonly Partial<import('./types.js').CmdbItem>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['class'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for CmdbItem rows. */
export function cmdbItemCount(rows: readonly Partial<import('./types.js').CmdbItem>[]): { count: number } {
  return { count: rows.length };
}

