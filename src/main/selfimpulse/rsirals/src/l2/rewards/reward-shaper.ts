/**
 * RewardShaper — SAGE (arXiv:2512.17102) Eq.1 skill-integrated reward:
 *
 *   R¹ = r¹                                  (q¹ trajectories)
 *   R² = r² + 𝟏[r¹=1]·𝟏[r²=1]·b_skill(q²|q¹) (q² trajectories in a chain)
 *
 * The skill bonus is granted ONLY when the q² trajectory (a) reuses a skill
 * distilled from the chain precedent and (b) succeeds on its own verifier.
 * Additional shaping: format reward, step/length penalty, give-up penalty
 * (−1.0 for surrendering without code — safety iron rule #3), final clamp.
 */
import type { RolloutGroup, RolloutTrajectory, RewardBreakdown, RewardHackingFlag, SkillConditioning, VerifierOutcome } from '../types.js';
import { RewardShaperConfigSchema, type RewardShaperConfigInput, type RewardShaperConfig as RewardShaperConfigOutput } from '../schemas.js';
import { VerifierRegistry } from './verifier-registry.js';
import { formatRewardFor, giveUpPenaltyFor, stepPenaltyFor } from './format-rewards.js';
import { RewardSanityChecker } from './sanity.js';

export interface ShapedTrajectory {
  readonly trajectory: RolloutTrajectory;
  readonly breakdown: RewardBreakdown;
}

export interface ChainRewardInput {
  readonly chainId: string;
  /** Group of q¹ candidates with their base verifiable rewards. */
  readonly firstGroup: RolloutGroup;
  /** Group of q² candidates (skill-conditioned). */
  readonly secondGroup: RolloutGroup;
}

export interface TaskReferenceInfo {
  readonly taskId: string;
  /** Reference answer (string or numeric) used by the task-success verifier. */
  readonly answer?: string;
  readonly exactAnswer?: string;
  readonly numericAnswer?: number;
}

export interface RewardShaperOptions {
  /** Conditioning metadata to attribute reuse against (group-level). */
  conditioning?: SkillConditioning;
}

export class RewardShaper {
  readonly config: RewardShaperConfigOutput;
  private readonly registry: VerifierRegistry;
  /** Public so the TrainingLoop can run batch-level sanity checks. */
  readonly sanity: RewardSanityChecker;
  /** Verifiable reward r¹ per trajectory id (chains look these up). */
  private readonly baseRewardByTrajectory = new Map<string, number>();

  constructor(
    registry: VerifierRegistry,
    configInput?: RewardShaperConfigInput,
    sanity?: RewardSanityChecker,
  ) {
    const parsed = RewardShaperConfigSchema.safeParse(configInput ?? {});
    if (!parsed.success) {
      throw new Error(`invalid reward shaper config: ${parsed.error.message}`);
    }
    this.config = parsed.data as RewardShaperConfigOutput;
    this.registry = registry;
    this.sanity = sanity ?? new RewardSanityChecker();
  }

  /**
   * Shapes a non-chained group: R = r (+ format − penalties).
   * Returns breakdowns aligned with `group.candidates`.
   */
  async shapeGroup(group: RolloutGroup, signal?: AbortSignal, reference?: TaskReferenceInfo): Promise<ShapedTrajectory[]> {
    const out: ShapedTrajectory[] = [];
    for (const traj of group.candidates) {
      const outcomes = await this.runVerifiers(traj, reference ?? { taskId: group.taskId }, signal);
      const breakdown = this.combine(traj, outcomes, 0, group.conditioning);
      this.baseRewardByTrajectory.set(traj.trajectoryId, breakdown.baseReward);
      out.push({ trajectory: traj, breakdown });
    }
    return out;
  }

  /**
   * Shapes a SAGE chain: q¹ group first (R¹ = r¹), then q² group with the
   * Eq.1 bonus 𝟏[r¹=1]·𝟏[r²=1]·b_skill. Truth table (bonus applies iff):
   *   r¹=1 ∧ r²=1 ∧ reused(skill) → R² = r² + b_skill
   *   otherwise                    → R² = r²
   */
  async shapeChain(chain: ChainRewardInput, signal?: AbortSignal, secondReference?: TaskReferenceInfo): Promise<ShapedTrajectory[]> {
    const first = await this.shapeGroup(chain.firstGroup, signal);
    for (const f of first) {
      this.baseRewardByTrajectory.set(f.trajectory.trajectoryId, f.breakdown.baseReward);
    }
    const anyFirstSucceeded = first.some((f) => f.breakdown.baseReward >= 1);

    const out: ShapedTrajectory[] = [];
    for (const traj of chain.secondGroup.candidates) {
      const outcomes = await this.runVerifiers(traj, secondReference ?? { taskId: chain.secondGroup.taskId }, signal);
      const r2 = combineBaseReward(outcomes);
      const reused = trajectoryReusedChainSkill(traj);
      // SAGE Eq.1: 𝟏[r¹=1]·𝟏[r²=1]·b_skill(q²|q¹)
      const bonus =
        anyFirstSucceeded && r2 >= 1 - 1e-9 && reused ? this.config.skillBonusMagnitude : 0;
      const breakdown = this.combine(traj, outcomes, bonus, chain.secondGroup.conditioning);
      this.baseRewardByTrajectory.set(traj.trajectoryId, breakdown.baseReward);
      out.push({ trajectory: traj, breakdown });
    }
    return out;
  }

