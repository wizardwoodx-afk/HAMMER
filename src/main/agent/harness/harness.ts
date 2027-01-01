import type { PermissionMode } from '@shared/types'
import { modeForEngine, type EngineId, type LegacyTaskMode } from '@shared/engines'
import {
  buildOutcomePassport,
  checkIntentDrift,
  compileIntentContract,
  simulateToolPreflight,
  type IntentContract,
  type OutcomePassport,
  type PreflightSimulation
} from '../governance/index'
import {
  CitationLedger,
  compileRoutineFromTrace,
  type CompiledRoutine
} from '../enterprise/index'
import { auditCognitiveBiases, detectImpasse, selectThoughtArchitecture } from './biasCritic'
import {
  classifyHarnessDepth,
  evaluateBoundary,
  evaluateDecisionGate
} from './decisionGate'
import type {
  BiasAuditResult,
  DecisionGateEvaluation,
  HarnessPhase,
  HarnessState,
  ImpasseRecord,
  ThoughtArchitectureKind
} from './types'

export interface HarnessInitInput {
  userMessage: string
  /** The engine the turn runs under: the authority for depth and boundary. */
  engineId: EngineId
  permissionMode: PermissionMode
  folders: string[]
  availableTools: string[]
}

/**
 * SelfImpulseHarness — Unified runtime state machine for agent execution.
 *
 * Replaces ad-hoc prompt-only reasoning with deterministic phase transitions:
 *   intake_and_boundary → frame_and_plan → decision_gate → execute_spiral
 *   → bias_critic → deliver_and_consolidate
 */
export class SelfImpulseHarness {
  private state: HarnessState
  /** The compatibility spelling derived from the engine; never supplied by callers. */
  private readonly mode: LegacyTaskMode
  private readonly permissionMode: PermissionMode
  private readonly readTargets = new Set<string>()
  private readonly intentContract: IntentContract
  private readonly citations = new CitationLedger()
  private actionCounters = { reads: 0, writes: 0, executes: 0, denied: 0 }
  private policyCounters = { allow: 0, ask: 0, deny: 0 }

  constructor(input: HarnessInitInput) {
    /* The engine is the input; the legacy mode spelling is derived here and
     * only used by the governance helpers that still speak it. */
    const mode = modeForEngine(input.engineId)
    this.mode = mode
    this.permissionMode = input.permissionMode
    this.intentContract = compileIntentContract({
      taskId: `turn_${Date.now().toString(36)}`,
      goalStatement: input.userMessage,
      mode,
      folders: input.folders
    })
    const depth = classifyHarnessDepth({
      userMessage: input.userMessage,
      mode,
      folders: input.folders
    })
    const boundary = evaluateBoundary({
      userMessage: input.userMessage,
      mode,
      folders: input.folders,
      availableTools: input.availableTools
    })
    this.state = {
      depth,
      phase: 'intake_and_boundary',
      boundary,
      clarity: {
        missingSlots: boundary.missingSlots,
        priorities: []
      },
      spiralCount: 0,
      failedToolStreak: 0,
      distinctSourcesRead: 0,
      mutatedPaths: [],
      toolHistory: []
    }
  }

  getState(): HarnessState {
    return this.state
  }

  setPhase(phase: HarnessPhase): void {
    this.state.phase = phase
  }

  /**
   * Evaluates a proposed tool call against the Intent Contract, Digital Twin
   * Preflight, and Decision Gate before execution.
   */
  gateToolCall(
    toolName: string,
    args: Record<string, unknown>
  ): DecisionGateEvaluation & {
    preflight: PreflightSimulation
    driftAllowed: boolean
    driftReason?: string
  } {
    this.state.phase = 'decision_gate'
    if (this.state.impasse !== undefined) {
      // Two strikes: the router refuses the call rather than letting the loop
      // retry a third time. The halt is enforced here, not prompted for.
      const halted: DecisionGateEvaluation = {
        toolName,
        reversible: false,
        downsideSurvivable: true,
        probabilitiesKnown: true,
        outcome: 'protect_against_ruin',
        requiresApproval: true,
        requiresSecondOrder: false,
        requiresFallback: true,
        rationale: `impasse: ${this.state.impasse.reason}. ${this.state.impasse.correctiveAction}`
      }
      this.actionCounters.denied += 1
      this.policyCounters.deny += 1
      this.state.lastGate = halted
      return {
        ...halted,
        preflight: simulateToolPreflight(toolName, args),
        driftAllowed: false,
        driftReason: `impasse: ${this.state.impasse.reason}`
      }
    }
    const drift = checkIntentDrift(this.intentContract, toolName)
    const preflight = simulateToolPreflight(toolName, args)
    const evaluation = evaluateDecisionGate({
      toolName,
      args,
      mode: this.mode,
      permissionMode: this.permissionMode
    })
    if (!drift.allowed) {
      this.actionCounters.denied += 1
      this.policyCounters.deny += 1
    } else if (evaluation.requiresApproval) {
      this.policyCounters.ask += 1
    } else {
      this.policyCounters.allow += 1
    }
    if (preflight.actionClass === 'read' || preflight.actionClass === 'search') {
      this.actionCounters.reads += 1
    } else if (preflight.actionClass === 'write' || preflight.actionClass === 'delete') {
      this.actionCounters.writes += 1
    } else if (preflight.actionClass === 'execute') {
      this.actionCounters.executes += 1
    }
    this.state.lastGate = evaluation
    return {
      ...evaluation,
      preflight,
      driftAllowed: drift.allowed,
      driftReason: drift.reason
    }
  }

