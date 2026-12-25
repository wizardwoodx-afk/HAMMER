/**
 * Deterministic Error Classification & Stuck-Loop Strategy Escalation Engine.
 *
 * Classifies runtime/tool errors into explicit categories so only transient
 * errors retry with bounded backoff, while repeated identical failures force
 * a strategy change or escalate to the operator.
 */

export type ErrorCategory =
  | 'transient'
  | 'permission'
  | 'bad_input'
  | 'tool_bug'
  | 'environment'
  | 'logic'

export interface ClassifiedError {
  category: ErrorCategory
  retryable: boolean
  message: string
  signature: string
}

const TRANSIENT_RE =
  /\b(ECONNRESET|ETIMEDOUT|EAI_AGAIN|429|502|503|504|rate.?limit|timeout|temporarily unavailable)\b/i
const PERMISSION_RE =
  /\b(EACCES|EPERM|401|403|permission denied|unauthorized|forbidden|blocked by policy|path traversal)\b/i
const BAD_INPUT_RE =
  /\b(EINVAL|400|422|invalid argument|validation failed|schema|missing required|malformed)\b/i
const ENV_RE =
  /\b(ENOENT|ENOTFOUND|ECONNREFUSED|command not found|not installed|executable doesn't exist|no space left)\b/i
const TOOL_BUG_RE =
  /\b(TypeError|ReferenceError|SyntaxError|Cannot read properties|is not a function)\b/

export function classifyError(error: unknown, toolName = 'unknown'): ClassifiedError {
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  let category: ErrorCategory = 'logic'

  if (PERMISSION_RE.test(message)) category = 'permission'
  else if (TRANSIENT_RE.test(message)) category = 'transient'
  else if (BAD_INPUT_RE.test(message)) category = 'bad_input'
  else if (ENV_RE.test(message)) category = 'environment'
  else if (TOOL_BUG_RE.test(message)) category = 'tool_bug'

  const normalizedMsg = message.replace(/\d+/g, '#').slice(0, 120)
  return {
    category,
    retryable: category === 'transient',
    message,
    signature: `${toolName}:${category}:${normalizedMsg}`
  }
}

/**
 * Exponential backoff only for transient errors; non-transient errors return null
 * so the harness never blindly retries permission/input/logic failures.
 */
export function computeRetryDelayMs(
  category: ErrorCategory,
  attempt: number,
  baseMs = 250,
  maxMs = 8000
): number | null {
  if (category !== 'transient') return null
  const clamped = Math.max(0, Math.min(attempt, 6))
  return Math.min(maxMs, baseMs * Math.pow(2, clamped))
}

export type FailureAction = 'retry' | 'change_strategy' | 'escalate_to_user'

export class RepeatedFailureTracker {
  private readonly counts = new Map<string, number>()

  constructor(
    private readonly maxTransientRetries = 2,
    private readonly maxSameFailureBeforeEscalate = 3
  ) {}

  record(error: unknown, toolName: string): {
    classified: ClassifiedError
    occurrences: number
    action: FailureAction
    reason: string
  } {
    const classified = classifyError(error, toolName)
    const occurrences = (this.counts.get(classified.signature) ?? 0) + 1
    this.counts.set(classified.signature, occurrences)

    if (classified.category === 'permission') {
      return {
        classified,
        occurrences,
        action: 'change_strategy',
        reason: `Permission blocked on ${toolName}; cannot retry without changing approach or requesting approval.`
      }
    }

    if (occurrences >= this.maxSameFailureBeforeEscalate) {
      return {
        classified,
        occurrences,
        action: 'escalate_to_user',
        reason: `Repeated ${classified.category} failure (${occurrences}x) on ${toolName}: ${classified.message}`
      }
    }

    if (classified.retryable && occurrences <= this.maxTransientRetries) {
      return {
        classified,
        occurrences,
        action: 'retry',
        reason: `Transient error on ${toolName} (attempt ${occurrences}); eligible for backoff retry.`
      }
    }

    return {
      classified,
      occurrences,
      action: 'change_strategy',
      reason: `Non-transient ${classified.category} failure on ${toolName}; must change strategy.`
    }
  }

  reset(signature?: string): void {
    if (signature) this.counts.delete(signature)
    else this.counts.clear()
  }
}