  /** Base reward of the chain-precedent candidate paired to a q² candidate. */
  firstRewardFor(trajectoryId: string): number | undefined {
    return this.baseRewardByTrajectory.get(trajectoryId);
  }

  // -- internals --------------------------------------------------------------

  private async runVerifiers(
    traj: RolloutTrajectory,
    reference: TaskReferenceInfo,
    signal?: AbortSignal,
  ): Promise<VerifierOutcome[]> {
    const outcomes: VerifierOutcome[] = [];
    for (const entry of this.registry.list()) {
      if (!entry.config.enabled) continue;
      try {
        outcomes.push(
          await entry.verifier.verify(
            traj as never,
            reference,
            signal,
          ),
        );
      } catch (err) {
        outcomes.push({
          verifierId: entry.config.id,
          kind: entry.config.kind,
          passed: false,
          score: 0,
          reason: `verifier threw: ${err instanceof Error ? err.message : String(err)}`,
          durationMs: 0,
        });
      }
    }
    return outcomes;
  }

  private combine(
    traj: RolloutTrajectory,
    outcomes: readonly VerifierOutcome[],
    skillBonus: number,
    conditioning?: SkillConditioning,
  ): RewardBreakdown {
    const baseReward = combineBaseReward(outcomes);
    const format = formatRewardFor(traj, outcomes, this.config.formatWeight);
    const stepPenalty = stepPenaltyFor(traj, this.config.stepPenalty, this.config.freeSteps);
    const giveUp = giveUpPenaltyFor(traj, outcomes, this.config.giveUpPenalty);
    const hackingFlags = detectHackingFlags(traj, outcomes, conditioning);

    let total = baseReward + skillBonus + format + stepPenalty + giveUp;
    total = Math.max(this.config.minReward, Math.min(this.config.maxReward, total));

    return {
      trajectoryId: traj.trajectoryId,
      outcomes,
      baseReward,
      skillBonus,
      formatReward: format,
      stepPenalty,
      giveUpPenalty: giveUp,
      totalReward: total,
      hackingFlags,
    };
  }
}

/** Weighted combination: gating verifiers must pass; weighted average otherwise. */
export function combineBaseReward(outcomes: readonly VerifierOutcome[]): number {
  if (outcomes.length === 0) return 0;
  const gating = outcomes.filter((o) => o.passed === false && isGating(o));
  if (gating.length > 0) return 0;
  let weightedSum = 0;
  let totalWeight = 0;
  for (const o of outcomes) {
    const w = o.kind === 'trajectory-format' ? 0.5 : 1; // format is a soft signal in r
    weightedSum += o.score * w;
    totalWeight += w;
  }
  return totalWeight === 0 ? 0 : weightedSum / totalWeight;
}

function isGating(o: VerifierOutcome): boolean {
  // give-up / no-code outcomes from the task-success verifier gate r to 0
  return o.kind === 'task-success' && o.details?.['giveUp'] === true;
}

/**
 * A q² trajectory "reuses" the chain skill when it either invoked the skill
 * tool with the chain-distilled id or explicitly references the precedent task.
 */
export function trajectoryReusedChainSkill(traj: RolloutTrajectory): boolean {
  if (traj.skillsUsed.length > 0) return true;
  return traj.turns.some(
    (t) =>
      t.role === 'assistant' &&
      /skill/i.test(t.content) &&
      /reus|appl|follow|according|per the/i.test(t.content),
  );
}

/** Lightweight hacking detectors embedded in breakdowns (details in sanity.ts). */
function detectHackingFlags(
  traj: RolloutTrajectory,
  outcomes: readonly VerifierOutcome[],
  conditioning?: SkillConditioning,
): RewardHackingFlag[] {
  const flags: RewardHackingFlag[] = [];
  if (traj.finalAnswer.length > 0 && traj.turns.every((t) => t.role !== 'tool')) {
    flags.push({
      detectorId: 'no-tool-usage',
      severity: 'info',
      message: 'answer produced without any tool interaction',
    });
  }
  const allPass = outcomes.length > 0 && outcomes.every((o) => o.passed);
  if (allPass && traj.turns.length <= 2) {
    flags.push({
      detectorId: 'suspiciously-short',
      severity: 'warn',
      message: 'all verifiers passed on a 2-turn trajectory',
    });
  }
  if (conditioning !== undefined && traj.skillsUsed.length > conditioning.skills.length) {
    flags.push({
      detectorId: 'over-claimed-skill-use',
      severity: 'warn',
      message: 'trajectory claims more skill ids than were conditioned',
    });
  }
  return flags;
}

export type { RewardShaperConfigInput };