  getIntentContract(): IntentContract {
    return this.intentContract
  }

  /** The recorded two-strike halt, or null while the turn may keep working. */
  getImpasse(): ImpasseRecord | null {
    return this.state.impasse ?? null
  }

  issueOutcomePassport(
    status: OutcomePassport['status'],
    artifacts: string[] = [],
    uncertainties: string[] = []
  ): OutcomePassport {
    return buildOutcomePassport({
      taskId: this.intentContract.taskId,
      status,
      contract: this.intentContract,
      actions: { ...this.actionCounters },
      policyDecisions: { ...this.policyCounters },
      artifacts,
      uncertainties
    })
  }

  getCitations() {
    return this.citations.list()
  }

  compileReusableRoutine(title: string): CompiledRoutine {
    return compileRoutineFromTrace({
      title,
      trace: this.state.toolHistory
    })
  }

  /**
   * Records a completed tool outcome into the #4 Design Spiral & #6 Bias tracking.
   */
  recordToolOutcome(
    toolName: string,
    args: Record<string, unknown>,
    outcome: { isError?: boolean; mutatedPaths?: string[] }
  ): void {
    this.state.phase = 'execute_spiral'
    const target =
      typeof args.path === 'string'
        ? args.path
        : typeof args.file === 'string'
          ? args.file
          : typeof args.command === 'string'
            ? args.command
            : undefined

    const isError = Boolean(outcome.isError)
    this.state.toolHistory.push({ tool: toolName, target, isError })

    if (isError) {
      this.state.failedToolStreak += 1
      if (this.state.failedToolStreak >= 2) {
        this.state.spiralCount += 1
      }
      const impasse = detectImpasse(this.state)
      if (impasse !== null) {
        this.state.impasse = impasse
      }
    } else {
      this.state.failedToolStreak = 0
      this.state.impasse = undefined
      if (
        target &&
        ['read_file', 'search_files', 'web_fetch', 'web_search'].includes(toolName)
      ) {
        this.readTargets.add(target)
        this.state.distinctSourcesRead = this.readTargets.size
        const kind = toolName === 'web_fetch' || toolName === 'web_search' ? 'web' : 'file'
        this.citations.record(kind, target, true)
      }
    }

    if (outcome.mutatedPaths?.length) {
      for (const p of outcome.mutatedPaths) {
        if (!this.state.mutatedPaths.includes(p)) {
          this.state.mutatedPaths.push(p)
        }
      }
    }
  }

  /**
   * Runs the #6 Cognitive Bias audit before final answer delivery.
   */
  runBiasAudit(): BiasAuditResult {
    this.state.phase = 'bias_critic'
    const audit = auditCognitiveBiases(this.state)
    this.state.biasAudit = audit
    return audit
  }

  /**
   * Selects a #5/#14 Thought Architecture for the delivered response.
   */
  finalizeArchitecture(
    kind: ThoughtArchitectureKind,
    title: string,
    nodes: string[]
  ): HarnessState {
    this.state.phase = 'deliver_and_consolidate'
    this.state.architecture = selectThoughtArchitecture(kind, title, nodes)
    return this.state
  }

  /**
   * Produces a concise, state-driven execution constraint block injected into
   * the model turn based on the current deterministic `HarnessState`.
   */
  buildRuntimeConstraints(): string | null {
    const parts: string[] = []
    if (!this.state.boundary.allowed) {
      parts.push(
        `[HARNESS BOUNDARY] ${this.state.boundary.reason} Offer this instead: ${this.state.boundary.alternative ?? 'Ask for clarification.'}`
      )
    } else if (this.state.clarity.missingSlots.length > 0) {
      parts.push(
        `[HARNESS CLARITY] Missing required context (${this.state.clarity.missingSlots.join(', ')}). Ask concisely before mutating state.`
      )
    }

    if (this.state.depth === 'deliberate' || this.state.depth === 'governed') {
      parts.push(
        `[HARNESS MODE: ${this.state.depth.toUpperCase()}] Frame opposing hypotheses (thesis vs antithesis) before committing, prioritize top 1-3 high-impact steps, and keep a Plan B fallback.`
      )
    }

    if (this.state.depth === 'governed') {
      parts.push(
        '[HARNESS DECISION GATE] Map 1st/2nd/3rd-order consequences for irreversible actions and verify mutations with a post-edit check.'
      )
    }

    if (this.state.failedToolStreak >= 2) {
      parts.push(
        `[HARNESS SPIRAL PIVOT] ${this.state.failedToolStreak} consecutive tool failures detected. Do not repeat the same call; re-evaluate assumptions and choose an alternative approach.`
      )
    }

    if (this.state.impasse !== undefined) {
      parts.push(`[HARNESS IMPASSE] ${this.state.impasse.reason}. ${this.state.impasse.correctiveAction}`)
    }

    return parts.length ? parts.join('\n') : null
  }
}
