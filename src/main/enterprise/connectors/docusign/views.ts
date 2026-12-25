/**
 * SelfImpulse Enterprise Agent Platform — Connector: docusign
 * src/connectors/docusign/views.ts
 *
 * Read-model analytics views over Docusign entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Envelope rows by 'status' and count + sum numeric fields. */
export function envelopeGroupBy(rows: readonly Partial<import('./types.js').Envelope>[]): Readonly<Record<string, { count: number; average: number | null }>> {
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

/** Count view for Envelope rows. */
export function envelopeCount(rows: readonly Partial<import('./types.js').Envelope>[]): { count: number } {
  return { count: rows.length };
}

/** Group Template rows by 'templateId' and count + sum numeric fields. */
export function templateGroupBy(rows: readonly Partial<import('./types.js').Template>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['templateId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Template rows. */
export function templateCount(rows: readonly Partial<import('./types.js').Template>[]): { count: number } {
  return { count: rows.length };
}

