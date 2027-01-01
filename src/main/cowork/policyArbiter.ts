import type { ActionModality, HumanInterventionRequest, SecurityPolicyRule } from './types'
import { SurfaceStreamer } from './surfaceProtocol'

export interface EvaluationResult {
  allowed: boolean;
  requiresHumanApproval: boolean;
  matchedRule?: SecurityPolicyRule;
  reason: string;
}

export class PolicyArbiter {
  private rules: SecurityPolicyRule[] = [];

  constructor(customRules?: SecurityPolicyRule[]) {
    if (customRules && customRules.length > 0) {
      this.rules = customRules;
    } else {
      this.rules = [
        {
          ruleId: 'block_credential_dump',
          description: 'Prevent dumping environment variables or credentials',
          modality: 'tool',
          targetPattern: '.*(env|secret|token|password|credential).*',
          effect: 'require_approval',
          riskScore: 0.95
        },
        {
          ruleId: 'quarantine_fs_root_deletion',
          description: 'Block recursive deletion of system roots',
          modality: 'tool',
          targetPattern: '.*rm\\s+-rf\\s+[/~].*',
          effect: 'deny',
          riskScore: 1.0
        },
        {
          ruleId: 'os_payment_gate',
          description: 'Require human confirmation for payment or checkout submission',
          modality: 'kinetic',
          targetPattern: '.*(pay|checkout|buy|submit_order).*',
          effect: 'require_approval',
          riskScore: 0.9
        }
      ];
    }
  }

  public registerRule(rule: SecurityPolicyRule): void {
    this.rules.unshift(rule);
  }

  public evaluateAction(
    modality: ActionModality,
    actionIdentifier: string,
    payload: Record<string, unknown>
  ): EvaluationResult {
    const combinedString = `${actionIdentifier} ${JSON.stringify(payload)}`.toLowerCase();
    const target = combinedString.slice(0, 4096);

    for (const rule of this.rules) {
      if (rule.modality === modality) {
        const regex = new RegExp(rule.targetPattern, 'i');
        if (regex.test(target)) {
          if (rule.effect === 'deny') {
            return {
              allowed: false,
              requiresHumanApproval: false,
              matchedRule: rule,
              reason: `Security Policy Violation: Denied by rule '${rule.ruleId}' (${rule.description})`
            };
          }

          if (rule.effect === 'require_approval') {
            return {
              allowed: false,
              requiresHumanApproval: true,
              matchedRule: rule,
              reason: `Intervention Required: Rule '${rule.ruleId}' requires human sign-off.`
            };
          }
        }
      }
    }

    // Non-matching rules, or a payload truncated before a pattern could see
    // the rest, must not become a default-allow. Only the genuinely
    // read-only 'cognitive' modality (reasoning) may pass without approval;
    // everything else — tool, kinetic, perception, surface — is effectful
    // or external-facing and is routed to Nomos/human approval. This makes
    // the arbiter fail closed alongside the Nomos gate rather than
    // bypassing it.
    if (modality !== 'cognitive') {
      return {
        allowed: false,
        requiresHumanApproval: true,
        reason: `No matching allow rule for "${modality}:${actionIdentifier}". Routed to Nomos/human approval — never allowed by default.`
      };
    }

    return {
      allowed: true,
      requiresHumanApproval: false,
      reason: 'Reasoning-only action passed all security assertions.'
    };
  }
}

export type InterventionApprover = (
  request: HumanInterventionRequest
) => Promise<{ approved: boolean; userInput?: Record<string, unknown>; reason?: string } | boolean> | { approved: boolean; userInput?: Record<string, unknown>; reason?: string } | boolean;

export class QuarantineGate {
  private pendingRequests: Map<string, {
    request: HumanInterventionRequest;
    resolve: (result: { approved: boolean; reason?: string; userInput?: Record<string, unknown> }) => void;
    timer?: NodeJS.Timeout;
  }> = new Map();

  private surfaceStreamer?: SurfaceStreamer;
  private approver?: InterventionApprover;
  private timeoutMs: number;

  /**
   * Three seconds was not a human approval window: the question a gated step
   * raises stays answerable for five minutes (`DEFAULT_TTL_MS` in
   * `approvals.ts`), so a gate on the old default refused every gated step
   * before a person could read it, and registering an approver changed nothing
   * a user could feel. Kept in the cowork layer rather than imported from
   * `approvals`, which would pull `store` into this module graph;
   * `agent/tools/coworkApproval.test.ts` pins the two against each other, and
   * fails if this default is set back to three seconds.
   */
  constructor(surfaceStreamer?: SurfaceStreamer, timeoutMs: number = 5 * 60 * 1000) {
    this.surfaceStreamer = surfaceStreamer;
    this.timeoutMs = timeoutMs;
  }

