import type {
  BiasCheckResult,
  CognitiveBiasId,
  CognitiveTaskState,
  ImpasseCode as SharedImpasseCode,
  RoutingTier,
  ThoughtArchitectureId as SharedThoughtArchitectureId,
  ThoughtArchitectureSpec,
  VaultMode,
} from '@shared/osContracts'

export type BoundaryVerdict = 'proceed' | 'ask_surgical' | 'refuse_with_alternative'

export interface BoundaryRequest {
  objective: string
  hasRequiredPermissions: boolean
  withinCapacityBudget: boolean
  ambiguityScore: number // 0..1
  irreversible: boolean
}

export interface BoundaryDecision {
  verdict: BoundaryVerdict
  message: string
  safeAlternative?: string
}

/** S0: Auto-Yes Trap prevention gate. */
export function evaluateBoundaryGate(req: BoundaryRequest): BoundaryDecision {
  if (!req.hasRequiredPermissions) {
    return {
      verdict: 'refuse_with_alternative',
      message: `I can't safely execute "${req.objective}" without the required permissions, but I can prepare a read-only dry-run plan.`,
      safeAlternative: 'Prepare read-only dry-run plan',
    }
  }
  if (!req.withinCapacityBudget) {
    return {
      verdict: 'refuse_with_alternative',
      message: `I can't safely complete "${req.objective}" within the current capacity/spend budget, but I can scope it to the top 3 priorities.`,
      safeAlternative: 'Scope to top 3 priorities',
    }
  }
  if (req.ambiguityScore >= 0.7 && req.irreversible) {
    return {
      verdict: 'ask_surgical',
      message: 'High-ambiguity irreversible action: please confirm the exact target and rollback expectation before proceeding.',
    }
  }
  return { verdict: 'proceed', message: 'Boundary checks passed.' }
}

export function calibrateAskVsAssume(
  ambiguity: number,
  mistakeBlastRadius: number,
  attentionBudgetRemaining: number
): { action: 'act_silently' | 'ask_surgical' | 'escalate_irreversible'; riskScore: number } {
  const riskScore = Number((Math.max(0, Math.min(1, ambiguity)) * Math.max(0, Math.min(1, mistakeBlastRadius))).toFixed(3))
  if (riskScore >= 0.7) return { action: 'escalate_irreversible', riskScore }
  if (riskScore >= 0.35 && attentionBudgetRemaining > 0) return { action: 'ask_surgical', riskScore }
  return { action: 'act_silently', riskScore }
}

export function routeSystem1Or2(options: {
  hasCompiledDag: boolean
  reversible: boolean
  complexity: number
  vault: VaultMode
}): RoutingTier {
  if (options.hasCompiledDag) return 'compiled_dag'
  if (options.reversible && options.complexity < 0.4 && options.vault === 'personal') {
    return 'system1_fast'
  }
  return 'system2_spiral'
}

export const SIX_W_CRITICAL_PROBES: ReadonlyArray<{
  axis: 'WHO' | 'WHAT' | 'WHERE' | 'WHEN' | 'WHY' | 'HOW'
  question: string
}> = [
  { axis: 'WHO', question: 'Who benefits or bears the blast radius if this fails?' },
  { axis: 'WHO', question: 'Who owns the source of truth and final sign-off?' },
  { axis: 'WHO', question: 'Who is excluded or unconsulted in this framing?' },
  { axis: 'WHO', question: 'Who has permissions vs. who is asking?' },
  { axis: 'WHAT', question: 'What is verified fact vs. unverified assumption?' },
  { axis: 'WHAT', question: 'What is the smallest reversible slice?' },
  { axis: 'WHAT', question: 'What explicitly stays OUT of scope (Explicit NOs)?' },
  { axis: 'WHAT', question: 'What breaks if this succeeds?' },
  { axis: 'WHERE', question: 'Where does the data live (personal vs. work vault)?' },
  { axis: 'WHERE', question: 'Where are the trust/egress boundaries crossed?' },
  { axis: 'WHERE', question: 'Where is the single point of failure?' },
  { axis: 'WHERE', question: 'Where can we test in shadow/CoW before live commit?' },
  { axis: 'WHEN', question: 'When does this expire, stale, or conflict with quiet hours?' },
  { axis: 'WHEN', question: 'When is the point of no return (irreversibility)?' },
  { axis: 'WHEN', question: 'When were the supporting facts last verified?' },
  { axis: 'WHEN', question: 'When should we trigger a 2-strike branch reset?' },
  { axis: 'WHY', question: 'Why is this the root cause rather than a symptom?' },
  { axis: 'WHY', question: 'Why now instead of deferring or automating?' },
  { axis: 'WHY', question: 'Why might the opposite hypothesis be true?' },
  { axis: 'WHY', question: 'Why does the user want this outcome (desiredOutcomeSpec)?' },
  { axis: 'HOW', question: 'How do we verify completion mechanically?' },
  { axis: 'HOW', question: 'How do we roll back in 1 click if it regresses?' },
  { axis: 'HOW', question: 'How can this run deterministically at 0 LLM tokens?' },
  { axis: 'HOW', question: 'How do we isolate untrusted inputs from privileged tools?' },
]

