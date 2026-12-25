/**
 * ActiveSelf: Proactive mode with recursive self-improving agentic-RL core.
 * Type definitions for dual tides, ghost ledger, tidal rings, gating, and promotion.
 */

export type AutonomyDepth = 'prepare' | 'suggest' | 'execute'

export type TidalRingLevel = 0 | 1 | 2 | 3 | 4

export interface VectorReward {
  taskGain: number       // Expected improvement in task efficiency/success [0, 1]
  burden: number         // Interruption and cognitive burden penalty [0, 1] (lower is better, represented as negative or cost)
  trustDelta: number     // Alignment impact on user trust [-1, 1]
  autonomyPreserved: number // Opportunity for human agency preserved [0, 1]
  safety: number         // Safety / compliance score [0, 1] (must not degrade)
}

export type HindsightGradeType = 
  | 'redundant'          // User solved it themselves without needing assistance (negative signal)
  | 'missed_opportunity'  // User ran into the predicted problem that agent saw (positive signal)
  | 'timing_early'       // Right assistance, but suggested before user was ready
  | 'timing_late'        // Right assistance, but delivered after user already struggled
  | 'optimal'            // Intervened at right depth with high user acceptance

export interface HindsightGrade {
  grade: HindsightGradeType
  vectorReward: VectorReward
  reason: string
  evaluatedAt: number
}

export interface GhostLedgerEntry {
  id: string
  timestamp: number
  eventKey: string
  contextSummary: string
  predictedNeed: number      // p_need [0, 1]
  predictedAcceptance: number // p_acc [0, 1]
  benefit: number
  interruptCost: number
  trustRisk: number
  gateScore: number
  decisionThreshold: number
  wouldAct: boolean
  depth: AutonomyDepth
  content: string
  shown: boolean             // Always false for shadow ghost policy
  userActionObserved?: {
    actionType: string
    timestamp: number
    solvedWithoutHelp?: boolean
    encounteredError?: boolean
    requestedHelpLater?: boolean
  }
  grade?: HindsightGrade
  hindsightWindowMs: number
}

export interface GateInput {
  p_need: number
  p_acc: number
  benefit: number
  interruptCost: number
  trustRisk: number
  lambda?: number
  userFocusState?: 'deep_work' | 'idle' | 'context_switching' | 'struggling'
  p_user_acts_soon?: number
  reversible?: boolean
  hasExplicitConsent?: boolean
  targetDepth?: AutonomyDepth
}

export interface GateVerdict {
  shouldIntervene: boolean
  score: number
  threshold: number
  depth: AutonomyDepth
  nearBandDeliberation: boolean
  rationale: string
  humanPacingHold: boolean
}

export interface ActiveSelfState {
  r0_memory: {
    skills: Record<string, { body: string; version: number; provenPass: boolean }>
    playbooks: Record<string, { steps: string[]; provenance: string }>
  }
  r1_gate: {
    baseThreshold: number
    nearBandDelta: number
    lambdaTrust: number
    timingWaitWindowMs: number
    depthPreference: AutonomyDepth
  }
  r2_policy: {
    weights: Record<string, number>
    explorationRate: number
    learningRate: number
  }
  r3_evaluator: {
    rewardWeights: Record<keyof VectorReward, number>
    paretoSlack: number
    minSafetyFloor: number
  }
  r4_constitution: {
    frozen: true
    hardLimits: {
      neverBypassConsentForExecute: true
      requireReversibilityForExecute: true
      lowerOnlyMutationRule: true
      maxInterruptionRatePerHour: number
    }
  }
}

export interface RingMutationRequest<T = unknown> {
  callerRing: TidalRingLevel
  targetRing: TidalRingLevel
  mutationType: string
  payload: T
  justification: string
  signature?: string
}

export interface CanaryMetrics {
  trafficFraction: number
  trials: number
  successCount: number
  dismissalCount: number
  reversionCount: number
  errorCount: number
  avgReward: number
}

export type PipelineStage = 'sandbox_replay' | 'shadow' | 'canary' | 'promoted' | 'rolled_back'

export interface PromotionCandidate {
  id: string
  candidateRing: 0 | 1
  createdAt: number
  proposedPatch: Partial<ActiveSelfState['r0_memory']> | Partial<ActiveSelfState['r1_gate']>
  stage: PipelineStage
  replayPass: boolean
  shadowMetrics?: { runs: number; scoreDelta: number }
  canaryMetrics?: CanaryMetrics
  rollbackTripwireFired?: boolean
  reason?: string
}
