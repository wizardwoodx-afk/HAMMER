/**
 * Decision explanation: every authorization decision renders as a
 * human-readable explanation for the approval card, the timeline, and the
 * audit export. Explanations never leak paths from outside granted scope.
 */

import type { AuthorizationDecision, OperationClass, PlanContract, ResourceTarget, RiskClass } from "@co-think/contracts";
import { describeTargets, riskLabel, riskSummary } from "@co-think/contracts";

export interface DecisionExplanation {
  readonly headline: string;
  readonly body: readonly string[];
  readonly riskLabel: string;
  readonly riskSummary: string;
  readonly targets: readonly string[];
  readonly requirements: readonly string[];
  readonly policyVersion: number;
}

export function explainDecision(input: {
  toolId: string;
  risk: RiskClass;
  operations: readonly OperationClass[];
  targets: readonly ResourceTarget[];
  decision: AuthorizationDecision;
  contract: PlanContract;
}): DecisionExplanation {
  const targets = describeTargets(input.targets).length > 0 ? describeTargets(input.targets).split("; ") : [];
  const base: DecisionExplanation = {
    headline: "",
    body: [],
    riskLabel: riskLabel(input.risk),
    riskSummary: riskSummary(input.risk),
    targets,
    requirements: [],
    policyVersion: input.decision.policyVersion,
  };

  switch (input.decision.kind) {
    case "allow":
      return {
        ...base,
        headline: `Allowed: ${input.toolId}`,
        body: [
          `This ${riskLabel(input.risk).toLowerCase()} action runs automatically because it is inside the approved scope.`,
          input.decision.reason,
        ],
        requirements: [],
      };
    case "allow-with-approval":
      return {
        ...base,
        headline: `Approval required: ${input.toolId}`,
        body: [
          input.decision.reason,
          "Review the exact target and content below. Approval binds to this exact version of the action; any change requires re-approval.",
        ],
        requirements: ["Explicit approval of the exact target and content", ...(input.risk === "destructive" ? ["Step-up confirmation in settings is enabled"] : [])],
      };
    case "deny":
      return {
        ...base,
        headline: `Blocked: ${input.toolId}`,
        body: [humanDenialReason(input.decision.code, input.decision.reason), "Nothing was executed."],
        requirements: denialRequirements(input.decision.code),
      };
  }
}

function humanDenialReason(code: string, reason: string): string {
  switch (code) {
    case "policy/no-grant":
      return "The path is outside the folders you granted for this task.";
    case "policy/grant-revoked":
      return "Permission for that folder was revoked.";
    case "policy/scope-exceeded":
      return "The folder permission does not cover this operation.";
    case "policy/path-escapes-root":
      return "The path failed the containment check (traversal or symlink escape).";
    case "policy/operation-not-allowed":
      return "That operation is not available in this release.";
    case "policy/network-denied":
      return "Network access is disabled for this action.";
    case "policy/ssrf-blocked":
      return "The address resolves to a private network location and is blocked.";
    case "policy/contract-violation":
      return "The action is outside the plan contract you approved.";
    case "policy/step-up-required":
      return "This destructive action is denied by default. Enable step-up approval in settings after review.";
    default:
      return "The action is not allowed by the current permissions.";
  }
}

function denialRequirements(code: string): readonly string[] {
  switch (code) {
    case "policy/no-grant":
    case "policy/scope-exceeded":
      return ["Grant the folder with the required operations, or edit the plan"];
    case "policy/contract-violation":
      return ["Update the plan contract with explicit user consent"];
    case "policy/network-denied":
      return ["Enable network fetch in data policy settings, then re-approve the plan"];
    case "policy/step-up-required":
      return ["Enable step-up mode for destructive operations (not recommended by default)"];
    default:
      return [];
  }
}

/** One-line summary for compact timeline rows. */
export function decisionSummaryLine(input: { toolId: string; decision: AuthorizationDecision }): string {
  switch (input.decision.kind) {
    case "allow":
      return `✓ ran ${input.toolId} (in scope)`;
    case "allow-with-approval":
      return `⏸ ${input.toolId} waits for your approval`;
    case "deny":
      return `⛔ ${input.toolId} blocked: ${humanDenialReason(input.decision.code, input.decision.reason)}`;
  }
}
