/**
 * Pre-export quality gates: runs contamination and quality checks over the
 * epoch's DPO/SFT candidates before they enter the training-export bundle.
 * Gates: (1) eval-task contamination (no eval task may appear in training
 * exports), (2) minimum reward gap for DPO pairs, (3) near-duplicate chosen
 * trajectories across epochs (dedup vs. previous export registry), (4) finite
 * reward sanity. Failures produce a structured gate report (block-or-warn).
 */
import { createHash } from 'node:crypto';
import type { DPOPair, SFTExample } from '../../types.js';
import { DEFAULT_NEAR_DUP_CONFIG, jaccardSimilarity, shingleSet, type NearDupConfig } from '../../replay/near-dup.js';

export interface QualityGateConfig {
  /** Task ids that must never appear in training exports. */
  readonly evalTaskIds: readonly string[];
  /** Minimum chosen − rejected reward gap. */
  readonly minDpoGap: number;
  /** Jaccard threshold above which a chosen trajectory is a near-duplicate. */
  readonly nearDupThreshold: number;
  /** Shingle width for the near-dup similarity. */
  readonly shingleWidth: number;
}

export const DEFAULT_QUALITY_GATE_CONFIG: QualityGateConfig = {
  evalTaskIds: [],
  minDpoGap: 0.2,
  nearDupThreshold: 0.85,
  shingleWidth: 5,
};

export type GateAction = 'block' | 'warn';

export interface GateFinding {
  readonly gate: 'contamination' | 'dpo-gap' | 'near-duplicate' | 'reward-sanity';
  readonly action: GateAction;
  readonly subjectId: string;
  readonly message: string;
}

export interface GateReport {
  readonly findings: readonly GateFinding[];
  /** Records that passed all blocking gates. */
  readonly acceptedDpoPairs: readonly DPOPair[];
  readonly acceptedSftExamples: readonly SFTExample[];
  readonly blockedCount: number;
  readonly clean: boolean;
}

/** Stable content hash of a trajectory's turn texts (cross-epoch dedup key). */
export function trajectoryContentHash(turns: readonly { content: string }[]): string {
  const canonical = turns.map((t) => t.content.trim()).join('\u0000');
  return createHash('sha256').update(canonical).digest('hex');
}

export interface ExportGateContext {
  /** Content hashes of chosen trajectories exported in previous epochs. */
  readonly previousChosenHashes?: ReadonlySet<string>;
  readonly config?: Partial<QualityGateConfig>;
}

/**
 * Applies all gates over the epoch's candidates. Blocking findings remove the
 * record from the accepted set; warnings only surface in findings.
 */
export function applyExportGates(
  dpoPairs: readonly DPOPair[],
  sftExamples: readonly SFTExample[],
  context: ExportGateContext = {},
): GateReport {
  const cfg = { ...DEFAULT_QUALITY_GATE_CONFIG, ...context.config };
  const evalTasks = new Set(cfg.evalTaskIds);
  const findings: GateFinding[] = [];
  const blocked = new Set<string>();

  // Gate 1: contamination — any eval-task record is blocked outright.
  for (const p of dpoPairs) {
    if (evalTasks.has(p.taskId)) {
      findings.push({ gate: 'contamination', action: 'block', subjectId: p.pairId, message: `dpo pair task ${p.taskId} is an eval task` });
      blocked.add(p.pairId);
    }
  }
  for (const e of sftExamples) {
    if (evalTasks.has(e.taskId)) {
      findings.push({ gate: 'contamination', action: 'block', subjectId: e.exampleId, message: `sft example task ${e.taskId} is an eval task` });
      blocked.add(e.exampleId);
    }
  }

  // Gate 2: DPO reward gap + ordering.
  for (const p of dpoPairs) {
    if (p.chosenReward <= p.rejectedReward) {
      findings.push({ gate: 'dpo-gap', action: 'block', subjectId: p.pairId, message: 'chosen reward must exceed rejected reward' });
      blocked.add(p.pairId);
    } else if (p.chosenReward - p.rejectedReward < cfg.minDpoGap) {
      findings.push({ gate: 'dpo-gap', action: 'warn', subjectId: p.pairId, message: `reward gap ${(p.chosenReward - p.rejectedReward).toFixed(3)} < ${cfg.minDpoGap}` });
    }
  }

  // Gate 3: reward sanity (finite values).
  for (const p of dpoPairs) {
    if (!Number.isFinite(p.chosenReward) || !Number.isFinite(p.rejectedReward)) {
      findings.push({ gate: 'reward-sanity', action: 'block', subjectId: p.pairId, message: 'non-finite pair reward' });
      blocked.add(p.pairId);
    }
  }
  for (const e of sftExamples) {
    if (!Number.isFinite(e.reward)) {
      findings.push({ gate: 'reward-sanity', action: 'block', subjectId: e.exampleId, message: 'non-finite example reward' });
      blocked.add(e.exampleId);
    }
  }

  // Gate 4: near-duplicate chosen trajectories across epochs (warn level).
  const previous = context.previousChosenHashes ?? new Set<string>();
  const dupConfig: NearDupConfig = {
    shingleSize: cfg.shingleWidth,
    threshold: cfg.nearDupThreshold,
    maxTokens: DEFAULT_NEAR_DUP_CONFIG.maxTokens,
  };
  const shingles = new Map<string, Set<string>>();
  for (const p of dpoPairs) {
    const key = trajectoryContentHash(p.chosen);
    if (previous.has(key)) {
      findings.push({ gate: 'near-duplicate', action: 'warn', subjectId: p.pairId, message: 'chosen trajectory identical to a previous export' });
    } else {
      const text = p.chosen.map((t) => t.content).join('\n');
      shingles.set(p.pairId, shingleSet(text, dupConfig));
    }
  }
  // Intra-epoch duplicates: keep only the first of each near-dup cluster.
  const seenPairs: { id: string; shingles: Set<string> }[] = [];
  for (const [id, set] of shingles) {
    const dupOf = seenPairs.find((prev) => jaccardSimilarity(prev.shingles, set) >= cfg.nearDupThreshold);
    if (dupOf !== undefined) {
      findings.push({ gate: 'near-duplicate', action: 'warn', subjectId: id, message: `near-duplicate of ${dupOf.id} within the epoch` });
    } else {
      seenPairs.push({ id, shingles: set });
    }
  }

  const acceptedDpoPairs = dpoPairs.filter((p) => !blocked.has(p.pairId));
  const acceptedSftExamples = sftExamples.filter((e) => !blocked.has(e.exampleId));
  return {
    findings,
    acceptedDpoPairs,
    acceptedSftExamples,
    blockedCount: acceptedDpoPairs.length === dpoPairs.length && acceptedSftExamples.length === sftExamples.length ? 0 : dpoPairs.length + sftExamples.length - acceptedDpoPairs.length - acceptedSftExamples.length,
    clean: findings.every((f) => f.action === 'warn'),
  };
}

/** Extracts the chosen-trajectory hashes from an accepted report (registry feed). */
export function registerChosenHashes(pairs: readonly DPOPair[]): Set<string> {
  return new Set(pairs.map((p) => trajectoryContentHash(p.chosen)));
}
