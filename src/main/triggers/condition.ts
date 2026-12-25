/**
 * EDAO condition bridge for trigger admission.
 *
 * The trigger manifest has always supported a static path filter (`filter: { path: value }`).
 * EDAO's condition DSL adds a small, deterministic expression language on top of the same
 * admission gate: comparisons, boolean operators and the built-in DSL functions, evaluated
 * before any event is queued. A malformed condition fails closed and is reported as
 * `compiled: false`, exactly like a filter mismatch.
 */
import { evaluateCondition } from '@shared/edao/triggers/dsl-eval'

export interface TriggerConditionResult {
  /** True only when the condition compiled and evaluated truthy. */
  readonly ok: boolean
  /** True when the source parsed cleanly. */
  readonly compiled: boolean
  /** Parse and runtime diagnostics, safe to include in an admission refusal. */
  readonly errors: readonly string[]
}

/** Evaluate one EDAO DSL condition against the trigger's filter subject. */
export function evaluateTriggerCondition(
  condition: string,
  subject: unknown
): TriggerConditionResult {
  const context: Record<string, unknown> =
    subject !== null && typeof subject === 'object' && !Array.isArray(subject)
      ? (subject as Record<string, unknown>)
      : { value: subject }
  const result = evaluateCondition(condition, context)
  const errors = [
    ...result.parseErrors.map((error) => error.message),
    ...result.evalErrors
  ]
  return {
    ok: result.compiled && result.value,
    compiled: result.compiled,
    errors
  }
}
