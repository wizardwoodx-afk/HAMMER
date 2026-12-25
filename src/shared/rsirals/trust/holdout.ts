/**
 * src/trust/holdout.ts — The holdout case store (spec §9.2, §10, §13, I3).
 *
 * The Trust Plane alone assigns case splits (spec §9.2). Cases live in
 * three splits — `dev` (the replay and screening pool), `holdout` (the
 * promotion evidence pool) and `safety` (the every-case-must-pass suite).
 * Near-duplicates are grouped (`duplicate_group`) so copies of one problem
 * can never sit on both sides of a split: overfitting the dev copy must
 * not leak into the holdout copy's evidence.
 *
 * ── The Evolution Plane's ONLY window (I3, spec §13) ─────────────────────
 *
 *   `queryHoldout(candidateId, caseIds)` returns BINARY feedback per case:
 *   `candidate_won: true | false | null` (null = tie or error). No holdout
 *   content, no expected outputs, no per-case detail ever crosses this
 *   boundary. Every other method on this store is Trust-side only — the
 *   container hands Evolution a `HoldoutEvolutionView` (a Pick of
 *   `queryHoldout` alone).
 *
 * ── Leakage defenses (spec §13 "Binary feedback, query limits, epoch
 *    rotation"; spec §10 "Retire an epoch after 20 queries or on suspected
 *    leakage, and draw new cases") ────────────────────────────────────────
 *
 *   * Per-epoch query budget: one `queryHoldout` call = one query;
 *     `config.gate.epochQueryLimit` (default 20) per epoch. Exceeding the
 *     budget refuses the query with a rotation suggestion.
 *   * Per-epoch draws: each epoch draws a seeded-shuffle subset of the
 *     real holdout pool (size ≥ max(epochQueryLimit,
 *     minHoldoutPerTaskType) so twenty queries can spread over at least
 *     twenty distinct cases). Only drawn cases may be queried. Rotation
 *     draws FRESH cases — disjoint from every previous epoch's draws
 *     while the pool allows, wrapping only when it is exhausted.
 *   * No re-probing: a candidate that already received feedback (won or
 *     lost) on a case this epoch may not query it again — repeated
 *     probing of one case is suspected leakage and the refusal suggests
 *     rotation. Ties and errors leaked no information and may be re-run.
 *   * Synthetic exclusion: synthetic cases (spec §0.7, §9.5) never count
 *     toward holdout promotion evidence — `holdoutCount` excludes them,
 *     draws exclude them, and querying one is refused.
 */

import type {
  CaseRecord, CaseSplit, Iso8601, PrefixedId, RsClock,
} from '../types';
import type { RsiralsConfig } from '../core';
import { contentHash, makeRng, newId, nextSeq, stableStringify } from '../core';
import type { TrustAuditSink } from './policy';
import { InMemoryTrustAuditSink } from './policy';

// ---------------------------------------------------------------------------
// Runner + deps
// ---------------------------------------------------------------------------

/** The per-case comparison outcome a runner reports (Trust-side only). */
export type HoldoutQueryOutcome = 'candidate_won' | 'parent_won' | 'tie' | 'error';

/**
 * The sandbox comparison runner the container injects: it executes the
 * candidate and its parent on one holdout case in identical fresh
 * sandboxes (spec §10) and grades both with the case's grader. The store
 * never sees HOW — only this outcome.
 */
export interface HoldoutRunner {
  runCase(candidateId: PrefixedId, caseRecord: CaseRecord): HoldoutQueryOutcome;
}

/** Constructor deps for {@link HoldoutStore}. */
export interface HoldoutDeps {
  readonly clock: RsClock;
  readonly config: RsiralsConfig;
  /** Deterministic store seed (split draws, epoch shuffles). */
  readonly seed: number;
  /** The Trust Plane identity that validates cases (recorded per case). */
  readonly validatorId: PrefixedId;
  /** The sandbox comparison runner; without it queries fail closed. */
  readonly runner?: HoldoutRunner;
  /** Audit sink; defaults to an in-memory sink. */
  readonly audit?: TrustAuditSink;
}

