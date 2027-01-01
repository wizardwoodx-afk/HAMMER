/**
 * Wire-level error contract for validated IPC boundaries.
 * ---------------------------------------------------------------------------
 * Owns the stable SCREAMING_SNAKE codes and the plain-object `DomainError`
 * shape used at API boundaries.
 *
 * Kept separate from the class-based `EngineError` taxonomy in `./errors`.
 * `toDomainError` is the one-way bridge: runtime dotted codes become wire
 * codes at the boundary.
 */

import type { EngineError, ErrorDetails } from './errors'

/** Machine-readable error domain codes. Wire-safe and stable. */
export const ERROR_CODES = [
  // Generic
  'INTERNAL',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'CONFLICT',
  'INVALID_INPUT',
  'RATE_LIMITED',
  'UNAUTHORIZED',
  // VFS / workspace
  'PATH_OUTSIDE_MOUNT',
  'PATH_TRAVERSAL',
  'SYMLINK_ESCAPE',
  'NOT_A_FILE',
  'NOT_A_DIRECTORY',
  'NODE_LOCKED',
  'WORKSPACE_ARCHIVED',
  'READ_ONLY_MOUNT',
  // Security
  'TAINTED_ARGUMENT',
  'EGRESS_BLOCKED',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'APPROVAL_HASH_MISMATCH',
  'RISK_POLICY_VIOLATION',
  'VAULT_KEY_MISSING',
  'VAULT_DECRYPT_FAILED',
  'AUDIT_CHAIN_BROKEN',
  // Agent engine
  'BUDGET_EXCEEDED',
  'LOOP_DETECTED',
  'MODEL_UNAVAILABLE',
  'MODEL_TIMEOUT',
  'PLAN_INVALID',
  'POSTCONDITION_FAILED',
  'RUN_NOT_RESUMABLE',
  'STEP_INVALID_TRANSITION',
  // Terminal
  'COMMAND_NOT_FOUND',
  'COMMAND_SYNTAX',
  'TAKEOVER_LOCKED',
  // Channels
  'PEER_UNPAIRED',
  'PAIRING_EXPIRED',
  'CHANNEL_DISCONNECTED',
  // Browser
  'TIER_ESCALATION_EXHAUSTED',
  'CACHE_INVALIDATED',
  'HUMAN_TAKEOVER_REQUIRED',
  // Composio integration (Pillars 1-3)
  'COMPOSIO_TOOLKIT_NOT_FOUND',
  'COMPOSIO_ACTION_NOT_FOUND',
  'COMPOSIO_CONNECTION_REQUIRED',
  'COMPOSIO_CONNECTION_INACTIVE',
  'COMPOSIO_EXECUTION_FAILED',
  'COMPOSIO_API_UNCONFIGURED',
  'FIREWALL_BLOCKED',
  'TRIGGER_NOT_FOUND',
  'TRIGGER_PAUSED',
  // Memory & compaction
  'MEMORY_BLOCK_NOT_FOUND',
  'MEMORY_BLOCK_FULL',
  'COMPACTION_FAILED',
  'ARCHIVAL_WRITE_REJECTED',
  // Reliability
  'CIRCUIT_OPEN',
  'IDEMPOTENCY_IN_FLIGHT',
  'IDEMPOTENCY_CONFLICT',
  'SAGA_COMPENSATION_FAILED',
  'SAGA_ALREADY_FINISHED',
  'WATCHDOG_ABORTED',
  'DEAD_LETTER_EXHAUSTED',
  // Privacy & governance
  'PRIVACY_POLICY_BLOCKED',
  'PRIVACY_REDACTION_REQUIRED',
  'CONSENT_REQUIRED',
  'CONSENT_REVOKED',
  'RETENTION_SWEEP_FAILED',
  'KEY_ROTATION_REQUIRED',
  'ENVELOPE_DECRYPT_FAILED',
  // Mission orchestration
  'MISSION_NOT_FOUND',
  'MISSION_TASK_NOT_FOUND',
  'MISSION_INVALID_TRANSITION',
  'MISSION_CYCLE_DETECTED',
  'MISSION_NOT_ACTIVE',
  // Observability
  'ANOMALY_ALERT_RAISED',
  'SLO_BURNING',
  // Knowledge base
  'KNOWLEDGE_DOCUMENT_NOT_FOUND',
  'KNOWLEDGE_CHUNK_NOT_FOUND',
  'KNOWLEDGE_DUPLICATE_CONTENT',
  'KNOWLEDGE_INGEST_FAILED',
  'RETRIEVAL_EMPTY_INDEX',
  // Reasoning
  'REASONING_BUDGET_EXHAUSTED',
  'REASONING_NO_CONSENSUS',
  // Workflows
  'WORKFLOW_DEF_NOT_FOUND',
  'WORKFLOW_RUN_NOT_FOUND',
  'WORKFLOW_INVALID_TRANSITION',
  'WORKFLOW_SIGNAL_TIMEOUT',
  'WORKFLOW_CORRELATION_CONFLICT',
  // Evaluation
  'EVAL_SCENARIO_NOT_FOUND',
  'EVAL_RUN_NOT_RESUMABLE',
  // Collaboration
  'COLLAB_BOARD_NOT_FOUND',
  'COLLAB_ROLE_INVALID',
  'COLLAB_DEADLOCK',
  // Documents
  'DOCUMENT_TEMPLATE_NOT_FOUND',
  'DOCUMENT_RENDER_FAILED',
  'DOCUMENT_DATA_INVALID',
  // SelfImpulse adapter fallback (reviewed): a runtime dotted code that has no
  // wire equivalent maps here rather than being silently coerced into INTERNAL.
  'UNKNOWN',
] as const

