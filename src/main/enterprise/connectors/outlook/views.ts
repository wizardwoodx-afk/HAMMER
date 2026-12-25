/**
 * SelfImpulse Enterprise Agent Platform — Connector: outlook
 * src/connectors/outlook/views.ts
 *
 * Read-model analytics views over Outlook entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Mail rows by 'mailId' and count + sum numeric fields. */
export function mailGroupBy(rows: readonly Partial<import('./types.js').Mail>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['mailId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Mail rows. */
export function mailCount(rows: readonly Partial<import('./types.js').Mail>[]): { count: number } {
  return { count: rows.length };
}

/** Group Event rows by 'eventId' and count + sum numeric fields. */
export function eventGroupBy(rows: readonly Partial<import('./types.js').Event>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['eventId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Event rows. */
export function eventCount(rows: readonly Partial<import('./types.js').Event>[]): { count: number } {
  return { count: rows.length };
}