export interface ClarityFrame {
  clusters: string[]
  top3: string[]
  explicitNos: string[]
  sixWProbes: string[]
}

/** S1: Capture -> Cluster (4-7) -> Top 3 + Explicit NOs + targeted 6W probes. */
export function buildClarityFrame(items: string[]): ClarityFrame {
  const cleaned = items.map((s) => s.trim()).filter(Boolean)
  const clusters = cleaned.slice(0, 7)
  const top3 = clusters.slice(0, 3)
  const explicitNos = clusters.slice(3)
  return {
    clusters,
    top3,
    explicitNos,
    sixWProbes: [
      'Which items are verified facts vs. assumptions?',
      'Who is affected if the primary action is wrong?',
      'How can we test this in shadow/dry-run mode before committing?',
    ],
  }
}

/** All 16 Thought Architectures (8 Thinking Maps + 8 Visual Structures) with reveals + hides axes. */
export const THOUGHT_ARCHITECTURES_16: readonly ThoughtArchitectureSpec[] = [
  { id: 'circle', name: 'Circle Map', family: 'thinking_map', reveals: 'Context, boundaries, and frame of reference', hides: 'Causal order and priority ranking', counterCheckPrompt: 'Check ordering and priority outside the circle.' },
  { id: 'bubble', name: 'Bubble Map', family: 'thinking_map', reveals: 'Core attributes and qualities', hides: 'Relationships and dynamic changes over time', counterCheckPrompt: 'Verify how attributes interact over time.' },
  { id: 'double_bubble', name: 'Double Bubble Map', family: 'thinking_map', reveals: 'Similarities and differences between two options', hides: 'Third-way syntheses and hidden options', counterCheckPrompt: 'Check for a third option beyond A vs B.' },
  { id: 'tree', name: 'Tree Map', family: 'thinking_map', reveals: 'Classification and taxonomy hierarchy', hides: 'Cross-cutting dependencies across branches', counterCheckPrompt: 'Audit cross-branch dependencies.' },
  { id: 'brace', name: 'Brace Map', family: 'thinking_map', reveals: 'Part-to-whole structural decomposition', hides: 'Emergent system behavior when parts run together', counterCheckPrompt: 'Verify runtime integration effects.' },
  { id: 'flow', name: 'Flow Map', family: 'thinking_map', reveals: 'Sequential steps and stages', hides: 'Parallel branches and feedback loops', counterCheckPrompt: 'Check for parallel paths and loops.' },
  { id: 'multi_flow', name: 'Multi-Flow Map', family: 'thinking_map', reveals: 'Multiple causes and downstream effects', hides: 'Feedback delays and non-linear thresholds', counterCheckPrompt: 'Check delayed second-order effects.' },
  { id: 'bridge', name: 'Bridge Map', family: 'thinking_map', reveals: 'Cross-domain analogies and structural transfers', hides: 'Domain-specific edge cases where the analogy breaks', counterCheckPrompt: 'Identify where the analogy fails.' },
  { id: 'timeline', name: 'Timeline', family: 'visual_structure', reveals: 'Chronological sequence and deadlines', hides: 'Simultaneous root causes outside the timeline', counterCheckPrompt: 'Audit non-temporal structural causes.' },
  { id: 'cluster', name: 'Cluster', family: 'visual_structure', reveals: 'Natural affinity groupings', hides: 'Explicit causal links between groups', counterCheckPrompt: 'Trace causal links across clusters.' },
  { id: 'feedback_loop', name: 'Feedback Loop', family: 'visual_structure', reveals: 'Reinforcing and balancing cycles', hides: 'One-off external shocks and ownership boundaries', counterCheckPrompt: 'Verify ownership and exogenous shocks.' },
  { id: 'constellation', name: 'Constellation', family: 'visual_structure', reveals: 'Multi-node network topology', hides: 'Temporal order and step-by-step execution', counterCheckPrompt: 'Map execution sequence over the graph.' },
  { id: 'spectrum', name: 'Spectrum', family: 'visual_structure', reveals: 'Continuous gradients between extremes', hides: 'Discrete binary compliance gates', counterCheckPrompt: 'Verify hard binary thresholds.' },
  { id: 'tension', name: 'Tension Map', family: 'visual_structure', reveals: 'Competing polarities and tradeoffs', hides: 'Sequential dependencies and feedback loops', counterCheckPrompt: 'Audit dependencies and third-way options.' },
  { id: 'layer', name: 'Layer Stack', family: 'visual_structure', reveals: 'Abstraction boundaries and trust tiers', hides: 'Cross-layer latency and coupling', counterCheckPrompt: 'Check end-to-end latency across layers.' },
  { id: 'open_field', name: 'Open Field', family: 'visual_structure', reveals: 'Unconstrained exploration space', hides: 'Hard constraints and budget boundaries', counterCheckPrompt: 'Apply concrete constraints and caps.' },
]

