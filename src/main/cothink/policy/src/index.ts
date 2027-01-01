/**
 * @co-think/policy — permissions, risk, approvals, path and network guards.
 *
 * The policy layer is deterministic code outside the LLM. It owns grants,
 * capabilities, approval binding, path canonicalization, network/SSRF
 * guards, redaction, and loop detection.
 */

export * from "./path-policy.js";
export * from "./grants.js";
export * from "./network-policy.js";
export * from "./authorize.js";
export * from "./approval-broker.js";
export * from "./redaction.js";
export * from "./loop-detector.js";
export * from "./contract-service.js";
export * from "./audit-log.js";
export * from "./trust-scanner.js";
export * from "./decision-explain.js";
export * from "./network-guard.js";
export * from "./quotas.js";
export {
  contractFromPlan,
  diffContracts,
  DEFAULT_APPROVAL_POLICY_SETTINGS,
  ApprovalPolicySettingsSchema,
} from "@co-think/contracts";
export type { ApprovalPolicySettings, PlanContract } from "@co-think/contracts";
