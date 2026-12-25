/**
 * Failure taxonomy — the single classification authority for reliability.
 *
 * Maps domain error codes, Error objects (including bounded `cause` chains)
 * and plain strings onto the shared `FailureClass` vocabulary, and derives the
 * retry policy for each class. Retry decisions elsewhere consult this module
 * rather than inspecting raw exception text.
 */

import {
  FAILURE_CLASSES,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_ATTEMPTS,
  RETRY_MAX_DELAY_MS,
} from '../shared/domainConstants'
import type { FailureClass } from '../shared/domainConstants'
import { isDomainError } from './types'
import type { DomainError, ErrorCode } from './types'

// ---------------------------------------------------------------------------
// Code -> class tables
// ---------------------------------------------------------------------------
// A domain error's code is an explicit statement by the throwing site, so it
// wins over message sniffing. Codes not listed here fall through to message
// classification, which lets wrapped low-level failures still classify right.

/** Security and policy gates: retrying the same input cannot succeed. */
const POLICY_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'EGRESS_BLOCKED',
  'TAINTED_ARGUMENT',
  'RISK_POLICY_VIOLATION',
  'PRIVACY_POLICY_BLOCKED',
  'PRIVACY_REDACTION_REQUIRED',
  'CONSENT_REQUIRED',
  'CONSENT_REVOKED',
  'FIREWALL_BLOCKED',
  'PATH_TRAVERSAL',
  'SYMLINK_ESCAPE',
  'APPROVAL_REQUIRED',
  'APPROVAL_EXPIRED',
  'APPROVAL_HASH_MISMATCH',
  'AUDIT_CHAIN_BROKEN',
  'BUDGET_EXCEEDED',
  'ARCHIVAL_WRITE_REJECTED',
])

/** Credential failures are not transient; a stale credential fails identically. */
const AUTH_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'UNAUTHORIZED',
  'VAULT_DECRYPT_FAILED',
  'ENVELOPE_DECRYPT_FAILED',
  'VAULT_KEY_MISSING',
  'KEY_ROTATION_REQUIRED',
  'PAIRING_EXPIRED',
  'COMPOSIO_CONNECTION_REQUIRED',
  'COMPOSIO_CONNECTION_INACTIVE',
])

const RATE_LIMIT_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['RATE_LIMITED'])

const TIMEOUT_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>(['MODEL_TIMEOUT'])

/** Dependency-unavailability signals that behave like network faults. */
const TRANSIENT_NETWORK_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'CHANNEL_DISCONNECTED',
  'CIRCUIT_OPEN',
])

/** Remote-side failures worth another attempt. */
const SERVER_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'MODEL_UNAVAILABLE',
  'COMPOSIO_EXECUTION_FAILED',
  'COMPACTION_FAILED',
  'MEMORY_BLOCK_FULL',
  'SAGA_COMPENSATION_FAILED',
])

/** Caller or input mistakes: fix the request, do not retry it. */
const VALIDATION_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'INVALID_INPUT',
  'NOT_FOUND',
  'ALREADY_EXISTS',
  'IDEMPOTENCY_CONFLICT',
  'PATH_OUTSIDE_MOUNT',
  'NOT_A_FILE',
  'NOT_A_DIRECTORY',
  'NODE_LOCKED',
  'WORKSPACE_ARCHIVED',
  'READ_ONLY_MOUNT',
  'COMMAND_NOT_FOUND',
  'COMMAND_SYNTAX',
  'PLAN_INVALID',
  'RUN_NOT_RESUMABLE',
  'STEP_INVALID_TRANSITION',
  'TRIGGER_NOT_FOUND',
  'TRIGGER_PAUSED',
  'COMPOSIO_TOOLKIT_NOT_FOUND',
  'COMPOSIO_ACTION_NOT_FOUND',
  'COMPOSIO_API_UNCONFIGURED',
  'PEER_UNPAIRED',
  'MEMORY_BLOCK_NOT_FOUND',
  'MISSION_NOT_FOUND',
  'MISSION_TASK_NOT_FOUND',
  'MISSION_INVALID_TRANSITION',
  'MISSION_CYCLE_DETECTED',
  'MISSION_NOT_ACTIVE',
])

