/**
 * RolloutStore — persistent record of rollout trajectories/groups/campaigns,
 * backed by core JsonlStore (CONVENTIONS: persistent state has a Store
 * interface + JSONL implementation). Enables crash recovery of rollout
 * campaigns, replay seeding and post-hoc analysis of SAGE training runs.
 */
import { JsonlStore } from '../../core/index.js';
import type { RolloutGroup, RolloutResult, RolloutTrajectory, RolloutTurn } from '../types.js';
import { RolloutError } from '../errors.js';

// ---------------------------------------------------------------------------
// Stored record shapes (id-keyed for JsonlStore)
// ---------------------------------------------------------------------------

export interface StoredTrajectory extends RolloutTrajectory {
  readonly id: string;
  /** Campaign (request) this trajectory belongs to. */
  readonly campaignId: string;
  /** Epoch of the training loop that produced it (undefined in ad-hoc runs). */
  readonly epoch?: number;
}

export interface StoredCampaign {
  readonly id: string;
  readonly createdAt: number;
  readonly aborted: boolean;
  readonly abortReason?: string;
  readonly taskIds: readonly string[];
  readonly stats: RolloutResult['stats'];
  readonly accounting: RolloutResult['accounting'];
}

export interface RolloutStoreOptions {
  /** Directory for the JSONL files. */
  directory: string;
  /** File stem; defaults to 'rollouts'. */
  fileStem?: string;
}

/**
 * Append-only rollout persistence. Trajectories are keyed
 * `<campaignId>/<trajectoryId>` so multiple campaigns coexist in one file.
 */
export class RolloutStore {
  private readonly store: JsonlStore<StoredTrajectory | StoredCampaign & { id: string }>;
  private readonly campaigns = new Map<string, StoredCampaign>();
  private readonly byCampaign = new Map<string, string[]>();

  constructor(opts: RolloutStoreOptions) {
    const stem = opts.fileStem ?? 'rollouts';
    this.store = new JsonlStore<StoredTrajectory | (StoredCampaign & { id: string })>({
      path: `${opts.directory}/${stem}.jsonl`,
    });
    this.store.open();
    this.reindex();
  }

  /** Rebuilds in-memory indexes from the backing file (crash recovery). */
  private reindex(): void {
    for (const rec of this.store.list()) {
      if ('taskIds' in rec) {
        this.campaigns.set(rec.id, rec);
      } else {
        const campaignId = 'campaignId' in rec ? (rec as StoredTrajectory).campaignId : '';
        const ids = this.byCampaign.get(campaignId) ?? [];
        ids.push((rec as StoredTrajectory).id);
        this.byCampaign.set(campaignId, ids);
      }
    }
  }

  /** Persists a finished campaign: summary record + every trajectory. */
  saveCampaign(result: RolloutResult, epoch?: number, signal?: AbortSignal): void {
    if (signal?.aborted) throw new RolloutError('rollout store write aborted', { requestId: result.requestId });
    const campaign: StoredCampaign = {
      id: result.requestId,
      createdAt: Date.now(),
      aborted: result.aborted,
      abortReason: result.abortReason,
      taskIds: [...new Set(result.groups.map((g) => g.taskId))],
      stats: result.stats,
      accounting: result.accounting,
    };
    this.store.put(campaign);
    this.campaigns.set(campaign.id, campaign);
    for (const group of result.groups) {
      for (const traj of group.candidates) {
        this.saveTrajectory(traj, result.requestId, epoch);
      }
    }
  }

  /** Persists a single trajectory (also usable for salvaged partials). */
  saveTrajectory(traj: RolloutTrajectory, campaignId: string, epoch?: number): StoredTrajectory {
    const stored: StoredTrajectory = {
      ...traj,
      id: `${campaignId}/${traj.trajectoryId}`,
      campaignId,
      epoch,
    };
    this.store.put(stored);
    const ids = this.byCampaign.get(campaignId) ?? [];
    ids.push(stored.id);
    this.byCampaign.set(campaignId, ids);
    return stored;
  }

  getCampaign(requestId: string): StoredCampaign | undefined {
    return this.campaigns.get(requestId);
  }

  listCampaigns(): readonly StoredCampaign[] {
    return [...this.campaigns.values()].sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Trajectories of one campaign, in stored order. */
  trajectoriesOf(requestId: string): readonly StoredTrajectory[] {
    const ids = this.byCampaign.get(requestId) ?? [];
    const out: StoredTrajectory[] = [];
    for (const id of ids) {
      const rec = this.store.get(id) ?? undefined;
      if (rec !== undefined && !('taskIds' in rec)) out.push(rec);
    }
    return out;
  }

  /** Regroups stored trajectories into GRPO groups (for replay/re-analysis). */
  regroup(requestId: string): readonly RolloutGroup[] {
    const byTask = new Map<string, RolloutTrajectory[]>();
    for (const t of this.trajectoriesOf(requestId)) {
      const list = byTask.get(t.taskId) ?? [];
      list.push(t);
      byTask.set(t.taskId, list);
    }
    return [...byTask.entries()].map(([taskId, candidates]) => ({
      taskId,
      requestId,
      candidates: candidates.sort((a, b) => a.candidateIndex - b.candidateIndex),
    }));
  }
}

// ---------------------------------------------------------------------------
// Transcript projection helpers (JSONL-safe, logprob-stripped)
// ---------------------------------------------------------------------------

/** Projects a trajectory into a compact JSONL-safe transcript record. */
export function trajectoryToTranscriptRecord(
  traj: RolloutTrajectory,
  extra: { reward?: number; advantage?: number; epoch?: number } = {},
): Record<string, unknown> {
  return {
    trajectoryId: traj.trajectoryId,
    taskId: traj.taskId,
    status: traj.status,
    chainId: traj.chainId,
    chainPosition: traj.chainPosition,
    candidateIndex: traj.candidateIndex,
    skillsUsed: traj.skillsUsed,
    promptTokens: traj.promptTokens,
    completionTokens: traj.completionTokens,
    totalTokens: traj.totalTokens,
    wallClockMs: traj.wallClockMs,
    finalAnswer: traj.finalAnswer,
    turns: traj.turns.map(turnToTranscript),
    reward: extra.reward,
    advantage: extra.advantage,
    epoch: extra.epoch,
  };
}

/** Strips logprobs and tool payloads from a turn for portable exports. */
export function turnToTranscript(turn: RolloutTurn): Record<string, unknown> {
  return {
    role: turn.role,
    content: turn.content,
    toolCallId: turn.toolCallId,
    toolCalls: turn.toolCalls?.map((c) => ({ id: c.id, name: c.name, argumentsJson: c.argumentsJson })),
    tokenCount: turn.tokenCount,
  };
}

/** Stable fingerprint of a trajectory's semantic content (dedup / caching). */
export function trajectoryFingerprint(traj: RolloutTrajectory): string {
  const parts = [
    traj.taskId,
    traj.status,
    ...traj.turns.map((t) => `${t.role}:${t.content}`),
  ];
  return fingerprintOf(parts.join('\u0000'));
}

/** FNV-1a 32-bit hex — fast, stable, dependency-free. */
export function fingerprintOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
