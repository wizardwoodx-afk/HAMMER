/**
 * SelfImpulse Enterprise Agent Platform — Connector: slack
 * src/connectors/slack/views.ts
 *
 * Read-model analytics views over Slack entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group Channel rows by 'channelId' and count + sum numeric fields. */
export function channelGroupBy(rows: readonly Partial<import('./types.js').Channel>[]): Readonly<Record<string, { count: number; sum: number; average: number | null }>> {
  const groups: Record<string, { count: number; sum: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['channelId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, sum: 0, average: null };
    group.count += 1;
    group.sum += Number(record['memberCount'] ?? 0);
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.sum / group.count);
  }
  return groups;
}

/** Top-K Channel rows by memberCount (descending). */
export function topChannelByMemberCount(rows: readonly Partial<import('./types.js').Channel>[], k: number): readonly Partial<import('./types.js').Channel>[] {
  return [...rows]
    .sort((a, b) => Number((b as unknown as Record<string, unknown>)['memberCount'] ?? 0) - Number((a as unknown as Record<string, unknown>)['memberCount'] ?? 0))
    .slice(0, Math.max(0, k));
}

/** Threshold filter: Channel rows where memberCount >= threshold. */
export function channelAboveThreshold(rows: readonly Partial<import('./types.js').Channel>[], threshold: number): readonly Partial<import('./types.js').Channel>[] {
  return rows.filter((row) => Number((row as unknown as Record<string, unknown>)['memberCount'] ?? 0) >= threshold);
}

/** Summarize memberCount across all Channel rows: total, average, min, max. */
export function channelSummary(rows: readonly Partial<import('./types.js').Channel>[]): { count: number; total: number; average: number | null; min: number | null; max: number | null } {
  if (rows.length === 0) return { count: 0, total: 0, average: null, min: null, max: null };
  const values = rows.map((row) => Number((row as unknown as Record<string, unknown>)['memberCount'] ?? 0));
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: rows.length,
    total: Math.round(total * 100) / 100,
    average: Math.round((total / rows.length) * 100) / 100,
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

/** Group Message rows by 'messageId' and count + sum numeric fields. */
export function messageGroupBy(rows: readonly Partial<import('./types.js').Message>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['messageId'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for Message rows. */
export function messageCount(rows: readonly Partial<import('./types.js').Message>[]): { count: number } {
  return { count: rows.length };
}

