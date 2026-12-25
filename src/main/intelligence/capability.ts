/**
 * Executable intelligence capability contract.
 *
 * A capability is a small, typed, testable mechanism derived from research.
 * It never grants authority: it receives a context the runtime already
 * authorized, and it returns outputs plus its own verification checks.
 * Hard permissions, approvals and memory isolation stay in the runtime.
 */
import type { ImplementationType } from '../evidence'

export type CapabilityMode = 'personal' | 'work'
export type WorkProfile = 'business_operator' | 'professional_coworker'

export interface CapabilityContext {
  mode: CapabilityMode
  profile?: WorkProfile
  requestText: string
  taskId?: string
  /** Injected clock: capabilities never call Date.now() directly. */
  now: number
}

export interface CapabilityCheck {
  check: string
  ok: boolean
  detail: string
}

export interface CapabilityOutcome {
  ok: boolean
  outputs: Record<string, unknown>
  rationale: string
  verification: CapabilityCheck[]
}

export interface ExecutableCapability {
  /** Matches the operationalization feature id (`feat-*`). */
  id: string
  /** Evidence artifact id (`ev-*`) this capability is traceable to. */
  researchId: string
  capability: string
  implementationType: ImplementationType
  /** Which intelligence areas may use it; a shared capability lists both. */
  modes: CapabilityMode[]
  /** Conditions under which the runtime should consider this capability. */
  executionConditions: string[]
  requiredInputs: string[]
  expectedOutputs: string[]
  validationTests: string[]
  limitations: string[]
  run(context: CapabilityContext, input: unknown): CapabilityOutcome | Promise<CapabilityOutcome>
}
