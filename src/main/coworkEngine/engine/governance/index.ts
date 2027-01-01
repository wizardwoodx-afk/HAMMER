// Governance & Security Core — public barrel and composition (Spec §3.4 F4).
/**
 * The governance module's public surface. The composition root
 * (`runtime/`) and the service shell import exclusively from here.
 *
 * {@link createGovernance} wires the full stack from one dependency bundle:
 *
 * ```text
 * PolicyEngine ── parse cache ── PolicyStore
 *      ▲
 * PermissionGateImpl ── session rules (fast path)
 *      │  ├── RedactionService ── RedactionVaultStore (reversible mapping)
 *      │  ├── ApprovalStore (question/answer audit records)
 *      │  ├── UserPromptPort (human round trip, timeout-guarded)
 *      │  └── GovernanceEvents (permission.*, policy.evaluated, …)
 * InjectionDetector ── GovernanceEvents (injection.suspected)
 * EgressGuard ── guardFetch(HostNet)
 * AuditService ── chain verification + redacted evidence bundles
 * ```
 */

import type { GovernanceDeps } from "./types";
import { PolicyEngine } from "./policy/engine";
import { RedactionService } from "./redact";
import { InjectionDetector } from "./injection";
import { EgressGuard } from "./egress";
import { PermissionGateImpl } from "./gate";
import { SessionRules } from "./sessionRules";
import { AuditService } from "./audit";

// -- ports, deps, shared vocabulary -------------------------------------------
export type {
  GovernanceEvents,
  UserPromptPort,
  PrincipalResolver,
  GovernanceDeps,
  PolicyVerdict,
  RedactionSurface,
  InjectionSource,
  InjectionAction,
} from "./types";
export { noopGovernanceEvents, governanceEventsFrom } from "./types";

// -- policy DSL ----------------------------------------------------------------
export type {
  PolicyDoc,
  RuleNode,
  RuleEffect,
  PolicyScope,
  ExprNode,
  PrimaryNode,
  CmpNode,
  InNode,
  MatchesNode,
  WithinNode,
  HasNode,
  ExistsNode,
  LiteralValue,
  SourcePos,
  SourceRange,
} from "./policy/ast";
export {
  ATTRIBUTE_NAMES,
  ARGS_PATH_PATTERN,
  isValidAttribute,
  ruleIdFor,
  formatLiteral,
  literalToDsl,
  listToDsl,
  primaryToDsl,
  exprToDsl,
  ruleToDsl,
  formatScope,
  policyHeaderLine,
} from "./policy/ast";
export type { Token, TokenKind } from "./policy/lexer";
export { tokenize, KEYWORDS, OPERATORS, formatExcerpt, escapeDslString, escapeRegexLiteral } from "./policy/lexer";
export { parsePolicy, describeToken } from "./policy/parser";
export type {
  PolicyInput,
  PolicyEvalResult,
} from "./policy/evaluator";
export {
  evaluatePolicy,
  evaluateRule,
  policyInputFor,
  resolveAttribute,
  matchesFull,
  insideWorkspace,
  normalizePath,
  joinPurePath,
  parsePurePath,
} from "./policy/evaluator";
export type { PolicyEngineDeps, PolicyEvaluation, PolicyHealthEntry, PolicyHealthReport } from "./policy/engine";
export { PolicyEngine } from "./policy/engine";
export type { SeedPolicy } from "./policy/builtins";
export { defaultPolicySources, workspaceScratchpadSource } from "./policy/builtins";

// -- gate, session rules, consequences --------------------------------------------
export type { GateConfig, PermissionGateImplDeps } from "./gate";
export { PermissionGateImpl, DEFAULT_PROMPT_TIMEOUT_MS, alwaysRuleSource } from "./gate";
export type { SessionRule } from "./sessionRules";
export { SessionRules, deriveArgPattern } from "./sessionRules";
export type { ConsequenceDetail, SeedResult } from "./builtins";
export { consequencePhrase, seedDefaultPolicies, defaultEgressConfig, DEFAULT_EGRESS_HOSTS } from "./builtins";

