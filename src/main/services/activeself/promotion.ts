/**
 * ActiveSelf: Promotion Pipeline & Canary Deployment with Tripwire Rollback.
 * Progression: Sandbox Replay -> Shadow Deployment -> Canary (5%) -> Promoted.
 * Automatic rollback if tripwires (dismissals, errors, trust regression) are tripped.
 */

import { PromotionCandidate } from './types'
import { GhostLedgerEntry } from './types'
import { randomUUID } from 'crypto'

export interface TripwireThresholds {
  maxDismissalRate: number     // e.g. 0.40 (40% dismissal rate trips rollback)
  maxErrorRate: number         // e.g. 0.05 (5% failure rate trips rollback)
  minAvgReward: number         // e.g. 0.20
}

export const DEFAULT_TRIPWIRES: TripwireThresholds = {
  maxDismissalRate: 0.35,
  maxErrorRate: 0.05,
  minAvgReward: 0.15
}

export class PromotionPipeline {
  private candidates: Map<string, PromotionCandidate> = new Map()
  private tripwires: TripwireThresholds

  constructor(tripwires: Partial<TripwireThresholds> = {}) {
    this.tripwires = { ...DEFAULT_TRIPWIRES, ...tripwires }
  }

  /**
   * Submits a candidate patch for Ring 0 or Ring 1.
   */
  public submitCandidate(
    candidateRing: 0 | 1,
    proposedPatch: PromotionCandidate['proposedPatch']
  ): PromotionCandidate {
    const candidate: PromotionCandidate = {
      id: randomUUID(),
      candidateRing,
      createdAt: Date.now(),
      proposedPatch,
      stage: 'sandbox_replay',
      replayPass: false
    }

    this.candidates.set(candidate.id, candidate)
    return candidate
  }

  /**
   * Stage 1: Sandbox Replay against Ghost Ledger historical dataset.
   * Simulates what the candidate would have scored against graded historical counterfactuals.
   */
  public runSandboxReplay(
    candidateId: string,
    historicalGradedDataset: GhostLedgerEntry[]
  ): { passed: boolean; reason?: string } {
    const candidate = this.candidates.get(candidateId)
    if (!candidate) throw new Error(`Candidate ${candidateId} not found`)

    if (historicalGradedDataset.length === 0) {
      /* No graded history means nothing was replayed, so nothing passed:
         stay in the replay stage and say so. A seeded pass here would let an
         unproven candidate shadow-deploy on the strength of an empty file. */
      candidate.replayPass = false
      return { passed: false, reason: 'No graded history yet; the replay cannot evaluate this candidate' }
    }

    // Replay evaluation: candidate must not regress Pareto-wise on aggregate reward
    let totalScore = 0
    let failureCount = 0

    for (const entry of historicalGradedDataset) {
      if (entry.grade) {
        const reward = entry.grade.vectorReward
        if (reward.safety < 0.95) {
          failureCount++
        }
        totalScore += reward.taskGain - reward.burden
      }
    }

    const avgScore = totalScore / historicalGradedDataset.length
    if (failureCount > 0 || avgScore < -0.1) {
      candidate.replayPass = false
      candidate.stage = 'rolled_back'
      candidate.reason = `Sandbox replay failed: safety failures=${failureCount}, avgScore=${avgScore.toFixed(3)}`
      return { passed: false, reason: candidate.reason }
    }

    candidate.replayPass = true
    candidate.stage = 'shadow'
    return { passed: true }
  }

  /**
   * Stage 2: Advance from Shadow to Canary deployment (e.g. 5% traffic).
   */
  public advanceToCanary(candidateId: string, trafficFraction: number = 0.05): PromotionCandidate {
    const candidate = this.candidates.get(candidateId)
    if (!candidate) throw new Error(`Candidate ${candidateId} not found`)
    if (candidate.stage !== 'shadow') {
      throw new Error(`Candidate must be in shadow stage to advance to canary (current: ${candidate.stage})`)
    }

    candidate.stage = 'canary'
    candidate.canaryMetrics = {
      trafficFraction,
      trials: 0,
      successCount: 0,
      dismissalCount: 0,
      reversionCount: 0,
      errorCount: 0,
      /* no trial has landed: the average starts at zero, not at a made-up
         midpoint the tripwires would then judge */
      avgReward: 0
    }

    return candidate
  }

  /**
   * Records a canary outcome and checks tripwires.
   */
  public recordCanaryOutcome(
    candidateId: string,
    outcome: {
      success: boolean
      dismissed?: boolean
      error?: boolean
      reward?: number
    }
  ): { tripped: boolean; candidate: PromotionCandidate } {
    const candidate = this.candidates.get(candidateId)
    if (!candidate || candidate.stage !== 'canary' || !candidate.canaryMetrics) {
      throw new Error(`Candidate ${candidateId} is not in canary stage`)
    }

    const m = candidate.canaryMetrics
    m.trials++
    if (outcome.success) m.successCount++
    if (outcome.dismissed) m.dismissalCount++
    if (outcome.error) m.errorCount++
    if (outcome.reward !== undefined) {
      m.avgReward = (m.avgReward * (m.trials - 1) + outcome.reward) / m.trials
    }

    // Tripwire verification:
    const dismissalRate = m.dismissalCount / m.trials
    const errorRate = m.errorCount / m.trials

    const tripDismissals = m.trials >= 5 && dismissalRate > this.tripwires.maxDismissalRate
    const tripErrors = m.trials >= 5 && errorRate > this.tripwires.maxErrorRate
    const tripLowReward = m.trials >= 10 && m.avgReward < this.tripwires.minAvgReward

    if (tripDismissals || tripErrors || tripLowReward) {
      candidate.stage = 'rolled_back'
      candidate.rollbackTripwireFired = true
      candidate.reason = `Tripwire tripped! dismissalRate=${dismissalRate.toFixed(2)}, errorRate=${errorRate.toFixed(2)}, avgReward=${m.avgReward.toFixed(2)}`
      return { tripped: true, candidate }
    }

    return { tripped: false, candidate }
  }

  /**
   * Stage 4: Promotes a canary candidate to fully active policy if it survived canary trial threshold.
   */
  public promoteIfReady(candidateId: string, minTrials: number = 5): boolean {
    const candidate = this.candidates.get(candidateId)
    if (!candidate || candidate.stage !== 'canary' || !candidate.canaryMetrics) {
      return false
    }

    if (candidate.canaryMetrics.trials >= minTrials && !candidate.rollbackTripwireFired) {
      candidate.stage = 'promoted'
      return true
    }

    return false
  }

  public getCandidate(id: string): PromotionCandidate | undefined {
    return this.candidates.get(id)
  }
}
