/**
 * AdapterDeltaBuilder — derives prompt/adapter PolicyUpdate deltas from epoch
 * outcomes (SAGE §policy-update: hosted-LLM mode expresses "gradients" as
 * prompt patches, fewshot promotions and adapter references). Deterministic:
 * selection is by shaped reward, then token efficiency.
 */
import type {
  EpochMetrics,
  PolicyUpdate,
  PromptAdapterDelta,
  RewardBreakdown,
  RolloutTrajectory,
} from '../types.js';

export interface AdapterDeltaConfig {
  /** Min shaped reward for a trajectory to become a fewshot exemplar. */
  minExemplarReward: number;
  /** Max fewshot exemplars added per epoch. */
  maxExemplarsPerEpoch: number;
  /** Max chars of an exemplar summary. */
  maxExemplarChars: number;
  /** Prefer token-efficient winners (reward per 1k tokens) when true. */
  preferEfficient: boolean;
}

export const DEFAULT_DELTA_CONFIG: AdapterDeltaConfig = {
  minExemplarReward: 0.8,
  maxExemplarsPerEpoch: 3,
  maxExemplarChars: 800,
  preferEfficient: true,
};

export interface EpochOutcomeSnapshot {
  readonly epoch: number;
  readonly trajectories: readonly RolloutTrajectory[];
  readonly breakdowns: readonly RewardBreakdown[];
  readonly metrics: EpochMetrics;
  /** Prior epoch's fewshot task ids — avoid promoting the same exemplar twice. */
  readonly previouslyPromoted?: ReadonlySet<string>;
}

export class AdapterDeltaBuilder {
  readonly config: AdapterDeltaConfig;

  constructor(configInput?: Partial<AdapterDeltaConfig>) {
    this.config = { ...DEFAULT_DELTA_CONFIG, ...configInput };
  }

  /**
   * Builds the PromptAdapterDelta for one epoch:
   *  - fewshot-update with the top-K distinct-task winning trajectories;
   *  - system-prompt-patch when success rate regressed (adds a remediation
   *    line derived from the most common failure reason).
   */
  build(snapshot: EpochOutcomeSnapshot): PromptAdapterDelta | undefined {
    const trajById = new Map(snapshot.trajectories.map((t) => [t.trajectoryId, t]));
    const candidates = snapshot.breakdowns
      .filter((b) => b.totalReward >= this.config.minExemplarReward)
      .filter((b) => b.hackingFlags.every((f) => f.severity !== 'critical'))
      .map((b) => ({ breakdown: b, traj: trajById.get(b.trajectoryId) }))
      .filter((x): x is { breakdown: RewardBreakdown; traj: RolloutTrajectory } => x.traj !== undefined);

    // Efficiency score: reward per 1k tokens (when enabled) — ties broken by
    // fewer tokens, then trajectory id for determinism.
    const scored = candidates
      .map((c) => ({
        ...c,
        score: this.config.preferEfficient
          ? c.breakdown.totalReward / Math.max(1, c.traj.totalTokens / 1000)
          : c.breakdown.totalReward,
      }))
      .sort((a, b) => b.score - a.score || a.traj.totalTokens - b.traj.totalTokens || a.traj.trajectoryId.localeCompare(b.traj.trajectoryId));

    const seenTasks = new Set<string>();
    const additions: { taskId: string; exemplar: string }[] = [];
    for (const c of scored) {
      if (additions.length >= this.config.maxExemplarsPerEpoch) break;
      if (seenTasks.has(c.traj.taskId)) continue;
      if (snapshot.previouslyPromoted?.has(c.traj.taskId)) continue;
      seenTasks.add(c.traj.taskId);
      additions.push({
        taskId: c.traj.taskId,
        exemplar: summarizeWinner(c.traj, this.config.maxExemplarChars),
      });
    }

    const remediation = remediationPatch(snapshot);
    if (additions.length === 0 && remediation === undefined) return undefined;

    return {
      deltaId: `delta-epoch-${snapshot.epoch}`,
      kind: additions.length > 0 ? 'fewshot-update' : 'system-prompt-patch',
      systemPromptPatch: remediation,
      fewshotAdditions: additions.length > 0 ? additions : undefined,
      derivedFromEpoch: snapshot.epoch,
    };
  }

  /** Attaches a built delta to a PolicyUpdate (replacing any existing one). */
  attach(update: PolicyUpdate, delta: PromptAdapterDelta | undefined): PolicyUpdate {
    if (delta === undefined) return update;
    return { ...update, promptDelta: delta };
  }
}

/**
 * Remediation patch: when success rate dropped vs a reference, produce a
 * system-prompt line targeting the dominant failure mode.
 */
export function remediationPatch(snapshot: EpochOutcomeSnapshot, referenceSuccessRate?: number): string | undefined {
  const ref = referenceSuccessRate ?? snapshot.metrics.successRate;
  if (snapshot.metrics.successRate >= ref - 1e-9) return undefined;
  const failures = snapshot.breakdowns.filter((b) => b.baseReward < 1);
  if (failures.length === 0) return undefined;
  const reasonCounts = new Map<string, number>();
  for (const b of failures) {
    for (const o of b.outcomes) {
      if (o.passed) continue;
      const key = o.reason.slice(0, 80);
      reasonCounts.set(key, (reasonCounts.get(key) ?? 0) + 1);
    }
  }
  const top = [...reasonCounts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top === undefined) return undefined;
  return (
    `Improvement note (epoch ${snapshot.epoch}): the most common verifier failure was ` +
    `"${top[0]}". Double-check this failure mode before answering.`
  );
}

/** Compact, deterministic exemplar summary of a winning trajectory. */
export function summarizeWinner(traj: RolloutTrajectory, maxChars: number): string {
  const toolLine = traj.turns
    .filter((t) => t.role === 'assistant' && t.toolCalls !== undefined && t.toolCalls.length > 0)
    .map((t) => (t.toolCalls as readonly { name: string }[]).map((c) => c.name).join(','))
    .join(' | ');
  const skillLine = traj.skillsUsed.length > 0 ? ` Skills: ${traj.skillsUsed.join(', ')}.` : '';
  const body =
    `Solved via ${toolLine === '' ? 'direct reasoning' : `tools [${toolLine}]`}.${skillLine} ` +
    `Final answer: ${traj.finalAnswer}`;
  return body.length > maxChars ? `${body.slice(0, maxChars - 3)}...` : body;
}

/**
 * Adapter-reference delta: emitted when the training mode exports LoRA-style
 * artifacts (infra uploads them; we only carry the reference).
 */
export function adapterReferenceDelta(
  epoch: number,
  artifactRef: string,
): PromptAdapterDelta {
  return {
    deltaId: `adapter-ref-epoch-${epoch}`,
    kind: 'adapter-reference',
    adapterArtifactRef: artifactRef,
    derivedFromEpoch: epoch,
  };
}