export function selectArchitectureSpec(problem: string): ThoughtArchitectureSpec {
  const lower = problem.toLowerCase()
  const pick = (id: SharedThoughtArchitectureId) => THOUGHT_ARCHITECTURES_16.find((a) => a.id === id)!
  if (/\b(vs|tradeoff|trade-off|conflict|balance)\b/.test(lower)) return pick('tension')
  if (/\b(loop|cycle|retry|spiral|compounding)\b/.test(lower)) return pick('feedback_loop')
  if (/\b(compare|difference|versus)\b/.test(lower)) return pick('double_bubble')
  if (/\b(cause|effect|why|root)\b/.test(lower)) return pick('multi_flow')
  if (/\b(timeline|schedule|deadline|when)\b/.test(lower)) return pick('timeline')
  if (/\b(layer|security|vault|architecture)\b/.test(lower)) return pick('layer')
  return pick('flow')
}

export type ThoughtArchitectureId =
  | 'causal_chain'
  | 'tension_map'
  | 'feedback_loop'
  | 'hierarchy'
  | 'timeline'
  | 'bridge_analogy'
  | 'first_principles'
  | 'inversion'

export interface ThoughtArchitectureSelection {
  architecture: ThoughtArchitectureId
  reveals: string
  hides: string
}

/** S2: Legacy-compatible selector + mandatory Hides Blind-Spot Audit. */
export function selectThoughtArchitecture(problem: string): ThoughtArchitectureSelection {
  const lower = problem.toLowerCase()
  if (/\b(vs|tradeoff|trade-off|conflict|balance)\b/.test(lower)) {
    return {
      architecture: 'tension_map',
      reveals: 'Competing constraints and polarities that cannot be solved by picking one side blindly.',
      hides: 'Sequential root-cause dependencies and long-term compounding feedback loops.',
    }
  }
  if (/\b(loop|cycle|retry|spiral|compounding)\b/.test(lower)) {
    return {
      architecture: 'feedback_loop',
      reveals: 'Reinforcing or balancing loops driving repeated behavior.',
      hides: 'Point-in-time ownership boundaries and external one-off shocks.',
    }
  }
  if (/\b(fail|break|risk|prevent|security)\b/.test(lower)) {
    return {
      architecture: 'inversion',
      reveals: 'Failure modes, blast radius, and pre-mortem breakpoints.',
      hides: 'Upside lateral opportunities and creative reframes.',
    }
  }
  return {
    architecture: 'causal_chain',
    reveals: 'Direct cause-and-effect chain from trigger to outcome.',
    hides: 'Second-order side effects, hidden stakeholders, and feedback delays.',
  }
}

