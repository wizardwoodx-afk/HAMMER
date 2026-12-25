/**
 * The deterministic pre-LLM filter.
 *
 * A trigger may declare `filter: { path: value }`; every entry must match
 * before the event is admitted. This runs before any model, any queue write and
 * any runtime dispatch, so a rejected event can never become a run.
 *
 * Matching is pure and text-based: `true`, `3` and `"3"` compare the same way.
 * A missing or null path reads as an empty string for equality/prefix
 * operators, while `exists` distinguishes "absent" from "present".
 */
import type { TriggerFilter, TriggerFilterCondition } from './schemas'

/** Read an own-property dot path. Never follows the prototype chain. */
export function readFilterPath(payload: unknown, path: string): unknown {
  let cursor: unknown = payload
  for (const segment of path.split('.')) {
    if (cursor === null || typeof cursor !== 'object') return undefined
    if (!Object.hasOwn(cursor, segment)) return undefined
    cursor = (cursor as Record<string, unknown>)[segment]
  }
  return cursor
}

/** The text form a filter compares against. */
export function filterText(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

function asTextList(values: readonly (string | number | boolean)[]): string[] {
  return values.map((value) => String(value))
}

/** Whether one payload value satisfies one condition. */
export function filterValueMatches(
  condition: string | TriggerFilterCondition,
  actual: unknown
): boolean {
  if (typeof condition === 'string') return filterText(actual) === condition
  if (condition.exists !== undefined) {
    return (actual !== undefined && actual !== null) === condition.exists
  }
  const text = filterText(actual)
  if (condition.in !== undefined) return asTextList(condition.in).includes(text)
  if (condition.not !== undefined) return !asTextList(condition.not).includes(text)
  if (condition.prefix !== undefined) return condition.prefix.some((prefix) => text.startsWith(prefix))
  if (condition.not_prefix !== undefined) {
    return !condition.not_prefix.some((prefix) => text.startsWith(prefix))
  }
  return false
}

/** Every filter entry must match. No filter means every event passes. */
export function matchesFilter(filter: TriggerFilter | undefined, payload: unknown): boolean {
  if (filter === undefined) return true
  return Object.entries(filter).every(([path, condition]) =>
    filterValueMatches(condition, readFilterPath(payload, path))
  )
}
