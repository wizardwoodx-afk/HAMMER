/**
 * SelfImpulse Enterprise Agent Platform — Connector: gdrive
 * src/connectors/gdrive/views.ts
 *
 * Read-model analytics views over Gdrive entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group File rows by 'mimeType' and count + sum numeric fields. */
export function fileGroupBy(rows: readonly Partial<import('./types.js').File>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['mimeType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['sizeBytes'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K File rows by sizeBytes (descending). */
export function topFileBySizeBytes(rows: readonly Partial<import('./types.js').File>[], k: number): readonly Partial<import('./types.js').File>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['sizeBytes'] ?? 0) - Number((a as unknown as Record<string, unknown>)['sizeBytes'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: File rows where sizeBytes >= threshold. */
export function fileAboveThreshold(rows: readonly Partial<import('./types.js').File>[], threshold: number): readonly Partial<import('./types.js').File>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['sizeBytes'] ?? 0) >= threshold);
}

/** Summarize sizeBytes across all File rows: total, average, min, max. */
export function fileSummary(rows: readonly Partial<import('./types.js').File>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['sizeBytes'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Folder rows by 'folderId' and count + sum numeric fields. */
export function folderGroupBy(rows: readonly Partial<import('./types.js').Folder>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['folderId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['fileCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Folder rows by fileCount (descending). */
export function topFolderByFileCount(rows: readonly Partial<import('./types.js').Folder>[], k: number): readonly Partial<import('./types.js').Folder>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['fileCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['fileCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Folder rows where fileCount >= threshold. */
export function folderAboveThreshold(rows: readonly Partial<import('./types.js').Folder>[], threshold: number): readonly Partial<import('./types.js').Folder>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['fileCount'] ?? 0) >= threshold);
}

/** Summarize fileCount across all Folder rows: total, average, min, max. */
export function folderSummary(rows: readonly Partial<import('./types.js').Folder>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['fileCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