/** S3: Split-Brain Solver (Divergent -> Lateral Bridge -> Convergent + Plan B/C). */
export function runSplitBrainSolver(
  problem: string,
  candidates: Array<{ id: string; description: string; isRootCause: boolean; evidenceScore: number; reversible: boolean }>
): { divergent: string[]; lateralReframe: string; selected: string; planB: string; planC: string } {
  const divergent = candidates.map((c) => c.description)
  const lateralReframe = `Lateral reframe for "${problem.slice(0, 60)}": invert constraint into read-only dry-run + CoW shadow.`
  const ranked = [...candidates].sort((a, b) => {
    const scoreA = a.evidenceScore + (a.isRootCause ? 0.2 : 0) + (a.reversible ? 0.15 : 0)
    const scoreB = b.evidenceScore + (b.isRootCause ? 0.2 : 0) + (b.reversible ? 0.15 : 0)
    return scoreB - scoreA
  })
  return {
    divergent,
    lateralReframe,
    selected: ranked[0]?.description ?? 'Minimal reversible step',
    planB: ranked[1]?.description ?? lateralReframe,
    planC: ranked[2]?.description ?? 'Escalate to human operator with full evidence',
  }
}

export type ImpasseCode = 'MISSING_INFO' | 'BLIND_SPOT_HIT' | 'AUTH_DRIFT' | 'SUNK_COST_LOOP'

export interface ImpasseRecovery {
  code: ImpasseCode
  reenterStage: 1 | 2 | 3
  resetBranch: boolean
}

/** S6: 2-Strike Sunk-Cost Breaker & Typed Impasse Classifier. */
export class TwoStrikeBreaker {
  private readonly failures = new Map<string, number>()

  recordFailure(branchKey: string, reason: string): ImpasseRecovery {
    const count = (this.failures.get(branchKey) ?? 0) + 1
    this.failures.set(branchKey, count)
    if (count >= 2) {
      this.failures.delete(branchKey)
      return { code: 'SUNK_COST_LOOP', reenterStage: 3, resetBranch: true }
    }
    const lower = reason.toLowerCase()
    if (/\b(401|403|token|oauth|auth|expired)\b/.test(lower)) {
      return { code: 'AUTH_DRIFT', reenterStage: 1, resetBranch: false }
    }
    if (/\b(missing|unknown|unclear|not found)\b/.test(lower)) {
      return { code: 'MISSING_INFO', reenterStage: 1, resetBranch: false }
    }
    return { code: 'BLIND_SPOT_HIT', reenterStage: 2, resetBranch: false }
  }

  reset(branchKey: string): void {
    this.failures.delete(branchKey)
  }
}

export function routeTypedImpasse(code: SharedImpasseCode): 1 | 2 | 3 | 'human' {
  switch (code) {
    case 'MISSING_EXTERNAL_DATA':
    case 'AMBIGUOUS_GOAL':
      return 1
    case 'BLIND_SPOT_HIT':
    case 'WRONG_MENTAL_MODEL':
      return 2
    case 'STRATEGY_FLAW':
    case 'TOOL_AUTH_OR_SCHEMA_DRIFT':
      return 3
    case 'TAINT_VIOLATION':
    case 'BUDGET_EXHAUSTED':
      return 'human'
  }
}

export interface DebiasInput {
  independentSources: number
  preMortemFailureMode: string
  originalGoalPreserved: boolean
  devilsAdvocateChecked?: boolean
  baseRateChecked?: boolean
  strikeCount?: number
  confidenceCalibrated?: boolean
  persuasiveFramingStripped?: boolean
  symmetricAttribution?: boolean
  localVaultValidated?: boolean
  passingInvariantsBalanced?: boolean
  cleanSlateChecked?: boolean
}

export interface DebiasVerdict {
  passed: boolean
  failedChecks: string[]
  checks?: BiasCheckResult[]
}

const ALL_13_BIASES: readonly CognitiveBiasId[] = [
  'confirmation',
  'anchoring',
  'availability',
  'sunk_cost',
  'dunning_kruger',
  'halo',
  'framing',
  'recency',
  'self_serving',
  'bandwagon',
  'optimism',
  'negativity',
  'endowment',
]