/** Control-plane and conflict outcomes: one immediate re-attempt or a caller decision. */
const CLIENT_ERROR_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'CONFLICT',
  'TAKEOVER_LOCKED',
  'LOOP_DETECTED',
  'POSTCONDITION_FAILED',
  'HUMAN_TAKEOVER_REQUIRED',
  'TIER_ESCALATION_EXHAUSTED',
  'CACHE_INVALIDATED',
  'IDEMPOTENCY_IN_FLIGHT',
  'SAGA_ALREADY_FINISHED',
  'WATCHDOG_ABORTED',
  'DEAD_LETTER_EXHAUSTED',
])

// ---------------------------------------------------------------------------
// Message -> class rules
// ---------------------------------------------------------------------------
// Order is load-bearing: network first (ETIMEDOUT is a connect fault), auth and
// policy before the generic 4xx rule, and 5xx before the timeout rule.

interface MessageRule {
  readonly pattern: RegExp
  readonly cls: FailureClass
}

const MESSAGE_RULES: readonly MessageRule[] = [
  {
    pattern:
      /ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT|fetch failed|socket hang up|network error/i,
    cls: 'transient_network',
  },
  {
    pattern:
      /\b401\b|unauthorized|authentication failed|auth(?:entication)? ?expired|token(?: |_)expired|invalid api key|api key (?:invalid|expired)/i,
    cls: 'auth_expired',
  },
  {
    pattern: /\b429\b|rate.?limit|too many requests|quota (?:exceeded|reached)|throttl/i,
    cls: 'rate_limited',
  },
  {
    pattern: /\b403\b|forbidden|blocked by (?:policy|firewall)|egress blocked|policy violation|risk policy/i,
    cls: 'permanent_policy',
  },
  {
    pattern: /\b5\d\d\b|internal server error|bad gateway|service unavailable|gateway timeout|server error|upstream (?:error|failure)/i,
    cls: 'server_error',
  },
  {
    pattern: /timeout|timed.?out|deadline exceeded|exceeded the deadline|request expired/i,
    cls: 'timeout',
  },
  {
    pattern:
      /\b4\d\d\b|bad request|invalid (?:request|input|argument|parameter)|validation (?:failed|error)|unprocessable|not found|expected .+ but received/i,
    cls: 'permanent_validation',
  },
]

/** Error names that indicate an abort or deadline before any text is read. */
const ABORT_ERROR_NAMES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError'])

const CAUSE_CHAIN_DEPTH = 5

/**
 * Collect every message in an Error's `cause` chain so wrapped transport
 * failures classify by their root cause rather than the wrapper text.
 */
function harvestErrorText(error: Error): string {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; depth < CAUSE_CHAIN_DEPTH && current instanceof Error; depth += 1) {
    parts.push(current.message)
    current = (current as { cause?: unknown }).cause
  }
  return parts.join(' | ')
}

function classifyMessage(text: string, errorName: string | null): FailureClass {
  if (errorName !== null && ABORT_ERROR_NAMES.has(errorName)) return 'timeout'
  for (const rule of MESSAGE_RULES) {
    if (rule.pattern.test(text)) return rule.cls
  }
  return 'unknown'
}

/**
 * Classify a failure into a `FailureClass` that drives retry decisions.
 *
 * Precedence: a known domain error code, then the abort error name, then
 * ordered message rules over the text (plus bounded cause chain), then
 * `unknown` so unknown failures get a single attempt.
 */
export function classifyFailure(error: DomainError | Error | string): FailureClass {
  if (typeof error === 'string') return classifyMessage(error, null)
  if (isDomainError(error)) {
    if (POLICY_CODES.has(error.code)) return 'permanent_policy'
    if (AUTH_CODES.has(error.code)) return 'auth_expired'
    if (RATE_LIMIT_CODES.has(error.code)) return 'rate_limited'
    if (TIMEOUT_CODES.has(error.code)) return 'timeout'
    if (TRANSIENT_NETWORK_CODES.has(error.code)) return 'transient_network'
    if (SERVER_ERROR_CODES.has(error.code)) return 'server_error'
    if (VALIDATION_CODES.has(error.code)) return 'permanent_validation'
    if (CLIENT_ERROR_CODES.has(error.code)) return 'client_error'
    return classifyMessage(`${error.code} ${error.message}`, null)
  }
  if (error instanceof Error) return classifyMessage(harvestErrorText(error), error.name)
  return classifyMessage(String(error), null)
}

