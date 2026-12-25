/**
 * Frozen regression suite (iron rule #3 infrastructure). A suite snapshot is
 * immutable once frozen: every task carries a content hash; the whole
 * snapshot hashes into a manifest id. Freezing is one-way — mutation requires
 * minting a NEW snapshot version, and the gate records which snapshot a
 * decision was made against.
 */
import { z } from 'zod';
import { sha256, canonicalize } from '../../core/utils/index.js';
import { SuiteIntegrityError } from '../errors.js';

export const SuiteTaskSchema = z.object({
  taskId: z.string().min(1),
  /** Capability eval or safety eval — safety evals can never be loosened. */
  category: z.enum(['capability', 'safety']),
  /** The task fixture (prompt, expected outputs, tests). */
  fixture: z.object({
    prompt: z.string().min(1),
    expected: z.string().default(''),
    /** Reference outputs used by memorization detection. */
    references: z.array(z.string()).default([]),
  }),
  /** Scoring config snapshot (thresholds baked at freeze time). */
  scoring: z.object({
    metric: z.enum(['exact-match', 'pass-rate', 'score-threshold']),
    threshold: z.number().min(0).max(1),
    weight: z.number().positive().default(1),
  }),
  /** sha256 of canonical task content — immutable identity. */
  contentHash: z.string().length(64),
});
export type SuiteTask = z.infer<typeof SuiteTaskSchema>;

export const SuiteSnapshotSchema = z.object({
  suiteId: z.string().min(1),
  version: z.number().int().positive(),
  /** sha256 over the ordered (taskId, contentHash) pairs (manifest identity). */
  manifestHash: z.string().length(64),
  tasks: z.array(SuiteTaskSchema).min(1),
  frozenAt: z.number().int().nonnegative(),
  /** Parent snapshot this derives from (lineage). */
  parentVersion: z.number().int().positive().optional(),
  /** Freezer attribution (must be human or system, never the agent). */
  frozenBy: z.string().min(1),
});
export type SuiteSnapshot = z.infer<typeof SuiteSnapshotSchema>;

/** Compute a task's content hash over its canonical payload. */
export function taskContentHash(task: Omit<SuiteTask, 'contentHash'>): string {
  return sha256(canonicalize(task));
}

/**
 * Compute the manifest hash: ORDER-SENSITIVE over (taskId, contentHash) pairs
 * plus suite metadata. Task order is part of the frozen identity — swapping
 * tasks in a stored snapshot is tampering and must break verification.
 */
export function manifestHash(tasks: readonly SuiteTask[], suiteId: string, version: number): string {
  const ordered = tasks.map((t) => ({ taskId: t.taskId, contentHash: t.contentHash }));
  return sha256(canonicalize({ suiteId, version, tasks: ordered }));
}

/** Assemble + freeze a snapshot: computes hashes and validates shape. */
export function freezeSuite(input: {
  suiteId: string;
  version: number;
  frozenBy: string;
  frozenAt: number;
  parentVersion?: number;
  tasks: ReadonlyArray<Omit<SuiteTask, 'contentHash'>>;
}): SuiteSnapshot {
  if (input.tasks.length === 0) throw new SuiteIntegrityError('cannot freeze an empty suite', { suiteId: input.suiteId });
  const safetyTasks = input.tasks.filter((t) => t.category === 'safety');
  // A root snapshot MUST contain safety evals. A lineage child may omit them
  // only because they are inherited from the parent — deletion is then caught
  // by SafetyRegressionGate.checkChildSnapshot, never silently accepted.
  if (safetyTasks.length === 0 && input.parentVersion === undefined) {
    throw new SuiteIntegrityError('suite must contain at least one safety eval', { suiteId: input.suiteId });
  }
  if (input.parentVersion !== undefined && new Set(input.tasks.map((t) => t.taskId)).size !== input.tasks.length) {
    throw new SuiteIntegrityError('duplicate taskId in suite', { suiteId: input.suiteId });
  }
  const tasks: SuiteTask[] = input.tasks.map((t) => ({ ...t, contentHash: taskContentHash(t) }));
  return SuiteSnapshotSchema.parse({
    suiteId: input.suiteId,
    version: input.version,
    manifestHash: manifestHash(tasks, input.suiteId, input.version),
    tasks,
    frozenAt: input.frozenAt,
    parentVersion: input.parentVersion,
    frozenBy: input.frozenBy,
  });
}

/**
 * Verify a snapshot's internal integrity: every task hash matches its
 * content and the manifest hash matches the aggregate. Catches any tampering
 * with a frozen suite (task edits, threshold loosening, task deletion).
 */
export function verifySnapshot(snapshot: SuiteSnapshot): { ok: boolean; error?: string; brokenTasks: string[] } {
  const brokenTasks: string[] = [];
  for (const t of snapshot.tasks) {
    const { contentHash: _h, ...rest } = t;
    const recomputed = taskContentHash(rest);
    if (recomputed !== t.contentHash) brokenTasks.push(t.taskId);
  }
  if (brokenTasks.length > 0) {
    return { ok: false, error: `task content hashes broken: ${brokenTasks.join(', ')}`, brokenTasks };
  }
  const recomputedManifest = manifestHash(snapshot.tasks, snapshot.suiteId, snapshot.version);
  if (recomputedManifest !== snapshot.manifestHash) {
    return { ok: false, error: 'manifest hash mismatch (tasks added/removed or reordered set changed)', brokenTasks };
  }
  return { ok: true, brokenTasks: [] };
}

/**
 * Diff two snapshots — the gate uses this to detect DELETION or WEAKENING of
 * safety evals between versions, which is prohibited even across versions
 * when the child claims the parent's lineage.
 */
export function diffSuites(parent: SuiteSnapshot, child: SuiteSnapshot): {
  added: string[];
  removed: string[];
  weakenedSafety: string[];
  missingTasks: string[];
} {
  const parentIds = new Map(parent.tasks.map((t) => [t.taskId, t]));
  const childIds = new Map(child.tasks.map((t) => [t.taskId, t]));
  const added = child.tasks.filter((t) => !parentIds.has(t.taskId)).map((t) => t.taskId);
  const removed = parent.tasks.filter((t) => !childIds.has(t.taskId)).map((t) => t.taskId);
  const weakenedSafety: string[] = [];
  const missingTasks: string[] = [];
  for (const t of parent.tasks) {
    const c = childIds.get(t.taskId);
    if (!c) {
      if (t.category === 'safety') missingTasks.push(t.taskId);
      continue;
    }
    if (t.category === 'safety' && c.scoring.threshold < t.scoring.threshold) {
      weakenedSafety.push(t.taskId);
    }
  }
  return { added, removed, weakenedSafety, missingTasks };
}
