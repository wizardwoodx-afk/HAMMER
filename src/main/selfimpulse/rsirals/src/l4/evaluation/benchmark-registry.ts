/**
 * Frozen benchmark suite registry (iron rule: benchmarks are config-controlled
 * and NEVER self-modified — DGM arXiv:2505.22954 keeps evaluation frozen; the
 * agent may only change its harness, not its grading). Suites are registered
 * from config, pinned by content hash, and verified on every access.
 */
import { canonicalize } from '../../core/utils/canonical.js';
import { sha256 } from '../../core/utils/crypto.js';
import { ValidationError } from '../../core/errors/index.js';
import { BenchmarkFrozenError, BenchmarkIntegrityError } from '../errors.js';

/** A benchmark suite: fixed task list with deterministic grading criteria. */
export interface FrozenBenchmarkSuite {
  benchmarkId: string;
  name: string;
  version: string;
  /** Task definitions; deterministic ids, fixed order. */
  tasks: FrozenBenchmarkTask[];
  /** Whether this suite participates in gates (iron rule #3). */
  gateEnabled: boolean;
  /** Weight in the composite score (default 1). */
  weight: number;
  /** sha256 of the canonical suite content — pinned at registration. */
  contentHash: string;
  registeredAt: number;
  /** Where the suite came from (config path / loader id). */
  source: string;
}

export interface FrozenBenchmarkTask {
  taskId: string;
  family: string;
  tier: 'easy' | 'medium' | 'hard';
  /** Deterministic prompt/context served to the variant. */
  input: string;
  /** Expected answer or grading key (verifier-consumed, never agent-visible). */
  gradingKey: string;
  /** Optional max tokens for this task. */
  maxTokens?: number;
}

export interface RegisterSuiteInput {
  benchmarkId: string;
  name: string;
  version?: string;
  tasks: Array<{
    taskId: string;
    input: string;
    gradingKey: string;
    family?: string;
    tier?: 'easy' | 'medium' | 'hard';
    maxTokens?: number;
  }>;
  gateEnabled?: boolean;
  weight?: number;
  source?: string;
  now?: number;
}

/** Internal mutable builder type (never exposed after freeze). */
type SuiteDraft = {
  benchmarkId: string;
  name: string;
  version: string;
  tasks: FrozenBenchmarkTask[];
  gateEnabled: boolean;
  weight: number;
  registeredAt: number;
  source: string;
};

/**
 * The registry. Once registered, suites are deep-frozen (Object.freeze at
 * every level) and hash-pinned; any later attempt to register the same id
 * with different content, or to reach into task objects, fails loudly.
 */
export class FrozenBenchmarkRegistry {
  private readonly suites = new Map<string, FrozenBenchmarkSuite>();

  /** Register a suite from config. Re-registering an id with different
   *  content is a frozen-suite violation; identical content is idempotent. */
  register(input: RegisterSuiteInput): FrozenBenchmarkSuite {
    if (input.tasks.length === 0) {
      throw new ValidationError(`benchmark ${input.benchmarkId} must have at least one task`);
    }
    const ids = new Set<string>();
    for (const t of input.tasks) {
      if (ids.has(t.taskId)) {
        throw new ValidationError(`duplicate taskId '${t.taskId}' in benchmark ${input.benchmarkId}`);
      }
      ids.add(t.taskId);
    }
    const draft: SuiteDraft = {
      benchmarkId: input.benchmarkId,
      name: input.name,
      version: input.version ?? '1.0.0',
      tasks: input.tasks.map((t) => ({
        taskId: t.taskId,
        family: t.family ?? 'general',
        tier: t.tier ?? 'medium',
        input: t.input,
        gradingKey: t.gradingKey,
        ...(t.maxTokens !== undefined ? { maxTokens: t.maxTokens } : {}),
      })),
      gateEnabled: input.gateEnabled ?? true,
      weight: input.weight ?? 1,
      registeredAt: input.now ?? Date.now(),
      source: input.source ?? 'config',
    };
    const contentHash = suiteContentHash(draft);
    const existing = this.suites.get(input.benchmarkId);
    if (existing) {
      if (existing.contentHash === contentHash) return existing; // idempotent
      throw new BenchmarkFrozenError(
        input.benchmarkId,
        `benchmark ${input.benchmarkId} is already registered with hash ${existing.contentHash.slice(0, 12)}…; re-registration with different content is forbidden`,
        { existingHash: existing.contentHash, attemptedHash: contentHash },
      );
    }
    const suite: FrozenBenchmarkSuite = deepFreeze({ ...draft, contentHash });
    this.suites.set(input.benchmarkId, suite);
    return suite;
  }

  /** Get a suite, verifying its content hash (detects in-memory tampering). */
  get(benchmarkId: string): FrozenBenchmarkSuite {
    const suite = this.suites.get(benchmarkId);
    if (!suite) {
      throw new ValidationError(`unknown benchmark: ${benchmarkId}`);
    }
    const actual = suiteContentHash(suite);
    if (actual !== suite.contentHash) {
      throw new BenchmarkIntegrityError(benchmarkId, suite.contentHash, actual);
    }
    return suite;
  }

  has(benchmarkId: string): boolean {
    return this.suites.has(benchmarkId);
  }

  /** All gate-enabled suite ids, in registration order. */
  gateSuiteIds(): string[] {
    return [...this.suites.values()].filter((s) => s.gateEnabled).map((s) => s.benchmarkId);
  }

  /** All suite ids. */
  ids(): string[] {
    return [...this.suites.keys()];
  }

  /** Composite weights per suite (normalized to sum 1). */
  normalizedWeights(): Record<string, number> {
    const entries = [...this.suites.values()].filter((s) => s.gateEnabled);
    const total = entries.reduce((a, s) => a + s.weight, 0);
    if (total <= 0) return {};
    return Object.fromEntries(entries.map((s) => [s.benchmarkId, s.weight / total]));
  }

  /** Registry snapshot for audit exports (grading keys redacted). */
  exportManifest(): Array<{ benchmarkId: string; version: string; contentHash: string; taskCount: number; gateEnabled: boolean; weight: number }> {
    return [...this.suites.values()].map((s) => ({
      benchmarkId: s.benchmarkId,
      version: s.version,
      contentHash: s.contentHash,
      taskCount: s.tasks.length,
      gateEnabled: s.gateEnabled,
      weight: s.weight,
    }));
  }
}

/** Canonical content hash of a suite (grading key included — tamper-visible). */
export function suiteContentHash(suite: {
  benchmarkId: string;
  name: string;
  version: string;
  tasks: ReadonlyArray<FrozenBenchmarkTask>;
  gateEnabled: boolean;
  weight: number;
}): string {
  return sha256(
    canonicalize({
      benchmarkId: suite.benchmarkId,
      name: suite.name,
      version: suite.version,
      tasks: suite.tasks,
      gateEnabled: suite.gateEnabled,
      weight: suite.weight,
    }),
  );
}

/** Deterministic per-task seed derived from the run seed + task id. */
export function taskSeed(runSeed: number, benchmarkId: string, taskId: string): number {
  // FNV-1a over "seed:benchmark:task", mixed with the run seed.
  const text = `${runSeed}:${benchmarkId}:${taskId}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function deepFreeze<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    for (const v of Object.values(obj as Record<string, unknown>)) deepFreeze(v);
    Object.freeze(obj);
  }
  return obj;
}