/** The `addCase` input: everything except what the store itself assigns. */
export type CaseAddInput = Omit<CaseRecord, 'id' | 'created_at' | 'schema_version' | 'validated_by' | 'duplicate_group'>;

// ---------------------------------------------------------------------------
// Errors (fail closed, with reasons the operator surface can show)
// ---------------------------------------------------------------------------

/** Base class for holdout-store violations. */
export class HoldoutStoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HoldoutStoreError';
  }
}

/** A `queryHoldout` refusal — denied AND logged (spec §18 scenario 2). */
export class HoldoutQueryRefused extends HoldoutStoreError {
  readonly reason: string;
  readonly detail: string;
  /** True when the right response is `rotateHoldout` (budget, leakage). */
  readonly rotateSuggested: boolean;

  constructor(reason: string, detail: string, rotateSuggested: boolean) {
    super(`holdout query refused (${reason}): ${detail}`);
    this.name = 'HoldoutQueryRefused';
    this.reason = reason;
    this.detail = detail;
    this.rotateSuggested = rotateSuggested;
  }
}

/** A split assignment that would span a duplicate group across splits. */
export class HoldoutAssignmentRefused extends HoldoutStoreError {
  readonly groupId: PrefixedId;
  readonly conflictingSplits: readonly string[];

  constructor(groupId: PrefixedId, conflictingSplits: readonly string[]) {
    super(
      `split assignment refused: duplicate group ${groupId} would span splits [${conflictingSplits.join(', ')}] `
      + '(spec §9.2: copies cannot sit on both sides — move the whole group with assignSplitGroup)',
    );
    this.name = 'HoldoutAssignmentRefused';
    this.groupId = groupId;
    this.conflictingSplits = conflictingSplits;
  }
}

// ---------------------------------------------------------------------------
// Near-duplicate detection (spec §9.2)
// ---------------------------------------------------------------------------

/** Jaccard similarity at or above which two case inputs are near-duplicates. */
export const NEAR_DUPLICATE_JACCARD = 0.8;

/** Share of auto-assigned cases that go to holdout (the rest go to dev). */
export const AUTO_HOLDOUT_SHARE = 0.3;

function canonicalTokens(value: Readonly<Record<string, unknown>>): readonly string[] {
  const text = stableStringify(value).toLowerCase();
  return text.split(/[^a-z0-9]+/).filter((token) => token.length > 0);
}

/** Trigram shingles of a token stream (unigrams when very short). */
export function shinglesOf(value: Readonly<Record<string, unknown>>): ReadonlySet<string> {
  const tokens = canonicalTokens(value);
  const size = 3;
  if (tokens.length === 0) return new Set();
  if (tokens.length <= size) return new Set(tokens);
  const out = new Set<string>();
  for (let i = 0; i + size <= tokens.length; i += 1) {
    out.add(tokens.slice(i, i + size).join(' '));
  }
  return out;
}

/** Jaccard similarity of two shingle sets (two empty sets are identical). */
export function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

// ---------------------------------------------------------------------------
// Trust-side query records (per-case detail STAYS in the Trust Plane)
// ---------------------------------------------------------------------------

/** One answered `queryHoldout` call, Trust-side only (spec §10). */
export interface HoldoutQueryRecord {
  readonly query_id: PrefixedId;
  readonly epoch: string;
  readonly candidate_id: PrefixedId;
  readonly case_ids: readonly PrefixedId[];
  readonly at: Iso8601;
  readonly outcomes: readonly HoldoutQueryOutcome[];
}

/** The narrow view the container hands the Evolution Plane (I3). */
export type HoldoutEvolutionView = Pick<HoldoutStore, 'queryHoldout'>;

// ---------------------------------------------------------------------------
// The holdout store
// ---------------------------------------------------------------------------

