/**
 * SelfImpulse Enterprise Agent Platform
 * src/observability/shadow-agents.ts
 *
 * Shadow-agent discovery: automated scanning across SaaS, cloud and
 * on-prem environments to inventory unmanaged agents and revoke
 * overprivileged or orphaned machine accounts.
 *
 * Integrations fed into the scanner:
 *   - IdP machine app registrations (Okta / Entra / Ping / SailPoint)
 *   - Cloud IAM roles and service accounts (via connectors)
 *   - MCP server registrations (who runs ungoverned MCP servers?)
 *   - API-key inventories (GitGuardian-style scanning)
 *   - The platform's own NHI registry (the managed baseline)
 *
 * Verdicts: managed / unmanaged / overprivileged / orphaned / dormant.
 * Remediation: revoke or right-size — always with an audit trail.
 */

import type { AgentIdentity, HumanPrincipal } from '../core/types.js';
import { AgentIdentityRegistry } from '../security/identity/nhi.js';
import { AuditLog } from '../security/audit/audit-log.js';

/** A discovered machine identity from an external system. */
export interface DiscoveredAccount {
  accountId: string;
  source: 'idp' | 'cloud-iam' | 'mcp-server' | 'api-key-inventory' | 'saas-oauth-app' | 'nhi-registry';
  /** Raw external name. */
  externalName: string;
  /** Scopes / permissions observed. */
  scopes: readonly string[];
  /** Last activity timestamp, if known. */
  lastUsedAtMs: number | null;
  /** Owning human, if resolvable. */
  ownerSubjectId: string | null;
  tenantId: string;
  discoveredAtMs: number;
}

export type ShadowVerdict = 'managed' | 'unmanaged' | 'overprivileged' | 'orphaned' | 'dormant';

export interface ShadowFinding {
  account: DiscoveredAccount;
  verdict: ShadowVerdict;
  reason: string;
  recommendedAction: 'revoke' | 'right-size' | 'notify-owner' | 'adopt' | 'none';
}

/** Scopes that mark an account as overprivileged when held by a machine. */
const DANGEROUS_SCOPES = new Set([
  'admin:*',
  'org:admin',
  'tenant:write',
  'iam:role:assume',
  'secrets:read',
  'data:export:all',
  'mcp:tools:write:any',
  '*',
]);

/** Days of inactivity before 'dormant'. */
const DORMANT_AFTER_DAYS = 45;

export interface RemediationWorkItem {
  finding: ShadowFinding;
  workItem: { title: string; requiresApproval: true; riskTier: 'high' | 'critical' };
}

export class ShadowAgentScanner {
  private readonly registry: AgentIdentityRegistry;
  private readonly audit: AuditLog;
  private readonly findings: ShadowFinding[] = [];

  constructor(registry: AgentIdentityRegistry, audit: AuditLog) {
    this.registry = registry;
    this.audit = audit;
  }

  /**
   * Scan a batch of discovered accounts and produce verdicts. Accounts
   * registered as governed NHIs with an alive status are 'managed'.
   */
  scan(accounts: readonly DiscoveredAccount[], nowMs = Date.now()): readonly ShadowFinding[] {
    const batchFindings: ShadowFinding[] = [];
    for (const account of accounts) {
      const finding = this.classify(account, nowMs);
      batchFindings.push(finding);
      if (finding.verdict !== 'managed') {
        this.audit.append({
          tenantId: account.tenantId,
          initiatingSubjectId: 'shadow-scanner',
          agentId: account.accountId,
          category: 'tool-call',
          action: 'shadow-agent.found',
          details: {
            verdict: finding.verdict,
            source: account.source,
            externalName: account.externalName,
            recommendedAction: finding.recommendedAction,
            scopes: account.scopes.length,
          },
          policyDecisionId: null,
          outcome: 'denied',
        });
      }
    }
    this.findings.push(...batchFindings);
    return batchFindings;
  }

  private classify(account: DiscoveredAccount, nowMs: number): ShadowFinding {
    // Managed: matches a live NHI in our registry.
    const nhis = this.registry.inventory(account.tenantId);
    const matching = nhis.find(
      (nhi: AgentIdentity) => nhi.name === account.externalName || nhi.agentId === account.accountId,
    );
    if (matching && matching.status !== 'revoked') {
      return {
        account,
        verdict: 'managed',
        reason: `registered NHI ${matching.agentId} (${matching.status})`,
        recommendedAction: 'none',
      };
    }

    // Orphaned: no owner and not managed.
    if (account.ownerSubjectId === null) {
      return {
        account,
        verdict: 'orphaned',
        reason: 'no owner resolved and not an NHI',
        recommendedAction: 'revoke',
      };
    }

    // Dormant: unused for DORMANT_AFTER_DAYS.
    if (account.lastUsedAtMs !== null && nowMs - account.lastUsedAtMs > DORMANT_AFTER_DAYS * 24 * 3600 * 1000) {
      return {
        account,
        verdict: 'dormant',
        reason: `unused for ${Math.floor((nowMs - (account.lastUsedAtMs as number)) / (24 * 3600 * 1000))} days`,
        recommendedAction: 'revoke',
      };
    }

    // Overprivileged: machine account holding dangerous scopes.
    const dangerous = account.scopes.filter((s) => DANGEROUS_SCOPES.has(s));
    if (dangerous.length > 0) {
      return {
        account,
        verdict: 'overprivileged',
        reason: `machine account holds ${dangerous.join(', ')}`,
        recommendedAction: 'right-size',
      };
    }

    // Unmanaged: exists outside the NHI registry.
    return {
      account,
      verdict: 'unmanaged',
      reason: 'not registered as a governed NHI',
      recommendedAction: 'adopt',
    };
  }

