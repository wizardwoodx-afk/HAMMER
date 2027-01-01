/**
 * SelfImpulse — error taxonomy and Result type.
 *
 * Every failure surfaced by the backend carries a stable machine code, a human
 * message and optional structured details. The renderer renders codes, never
 * raw exceptions.
 */

export const ERROR_CODES = [
  // provider family
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_OVERLOADED',
  'PROVIDER_BAD_REQUEST',
  'PROVIDER_CONTEXT_OVERFLOW',
  'PROVIDER_TIMEOUT',
  'PROVIDER_RESPONSE_INVALID',
  'PROVIDER_USAGE_LIMIT',
  // turn / engine family
  'TURN_CANCELLED',
  'TURN_FAILED',
  'TURN_NOT_FOUND',
  'SESSION_NOT_FOUND',
  'SESSION_BUSY',
  'SESSION_CLOSED',
  'LANE_SATURATED',
  'WAKE_REJECTED',
  // coworker family
  'COWORKER_NOT_FOUND',
  'COWORKER_INACTIVE',
  'COWORKER_BUSY',
  'COWORKER_CYCLE',
  'HIRE_REJECTED',
  // policy family
  'POLICY_DENIED',
  'POLICY_ASK_REQUIRED',
  'BUDGET_EXCEEDED',
  'BUDGET_RESERVATION_LOST',
  'RATE_LIMITED',
  'APPROVAL_REQUIRED',
  'APPROVAL_NOT_FOUND',
  // tool family
  'TOOL_NOT_FOUND',
  'TOOL_INPUT_INVALID',
  'TOOL_EXECUTION_FAILED',
  'TOOL_TIMEOUT',
  'TOOL_RISK_BLOCKED',
  // workspace family
  'WORKSPACE_NOT_FOUND',
  'WORKSPACE_PATH_DENIED',
  'WORKSPACE_DIRTY',
  // channel family
  'CHANNEL_NOT_CONNECTED',
  'CHANNEL_DELIVERY_FAILED',
  'CHANNEL_AUTH_FAILED',
  'CHANNEL_ENVELOPE_INVALID',
  // computer-use family
  'CU_BROWSER_LAUNCH_FAILED',
  'CU_PAGE_GONE',
  'CU_TAKEOVER_REQUIRED',
  'CU_INPUT_REJECTED',
  // storage family
  'STORAGE_CORRUPT',
  'STORAGE_WRITE_FAILED',
  'STORAGE_LOCK_HELD',
  'ARTIFACT_NOT_FOUND',
  // security family
  'VAULT_LOCKED',
  'VAULT_ENTRY_NOT_FOUND',
  'SSRF_BLOCKED',
  'REDACTION_REQUIRED',
  'SIGNATURE_INVALID',
  'CHAIN_BROKEN',
  // mcp family
  'MCP_CONNECT_FAILED',
  'MCP_PROTOCOL_ERROR',
  'MCP_TOOL_FAILED',
  // scheduler family
  'ROUTINE_INVALID',
  'ROUTINE_WINDOW_CLOSED',
  // harness family
  'CAPABILITY_INVALID',
  'CAPABILITY_EXPIRED',
  'CONFINEMENT_DENIED',
  'CHECKPOINT_FAILED',
  'CHECKPOINT_GONE',
  'HAZARD_BLOCKED',
  'HARNESS_LOCKED',
  // proactive family
  'INITIATIVE_NOT_FOUND',
  'INITIATIVE_CONFLICT',
  'INITIATIVE_BUDGET_EXCEEDED',
  'WATCH_INVALID',
  'NUDGE_NOT_FOUND',
  'PROACTIVITY_PAUSED',
  // subagent family
  'MANDATE_INVALID',
  'SUBAGENT_DEPTH_EXCEEDED',
  'SUBAGENT_FANOUT_EXCEEDED',
  'SUBAGENT_NOT_FOUND',
  'SUBAGENT_SETTLED',
  'CALL_TIMEOUT',
  'CALL_BUSY',
  'CALL_STACK_EXCEEDED',
  'CALL_TARGET_INVALID',
  // company family
  'COMPANY_ALREADY_BOOTSTRAPPED',
  'COMPANY_NOT_BOOTSTRAPPED',
  'POSITION_NOT_FOUND',
  'ROSTER_INVALID',
  // ciphercore family (encryption, key hierarchy, secure channel)
  'CIPHERCORE_AUTH',
  'CIPHERCORE_FRAMING',
  'CIPHERCORE_STATE',
  'CIPHERCORE_LOCKED',
  'CIPHERCORE_KEY_DESTROYED',
  'TAINT_BLOCKED',
  'EGRESS_BLOCKED',
  'SURROGATE_INVALID',
  'SURROGATE_EXPIRED',
  'HANDSHAKE_FAILED',
  // enterprise family (governance, compliance, identity)
  'DSAR_NOT_FOUND',
  'RETENTION_CONFLICT',
  'LEGAL_HOLD_ACTIVE',
  'SSO_INVALID',
  'SCIM_INVALID',
  'POSTURE_FAILED',
  // generic
  'INTERNAL',
  'NOT_IMPLEMENTED',
  'INVALID_INPUT',
  'NOT_FOUND',
  'CANCELLED',
  'CONFLICT'
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

const RETRYABLE_CODES = new Set<ErrorCode>([
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_RATE_LIMITED',
  'PROVIDER_OVERLOADED',
  'PROVIDER_TIMEOUT',
  'STORAGE_WRITE_FAILED',
  'CHANNEL_DELIVERY_FAILED',
  'MCP_CONNECT_FAILED'
])

const USER_ACTIONABLE_CODES = new Set<ErrorCode>([
  'PROVIDER_AUTH_FAILED',
  'PROVIDER_USAGE_LIMIT',
  'VAULT_LOCKED',
  'CIPHERCORE_LOCKED',
  'CHANNEL_AUTH_FAILED',
  'APPROVAL_REQUIRED',
  'POLICY_ASK_REQUIRED',
  'BUDGET_EXCEEDED',
  'CU_TAKEOVER_REQUIRED',
  'LEGAL_HOLD_ACTIVE'
])

export interface SerializedError {
  code: ErrorCode
  message: string
  details?: Record<string, unknown>
  retryable: boolean
  requiresUserAction: boolean
  cause?: SerializedError
}

export class SelfImpulseError extends Error {
  readonly code: ErrorCode
  readonly details: Record<string, unknown> | undefined
  readonly retryable: boolean
  readonly requiresUserAction: boolean
  readonly cause_: SelfImpulseError | undefined

  constructor(
    code: ErrorCode,
    message: string,
    options: { details?: Record<string, unknown>; cause?: unknown } = {}
  ) {
    super(`${code}: ${message}`)
    this.name = 'SelfImpulseError'
    this.code = code
    this.details = options.details
    this.retryable = RETRYABLE_CODES.has(code)
    this.requiresUserAction = USER_ACTIONABLE_CODES.has(code)
    if (options.cause instanceof SelfImpulseError) this.cause_ = options.cause
  }

  toJSON(): SerializedError {
    // Optional members are omitted (not `undefined`) so the serialized form
    // is JSON-safe end to end — it is persisted inside event bodies, which
    // are validated for JSON safety at the append boundary.
    const serialized: SerializedError = {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      requiresUserAction: this.requiresUserAction
    }
    if (this.details !== undefined) serialized.details = this.details
    if (this.cause_ !== undefined) serialized.cause = this.cause_.toJSON()
    return serialized
  }

  static fromJSON(data: SerializedError): SelfImpulseError {
    return new SelfImpulseError(data.code, data.message, { details: data.details })
  }
}

export function isSelfImpulseError(e: unknown): e is SelfImpulseError {
  return e instanceof SelfImpulseError
}

export function toSerializedError(e: unknown): SerializedError {
  if (isSelfImpulseError(e)) return e.toJSON()
  if (e instanceof Error) {
    return { code: 'INTERNAL', message: e.message, retryable: false, requiresUserAction: false }
  }
  return { code: 'INTERNAL', message: String(e), retryable: false, requiresUserAction: false }
}

export type Result<T, E = SelfImpulseError> =
  | { ok: true; value: T }
  | { ok: false; error: E }

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value }
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error }
}

export async function attempt<T>(fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return ok(await fn())
  } catch (e) {
    return err(e instanceof SelfImpulseError ? e : new SelfImpulseError('INTERNAL', String(e)))
  }
}

export function panic(code: ErrorCode, message: string, details?: Record<string, unknown>): never {
  throw new SelfImpulseError(code, message, { details })
}
