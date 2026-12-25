/**
 * SelfImpulse Enterprise Agent Platform
 * src/agents/company.ts
 *
 * Ready-made company: the org chart of sub-agents the main orchestrator
 * can instantiate. CEO -> C-suite -> department leads -> specialists,
 * with a routing function mapping objectives to the best-fitting role
 * (the "who should handle this" decision made deterministic).
 */

import { ROLE_CATALOG, getRole, roleCanUseTool, type AgentRoleDefinition } from './roles.js';

/** A node in the company tree. */
export interface CompanyNode {
  role: AgentRoleDefinition;
  children: readonly CompanyNode[];
}

/** Build the org tree from the role catalog. */
export function buildCompany(): CompanyNode {
  const byParent = new Map<string, AgentRoleDefinition[]>();
  for (const role of ROLE_CATALOG) {
    if (role.reportsTo === 'board') continue;
    const list = byParent.get(role.reportsTo) ?? [];
    list.push(role);
    byParent.set(role.reportsTo, list);
  }
  const build = (role: AgentRoleDefinition): CompanyNode => ({
    role,
    children: (byParent.get(role.roleId) ?? []).map(build),
  });
  const ceo = getRole('ceo') as AgentRoleDefinition;
  return { role: ceo, children: (byParent.get('ceo') ?? []).map(build) };
}

/** The org tree with CEO at root. */
export const COMPANY: CompanyNode = buildCompany();

/** Flatten the tree depth-first. */
export function flatten(node: CompanyNode = COMPANY): readonly AgentRoleDefinition[] {
  const out: AgentRoleDefinition[] = [node.role];
  for (const child of node.children) out.push(...flatten(child));
  return out;
}

/** Department charters: the objective keywords each department owns. */
const DEPARTMENT_CHARTERS: Readonly<Record<string, readonly string[]>> = {
  Executive: ['strategy', 'company', 'board', 'objective'],
  Finance: ['invoice', 'reconciliation', 'ledger', 'payment', 'tax', 'expense', 'treasury', 'refund', 'ar ', 'ap ', 'journal'],
  Security: ['security', 'incident', 'vulnerability', 'patch', 'secret', 'access review', 'breach', 'phishing', 'soar'],
  Engineering: ['deploy', 'release', 'sre', 'reliability', 'pipeline', 'sandbox', 'performance', 'roll back'],
  Data: ['data', 'pipeline', 'warehouse', 'stream', 'kafka', 'etl', 'quality', 'table', 'query'],
  Legal: ['contract', 'clause', 'compliance', 'gdpr', 'dpa', 'dpia', 'litigation', 'ip '],
  HR: ['onboarding', 'offboarding', 'worker', 'candidate', 'requisition', 'attrition'],
  Revenue: ['lead', 'deal', 'opportunity', 'churn', 'renewal', 'pipeline'],
  Support: ['ticket', 'customer', 'escalation', 'complaint'],
  ITOps: ['triage', 'asset', 'ci ', 'cmdb'],
  Ops: ['procurement', 'supplier', 'knowledge base'],
};

/**
 * Route an objective to the best-fitting role: deterministic keyword
 * scoring over department charters, then the most senior matching role.
 */
export function routeObjective(objective: string): AgentRoleDefinition {
  const text = objective.toLowerCase();
  let bestDepartment = 'Executive';
  let bestScore = 0;
  for (const [department, keywords] of Object.entries(DEPARTMENT_CHARTERS)) {
    let score = 0;
    for (const keyword of keywords) {
      if (text.includes(keyword)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestDepartment = department;
    }
  }
  const inDepartment = ROLE_CATALOG.filter((role) => role.department === bestDepartment);
  if (inDepartment.length === 0) return getRole('ceo') as AgentRoleDefinition;
  // Prefer the first (most senior) role unless a more specific one matches
  // by its own tool scopes.
  const specific = inDepartment.find((role) => role.tools.some((t) => text.includes(t.split('.')[0])));
  return specific ?? inDepartment[0];
}

/** Verify the company tree is well-formed: single root, no cycles. */
export function companyWellFormed(): { ok: boolean; issues: readonly string[] } {
  const issues: string[] = [];
  const seen = new Set<string>();
  const visit = (node: CompanyNode, path: readonly string[]): void => {
    if (path.includes(node.role.roleId)) {
      issues.push(`cycle at ${node.role.roleId}`);
      return;
    }
    if (seen.has(node.role.roleId)) {
      issues.push(`role appears twice: ${node.role.roleId}`);
    }
    seen.add(node.role.roleId);
    for (const child of node.children) visit(child, [...path, node.role.roleId]);
  };
  visit(COMPANY, []);
  const orphans = ROLE_CATALOG.filter((role) => role.reportsTo !== 'board' && !seen.has(role.roleId));
  for (const orphan of orphans) issues.push(`orphan role: ${orphan.roleId}`);
  return { ok: issues.length === 0, issues };
}

/** Staffing plan: which roles to pre-warm for a given workload mix. */
export function staffingPlan(workload: { finance: number; security: number; support: number; engineering: number }): readonly string[] {
  const plan: string[] = [];
  for (let i = 0; i < Math.max(1, workload.finance); i++) plan.push('recon-analyst', 'invoice-matcher');
  for (let i = 0; i < Math.max(1, workload.security); i++) plan.push('soc-analyst', 'shadow-agent-hunter');
  for (let i = 0; i < Math.max(1, workload.support); i++) plan.push('cs-agent', 'ticket-triage');
  for (let i = 0; i < Math.max(1, workload.engineering); i++) plan.push('sre-oncall', 'data-engineer');
  return plan;
}

/** Export the routing table (docs / governance review). */
export function routingTable(): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [department, keywords] of Object.entries(DEPARTMENT_CHARTERS)) {
    out[department] = keywords.join(', ');
  }
  return out;
}

/** Verify a role's tool scopes are all registered connector prefixes. */
export function roleScopesValid(knownConnectors: readonly string[], role: AgentRoleDefinition): boolean {
  return role.tools.every((scope) => {
    if (scope === '*') return true;
    const connectorId = scope.split('.')[0];
    return knownConnectors.includes(connectorId);
  });
}

/** Re-export roleCanUseTool for the spawner. */
export { roleCanUseTool };
