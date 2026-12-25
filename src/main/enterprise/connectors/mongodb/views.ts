/**
 * SelfImpulse Enterprise Agent Platform — Connector: mongodb
 * src/connectors/mongodb/views.ts
 *
 * Read-model analytics views over Mongodb entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Collection rows by 'collectionId' and count + sum numeric fields. */
export function collectionGroupBy(rows: readonly Partial<import('./types.js').Collection>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['collectionId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['documentCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Collection rows by documentCount (descending). */
export function topCollectionByDocumentCount(rows: readonly Partial<import('./types.js').Collection>[], k: number): readonly Partial<import('./types.js').Collection>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['documentCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['documentCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Collection rows where documentCount >= threshold. */
export function collectionAboveThreshold(rows: readonly Partial<import('./types.js').Collection>[], threshold: number): readonly Partial<import('./types.js').Collection>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['documentCount'] ?? 0) >= threshold);
}

/** Summarize documentCount across all Collection rows: total, average, min, max. */
export function collectionSummary(rows: readonly Partial<import('./types.js').Collection>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['documentCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Document rows by 'documentId' and count + sum numeric fields. */
export function documentGroupBy(rows: readonly Partial<import('./types.js').Document>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['documentId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['version'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Document rows by version (descending). */
export function topDocumentByVersion(rows: readonly Partial<import('./types.js').Document>[], k: number): readonly Partial<import('./types.js').Document>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['version'] ?? 0) - Number((a as unknown as Record<string, unknown>)['version'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Document rows where version >= threshold. */
export function documentAboveThreshold(rows: readonly Partial<import('./types.js').Document>[], threshold: number): readonly Partial<import('./types.js').Document>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['version'] ?? 0) >= threshold);
}

/** Summarize version across all Document rows: total, average, min, max. */
export function documentSummary(rows: readonly Partial<import('./types.js').Document>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['version'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