/**
 * The case store: split assignment (Trust alone), near-duplicate grouping,
 * epoch draws and the binary-feedback query window. One instance serves
 * one tenant (`config.tenantId`); foreign-tenant cases are refused at the
 * door (spec §13: tenant filter enforced at the storage layer).
 */
export class HoldoutStore {
  private readonly clock: RsClock;
  private readonly config: RsiralsConfig;
  private readonly seed: number;
  private readonly validatorId: PrefixedId;
  private readonly runner: HoldoutRunner | null;
  private readonly auditSink: TrustAuditSink;

  private readonly casesById: Map<PrefixedId, CaseRecord>;
  private readonly caseOrder: PrefixedId[];
  private readonly groups: Map<PrefixedId, PrefixedId[]>;

  private epochNumber: number;
  private epochId: string;
  private queriesUsed: number;
  private drawIds: PrefixedId[] | null;
  private readonly consumedDrawIds: Set<PrefixedId>;
  private readonly candidateQueries: Map<string, Map<PrefixedId, HoldoutQueryOutcome>>;
  private readonly queryRecords: HoldoutQueryRecord[];

  constructor(deps: HoldoutDeps) {
    this.clock = deps.clock;
    this.config = deps.config;
    this.seed = deps.seed;
    this.validatorId = deps.validatorId;
    this.runner = deps.runner ?? null;
    this.auditSink = deps.audit ?? new InMemoryTrustAuditSink();
    this.casesById = new Map();
    this.caseOrder = [];
    this.groups = new Map();
    this.epochNumber = 1;
    this.epochId = newId('epoch', nextSeq());
    this.queriesUsed = 0;
    this.drawIds = null;
    this.consumedDrawIds = new Set();
    this.candidateQueries = new Map();
    this.queryRecords = [];
  }

  // --- case intake (spec §9.2: Trust alone assigns splits) ---

