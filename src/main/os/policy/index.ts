/**
 * SelfImpulse OS — policy barrel
 *
 * The permission layer's public surface: level algebra, the decision
 * engine, the approval lifecycle, provenance ledgers, injection defence
 * and the per-space tool policy registry with its curated seeds. Contract
 * types (PolicyLevel, PolicyCheckInput, …) stay importable from
 * `@/main/os/policy/types` — the binding contract file.
 */
export { LEVEL_ORDER, escalate, strengthFor, isExternalLevel, isAutoLevel, isRefusalLevel, levelIndex } from "./levels";
export type { EscalationOutcome } from "./levels";
export { PolicyEngine } from "./engine";
export type { PolicyEngineOpts, ToolPolicyRow, ToolPolicyTable, ToolPolicySource } from "./engine";
export {
  ApprovalLifecycle,
  buildApprovalDraft,
  canonicalJson,
  hashArgs,
  AUDIT_ACTION_APPROVAL_CONSUMED,
} from "./approval";
export type { ApprovalLifecycleOpts, ApprovalDecision } from "./approval";
export {
  ProvenanceBuilder,
  userLedger,
  agentLedger,
  scanArgsForUntrusted,
  untrustedTags,
  hasUntrustedProvenance,
  isTrustedOrigin,
  TRUSTED_ORIGINS,
} from "./provenance";
export { InjectionScanner, firstBlocking, severityFor, wrapUntrusted, isUntrustedOrigin } from "./injection";
export type {
  InjectionFinding,
  InjectionKind,
  InjectionSeverity,
  InjectionPattern,
  ContentOrigin,
  UntrustedSource,
} from "./injection";
export { ToolPolicyRegistry, HOME_POLICY_SEED, DESK_POLICY_SEED, seedFor } from "./registry";
export type { ToolPolicyRegistration } from "./registry";
