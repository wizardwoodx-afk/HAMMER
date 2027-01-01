/**
 * SelfImpulse Enterprise Agent Platform — Connector: sharepoint
 * src/connectors/sharepoint/views.ts
 *
 * Read-model analytics views over Sharepoint entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Site rows by 'ownerGroup' and count + sum numeric fields. */
export function siteGroupBy(rows: readonly Partial<import('./types.js').Site>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['ownerGroup'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Site rows. */
export function siteCount(rows: readonly Partial<import('./types.js').Site>[]): { count: number } {
  return { count: rows.length };
}

/** Group ListItem rows by 'status' and count + sum numeric fields. */
export function listItemGroupBy(rows: readonly Partial<import('./types.js').ListItem>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['status'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for ListItem rows. */
export function listItemCount(rows: readonly Partial<import('./types.js').ListItem>[]): { count: number } {
  return { count: rows.length };
}

