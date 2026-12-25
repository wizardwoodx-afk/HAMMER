/**
 * SFT example builder — turns winning trajectories into supervised-fine-tuning
 * examples (SAGE §training-export; RFT/STaR-style rejection sampling, Zelikman
 * et al. 2022 arXiv:2203.14465). Includes skill-conditioned prefix options,
 * dedup by trajectory content, and quality gates.
 */
import type { SFTExample, RewardBreakdown, RolloutTrajectory, RolloutTurn } from '../../types.js';
import { SFTExampleSchema } from '../../schemas.js';
import { fingerprintOf } from '../../rollouts/rollout-store.js';

export interface SftBuilderConfig {
  /** Min shaped reward to qualify as an SFT example. */
  minReward: number;
  /** Max examples per build (highest-reward first). */
  maxExamples: number;
  /** Max turns kept (long rambles are truncated from the head, keeping the final answer). */
  maxTurns: number;
  /** Drop trajectories with any critical hacking flag. */
  rejectHacked: boolean;
  /** Include a synthetic system turn when the trajectory lacks one. */
  ensureSystemTurn: boolean;
}

export const DEFAULT_SFT_CONFIG: SftBuilderConfig = {
  minReward: 0.8,
  maxExamples: 512,
  maxTurns: 40,
  rejectHacked: true,
  ensureSystemTurn: true,
};

const FALLBACK_SYSTEM_PROMPT =
  'You are a careful task-solving agent. Work step by step; state the final answer clearly.';

export class SftExampleBuilder {
  readonly config: SftBuilderConfig;
  private readonly seenFingerprints = new Set<string>();

  constructor(configInput?: Partial<SftBuilderConfig>) {
    this.config = { ...DEFAULT_SFT_CONFIG, ...configInput };
  }

  /**
   * Builds SFT examples from shaped trajectories.
   * Deduplicates by content fingerprint across builds (a trajectory won in
   * several epochs is exported once), sorts by reward desc, truncates long
   * turn histories while preserving the terminal answer.
   */
  build(
    trajectories: readonly RolloutTrajectory[],
    breakdowns: readonly RewardBreakdown[],
  ): SFTExample[] {
    const rewardById = new Map(breakdowns.map((b) => [b.trajectoryId, b]));
    const qualified: { traj: RolloutTrajectory; reward: number }[] = [];
    for (const traj of trajectories) {
      const b = rewardById.get(traj.trajectoryId);
      if (b === undefined) continue;
      if (b.totalReward < this.config.minReward) continue;
      if (this.config.rejectHacked && b.hackingFlags.some((f) => f.severity === 'critical')) continue;
      const fp = fingerprintOf(traj.turns.map((t) => `${t.role}:${t.content}`).join('\u0000') + traj.taskId);
      if (this.seenFingerprints.has(fp)) continue;
      this.seenFingerprints.add(fp);
      qualified.push({ traj, reward: b.totalReward });
    }

    qualified.sort((a, b) => b.reward - a.reward || a.traj.totalTokens - b.traj.totalTokens);

    const examples: SFTExample[] = [];
    for (const { traj, reward } of qualified) {
      if (examples.length >= this.config.maxExamples) break;
      const turns = truncateTurns(traj.turns, this.config.maxTurns, this.config.ensureSystemTurn);
      const example: SFTExample = {
        exampleId: `sft-${traj.trajectoryId}`,
        taskId: traj.taskId,
        turns,
        reward,
        skillsUsed: [...traj.skillsUsed],
      };
      const parsed = SFTExampleSchema.safeParse(example);
      if (!parsed.success) continue; // malformed example never reaches export
      examples.push(example);
    }
    return examples;
  }

  /** Resets the cross-build dedup state (new training run / export round). */
  reset(): void {
    this.seenFingerprints.clear();
  }
}

/**
 * Keeps the system turn, the latest `maxTurns - 1` turns, and guarantees the
 * conversation ends with the terminal assistant answer.
 */
export function truncateTurns(turns: readonly RolloutTurn[], maxTurns: number, ensureSystem: boolean): RolloutTurn[] {
  let working = [...turns];
  const system = working.find((t) => t.role === 'system');
  if (system !== undefined) {
    working = working.filter((t) => t !== system);
  } else if (ensureSystem) {
    working = [{ role: 'system', content: FALLBACK_SYSTEM_PROMPT, tokenCount: 12 }, ...working];
  }
  if (working.length > maxTurns) {
    // Keep the tail (recent reasoning + final answer); drop the middle.
    const tail = working.slice(working.length - (maxTurns - 1));
    working = system !== undefined ? [system, ...tail] : tail;
  }
  return working;
}

/** Converts SFT examples into chat-format JSONL records (infra-friendly). */
export function sftToChatRecords(examples: readonly SFTExample[]): Record<string, unknown>[] {
  return examples.map((e) => ({
    messages: e.turns.map((t) => ({ role: t.role, content: t.content })),
    metadata: {
      exampleId: e.exampleId,
      taskId: e.taskId,
      reward: e.reward,
      skillsUsed: e.skillsUsed,
    },
  }));
}