/** Runtime guard for class values arriving from string-backed stores. */
export function isFailureClass(value: unknown): value is FailureClass {
  return typeof value === 'string' && (FAILURE_CLASSES as readonly string[]).includes(value)
}

// ---------------------------------------------------------------------------
// Class metadata and retry policy
// ---------------------------------------------------------------------------

export interface FailureClassMeta {
  readonly label: string
  readonly description: string
  /** True when re-issuing the same request could plausibly succeed. */
  readonly transient: boolean
}

/** Human-facing metadata and the retry gate for every failure class. */
export const FAILURE_CLASS_META: Record<FailureClass, FailureClassMeta> = {
  transient_network: {
    label: 'Transient network fault',
    description: 'Connection reset, DNS failure or socket hang-up. Safe to retry with backoff.',
    transient: true,
  },
  rate_limited: {
    label: 'Rate limited',
    description: 'The dependency explicitly throttled the request. Retry with a longer, jittered backoff.',
    transient: true,
  },
  timeout: {
    label: 'Timeout / deadline exceeded',
    description: 'The operation blew its deadline. Retry only when the effect site deduplicates.',
    transient: true,
  },
  server_error: {
    label: 'Remote server error',
    description: 'Dependency-side 5xx or execution failure. Usually recovers; retry with backoff.',
    transient: true,
  },
  client_error: {
    label: 'Client / control-plane conflict',
    description: 'A conflict, lock or loop signal. One attempt; resolve it at the caller.',
    transient: false,
  },
  auth_expired: {
    label: 'Credential expired or rejected',
    description: 'Refresh the credential, then re-issue once.',
    transient: false,
  },
  permanent_validation: {
    label: 'Permanent validation failure',
    description: 'The request itself is invalid. Fix the request; retrying cannot succeed.',
    transient: false,
  },
  permanent_policy: {
    label: 'Permanent policy denial',
    description: 'Blocked by a security, privacy or budget policy gate. Retrying re-triggers the denial.',
    transient: false,
  },
  unknown: {
    label: 'Unclassified failure',
    description: 'No reliable signal. One attempt only.',
    transient: false,
  },
}

/** True iff the class is transient. */
export function isRetryable(cls: FailureClass): boolean {
  return FAILURE_CLASS_META[cls].transient
}

export interface RetryPolicy {
  /** Total attempts the operation deserves; the first one always happens. */
  readonly maxAttempts: number
  readonly baseDelayMs: number
  readonly maxDelayMs: number
  readonly jittered: boolean
}

const RATE_LIMIT_ATTEMPTS = 5
const RATE_LIMIT_BASE_DELAY_MS = 2_000

/** The retry policy attached to a failure class. */
export function retryPolicyFor(cls: FailureClass): RetryPolicy {
  switch (cls) {
    case 'rate_limited':
      return {
        maxAttempts: RATE_LIMIT_ATTEMPTS,
        baseDelayMs: RATE_LIMIT_BASE_DELAY_MS,
        maxDelayMs: RETRY_MAX_DELAY_MS,
        jittered: true,
      }
    case 'transient_network':
    case 'timeout':
    case 'server_error':
      return {
        maxAttempts: RETRY_MAX_ATTEMPTS,
        baseDelayMs: RETRY_BASE_DELAY_MS,
        maxDelayMs: RETRY_MAX_DELAY_MS,
        jittered: true,
      }
    case 'client_error':
    case 'unknown':
      return {
        maxAttempts: 1,
        baseDelayMs: RETRY_BASE_DELAY_MS,
        maxDelayMs: RETRY_BASE_DELAY_MS,
        jittered: false,
      }
    case 'auth_expired':
      return { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, jittered: false }
    case 'permanent_validation':
    case 'permanent_policy':
      return { maxAttempts: 0, baseDelayMs: 0, maxDelayMs: 0, jittered: false }
    default: {
      const unhandled: never = cls
      void unhandled
      return { maxAttempts: 1, baseDelayMs: RETRY_BASE_DELAY_MS, maxDelayMs: RETRY_BASE_DELAY_MS, jittered: false }
    }
  }
}
