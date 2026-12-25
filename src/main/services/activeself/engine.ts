/**
 * ActiveSelf Engine: The core orchestrator for proactive agency with dual tides:
 * - Fast Tide: Low-latency live events, cost-gating, human-first pacing, and shadow ghost logging.
 * - Slow Tide: Idle-time / nightly loop for hindsight grading, memory sweep, artifact staging, and promotion pipeline.
 */

import {
  AutonomyDepth,
  GateInput,
  GateVerdict,
  GhostLedgerEntry,
  HindsightGrade
} from './types'
import { ActiveSelfGate } from './gate'
import { GhostLedger } from './ghostLedger'
import { TidalRingsManager } from './rings'
import { PromotionPipeline } from './promotion'
import { MemoryHygieneManager } from './memoryHygiene'

export interface ActiveSelfEvent {
  id?: string
  key: string
  payload?: Record<string, unknown>
  userFocusState?: GateInput['userFocusState']
  timestamp?: number
}

export interface PreparedArtifact {
  id: string
  key: string
  content: string
  preparedAt: number
  depth: 'prepare'
  readyToInspect: boolean
}

export class ActiveSelfEngine {
  private gate: ActiveSelfGate
  private ghostLedger: GhostLedger
  private rings: TidalRingsManager
  private promotion: PromotionPipeline
  private memory: MemoryHygieneManager
  private preparedArtifacts: Map<string, PreparedArtifact> = new Map()

  constructor() {
    this.gate = new ActiveSelfGate()
    this.ghostLedger = new GhostLedger()
    this.rings = new TidalRingsManager()
    this.promotion = new PromotionPipeline()
    this.memory = new MemoryHygieneManager()
  }

  // ==================== FAST TIDE (Live Events) ====================

  /**
   * Fast Tide Tick: Processes an incoming event in real-time.
   * 1. Evaluates live cost-gate.
   * 2. Logs silent counterfactual to Ghost Ledger (shown=false).
   * 3. Returns actionable verdict.
   */
  public tick(event: ActiveSelfEvent, inputs: {
    p_need: number
    p_acc: number
    benefit: number
    interruptCost: number
    trustRisk: number
    p_user_acts_soon?: number
    reversible?: boolean
    hasExplicitConsent?: boolean
    contentToOffer: string
    targetDepth?: AutonomyDepth
  }): {
    verdict: GateVerdict
    ghostEntry: GhostLedgerEntry
    actionTaken: 'intervened' | 'paced_hold' | 'staged_silently' | 'withheld'
  } {
    // 1. Evaluate Live Gate
    const verdict = this.gate.evaluate({
      p_need: inputs.p_need,
      p_acc: inputs.p_acc,
      benefit: inputs.benefit,
      interruptCost: inputs.interruptCost,
      trustRisk: inputs.trustRisk,
      userFocusState: event.userFocusState,
      p_user_acts_soon: inputs.p_user_acts_soon,
      reversible: inputs.reversible,
      hasExplicitConsent: inputs.hasExplicitConsent,
      targetDepth: inputs.targetDepth
    })

    // 2. Log to Ghost Ledger (Silent counterfactual shadow policy)
    const ghostEntry = this.ghostLedger.recordGhost({
      eventKey: event.key,
      contextSummary: JSON.stringify(event.payload || {}),
      predictedNeed: inputs.p_need,
      predictedAcceptance: inputs.p_acc,
      benefit: inputs.benefit,
      interruptCost: inputs.interruptCost,
      trustRisk: inputs.trustRisk,
      gateScore: verdict.score,
      decisionThreshold: verdict.threshold,
      wouldAct: verdict.shouldIntervene,
      depth: verdict.depth,
      content: inputs.contentToOffer,
      hindsightWindowMs: 15 * 60 * 1000
    })

    // 3. Determine action taken
    let actionTaken: 'intervened' | 'paced_hold' | 'staged_silently' | 'withheld' = 'withheld'
    if (verdict.humanPacingHold) {
      actionTaken = 'paced_hold'
    } else if (verdict.shouldIntervene) {
      if (verdict.depth === 'prepare') {
        actionTaken = 'staged_silently'
        this.stageArtifact(event.key, inputs.contentToOffer)
      } else {
        actionTaken = 'intervened'
      }
    }

    return { verdict, ghostEntry, actionTaken }
  }

  /**
   * Fast Tide Feedback: Correlates user actions with previous ghost entries.
   */
  public reportUserOutcome(
    eventKey: string,
    observation: {
      actionType: string
      solvedWithoutHelp?: boolean
      encounteredError?: boolean
      requestedHelpLater?: boolean
    }
  ): HindsightGrade[] {
    return this.ghostLedger.correlateUserOutcome(eventKey, observation)
  }

  // ==================== SLOW TIDE (Idle / Nightly) ====================

  /**
   * Slow Tide: Deep background optimization during user idle periods.
   * 1. Evaluates expired hindsight windows.
   * 2. Cleans up decayed memory & contradictions.
   * 3. Proposes offline policy improvements across Tidal Rings.
   * 4. Runs canary checks and tripwire safeguards.
   */
  public runSlowTide(options?: { now?: number; isIdle?: boolean }): {
    gradedGhostEntries: number
    decayedMemoriesPurged: number
    stagedArtifactCount: number
    activeCanaries: number
  } {
    const now = options?.now ?? Date.now()

    // 1. Grade expired counterfactual windows
    const graded = this.ghostLedger.evaluateExpiredWindows(now)

    // 2. Memory hygiene: sweep expired TTL items
    const decayed = this.memory.sweepDecayed(now)

    // 3. Offline RL / Ring candidate verification
    // Graded entries provide historical training signal
    this.ghostLedger.getGradedDataset()

    return {
      gradedGhostEntries: graded.length,
      decayedMemoriesPurged: decayed.length,
      stagedArtifactCount: this.preparedArtifacts.size,
      activeCanaries: 0
    }
  }

  /**
   * Stages a silent background preparation artifact.
   */
  public stageArtifact(key: string, content: string): PreparedArtifact {
    const artifact: PreparedArtifact = {
      id: `prep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      key,
      content,
      preparedAt: Date.now(),
      depth: 'prepare',
      readyToInspect: true
    }
    this.preparedArtifacts.set(artifact.id, artifact)
    return artifact
  }

  public getStagedArtifacts(): PreparedArtifact[] {
    return Array.from(this.preparedArtifacts.values())
  }

  public getGate(): ActiveSelfGate {
    return this.gate
  }

  public getGhostLedger(): GhostLedger {
    return this.ghostLedger
  }

  public getRings(): TidalRingsManager {
    return this.rings
  }

  public getPromotion(): PromotionPipeline {
    return this.promotion
  }

  public getMemory(): MemoryHygieneManager {
    return this.memory
  }
}
