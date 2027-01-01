/**
 * SelfImpulse Harness — Core Cognitive & Governance Contracts.
 *
 * Encodes the 15 reasoning, decision, boundary, bias-guard, and visual-thought
 * frameworks directly into typed runtime state and deterministic gates rather
 * than relying on prompt compliance alone.
 */

export type HarnessDepth = 'fast' | 'deliberate' | 'governed'

export type HarnessPhase =
  | 'intake_and_boundary'
  | 'frame_and_plan'
  | 'decision_gate'
  | 'execute_spiral'
  | 'bias_critic'
  | 'deliver_and_consolidate'

export type ClaritySlot = 'what' | 'who' | 'where' | 'when' | 'why' | 'how'

export interface BoundaryCheck {
  allowed: boolean
  reason?: string
  alternative?: string
  missingSlots: ClaritySlot[]
}

export interface SecondOrderEffects {
  decision: string
  firstOrder: string[]
  secondOrder: string[]
  thirdOrder: string[]
  risks: string[]
  opportunities: string[]
}

export interface JanusianFrame {
  thesis: string
  antithesis: string
  synthesis: string
}

export interface ClarityFrame {
  missingSlots: ClaritySlot[]
  priorities: string[]
  planB?: string
}

export type DecisionOutcome =
  | 'decide_and_test'
  | 'slow_down_and_approve'
  | 'protect_against_ruin'
  | 'build_flexibility'

export interface DecisionGateEvaluation {
  toolName: string
  reversible: boolean
  downsideSurvivable: boolean
  probabilitiesKnown: boolean
  outcome: DecisionOutcome
  requiresApproval: boolean
  requiresSecondOrder: boolean
  requiresFallback: boolean
  rationale: string
}

export type CognitiveBiasKind =
  | 'sunk_cost'
  | 'confirmation'
  | 'anchoring'
  | 'availability'
  | 'status_quo'
  | 'survivorship'
  | 'overconfidence'
  | 'premature_closure'
  | 'framing'
  | 'planning_fallacy'
  | 'loss_aversion'
  | 'illusion_of_validity'
  | 'overreliance'

export interface BiasAuditResult {
  passed: boolean
  triggeredBiases: CognitiveBiasKind[]
  correctiveAction?: string
}

/**
 * A halt the router enforces rather than prompts for: the same call failing
 * twice in a row is an impasse, not a retry.
 */
export interface ImpasseRecord {
  kind: 'repeated_tool_failure'
  strikes: number
  tool: string
  target?: string
  reason: string
  correctiveAction: string
}

export type ThoughtArchitectureKind =
  | 'timeline'
  | 'hierarchy'
  | 'cluster'
  | 'sequence'
  | 'comparison'
  | 'causal_chain'
  | 'feedback_loop'
  | 'constellation'
  | 'spectrum'
  | 'tension'
  | 'layer'
  | 'open_field'
  | 'bridge_analogy'
  | 'matrix'
  | 'funnel'
  | 'quadrant'

export interface ThoughtArchitecture {
  kind: ThoughtArchitectureKind
  title: string
  reveals: string
  hides: string
  nodes: string[]
}

export interface ToolHistoryEntry {
  tool: string
  target?: string
  isError: boolean
}

export interface HarnessState {
  depth: HarnessDepth
  phase: HarnessPhase
  boundary: BoundaryCheck
  clarity: ClarityFrame
  janusian?: JanusianFrame
  secondOrder?: SecondOrderEffects
  lastGate?: DecisionGateEvaluation
  biasAudit?: BiasAuditResult
  impasse?: ImpasseRecord
  architecture?: ThoughtArchitecture
  spiralCount: number
  failedToolStreak: number
  distinctSourcesRead: number
  mutatedPaths: string[]
  toolHistory: ToolHistoryEntry[]
}
