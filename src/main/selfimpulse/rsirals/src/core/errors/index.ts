/**
 * Typed error hierarchy for RSIRALS. Every module throws these; strings are
 * forbidden by convention. Each error carries structured `details` for the
 * audit log and telemetry.
 */
import { hmacSha256, sha256 } from '../utils/crypto.js';

/** Base class for all RSIRALS errors. */
export class RsiralsError extends Error {
  /** Stable machine-readable code, e.g. 'CONFIG_INVALID'. */
  readonly code: string;
  /** Structured context for logs/audit. */
  readonly details: Record<string, unknown>;
  /** True when retrying the same operation may succeed. */
  readonly retryable: boolean;

  constructor(message: string, code: string, details: Record<string, unknown> = {}, retryable = false) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.details = details;
    this.retryable = retryable;
    // maintain prototype chain when transpiled to ES5 targets
    Object.setPrototypeOf(this, new.target.prototype);
  }

  /** JSON representation for structured logs and audit events. */
  toJSON(): Record<string, unknown> {
    return {
      name: this.name,
      code: this.code,
      message: this.message,
      details: this.details,
      retryable: this.retryable,
    };
  }
}

/** Configuration failed schema validation or layering. */
export class ConfigError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'CONFIG_INVALID', details, false);
  }
}

/** Input data failed a Zod schema or other validation. */
export class ValidationError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'VALIDATION_FAILED', details, false);
  }
}

/** Store (JSONL/SQLite) read/write failure. */
export class StoreError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}, retryable = true) {
    super(message, 'STORE_FAILURE', details, retryable);
  }
}

/** Model client (LLM provider) failure. `retryable` drives backoff policy. */
export class ModelClientError extends RsiralsError {
  /** HTTP-ish status when known. */
  readonly status?: number;
  /** Provider error code (e.g. 'rate_limit_error'). */
  readonly providerCode?: string;

  constructor(
    message: string,
    opts: { status?: number; providerCode?: string; details?: Record<string, unknown>; retryable?: boolean } = {},
  ) {
    const retryable = opts.retryable ?? isTransientStatus(opts.status);
    super(message, 'MODEL_CLIENT_ERROR', { ...opts.details, status: opts.status, providerCode: opts.providerCode }, retryable);
    this.status = opts.status;
    this.providerCode = opts.providerCode;
  }
}

function isTransientStatus(status?: number): boolean {
  if (status === undefined) return true; // network-level errors are usually transient
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

/** Reward computation failed (verifier crash, NaN, malformed trajectory). */
export class RewardError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'REWARD_FAILURE', details, false);
  }
}

/** Sandbox/tool execution failure or escape attempt. */
export class SandboxError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}, retryable = false) {
    super(message, 'SANDBOX_FAILURE', details, retryable);
  }
}

/** Static/dynamic policy check rejected an action; requires HITL escalation. */
export class PolicyViolationError extends RsiralsError {
  /** Policy rule that fired. */
  readonly rule: string;
  constructor(message: string, rule: string, details: Record<string, unknown> = {}) {
    super(message, 'POLICY_VIOLATION', { ...details, rule }, false);
    this.rule = rule;
  }
}

/** Audit log append/verify failure — fail-closed condition. */
export class AuditError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'AUDIT_FAILURE', details, false);
  }
}

/** Evolution loop (L2/L4) invariant broken: no improvement, bad variant, etc. */
export class EvolutionError extends RsiralsError {
  constructor(message: string, details: Record<string, unknown> = {}) {
    super(message, 'EVOLUTION_FAILURE', details, false);
  }
}

/** Cooperative cancellation (user abort, budget exhausted, deadline). */
export class CancelledError extends RsiralsError {
  constructor(message = 'operation cancelled', details: Record<string, unknown> = {}) {
    super(message, 'CANCELLED', details, false);
  }
}

/** Thrown when a required capability/feature flag is disabled. */
export class FeatureDisabledError extends RsiralsError {
  constructor(flag: string) {
    super(`feature disabled: ${flag}`, 'FEATURE_DISABLED', { flag }, false);
  }
}

/* ------------------------------------------------------------------ */
/* Audit hash chain helpers (fail-closed verification support)         */
/* ------------------------------------------------------------------ */

/** Compute the chained hash of an audit event: sha256(prevHash + canonical(event)). */
export function chainEventHash(prevHash: string, eventCanonical: string): string {
  return sha256(prevHash + eventCanonical);
}

/** Sign an audit chain hash with HMAC for tamper evidence at rest. */
export function signAuditHash(secret: string, hash: string): string {
  return hmacSha256(secret, hash);
}

export * from './codes.js';

/** Type guard for RsiralsError instances. */
export function isRsiralsError(e: unknown): e is RsiralsError {
  return e instanceof RsiralsError;
}

/** Normalize an unknown thrown value into an RsiralsError. */
export function toRsiralsError(e: unknown): RsiralsError {
  if (e instanceof RsiralsError) return e;
  if (e instanceof Error) return new RsiralsError(e.message, 'UNCLASSIFIED', { originalName: e.name }, true);
  return new RsiralsError(String(e), 'UNCLASSIFIED', {}, true);
}