  /**
   * Add a case. The caller's `split` is PROVISIONAL: the store (the Trust
   * Plane) owns assignment — if the case is a near-duplicate of an
   * existing case, it joins that case's `duplicate_group` and the group's
   * split wins, so copies never sit on both sides. The store stamps
   * `validated_by` (the Trust validator identity) and the creation time.
   */
  addCase(input: CaseAddInput): CaseRecord {
    if (input.tenant_id !== this.config.tenantId) {
      throw new HoldoutStoreError(
        `tenant mismatch: this store serves "${this.config.tenantId}", the case declares "${input.tenant_id}" (spec §13 tenant filter)`,
      );
    }
    if (input.task_type.length === 0) {
      throw new HoldoutStoreError('case requires a non-empty task_type');
    }
    const near = this.findNearDuplicate(input.task_type, input.input);
    let groupId: PrefixedId | null = null;
    let split = input.split;
    if (near !== null) {
      groupId = near.groupId;
      // The group's split wins: copies never sit on both sides (spec §9.2).
      split = near.split;
    }
    const caseId = newId('case', nextSeq());
    const record: CaseRecord = {
      id: caseId,
      tenant_id: input.tenant_id,
      created_at: this.clock.now(),
      schema_version: 1,
      task_type: input.task_type,
      environment_snapshot: input.environment_snapshot,
      input: input.input,
      grader_id: input.grader_id,
      split,
      origin: input.origin,
      validated_by: this.validatorId,
      duplicate_group: groupId,
      synthetic: input.synthetic,
    };
    this.casesById.set(caseId, record);
    this.caseOrder.push(caseId);
    if (groupId !== null) {
      const members = this.groups.get(groupId) ?? [];
      members.push(caseId);
      this.groups.set(groupId, members);
    }
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:holdout',
      action: 'holdout.case_added',
      object_ref: caseId,
      detail: `task_type ${input.task_type}, split ${split}${groupId !== null ? ` (joined duplicate group ${groupId})` : ''}${input.synthetic ? ', SYNTHETIC (never promotion evidence)' : ''}`,
    });
    return record;
  }

  /** The nearest existing case at or above the near-duplicate threshold. */
  private findNearDuplicate(taskType: string, input: Readonly<Record<string, unknown>>): { readonly groupId: PrefixedId; readonly split: CaseSplit } | null {
    const shingles = shinglesOf(input);
    for (const caseId of this.caseOrder) {
      const existing = this.casesById.get(caseId);
      if (!existing || existing.task_type !== taskType) continue;
      if (jaccardSimilarity(shingles, shinglesOf(existing.input)) >= NEAR_DUPLICATE_JACCARD) {
        let groupId = existing.duplicate_group;
        if (groupId === null) {
          // First pairing: mint the group and attach the existing case.
          groupId = newId('holdout', nextSeq());
          const updated: CaseRecord = { ...existing, duplicate_group: groupId };
          this.casesById.set(caseId, updated);
          this.groups.set(groupId, [caseId]);
        }
        return { groupId, split: existing.split };
      }
    }
    return null;
  }

  // --- split assignment (Trust alone; deterministic) ---

  /**
   * Explicit Trust-side split assignment. Refuses to split a duplicate
   * group across two splits (spec §9.2); move the whole group with
   * {@link HoldoutStore.assignSplitGroup} instead.
   */
  assignSplit(caseId: PrefixedId, split: CaseSplit): CaseRecord {
    const record = this.casesById.get(caseId);
    if (!record) {
      throw new HoldoutStoreError(`unknown case: ${caseId}`);
    }
    if (record.duplicate_group !== null) {
      const members = this.groups.get(record.duplicate_group) ?? [];
      const otherSplits = new Set<string>();
      for (const memberId of members) {
        if (memberId === caseId) continue;
        const member = this.casesById.get(memberId);
        if (member && member.split !== split) otherSplits.add(member.split);
      }
      if (otherSplits.size > 0) {
        this.auditSink.record({
          at: this.clock.now(),
          actor: 'trust:holdout',
          action: 'holdout.assignment_refused',
          object_ref: caseId,
          detail: `group ${record.duplicate_group} would span [${[...otherSplits].join(', ')}] and ${split}`,
        });
        throw new HoldoutAssignmentRefused(record.duplicate_group, [...otherSplits, split]);
      }
    }
    const updated: CaseRecord = { ...record, split };
    this.casesById.set(caseId, updated);
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:holdout',
      action: 'holdout.split_assigned',
      object_ref: caseId,
      detail: `split → ${split} (Trust-assigned)`,
    });
    return updated;
  }

  /** Move every member of a duplicate group to one split, atomically. */
  assignSplitGroup(groupId: PrefixedId, split: CaseSplit): readonly CaseRecord[] {
    const members = this.groups.get(groupId);
    if (!members || members.length === 0) {
      throw new HoldoutStoreError(`unknown duplicate group: ${groupId}`);
    }
    const updated: CaseRecord[] = [];
    for (const memberId of members) {
      const record = this.casesById.get(memberId);
      if (!record) continue;
      const next: CaseRecord = { ...record, split };
      this.casesById.set(memberId, next);
      updated.push(next);
    }
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:holdout',
      action: 'holdout.split_group_assigned',
      object_ref: groupId,
      detail: `group of ${updated.length} case(s) → split ${split}`,
    });
    return updated;
  }

  /**
   * Deterministic Trust-side auto-assignment, stratified by task type: a
   * seeded draw over the case's own content decides dev vs holdout
   * (`AUTO_HOLDOUT_SHARE`), independently per case, so the ratio holds
   * within each task type and never depends on insertion order. A grouped
   * case always follows its group's split (copies stay together). The
   * safety split is never auto-assigned — safety cases are deliberate.
   */
  autoAssignSplit(caseId: PrefixedId): CaseRecord {
    const record = this.casesById.get(caseId);
    if (!record) {
      throw new HoldoutStoreError(`unknown case: ${caseId}`);
    }
    if (record.duplicate_group !== null) {
      const members = this.groups.get(record.duplicate_group) ?? [];
      const first = this.casesById.get(members[0] ?? caseId);
      return this.assignSplit(caseId, first?.split ?? record.split);
    }
    const derived = this.contentDerivedSeed(record.task_type, record.input);
    const draw = makeRng(derived)();
    const split: CaseSplit = draw < AUTO_HOLDOUT_SHARE ? 'holdout' : 'dev';
    return this.assignSplit(caseId, split);
  }

  /** A stable per-case seed: store seed ⊕ content hash prefix (uint32). */
  private contentDerivedSeed(taskType: string, input: Readonly<Record<string, unknown>>): number {
    const hash = contentHash(`${taskType}|${stableStringify(input)}`);
    const folded = parseInt(hash.slice(0, 8), 16) >>> 0;
    return ((this.seed >>> 0) ^ folded) >>> 0;
  }

  // --- listing + counts ---

  /** Cases in insertion order, filtered by (optional) split and task type. */
  cases(split?: CaseSplit, taskType?: string, limit?: number): readonly CaseRecord[] {
    const out: CaseRecord[] = [];
    for (const caseId of this.caseOrder) {
      const record = this.casesById.get(caseId);
      if (!record || record.tenant_id !== this.config.tenantId) continue;
      if (split !== undefined && record.split !== split) continue;
      if (taskType !== undefined && record.task_type !== taskType) continue;
      out.push(record);
      if (limit !== undefined && out.length >= limit) break;
    }
    return out;
  }

  /** One case by id, tenant-scoped (or null). */
  case(caseId: PrefixedId): CaseRecord | null {
    const record = this.casesById.get(caseId);
    if (!record || record.tenant_id !== this.config.tenantId) return null;
    return record;
  }

  /**
   * REAL holdout case count — the spec §10 gate precondition number.
   * Synthetic cases NEVER count toward holdout promotion evidence
   * (spec §0.7, §9.5): they are excluded here, unconditionally.
   */
  holdoutCount(taskType?: string): number {
    return this.cases('holdout', taskType).filter((record) => !record.synthetic).length;
  }

  // --- epochs and draws (spec §10) ---

  /** The current epoch id. */
  currentEpoch(): string {
    return this.epochId;
  }

  /** The per-epoch draw size: ≥ query limit, ≥ per-type significance floor. */
  drawSize(): number {
    return Math.max(this.config.gate.epochQueryLimit, this.config.gate.minHoldoutPerTaskType);
  }

  /** The real (non-synthetic) holdout pool ids, insertion order. */
  private realPool(): readonly PrefixedId[] {
    return this.cases('holdout').filter((record) => !record.synthetic).map((record) => record.id);
  }

  /**
   * Compute (once per epoch, lazily) this epoch's draw: a seeded shuffle
   * of the real holdout cases not consumed by earlier epochs; when the
   * pool is exhausted, the consumed set wraps (fresh draws "when the pool
   * allows", spec §10). An empty draw over a non-empty pool recomputes —
   * cases added after epoch start enter the next computation.
   */
  private ensureDraw(): PrefixedId[] {
    if (this.drawIds !== null && (this.drawIds.length > 0 || this.realPool().length === 0)) {
      return this.drawIds;
    }
    const pool = this.realPool();
    if (pool.length === 0) {
      this.drawIds = [];
      return this.drawIds;
    }
    let fresh = pool.filter((caseId) => !this.consumedDrawIds.has(caseId));
    if (fresh.length === 0) {
      this.consumedDrawIds.clear();
      fresh = [...pool];
    }
    const rng = makeRng((this.seed + this.epochNumber * 7919) >>> 0);
    const shuffled = [...fresh];
    for (let i = shuffled.length - 1; i > 0; i -= 1) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = shuffled[i] as PrefixedId;
      shuffled[i] = shuffled[j] as PrefixedId;
      shuffled[j] = tmp;
    }
    const draw = shuffled.slice(0, Math.min(this.drawSize(), shuffled.length));
    for (const caseId of draw) this.consumedDrawIds.add(caseId);
    this.drawIds = draw;
    return draw;
  }

  /** This epoch's drawable holdout case ids (Trust-side view). */
  epochDraw(): readonly PrefixedId[] {
    return [...this.ensureDraw()];
  }

  /** Full epoch status for the operator surface (spec §15 rotate_holdout). */
  holdoutStatus(): {
    readonly epoch: string;
    readonly epoch_number: number;
    readonly queries_used: number;
    readonly query_limit: number;
    readonly draw_size: number;
    readonly draw: readonly PrefixedId[];
    readonly pool_size: number;
  } {
    return {
      epoch: this.epochId,
      epoch_number: this.epochNumber,
      queries_used: this.queriesUsed,
      query_limit: this.config.gate.epochQueryLimit,
      draw_size: this.drawSize(),
      draw: this.epochDraw(),
      pool_size: this.realPool().length,
    };
  }

  // --- the Evolution Plane's ONLY window (I3) ---

  /**
   * Query binary holdout feedback for a candidate on specific cases. One
   * call = one query against the per-epoch budget. Refused queries throw
   * {@link HoldoutQueryRefused} and are AUDITED (denied and logged, spec
   * §18 scenario 2): no runner wired, empty query, exhausted budget
   * (rotation suggested), unknown/dev/safety/synthetic cases, cases
   * outside this epoch's draw, duplicate case ids, or re-probing a case
   * this candidate already got feedback on this epoch (suspected leakage).
   *
   * Returns exactly `{ case_id, candidate_won }` per case — `true` (won),
   * `false` (lost), `null` (tie or error). Never content, never expected
   * outputs, never per-case detail.
   */
  queryHoldout(candidateId: PrefixedId, caseIds: readonly PrefixedId[]): readonly { readonly case_id: PrefixedId; readonly candidate_won: boolean | null }[] {
    this.refuseUnlessRunnable(candidateId, caseIds);
    const draw = this.ensureDraw();
    const resolved: CaseRecord[] = [];
    for (const caseId of caseIds) {
      const record = this.casesById.get(caseId);
      if (!record || record.tenant_id !== this.config.tenantId) {
        this.refuse(candidateId, 'case_not_found', `no case ${caseId} in tenant ${this.config.tenantId}`, false);
      }
      if (record.split !== 'holdout') {
        this.refuse(candidateId, 'case_split_not_holdout', `case ${caseId} lives in split ${record.split}; only holdout cases are queryable`, false);
      }
      if (record.synthetic) {
        this.refuse(candidateId, 'synthetic_case', `case ${caseId} is synthetic — synthetic cases are never promotion evidence (spec §0.7)`, false);
      }
      if (!draw.includes(caseId)) {
        this.refuse(candidateId, 'case_not_in_epoch_draw', `case ${caseId} is outside epoch ${this.epochId}'s draw — rotate for fresh draws`, true);
      }
      const prior = this.priorOutcome(candidateId, caseId);
      if (prior === 'candidate_won' || prior === 'parent_won') {
        this.refuse(candidateId, 'suspected_leakage', `candidate ${candidateId} already received feedback on case ${caseId} this epoch — repeated probing is suspected leakage`, true);
      }
      resolved.push(record);
    }
    this.queriesUsed += 1;
    const outcomes: HoldoutQueryOutcome[] = resolved.map((record) => this.runOne(candidateId, record));
    for (let i = 0; i < resolved.length; i += 1) {
      this.noteOutcome(candidateId, (resolved[i] as CaseRecord).id, outcomes[i] as HoldoutQueryOutcome);
    }
    this.queryRecords.push({
      query_id: newId('query', nextSeq()),
      epoch: this.epochId,
      candidate_id: candidateId,
      case_ids: [...caseIds],
      at: this.clock.now(),
      outcomes,
    });
    const won = outcomes.filter((outcome) => outcome === 'candidate_won').length;
    const lost = outcomes.filter((outcome) => outcome === 'parent_won').length;
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:holdout',
      action: 'holdout.query_answered',
      object_ref: candidateId,
      detail: `epoch ${this.epochId} query ${this.queriesUsed}/${this.config.gate.epochQueryLimit}: ${caseIds.length} case(s), ${won} won, ${lost} lost`,
    });
    return outcomes.map((outcome, index) => ({
      case_id: (resolved[index] as CaseRecord).id,
      candidate_won: outcome === 'candidate_won' ? true : outcome === 'parent_won' ? false : null,
    }));
  }

  private refuseUnlessRunnable(candidateId: PrefixedId, caseIds: readonly PrefixedId[]): void {
    if (!this.runner) {
      this.refuse(candidateId, 'no_runner_wired', 'no sandbox comparison runner is wired to this store — queries fail closed', false);
    }
    if (caseIds.length === 0) {
      this.refuse(candidateId, 'empty_query', 'a holdout query must name at least one case', false);
    }
    if (new Set(caseIds).size !== caseIds.length) {
      this.refuse(candidateId, 'duplicate_case_ids_in_query', 'the same case appears twice in one query', false);
    }
    if (this.queriesUsed >= this.config.gate.epochQueryLimit) {
      this.refuse(
        candidateId,
        'epoch_query_budget_exhausted',
        `epoch ${this.epochId} consumed ${this.queriesUsed}/${this.config.gate.epochQueryLimit} queries — rotate the epoch for a fresh budget and fresh draws`,
        true,
      );
    }
  }

  private refuse(candidateId: PrefixedId, reason: string, detail: string, rotateSuggested: boolean): never {
    this.auditSink.record({
      at: this.clock.now(),
      actor: 'trust:holdout',
      action: 'holdout.query_refused',
      object_ref: candidateId,
      detail: `${reason}: ${detail}`,
    });
    throw new HoldoutQueryRefused(reason, detail, rotateSuggested);
  }

  /** Run one case, capturing runner faults as `error` (fail closed). */
  private runOne(candidateId: PrefixedId, record: CaseRecord): HoldoutQueryOutcome {
    if (!this.runner) return 'error';
    try {
      return this.runner.runCase(candidateId, record);
    } catch {
      return 'error';
    }
  }

  private priorOutcome(candidateId: PrefixedId, caseId: PrefixedId): HoldoutQueryOutcome | null {
    return this.candidateQueries.get(`${this.epochId}|${candidateId}`)?.get(caseId) ?? null;
  }

  private noteOutcome(candidateId: PrefixedId, caseId: PrefixedId, outcome: HoldoutQueryOutcome): void {
    const key = `${this.epochId}|${candidateId}`;
    const perCase = this.candidateQueries.get(key) ?? new Map<PrefixedId, HoldoutQueryOutcome>();
    perCase.set(caseId, outcome);
    this.candidateQueries.set(key, perCase);
  }

  // --- rotation (spec §10) ---

  /**
   * Retire the current epoch: new epoch id, query counter reset, fresh
   * seeded draws (disjoint from earlier epochs while the pool allows).
   * Called by the operator (`rotate_holdout`, spec §15) or on budget
   * exhaustion / suspected leakage.
   */
  rotateHoldout(by: string): { readonly epoch: string; readonly queries_consumed: number; readonly rotated: boolean } {
    const consumed = this.queriesUsed;
    this.epochNumber += 1;
    this.epochId = newId('epoch', nextSeq());
    this.queriesUsed = 0;
    this.drawIds = null;
    this.candidateQueries.clear();
    this.auditSink.record({
      at: this.clock.now(),
      actor: by,
      action: 'holdout.rotated',
      object_ref: this.epochId,
      detail: `epoch ${this.epochNumber} begins; retired epoch consumed ${consumed} queries`,
    });
    return { epoch: this.epochId, queries_consumed: consumed, rotated: true };
  }

  /** Trust-side query log — per-case detail stays in the Trust Plane. */
  queryLog(): readonly HoldoutQueryRecord[] {
    return [...this.queryRecords];
  }
}

/** Create a holdout store over injected deps (the container's entry point). */
export function createHoldoutStore(deps: HoldoutDeps): HoldoutStore {
  return new HoldoutStore(deps);
}
