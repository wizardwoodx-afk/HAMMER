/**
 * ActiveSelf Gate: Cost-sensitive gating with near-band slow reasoning and human-first pacing.
 * Implements the PRISM / CMU Pareto formulation:
 * Score = p_need * p_acc * Benefit - ((1 - p_need * p_acc) * InterruptCost + lambda * TrustRisk)
 */

import { AutonomyDepth, GateInput, GateVerdict } from './types'
import { sanitizeAutonomyDepth } from './constitution'

export interface ActiveSelfGateConfig {
  baseThreshold: number       // tau default (e.g. 0.30)
  nearBandDelta: number       // Delta band around tau triggering slow-mode deliberation (e.g. 0.08)
  defaultLambdaTrust: number  // lambda weight for trust risk (e.g. 0.50)
  humanPacingThreshold: number // If P(user acts soon) > threshold, hold intervention (e.g. 0.60)
}

export const DEFAULT_GATE_CONFIG: ActiveSelfGateConfig = {
  baseThreshold: 0.30,
  nearBandDelta: 0.08,
  defaultLambdaTrust: 0.50,
  humanPacingThreshold: 0.60
}

export class ActiveSelfGate {
  private config: ActiveSelfGateConfig

  constructor(config: Partial<ActiveSelfGateConfig> = {}) {
    this.config = { ...DEFAULT_GATE_CONFIG, ...config }
  }

  /**
   * Adjusts base threshold tau based on user focus context.
   */
  public getContextualThreshold(state?: GateInput['userFocusState']): number {
    let tau = this.config.baseThreshold
    switch (state) {
      case 'deep_work':
        // High barrier to interruption during flow state
        tau += 0.25
        break
      case 'idle':
        // Research: participants preferred assistance during idle time even when imperfect
        tau -= 0.15
        break
      case 'struggling':
        // Acute error or repeated failure: lower threshold to offer timely rescue
        tau -= 0.20
        break
      case 'context_switching':
      default:
        break
    }
    return Number(Math.max(0.05, Math.min(0.95, tau)).toFixed(4))
  }

  /**
   * Evaluates an intervention candidate through the cost-sensitive gate.
   */
  public evaluate(input: GateInput): GateVerdict {
    const pNeed = Math.max(0, Math.min(1, input.p_need))
    const pAcc = Math.max(0, Math.min(1, input.p_acc))
    const benefit = Math.max(0, input.benefit)
    const interruptCost = Math.max(0, input.interruptCost)
    const trustRisk = Math.max(0, input.trustRisk)
    const lambda = input.lambda ?? this.config.defaultLambdaTrust

    // Core formula:
    // Expected Net Benefit = (p_need * p_acc * Benefit) - ((1 - p_need * p_acc) * InterruptCost + lambda * TrustRisk)
    const pSuccess = pNeed * pAcc
    const expectedBenefit = pSuccess * benefit
    const expectedInterruptionPenalty = (1 - pSuccess) * interruptCost
    const trustPenalty = lambda * trustRisk

    const score = expectedBenefit - (expectedInterruptionPenalty + trustPenalty)
    const threshold = this.getContextualThreshold(input.userFocusState)

    // Check Human-First Pacing:
    // If user is likely to act soon on their own and is not actively struggling,
    // hold off to preserve human initiative and autonomy.
    const pUserActsSoon = input.p_user_acts_soon ?? 0.0
    const isStruggling = input.userFocusState === 'struggling'
    const humanPacingHold = !isStruggling && pUserActsSoon >= this.config.humanPacingThreshold

    // Near-band slow reasoning check
    const distanceToThreshold = Math.abs(score - threshold)
    const nearBandDeliberation = distanceToThreshold <= this.config.nearBandDelta

    let shouldIntervene = score >= threshold && !humanPacingHold

    // Determine target depth
    let requestedDepth: AutonomyDepth = input.targetDepth ?? 'suggest'

    // If in near-band deliberation, execute selective slow reasoning:
    if (nearBandDeliberation) {
      // Near threshold: bias toward less disruptive depth (e.g. prepare instead of suggest)
      if (requestedDepth === 'execute') {
        requestedDepth = 'suggest'
      } else if (requestedDepth === 'suggest' && score < threshold + this.config.nearBandDelta / 2) {
        // Prepare staged artifacts silently instead of popping a card
        requestedDepth = 'prepare'
        shouldIntervene = true // Staging silently is safe
      }
    }

    // Pass through R4 constitutional depth filter (requires consent + reversibility for execute)
    const sanitized = sanitizeAutonomyDepth(requestedDepth, {
      reversible: input.reversible,
      hasExplicitConsent: input.hasExplicitConsent
    })

    const finalDepth = sanitized.depth

    let rationale = `Gate score ${score.toFixed(3)} vs threshold ${threshold.toFixed(3)}.`
    if (humanPacingHold) {
      rationale += ` Paced hold active: high probability user acts independently (${(pUserActsSoon * 100).toFixed(0)}%).`
    }
    if (nearBandDeliberation) {
      rationale += ` Slow-mode near band deliberation triggered (distance ${distanceToThreshold.toFixed(3)} <= ${this.config.nearBandDelta}).`
    }
    if (sanitized.downgraded) {
      rationale += ` Depth downgraded: ${sanitized.reason}.`
    }

    return {
      shouldIntervene,
      score,
      threshold,
      depth: finalDepth,
      nearBandDeliberation,
      rationale,
      humanPacingHold
    }
  }

  public updateConfig(patch: Partial<ActiveSelfGateConfig>): void {
    this.config = { ...this.config, ...patch }
  }

  public getConfig(): Readonly<ActiveSelfGateConfig> {
    return { ...this.config }
  }
}