// -- redaction -----------------------------------------------------------------------
export type {
  RedactionPattern,
  RedactionSeverity,
  RedactionResult,
  RedactionStats,
  RedactionDeps,
} from "./redact";
export {
  REDACTION_PATTERNS,
  RedactionService,
  collectMatches,
  redactionStatsFor,
  runCatalogSelfTest,
  luhnValid,
  shannonEntropyBits,
  isFilenameLike,
} from "./redact";

// -- injection detection ----------------------------------------------------------------
export type { InjectionContext, InjectionAnalysis, InjectionMarker, InjectionDeps } from "./injection";
export {
  InjectionDetector,
  INJECTION_MARKERS,
  INJECTION_WARN_THRESHOLD,
  INJECTION_QUARANTINE_THRESHOLD,
  extractMarkdownLinks,
  linkHostMismatches,
  quarantineNotice,
  runMarkerSelfTest,
} from "./injection";

// -- egress -------------------------------------------------------------------------------
export type { ParsedUrl, EgressConfig, EgressCheck } from "./egress";
export { EgressGuard, parseUrl, hostFromUrl, isLocalHost } from "./egress";

// -- audit ----------------------------------------------------------------------------------
export type { ChainVerification, ChainBreakReason, EvidenceEvent, EvidenceBundle, AuditDeps } from "./audit";
export { AuditService } from "./audit";

// -- hardening ---------------------------------------------------------------------------------
export type { SanitizeResult, ClampResult, SafeJsonParseResult } from "./security";
export {
  sanitizeControlChars,
  clampLength,
  assertNoNullBytes,
  safeJsonParse,
  utf8ByteLength,
  constantTimeEquals,
  isRedactionPlaceholder,
} from "./security";

// ---------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------

/** The wired governance stack returned by {@link createGovernance}. */
export interface Governance {
  /** The permission gate — hand this to the executor. */
  gate: PermissionGateImpl;
  /** Policy engine (evaluation, health checks, seeding, upserts). */
  policyEngine: PolicyEngine;
  /** Redaction service (tool args, observations, prompts, traces). */
  redaction: RedactionService;
  /** Prompt-injection detector (tool outputs, web content, files). */
  injection: InjectionDetector;
  /** Egress guard (wrap `host.net` with `egress.guardFetch(net)`). */
  egress: EgressGuard;
  /** Run-scoped "allow session" grants (the gate is the only writer). */
  sessionRules: SessionRules;
  /** Chain verification + evidence export. */
  audit: AuditService;
}

/**
 * Wire the full governance stack from a dependency bundle.
 *
 * @param deps - storage ports, crypto, clock, and optional event bridge /
 *   user prompt / principal resolver (see `GovernanceDeps`)
 * @returns the composed stack; `gate` is the piece the executor consumes
 * @example
 * ```ts
 * const gov = createGovernance({
 *   policyStore: storage.policies,
 *   approvalStore: storage.approvals,
 *   redactionVault: storage.redactionVault,
 *   crypto: host.crypto,
 *   clock: host.time,
 *   events: governanceEventsFrom({ permissionDenied: (p) => ui.toast(p) }),
 *   userPrompt: ipcUserPrompt,
 * });
 * await seedDefaultPolicies(gov.policyEngine, run.workspaceRoot);
 * const decision = await gov.gate.decide({ tool, args, runId, … });
 * ```
 */
export function createGovernance(deps: GovernanceDeps): Governance {
  const policyEngine = new PolicyEngine({ store: deps.policyStore, time: deps.clock });
  const redaction = new RedactionService({
    vault: deps.redactionVault,
    crypto: deps.crypto,
    clock: deps.clock,
    events: deps.events,
  });
  const injection = new InjectionDetector({ events: deps.events });
  const egress = new EgressGuard();
  const sessionRules = new SessionRules();
  const gate = new PermissionGateImpl({
    policyEngine,
    sessionRules,
    approvals: deps.approvalStore,
    redaction,
    crypto: deps.crypto,
    time: deps.clock,
    events: deps.events,
    userPrompt: deps.userPrompt,
    principalResolver: deps.principalResolver,
  });
  const audit = new AuditService({ crypto: deps.crypto, time: deps.clock, redaction });
  return { gate, policyEngine, redaction, injection, egress, sessionRules, audit };
}
