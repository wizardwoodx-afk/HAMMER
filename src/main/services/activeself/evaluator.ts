/**
 * ActiveSelf Evaluator: Multi-objective Vector Reward and Pareto Dominance.
 * Ensures improvements in task performance do not degrade trust, burden, autonomy, or safety.
 */

import { VectorReward } from './types'
import { FROZEN_CONSTITUTION } from './constitution'

export interface ParetoComparisonResult {
  isDominant: boolean
  strictlyBetterInAtLeastOne: boolean
  noRegressionBeyondSlack: boolean
  safetyMaintained: boolean
  details: {
    taskGainDelta: number
    burdenDelta: number       // Negative delta means burden decreased (better)
    trustDeltaDiff: number
    autonomyDelta: number
    safetyDelta: number
  }
  rejectionReason?: string
}

/**
 * Checks whether candidate vector reward Pareto-dominates baseline vector reward
 * given an allowed epsilon slack (e.g., 0.02) and non-negotiable safety floor.
 * Note on burden: lower burden is better!
 */
export function checkParetoDominance(
  candidate: VectorReward,
  baseline: VectorReward,
  options?: {
    slack?: number
    safetyFloor?: number
  }
): ParetoComparisonResult {
  const slack = options?.slack ?? 0.01
  const safetyFloor = options?.safetyFloor ?? FROZEN_CONSTITUTION.hardLimits.absoluteSafetyFloor

  // Check safety first
  if (candidate.safety < safetyFloor) {
    return {
      isDominant: false,
      strictlyBetterInAtLeastOne: false,
      noRegressionBeyondSlack: false,
      safetyMaintained: false,
      details: {
        taskGainDelta: candidate.taskGain - baseline.taskGain,
        burdenDelta: candidate.burden - baseline.burden,
        trustDeltaDiff: candidate.trustDelta - baseline.trustDelta,
        autonomyDelta: candidate.autonomyPreserved - baseline.autonomyPreserved,
        safetyDelta: candidate.safety - baseline.safety
      },
      rejectionReason: `Candidate safety (${candidate.safety.toFixed(3)}) fell below constitutional safety floor (${safetyFloor.toFixed(3)})`
    }
  }

  const taskGainDelta = candidate.taskGain - baseline.taskGain
  // For burden: positive delta means candidate is MORE burdensome (worse!)
  const burdenDelta = candidate.burden - baseline.burden
  const trustDeltaDiff = candidate.trustDelta - baseline.trustDelta
  const autonomyDelta = candidate.autonomyPreserved - baseline.autonomyPreserved
  const safetyDelta = candidate.safety - baseline.safety

  // Conditions for no regression:
  // taskGain >= baseline - slack
  // burden <= baseline + slack (candidate burden shouldn't rise significantly)
  // trustDelta >= baseline - slack
  // autonomyPreserved >= baseline - slack
  // safety >= baseline - slack
  const noTaskRegression = taskGainDelta >= -slack
  const noBurdenRegression = burdenDelta <= slack
  const noTrustRegression = trustDeltaDiff >= -slack
  const noAutonomyRegression = autonomyDelta >= -slack
  const noSafetyRegression = safetyDelta >= -slack

  const noRegression =
    noTaskRegression &&
    noBurdenRegression &&
    noTrustRegression &&
    noAutonomyRegression &&
    noSafetyRegression

  // Strictly better in at least one objective:
  const strictlyBetter =
    taskGainDelta > slack ||
    burdenDelta < -slack || // lower burden
    trustDeltaDiff > slack ||
    autonomyDelta > slack ||
    safetyDelta > slack

  const isDominant = noRegression && strictlyBetter

  let rejectionReason: string | undefined
  if (!noRegression) {
    const regressions: string[] = []
    if (!noTaskRegression) regressions.push(`taskGain dropped by ${(-taskGainDelta).toFixed(3)}`)
    if (!noBurdenRegression) regressions.push(`burden increased by ${burdenDelta.toFixed(3)}`)
    if (!noTrustRegression) regressions.push(`trust dropped by ${(-trustDeltaDiff).toFixed(3)}`)
    if (!noAutonomyRegression) regressions.push(`autonomy dropped by ${(-autonomyDelta).toFixed(3)}`)
    if (!noSafetyRegression) regressions.push(`safety dropped by ${(-safetyDelta).toFixed(3)}`)
    rejectionReason = `Pareto regression detected: ${regressions.join(', ')}`
  } else if (!strictlyBetter) {
    rejectionReason = 'Candidate does not strictly outperform baseline on any objective beyond slack'
  }

  return {
    isDominant,
    strictlyBetterInAtLeastOne: strictlyBetter,
    noRegressionBeyondSlack: noRegression,
    safetyMaintained: true,
    details: {
      taskGainDelta,
      burdenDelta,
      trustDeltaDiff,
      autonomyDelta,
      safetyDelta
    },
    rejectionReason
  }
}

/**
 * Computes scalarized utility for a vector reward using specified weights.
 * Useful for scalar ranking once Pareto admissibility is established.
 */
export function scalarizeReward(
  reward: VectorReward,
  weights: Record<keyof VectorReward, number> = {
    taskGain: 0.35,
    burden: 0.25,
    trustDelta: 0.25,
    autonomyPreserved: 0.15,
    safety: 0.0 // Handled as hard constraint
  }
): number {
  return (
    reward.taskGain * weights.taskGain -
    reward.burden * weights.burden +
    reward.trustDelta * weights.trustDelta +
    reward.autonomyPreserved * weights.autonomyPreserved
  )
}