  public registerApprover(approver: InterventionApprover): void {
    this.approver = approver;
  }

  public async holdForIntervention(params: {
    sessionId: string;
    actionName: string;
    reason: string;
    riskScore: number;
    timeoutMs?: number;
    permissionMode?: HumanInterventionRequest['permissionMode'];
  }): Promise<{ approved: boolean; reason?: string; userInput?: Record<string, unknown> }> {
    // Fail closed immediately if no approver is registered
    if (!this.approver) {
      return {
        approved: false,
        reason: 'Quarantine hold refused: no human approver is registered to resolve interventions (missing UI wiring).'
      };
    }

    const requestId = `req_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

    const interventionReq: HumanInterventionRequest = {
      requestId,
      sessionId: params.sessionId,
      timestamp: Date.now(),
      reason: params.reason,
      component: {
        id: `approval_${requestId}`,
        componentType: 'approval_dialog',
        title: `Verification Required: ${params.actionName}`,
        description: params.reason,
        props: { riskScore: params.riskScore, actionName: params.actionName },
        requiresUserAction: true,
        actionOptions: [
          { id: 'confirm', label: 'Approve & Execute', intent: 'confirm' },
          { id: 'reject', label: 'Deny Action', intent: 'reject' }
        ]
      },
      resolved: false,
      permissionMode: params.permissionMode
    };

    if (this.surfaceStreamer) {
      this.surfaceStreamer.mountWidget(params.sessionId, interventionReq.component);
    }

    const timeoutDuration = params.timeoutMs ?? this.timeoutMs;

    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined;
      if (timeoutDuration > 0) {
        timer = setTimeout(() => {
          if (this.pendingRequests.has(requestId)) {
            this.pendingRequests.delete(requestId);
            interventionReq.resolved = true;
            interventionReq.resolutionDecision = 'rejected';
            resolve({
              approved: false,
              reason: `Quarantine hold refused: human intervention timed out after ${timeoutDuration}ms.`
            });
          }
        }, timeoutDuration);
      }

      this.pendingRequests.set(requestId, {
        request: interventionReq,
        resolve,
        timer
      });

      try {
        Promise.resolve(this.approver!(interventionReq))
          .then((res) => {
            if (timer) clearTimeout(timer);
            if (this.pendingRequests.has(requestId)) {
              this.pendingRequests.delete(requestId);
              interventionReq.resolved = true;
              if (typeof res === 'boolean') {
                interventionReq.resolutionDecision = res ? 'approved' : 'rejected';
                resolve({ approved: res, reason: res ? undefined : 'Refused by approver.' });
              } else {
                interventionReq.resolutionDecision = res.approved ? 'approved' : 'rejected';
                interventionReq.userInput = res.userInput;
                resolve({ approved: res.approved, reason: res.reason, userInput: res.userInput });
              }
            }
          })
          .catch((err) => {
            if (timer) clearTimeout(timer);
            if (this.pendingRequests.has(requestId)) {
              this.pendingRequests.delete(requestId);
              interventionReq.resolved = true;
              interventionReq.resolutionDecision = 'rejected';
              resolve({
                approved: false,
                reason: `Quarantine hold refused: approver error: ${err instanceof Error ? err.message : String(err)}`
              });
            }
          });
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pendingRequests.delete(requestId);
        resolve({
          approved: false,
          reason: `Quarantine hold refused: failed to invoke approver: ${err instanceof Error ? err.message : String(err)}`
        });
      }
    });
  }

  public resolveIntervention(requestId: string, decision: 'approved' | 'rejected', userInput?: Record<string, unknown>): boolean {
    const pending = this.pendingRequests.get(requestId);
    if (!pending) return false;

    if (pending.timer) clearTimeout(pending.timer);
    pending.request.resolved = true;
    pending.request.resolutionDecision = decision;
    pending.request.userInput = userInput;

    this.pendingRequests.delete(requestId);
    pending.resolve({
      approved: decision === 'approved',
      userInput,
      reason: decision === 'approved' ? undefined : 'Rejected via intervention resolution.'
    });
    return true;
  }
}