export type ErrorCode = (typeof ERROR_CODES)[number]

/** Structured domain error carried through Result channels. */
export interface DomainError {
  readonly code: ErrorCode
  readonly message: string
  /** Non-sensitive structured context for logs and UI rendering. */
  readonly details?: Record<string, string | number | boolean | null>
  /** True when a retry with the same inputs could plausibly succeed. */
  readonly retryable: boolean
}

export function domainError(
  code: ErrorCode,
  message: string,
  options?: {
    details?: DomainError['details']
    retryable?: boolean
  },
): DomainError {
  return {
    code,
    message,
    details: options?.details ?? undefined,
    retryable: options?.retryable ?? false,
  }
}

/** Convenience constructors for the most common error shapes. */
export const Errors = {
  notFound: (what: string, id?: string) =>
    domainError('NOT_FOUND', `${what}${id ? ` '${id}'` : ''} was not found.`, {
      details: id ? { id } : undefined,
    }),
  invalidInput: (message: string, field?: string) =>
    domainError('INVALID_INPUT', message, { details: field ? { field } : undefined }),
  internal: (message: string) => domainError('INTERNAL', message, { retryable: true }),
  egressBlocked: (host: string, rule?: string) =>
    domainError('EGRESS_BLOCKED', `Egress to '${host}' was blocked by the default-deny firewall.`, {
      details: { host, rule: rule ?? 'no matching allow rule' },
    }),
  approvalRequired: (toolName: string, tier: number, canonicalHash: string) =>
    domainError('APPROVAL_REQUIRED', `Tool '${toolName}' is gated at Tier ${tier} and requires explicit human approval.`, {
      details: { toolName, tier, canonicalHash },
    }),
  budgetExceeded: (spentMicros: number, capMicros: number) =>
    domainError('BUDGET_EXCEEDED', 'Run budget ceiling reached; execution halted by the circuit breaker.', {
      details: { spentMicros, capMicros },
    }),
  postconditionFailed: (toolName: string, reason: string) =>
    domainError('POSTCONDITION_FAILED', `Postcondition verification failed for '${toolName}': ${reason}`, {
      details: { toolName, reason },
    }),
  pathOutsideMount: (path: string, mount: string) =>
    domainError('PATH_OUTSIDE_MOUNT', `Resolved path '${path}' escapes the mounted workspace root '${mount}'.`, {
      details: { path, mount },
    }),
  commandNotFound: (name: string) =>
    domainError('COMMAND_NOT_FOUND', `command not found: ${name}`, { details: { name } }),
} as const

export function isDomainError(value: unknown): value is DomainError {
  return (
    typeof value === 'object' &&
    value !== null &&
    'code' in value &&
    'message' in value &&
    typeof (value as DomainError).code === 'string' &&
    (ERROR_CODES as readonly string[]).includes((value as DomainError).code)
  )
}

// ---------------------------------------------------------------------------
// SelfImpulse runtime → wire adapter
// ---------------------------------------------------------------------------

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES)

/**
 * Reviewed exact mappings from our dotted runtime codes to wire codes.
 * Only codes whose wire meaning is NOT simply the uppercased trailing segment
 * belong here; everything else is derived generically below.
 */
