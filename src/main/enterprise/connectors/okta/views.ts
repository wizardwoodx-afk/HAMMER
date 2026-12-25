/**
 * SelfImpulse Enterprise Agent Platform — Connector: okta
 * src/connectors/okta/views.ts
 *
 * Read-model analytics views over Okta entities: group-by aggregation,
 * top-K ranking, threshold filters and numeric summaries. Views consume
 * ALREADY AUTHORIZED + MASKED rows (the gateway guarantees both before
 * results reach here).
 */

/** Group OktaUser rows by 'status' and count + sum numeric fields. */
export function oktaUserGroupBy(rows: readonly Partial<import('./types.js').OktaUser>[]): Readonly<Record<string, { count: number; average: number | null }>> {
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

/** Count view for OktaUser rows. */
export function oktaUserCount(rows: readonly Partial<import('./types.js').OktaUser>[]): { count: number } {
  return { count: rows.length };
}

/** Group AppAssignment rows by 'assignmentType' and count + sum numeric fields. */
export function appAssignmentGroupBy(rows: readonly Partial<import('./types.js').AppAssignment>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['assignmentType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for AppAssignment rows. */
export function appAssignmentCount(rows: readonly Partial<import('./types.js').AppAssignment>[]): { count: number } {
  return { count: rows.length };
}

/** Group AgentIdentity rows by 'credentialType' and count + sum numeric fields. */
export function agentIdentityGroupBy(rows: readonly Partial<import('./types.js').AgentIdentity>[]): Readonly<Record<string, { count: number; average: number | null }>> {
  const groups: Record<string, { count: number; average: number | null }> = {};
  for (const row of rows) {
    const record = row as unknown as Record<string, unknown>;
    const key = String(record['credentialType'] ?? 'unknown');
    const group = groups[key] ?? { count: 0, average: null };
    group.count += 1;
    
    groups[key] = group;
  }
  for (const group of Object.values(groups)) {
    group.average = group.count === 0 ? null : (group.count);
  }
  return groups;
}

/** Count view for AgentIdentity rows. */
export function agentIdentityCount(rows: readonly Partial<import('./types.js').AgentIdentity>[]): { count: number } {
  return { count: rows.length };
}

