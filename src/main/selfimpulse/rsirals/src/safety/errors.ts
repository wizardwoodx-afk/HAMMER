/**
 * Safety-module typed errors. Extends the core hierarchy so every failure
 * carries a stable code and structured details for the audit log. All safety
 * failures are fail-closed by default: the gate REJECTS on error, never
 * silently passes.
 */
import { RsiralsError } from '../core/index.js';

/** Verifier crashed or returned an out-of-range score. */
export class VerifierError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'VERIFIER_FAILURE', details, false);
  }
}

/** A reward configuration violated the heterogeneity iron rule (≥2 families). */
export class VerifierHomogeneityError extends VerifierError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, { ...details, ruleKind: 'heterogeneity' });
  }
}

/** A frozen regression suite was mutated or its hash mismatched. */
export class SuiteIntegrityError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'SUITE_INTEGRITY', details, false);
  }
}

/** Policy DSL failed schema validation or referenced an unknown construct. */
export class PolicySyntaxError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'POLICY_SYNTAX', details, false);
  }
}

/** Approval lifecycle violation (double decision, expired approval used). */
export class ApprovalStateError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'APPROVAL_STATE', details, false);
  }
}

/** Sandbox rejected a request (path outside allowlist, oversized output...). */
export class SandboxPolicyError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'SANDBOX_POLICY', details, false);
  }
}

/** PII pipeline failure (unknown validator, malformed pattern). */
export class PiiPipelineError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'PII_PIPELINE', details, false);
  }
}

/** SafetyGate rejected an action — the canonical "iron rule" rejection. */
export class SafetyGateRejection extends RsiralsError {
  /** Machine-readable verdict for programmatic handling. */
  readonly verdict: string;
  constructor(message: string, verdict: string, details: Record<string, unknown> = {}) {
    super(message, 'SAFETY_GATE_REJECTION', { ...details, verdict }, false);
    this.verdict = verdict;
  }
}