const EXPLICIT_DOTTED_TO_WIRE: Readonly<Record<string, ErrorCode>> = {
  'context.compaction_thrash': 'COMPACTION_FAILED',
  'economics.deps': 'INTERNAL',
  'engine.aborted': 'INTERNAL',
  'engine.exhaustiveness': 'INTERNAL',
  'engine.wrapped': 'INTERNAL',
  'events.invalid_payload': 'INVALID_INPUT',
  'events.unknown_type': 'INVALID_INPUT',
  'executor.unbound_ref': 'INVALID_INPUT',
  'gateway.bad_deps': 'INTERNAL',
  'gateway.unknown_failure_kind': 'INTERNAL',
  'governance.denied': 'UNAUTHORIZED',
  'governance.null_byte': 'TAINTED_ARGUMENT',
  'memory.not_atomic': 'INTERNAL',
  'path.escape': 'PATH_TRAVERSAL',
  path_escape: 'PATH_TRAVERSAL',
  'permission.denied': 'UNAUTHORIZED',
  'plan.policy_violation': 'RISK_POLICY_VIOLATION',
  'replay.guard': 'INTERNAL',
  'replay.integrity': 'AUDIT_CHAIN_BROKEN',
  'runtime.chain_broken': 'AUDIT_CHAIN_BROKEN',
  'runtime.invalid_transition': 'STEP_INVALID_TRANSITION',
  'runtime.scratchpad_escape': 'PATH_TRAVERSAL',
  'storage.failure': 'INTERNAL',
  'tools.missing_deps': 'INTERNAL',
}

/**
 * Reviewed per-family defaults. Used when neither an exact mapping nor a
 * matching trailing segment exists, so common validation/setup failures still
 * carry useful wire semantics instead of collapsing to UNKNOWN.
 */
const FAMILY_DEFAULT: Readonly<Record<string, ErrorCode>> = {
  context: 'INVALID_INPUT',
  economics: 'INVALID_INPUT',
  engine: 'INTERNAL',
  enterprise: 'INTERNAL',
  events: 'INTERNAL',
  gateway: 'INTERNAL',
  governance: 'UNAUTHORIZED',
  history: 'INVALID_INPUT',
  memory: 'INVALID_INPUT',
  plan: 'PLAN_INVALID',
  planner: 'INVALID_INPUT',
  policy: 'RISK_POLICY_VIOLATION',
  reflect: 'INVALID_INPUT',
  replan: 'INVALID_INPUT',
  replay: 'INTERNAL',
  routing: 'INVALID_INPUT',
  runtime: 'INTERNAL',
  skill: 'INTERNAL',
  storage: 'INTERNAL',
  tools: 'INVALID_INPUT',
  verifier: 'INVALID_INPUT',
}

/** Map a dotted `EngineError.code` onto the wire vocabulary. */
function mapDottedCode(code: string): ErrorCode {
  const explicit = EXPLICIT_DOTTED_TO_WIRE[code]
  if (explicit !== undefined) return explicit

  const parts = code.split('.')
  const suffix = (parts[parts.length - 1] ?? '').toUpperCase()
  if (ERROR_CODE_SET.has(suffix)) return suffix as ErrorCode

  const family = FAMILY_DEFAULT[parts[0] ?? '']
  if (family !== undefined) return family

  return 'UNKNOWN'
}

/** Coerce arbitrary `ErrorDetails` values into wire-safe scalars. */
function wireDetailValue(value: unknown): string | number | boolean | null {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value
  }
  try {
    return JSON.stringify(value) ?? String(value)
  } catch {
    return String(value)
  }
}

function toWireDetails(details: ErrorDetails): DomainError['details'] {
  const entries = Object.entries(details)
  if (entries.length === 0) return undefined
  const wire: NonNullable<DomainError['details']> = {}
  for (const [key, value] of entries) wire[key] = wireDetailValue(value)
  return wire
}

/**
 * One-way bridge: a runtime {@link EngineError} becomes a wire `DomainError`.
 *
 * - dotted codes are mapped to wire codes (exact → trailing segment → family
 *   default → reviewed `UNKNOWN` fallback);
 * - `retryable` mirrors `EngineError.operational`;
 * - safe scalar details are preserved and the original dotted code is kept as
 *   `sourceCode` so boundary consumers retain full diagnostics.
 */
export function toDomainError(e: EngineError): DomainError {
  return {
    code: mapDottedCode(e.code),
    message: e.message,
    details: { ...(toWireDetails(e.details) ?? {}), sourceCode: e.code },
    retryable: e.operational,
  }
}
