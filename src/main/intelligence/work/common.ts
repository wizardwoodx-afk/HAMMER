/**
 * Small shared helpers for Work Intelligence capabilities.
 *
 * Capabilities never grant authority: every helper here only shapes a typed
 * outcome. Inputs arrive as `unknown` across the capability boundary, so each
 * capability validates its own shape before doing any work.
 */
import type { CapabilityCheck, CapabilityContext, CapabilityMode, CapabilityOutcome } from '../capability'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function check(check: string, ok: boolean, detail: string): CapabilityCheck {
  return { check, ok, detail }
}

export function failure(
  rationale: string,
  outputs: Record<string, unknown> = {},
  verification: CapabilityCheck[] = [],
): CapabilityOutcome {
  return { ok: false, outputs, rationale, verification }
}

export function success(
  outputs: Record<string, unknown>,
  rationale: string,
  verification: CapabilityCheck[] = [],
): CapabilityOutcome {
  return { ok: true, outputs, rationale, verification }
}

/** Fail closed when a capability is invoked outside the intelligence areas it serves. */
export function modeRefusal(modes: readonly CapabilityMode[], context: CapabilityContext): string | null {
  return modes.includes(context.mode) ? null : `This capability serves ${modes.join(', ')}, not ${context.mode}.`
}

/** Deterministic rounding so outputs never depend on floating-point noise. */
export function round(value: number, digits = 2): number {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
