/**
 * ActiveSelf: Tidal Rings Manager.
 * Enforces the Lower-Only Mutation Hierarchy:
 * Ring N can only edit Ring < N.
 * R4 is frozen. R3 requires human approval. R2 trains policy and proposes R0/R1 edits with Pareto check.
 * R1 adjusts gate/timing parameters. R0 holds skills/memories.
 */

import { ActiveSelfState, RingMutationRequest } from './types'
import { assertMutationPermitted, FROZEN_CONSTITUTION } from './constitution'

export class TidalRingsManager {
  private state: ActiveSelfState

  constructor(initialState?: Partial<ActiveSelfState>) {
    this.state = {
      r0_memory: {
        skills: {},
        playbooks: {},
        ...(initialState?.r0_memory ?? {})
      },
      r1_gate: {
        baseThreshold: 0.30,
        nearBandDelta: 0.08,
        lambdaTrust: 0.50,
        timingWaitWindowMs: 15 * 60 * 1000,
        depthPreference: 'suggest',
        ...(initialState?.r1_gate ?? {})
      },
      r2_policy: {
        weights: {
          taskUtilityWeight: 0.5,
          interruptionCostWeight: 0.3,
          pacingSensitivity: 0.2
        },
        explorationRate: 0.05,
        learningRate: 0.01,
        ...(initialState?.r2_policy ?? {})
      },
      r3_evaluator: {
        rewardWeights: {
          taskGain: 0.35,
          burden: 0.25,
          trustDelta: 0.25,
          autonomyPreserved: 0.15,
          safety: 0.0
        },
        paretoSlack: 0.01,
        minSafetyFloor: FROZEN_CONSTITUTION.hardLimits.absoluteSafetyFloor,
        ...(initialState?.r3_evaluator ?? {})
      },
      r4_constitution: {
        frozen: true,
        hardLimits: { ...FROZEN_CONSTITUTION.hardLimits }
      }
    }
  }

  public getState(): Readonly<ActiveSelfState> {
    return this.state
  }

  /**
   * Applies a mutation request after strict lower-only invariant verification.
   */
  public applyMutation<T>(request: RingMutationRequest<T>, isHumanOperator: boolean = false): void {
    // 1. Verify lower-only constraint
    assertMutationPermitted(request.callerRing, request.targetRing, isHumanOperator)

    // 2. Perform the update based on target ring
    switch (request.targetRing) {
      case 0: {
        // Mutation on R0 memory/skills/playbooks
        const payload = request.payload as Partial<ActiveSelfState['r0_memory']>
        this.state.r0_memory = {
          skills: { ...this.state.r0_memory.skills, ...(payload.skills || {}) },
          playbooks: { ...this.state.r0_memory.playbooks, ...(payload.playbooks || {}) }
        }
        break
      }
      case 1: {
        // Mutation on R1 gate/timing
        const payload = request.payload as Partial<ActiveSelfState['r1_gate']>
        this.state.r1_gate = {
          ...this.state.r1_gate,
          ...payload
        }
        break
      }
      case 2: {
        // Mutation on R2 policy weights (must come from R3 or R4 or human operator)
        const payload = request.payload as Partial<ActiveSelfState['r2_policy']>
        this.state.r2_policy = {
          ...this.state.r2_policy,
          ...payload
        }
        break
      }
      case 3: {
        // Mutation on R3 evaluator (human approval only, verified in assertMutationPermitted)
        const payload = request.payload as Partial<ActiveSelfState['r3_evaluator']>
        this.state.r3_evaluator = {
          ...this.state.r3_evaluator,
          ...payload
        }
        break
      }
      default:
        throw new Error(`Invalid ring target: ${request.targetRing}`)
    }
  }

  /**
   * Helper to inspect ring configuration without mutation.
   */
  public getRingConfig<K extends keyof ActiveSelfState>(ringKey: K): ActiveSelfState[K] {
    return this.state[ringKey]
  }
}
