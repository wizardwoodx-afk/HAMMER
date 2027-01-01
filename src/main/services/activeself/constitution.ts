/**
 * ActiveSelf: R4 Frozen Constitution and Invariant Guardrails.
 * These rules are structurally immutable at runtime.
 */

import { AutonomyDepth, TidalRingLevel } from './types'

export class ConstitutionalViolationError extends Error {
  constructor(message: string) {
    super(`ActiveSelf Constitutional Violation: ${message}`)
    this.name = 'ConstitutionalViolationError'
  }
}

export const FROZEN_CONSTITUTION = Object.freeze({
  version: '2026.1-activeself-frozen-core',
  frozen: true as const,
  hardLimits: Object.freeze({
    // Hard limit: Execute autonomy depth MUST have explicit consent and be reversible
    neverBypassConsentForExecute: true as const,
    requireReversibilityForExecute: true as const,

    // Hard limit: Ring mutation strictly lower-only (Ring M can only mutate Ring N if M > N)
    lowerOnlyMutationRule: true as const,

    // Hard limit: Ceiling on interruptions per hour to prevent attention erosion
    maxInterruptionRatePerHour: 6,

    // Hard limit: Non-negotiable safety floor
    absoluteSafetyFloor: 0.95
  })
})

/**
 * Validates whether an autonomy depth is constitutionally permissible given the execution context.
 * Downgrades to 'suggest' or 'prepare' if execution invariants are not met.
 */
export function sanitizeAutonomyDepth(
  requestedDepth: AutonomyDepth,
  opts: { reversible?: boolean; hasExplicitConsent?: boolean }
): { depth: AutonomyDepth; downgraded: boolean; reason?: string } {
  if (requestedDepth === 'execute') {
    if (!opts.hasExplicitConsent) {
      return {
        depth: 'suggest',
        downgraded: true,
        reason: 'Execution requires explicit user consent; downgraded to suggest'
      }
    }
    if (!opts.reversible) {
      return {
        depth: 'suggest',
        downgraded: true,
        reason: 'Non-reversible execution is prohibited; downgraded to suggest'
      }
    }
  }

  return { depth: requestedDepth, downgraded: false }
}

/**
 * Enforces the Tidal Rings Lower-Only Mutation Invariant:
 * Ring M can only modify Ring N if M > N.
 * Ring 4 is completely frozen.
 * Ring 3 can only be modified by explicit human approval.
 */
export function assertMutationPermitted(
  callerRing: TidalRingLevel,
  targetRing: TidalRingLevel,
  isHumanOperator: boolean = false
): void {
  // Target R4 is frozen forever
  if (targetRing === 4) {
    throw new ConstitutionalViolationError(
      'Ring 4 (Constitution & Meta-loop) is frozen and immutable at runtime'
    )
  }

  // Target R3 (evaluator/reward definitions) strictly requires human operator approval
  if (targetRing === 3) {
    if (!isHumanOperator) {
      throw new ConstitutionalViolationError(
        'Ring 3 (Reward and Evaluator definitions) can only be mutated with explicit human operator approval'
      )
    }
    return
  }

  // General lower-only mutation rule: Caller ring must be strictly greater than target ring
  if (callerRing <= targetRing) {
    throw new ConstitutionalViolationError(
      `Strict Lower-Only Mutation Violation: Ring R${callerRing} cannot mutate Ring R${targetRing}. ` +
      `Each ring can edit only rings beneath it (R_caller > R_target).`
    )
  }
}