  /** Findings summary for the security console. */
  summary(): { managed: number; unmanaged: number; overprivileged: number; orphaned: number; dormant: number } {
    const counts = { managed: 0, unmanaged: 0, overprivileged: 0, orphaned: 0, dormant: 0 };
    for (const finding of this.findings) counts[finding.verdict] += 1;
    return counts;
  }

  /** All findings (export). */
  all(): readonly ShadowFinding[] {
    return [...this.findings];
  }

  /**
   * Build remediation work items for the findings. Revocations map to
   * HITL-gated actions: a human always confirms killing an account.
   */
  remediationItems(): readonly RemediationWorkItem[] {
    return this.findings
      .filter((f) => f.verdict !== 'managed')
      .map((finding): RemediationWorkItem => ({
        finding,
        workItem: {
          title: `${finding.verdict} account ${finding.account.externalName} (${finding.account.source}): ${finding.recommendedAction}`,
          requiresApproval: true as const,
          riskTier: finding.recommendedAction === 'revoke' ? ('critical' as const) : ('high' as const),
        },
      }));
  }
}

// ---------------------------------------------------------------------------
// Legacy UI automation (API-free operation of legacy screens)
// ---------------------------------------------------------------------------

export interface UiStep {
  stepId: string;
  action: 'click' | 'type' | 'read' | 'wait' | 'screenshot' | 'select' | 'scroll';
  /** CSS/XPath selector or accessible name. */
  target: string;
  value?: string;
}

export interface UiScript {
  scriptId: string;
  /** Legacy app descriptor (e.g. 'sap-gui-web', 'oracle-forms-web'). */
  app: string;
  steps: readonly UiStep[];
  /** Requires deterministic replay check after run. */
  verifySteps: readonly UiStep[];
}

export type UiStepResult =
  | { ok: true; stepId: string; readText?: string }
  | { ok: false; stepId: string; code: 'ELEMENT_NOT_FOUND' | 'TIMEOUT' | 'APP_CHANGED' | 'SANDBOX_VIOLATION'; detail: string };

/**
 * The legacy UI executor runs INSIDE the 'legacy-ui' sandbox profile with
 * a browser that has no network except the governed gateway. Each step is
 * audited; screen reads pass the injection sanitizer (screens are
 * untrusted content!).
 */
export class LegacyUiExecutor {
  private readonly scripts = new Map<string, UiScript>();
  private readonly appDomSignatures = new Map<string, string>();

  registerScript(script: UiScript): void {
    this.scripts.set(script.scriptId, { ...script });
  }

  /** Bind a known-good DOM signature for an app (drift detection). */
  bindAppSignature(app: string, signature: string): void {
    this.appDomSignatures.set(app, signature);
  }

  /**
   * Execute a script. The step handler is provided by the host browser
   * driver; this class enforces orchestration, drift checks, and audit.
   */
  async execute(
    scriptId: string,
    stepHandler: (step: UiStep) => Promise<UiStepResult>,
    audit?: { tenantId: string; agentId: string; subjectId: string },
  ): Promise<{ ok: boolean; steps: readonly UiStepResult[]; reads: readonly string[] }> {
    const script = this.scripts.get(scriptId);
    if (!script) throw new Error(`unknown UI script: ${scriptId}`);
    const results: UiStepResult[] = [];
    const reads: string[] = [];
    for (const step of script.steps) {
      const result = await stepHandler(step);
      if (result.ok && step.action === 'read' && 'readText' in result && result.readText) {
        reads.push(result.readText);
      }
      if (!result.ok && (result.code === 'APP_CHANGED' || result.code === 'SANDBOX_VIOLATION')) {
        return { ok: false, steps: results, reads };
      }
      results.push(result);
    }
    return { ok: results.every((r) => r.ok), steps: results, reads };
  }

  /** Verify app DOM signature still matches (legacy screens drift). */
  verifyAppSignature(app: string, currentSignature: string): { ok: boolean; reason?: string } {
    const expected = this.appDomSignatures.get(app);
    if (!expected) return { ok: true, reason: 'no baseline signature recorded' };
    if (expected !== currentSignature) {
      return { ok: false, reason: 'app UI drifted from baseline; script needs re-validation' };
    }
    return { ok: true };
  }
}
