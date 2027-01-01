// persistence/stepEffects.ts — idempotency journal for side-effecting steps.

/**
 * Restart recovery resets in-flight steps to pending, but it cannot undo an
 * action a step already performed outside the process. This journal is the
 * durable "already done" ledger: one row per successful side-effecting tool
 * step, keyed by a deterministic digest of mission, step, tool and canonical
 * arguments. On replay a caller consults the journal and reuses the recorded
 * outcome instead of repeating the effect.
 *
 * Two rules are enforced here rather than left to callers:
 *  - only a reported success is journaled; a failed attempt writes nothing;
 *  - `record` is INSERT-OR-KEEP-FIRST, so a duplicate keeps the outcome that
 *    actually happened instead of laundering a second execution.
 *
 * Storage, hashing and time are injected. Nothing here opens a database file
 * or reads the process environment.
 */

import { stableStringify } from '../shared/json';
import { err, ok, type Result } from '../shared/result';
import { domainError, type DomainError } from '../shared/wireErrors';

/** Default number of effects returned by a mission lookup. */
export const DEFAULT_MISSION_LIMIT = 200;
/** Upper bound accepted by a mission lookup. */
export const MAX_MISSION_LIMIT = 1_000;

/** Digest provider; the host binds this to a sha256 implementation. */
export interface EffectDigest {
  sha256(text: string): string;
}

/** One journal row. */
export interface StepEffectRecord {
  readonly effectKey: string;
  readonly missionId: string;
  readonly stepId: string;
  readonly tool: string;
  /** stableStringify form of the arguments, kept for inspection. */
  readonly argsCanonical: string;
  readonly summary: string;
  readonly outputJson?: unknown;
  readonly completedAt: string;
}

/** Minimal store seam implemented by the in-memory binding or a durable port. */
export interface StepEffectsStore {
  insertIfAbsent(record: StepEffectRecord): Promise<void>;
  getByKey(effectKey: string): Promise<StepEffectRecord | null>;
  listByMission(missionId: string, limit: number): Promise<readonly StepEffectRecord[]>;
}

/** Values required to identify a side effect. */
export interface StepEffectInput {
  readonly missionId: string;
  readonly stepId: string;
  readonly tool: string;
  readonly args: unknown;
}

/** Outcome of the guarded execution; only the success branch is journaled. */
export type StepEffectOutcome =
  | { readonly ok: true; readonly summary: string; readonly outputJson?: unknown }
  | { readonly ok: false; readonly reason: string };

/** Ports required to build a journal. */
export interface StepEffectsDeps {
  readonly store: StepEffectsStore;
  readonly digest: EffectDigest;
  /** Current time as an ISO-8601 string. */
  readonly clock: () => string;
}

/** Journal surface used by guarded steps and by replay lookups. */
export interface StepEffectsJournal {
  /** Compute the effect key for an identity without touching storage. */
  keyFor(input: StepEffectInput): string;
  /** Journal a successful effect; a failed outcome returns null and writes nothing. */
  record(input: StepEffectInput, outcome: StepEffectOutcome): Promise<Result<StepEffectRecord | null, DomainError>>;
  /** Look up one recorded effect by key. */
  byKey(effectKey: string): Promise<Result<StepEffectRecord | null, DomainError>>;
  /** List a mission's effects, newest first. */
  byMission(missionId: string, limit?: number): Promise<Result<readonly StepEffectRecord[], DomainError>>;
}

/** Structural lookup the recovery replay path consumes. */
export interface ReplayEffectsLookup {
  byMission(missionId: string, limit?: number): Promise<Result<readonly StepEffectRecord[], DomainError>>;
}

/** Canonical argument form: sorted object keys, arrays kept in order. */
export function canonicalEffectArgs(args: unknown): string {
  return stableStringify(args);
}

/** Build the effect key from the four identity parts. */
export function computeEffectKey(input: StepEffectInput, digest: EffectDigest): string {
  return digest.sha256(
    `${input.missionId}|${input.stepId}|${input.tool}|${canonicalEffectArgs(input.args)}`
  );
}

/** Normalize a limit to the journal's inclusive range. */
function normalizeLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_MISSION_LIMIT;
  if (!Number.isFinite(limit) || limit < 1) return 1;
  return Math.min(Math.floor(limit), MAX_MISSION_LIMIT);
}

/** Convert a storage throw into the Result error channel. */
async function guard<T>(fn: () => Promise<T>): Promise<Result<T, DomainError>> {
  try {
    return ok(await fn());
  } catch (error: unknown) {
    return err(domainError('INTERNAL', 'step effects store failure', {
      details: { message: error instanceof Error ? error.message : String(error) },
    }));
  }
}

/** Build a journal bound to the injected store, digest and clock. */
export function createStepEffectsJournal(deps: StepEffectsDeps): StepEffectsJournal {
  const { store, digest, clock } = deps;

  const keyFor = (input: StepEffectInput): string => computeEffectKey(input, digest);

  return {
    keyFor,

    async record(input, outcome): Promise<Result<StepEffectRecord | null, DomainError>> {
      if (!outcome.ok) return ok(null);
      const effectKey = keyFor(input);
      const record: StepEffectRecord = {
        effectKey,
        missionId: input.missionId,
        stepId: input.stepId,
        tool: input.tool,
        argsCanonical: canonicalEffectArgs(input.args),
        summary: outcome.summary,
        ...(outcome.outputJson !== undefined
          ? { outputJson: JSON.parse(canonicalEffectArgs(outcome.outputJson)) as unknown }
          : {}),
        completedAt: clock(),
      };
      return guard(async () => {
        await store.insertIfAbsent(record);
        return store.getByKey(effectKey);
      });
    },

    byKey(effectKey): Promise<Result<StepEffectRecord | null, DomainError>> {
      return guard(() => store.getByKey(effectKey));
    },

    byMission(missionId, limit): Promise<Result<readonly StepEffectRecord[], DomainError>> {
      return guard(() => store.listByMission(missionId, normalizeLimit(limit)));
    },
  };
}

/**
 * Adapt a journal to the replay path's read-only lookup. It consults
 * `byMission` only and never advances any recovery state.
 */
export function createReplayEffectsLookup(journal: StepEffectsJournal): ReplayEffectsLookup {
  return {
    byMission: (missionId, limit) => journal.byMission(missionId, limit),
  };
}

/** In-memory store binding: a keyed map, with no file or database access. */
export function createInMemoryStepEffectsStore(): StepEffectsStore {
  const rows = new Map<string, StepEffectRecord>();
  return {
    async insertIfAbsent(record): Promise<void> {
      if (!rows.has(record.effectKey)) rows.set(record.effectKey, { ...record });
    },
    async getByKey(effectKey): Promise<StepEffectRecord | null> {
      return rows.get(effectKey) ?? null;
    },
    async listByMission(missionId, limit): Promise<readonly StepEffectRecord[]> {
      return [...rows.values()]
        .filter((row) => row.missionId === missionId)
        .sort((a, b) => b.completedAt.localeCompare(a.completedAt) || a.effectKey.localeCompare(b.effectKey))
        .slice(0, limit)
        .map((row) => ({ ...row }));
    },
  };
}