/** S4: Full 13-Bias Algorithmic Critic. */
export function runFull13BiasCritic(input: DebiasInput): { passed: boolean; checks: BiasCheckResult[] } {
  const checks: BiasCheckResult[] = ALL_13_BIASES.map((bias) => {
    switch (bias) {
      case 'confirmation':
        return { bias, triggered: input.devilsAdvocateChecked === false, mitigation: 'Run Devil\'s Advocate pass' }
      case 'anchoring':
        return { bias, triggered: input.independentSources < 2, mitigation: 'Require >= 2 independent sources' }
      case 'availability':
        return { bias, triggered: input.baseRateChecked === false, mitigation: 'Verify temporal vault base rate' }
      case 'sunk_cost':
        return { bias, triggered: (input.strikeCount ?? 0) >= 2, mitigation: 'Trigger 2-strike branch purge' }
      case 'dunning_kruger':
        return { bias, triggered: input.confidenceCalibrated === false, mitigation: 'Calibrate MCU against historical accuracy' }
      case 'halo':
      case 'framing':
        return { bias, triggered: input.persuasiveFramingStripped === false, mitigation: 'Strip authority/persuasive cues' }
      case 'recency':
        return { bias, triggered: !input.originalGoalPreserved, mitigation: 'Re-inject Stage 1 desiredOutcomeSpec' }
      case 'self_serving':
        return { bias, triggered: input.symmetricAttribution === false, mitigation: 'Attribute assumptions vs tool errors symmetrically' }
      case 'bandwagon':
        return { bias, triggered: input.localVaultValidated === false, mitigation: 'Validate against local vault constraints' }
      case 'optimism':
        return { bias, triggered: !input.preMortemFailureMode.trim(), mitigation: 'Require worst-case Pre-Mortem' }
      case 'negativity':
        return { bias, triggered: input.passingInvariantsBalanced === false, mitigation: 'Balance risks with passing invariants' }
      case 'endowment':
        return { bias, triggered: input.cleanSlateChecked === false, mitigation: 'Run clean-slate rewrite check' }
    }
  })
  return { passed: checks.every((c) => !c.triggered), checks }
}

/** S4: Legacy-compatible Debias Audit. */
export function runDebiasAudit(input: DebiasInput): DebiasVerdict {
  const failedChecks: string[] = []
  if (input.independentSources < 2) {
    failedChecks.push('anchoring_requires_two_independent_sources')
  }
  if (!input.preMortemFailureMode.trim()) {
    failedChecks.push('optimism_bias_requires_premortem')
  }
  if (!input.originalGoalPreserved) {
    failedChecks.push('recency_bias_drifted_from_original_goal')
  }
  const full = runFull13BiasCritic(input)
  for (const c of full.checks) {
    if (c.triggered && !['anchoring', 'optimism', 'recency'].includes(c.bias)) {
      failedChecks.push(`${c.bias}_bias_triggered`)
    }
  }
  return { passed: failedChecks.length === 0, failedChecks, checks: full.checks }
}

/** S4: Pre-Action Self-Evolving World-Model Simulator (updates failure priors without weight retraining). */
export class WorldModelSimulator {
  private readonly failureRates = new Map<string, { failures: number; total: number }>()

  predict(toolId: string): { expectedFailureRate: number; recommendation: 'proceed' | 'shadow_first' } {
    const stats = this.failureRates.get(toolId)
    const rate = stats && stats.total > 0 ? stats.failures / stats.total : 0
    return {
      expectedFailureRate: Number(rate.toFixed(3)),
      recommendation: rate >= 0.4 ? 'shadow_first' : 'proceed',
    }
  }

  recordOutcome(toolId: string, succeeded: boolean): void {
    const cur = this.failureRates.get(toolId) ?? { failures: 0, total: 0 }
    cur.total += 1
    if (!succeeded) cur.failures += 1
    this.failureRates.set(toolId, cur)
  }
}

export function createInitialCognitiveState(
  taskId: string,
  vault: VaultMode,
  rawProblemStatement: string,
  desiredOutcomeSpec: string,
  routingTier: RoutingTier = 'system2_spiral'
): CognitiveTaskState {
  return {
    taskId,
    vault,
    stage: 0,
    routingTier,
    rawProblemStatement,
    desiredOutcomeSpec,
    strikeCount: 0,
    milestones: [],
  }
}
