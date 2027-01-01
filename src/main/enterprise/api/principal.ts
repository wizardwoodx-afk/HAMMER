/**
 * SelfImpulse Enterprise Agent Platform
 * src/api/principal.ts
 *
 * Transport-level principal: resolved from SSO (SAML/OIDC) or from an
 * inbound A2A delegation assertion. All operator API authorization
 * decisions use this — the API never trusts headers beyond the resolved
 * principal.
 */

export interface Principal {
  subjectId: string;
  tenantId: string;
  groups: readonly string[];
  /** MFA state, required for autonomy issuance and critical gates. */
  mfaVerified: boolean;
  authenticatedAtMs: number;
  channel: 'web' | 'api' | 'a2a-inbound';
}

/** Operator roles used by the route table. */
export const OPERATOR_ROLES = [
  'platform-admin',       // full operator control
  'security-admin',       // gates, revocations, shadow agents
  'compliance-officer',   // audit export, compliance scans
  'finops-analyst',       // cost allocation, budgets
  'workflow-operator',    // start/inspect workflows
] as const;

/** Roles allowed to decide HITL gates. */
export const GATE_DECIDER_ROLES: readonly string[] = ['platform-admin', 'security-admin', 'team-lead'];

/** Roles allowed to export audit records. */
export const AUDIT_EXPORT_ROLES: readonly string[] = ['platform-admin', 'compliance-officer'];

/** Roles allowed to kill agents. */
export const KILL_ROLES: readonly string[] = ['platform-admin', 'security-admin'];

/** MFA requirement for critical mutations. */
export function mfaSatisfied(principal: Principal, riskTier: 'low' | 'medium' | 'high' | 'critical'): boolean {
  if (riskTier === 'critical') return principal.mfaVerified;
  return true;
}
