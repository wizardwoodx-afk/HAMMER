/**
 * SelfImpulse — the kernel module public API.
 *
 * The deterministic policy kernel: privilege rings (`rings`), the
 * Cedar-like policy DSL (`policy`), the `SovereignKernel` that composes
 * them with the autonomy-escalation ladder (`kernel`), and cross-model
 * majority voting (`voting`).
 *
 * `createKernelServices` is the composition helper: it wires the kernel
 * against a store directory (trace ring, escalation ring, vote ring) with
 * the injected ports (error budget, ballot collection) and the ring
 * policies anchored at the real data root.
 */

import { resolveSovereignRoot } from '../sovereign-support'
import {
  SovereignKernel,
  applyEscalationLevel,
  budgetLevel,
  escalationDelta,
  fullErrorBudget,
  DEFAULT_KERNEL_POLICY_SOURCE,
  type ErrorBudgetPort,
  type EscalationLevel,
  type InterceptRequest,
  type InterceptResult,
  type KernelDecision,
  type KernelStats,
  type KernelVerdict
} from './kernel'
import {
  RING_ORDER,
  RING_SURFACE_MAP,
  buildDefaultRingPolicies,
  ceilingsFor,
  checkRingAccess,
  describeRing,
  requiredRingFor,
  ringFromNumber,
  ringNumber,
  surfacesForRing,
  validateRingPolicies,
  DEFAULT_RING_POLICIES,
  type RingCheckResult,
  type RingRequest
} from './rings'
import {
  compilePolicySet,
  evaluate,
  extractToolConstraint,
  formatNode,
  matchFirstPolicy
} from './policy'
import {
  VotingService,
  tallyBallots,
  type Ballot,
  type BallotTally,
  type ModelBallotPort,
  type TallyOptions
} from './voting'

export { SovereignKernel, applyEscalationLevel, budgetLevel, escalationDelta, fullErrorBudget, DEFAULT_KERNEL_POLICY_SOURCE } from './kernel'
export type { ErrorBudgetPort, EscalationLevel, InterceptRequest, InterceptResult, KernelDecision, KernelStats, KernelVerdict } from './kernel'
export {
  RING_ORDER,
  RING_SURFACE_MAP,
  RING_SURFACE_COUNT,
  DEFAULT_RING_POLICIES,
  buildDefaultRingPolicies,
  ceilingsFor,
  checkRingAccess,
  describeRing,
  requiredRingFor,
  ringFromNumber,
  ringNumber,
  surfacesForRing,
  validateRingPolicies
} from './rings'
export type { RingRequest, RingCheckResult } from './rings'
export { compilePolicySet, evaluate, extractToolConstraint, formatNode, matchFirstPolicy } from './policy'
export type {
  CompiledPolicy,
  CompiledPolicySet,
  PolicyArrayNode,
  PolicyBinaryNode,
  PolicyEffect,
  PolicyEvalContext,
  PolicyHasNode,
  PolicyLiteralNode,
  PolicyMatchResult,
  PolicyNode,
  PolicyNotNode,
  PolicyPathNode,
  ToolConstraint
} from './policy'
export { VotingService, tallyBallots } from './voting'
export type { Ballot, BallotTally, ModelBallotPort, TallyOptions } from './voting'

/** Everything the kernel surface exposes, assembled. */
export interface KernelServices {
  /** The ring tables and enforcement helpers (static, pure). */
  rings: {
    order: readonly string[]
    surfaceMap: Readonly<Record<string, string>>
    requiredRingFor(surface: string): string | null
    check(
      subjectRing: 'ring0' | 'ring1' | 'ring2' | 'ring3',
      surface: string,
      request?: RingRequest
    ): RingCheckResult
    ceilingsFor(ring: 'ring0' | 'ring1' | 'ring2' | 'ring3'): ReturnType<typeof ceilingsFor>
    surfacesForRing(ring: 'ring0' | 'ring1' | 'ring2' | 'ring3'): string[]
    describeRing(ring: 'ring0' | 'ring1' | 'ring2' | 'ring3'): string
  }
  /** The DSL compiler and evaluator (static, pure). */
  policy: {
    compilePolicySet: typeof compilePolicySet
    evaluate: typeof evaluate
    matchFirstPolicy: typeof matchFirstPolicy
  }
  /** The sovereign kernel instance. */
  kernel: SovereignKernel
  /** The cross-model voting service. */
  voting: VotingService
}

/** Options for the composed kernel services. */
export interface KernelServicesOptions {
  /** Policy source; the built-in conservative baseline applies otherwise. */
  policySource?: string
  /** The error-budget port; a full budget applies otherwise. */
  errorBudget?: ErrorBudgetPort
  /** The ballot-collection port; a declining port applies otherwise. */
  ballotPort?: ModelBallotPort
  /** Clock injection for deterministic tests. */
  now?: () => Date
}

/**
 * Assembles the kernel services against a store directory: ring tables
 * anchored at the real app paths, the compiled policy set, the kernel with
 * its persisted trace/escalation rings, and the voting service. The data
 * root layout is created (idempotently) through the sovereign data root.
 */
export function createKernelServices(storeDir: string, opts: KernelServicesOptions = {}): KernelServices {
  resolveSovereignRoot()
  const kernel = new SovereignKernel({
    storeDir,
    policySource: opts.policySource,
    errorBudget: opts.errorBudget,
    now: opts.now
  })
  const voting = new VotingService({
    storeDir,
    port: opts.ballotPort ?? decliningBallotPort(),
    now: opts.now
  })
  return {
    rings: {
      order: RING_ORDER,
      surfaceMap: RING_SURFACE_MAP,
      requiredRingFor,
      check: checkRingAccess,
      ceilingsFor,
      surfacesForRing,
      describeRing
    },
    policy: {
      compilePolicySet,
      evaluate,
      matchFirstPolicy
    },
    kernel,
    voting
  }
}

/**
 * The default ballot port for installations that have not wired the model
 * router yet: it declines to produce ballots, so every `vote()` call fails
 * loudly with an input error instead of fabricating a quorum.
 */
function decliningBallotPort(): ModelBallotPort {
  return {
    async collect(): Promise<Ballot[]> {
      throw new Error(
        'kernel voting: no ballot port was wired — connect the model router before calling vote()'
      )
    }
  }
}
