/**
 * Skill retrieval with progressive disclosure (Spec §3.2 + §5.2).
 *
 * The disclosure boundary: `match` embeds the goal and ranks the approved
 * catalog, returning ONLY name + description — that is all a planner prompt
 * ever sees. `hydrate` loads the full body of a single skill on demand (the
 * executor injects it when a step actually uses the skill), cached per run
 * and invalidated whenever the library mutates (promote/reject/reload).
 *
 * Embeddings come from the shared deterministic embedder (CONVENTIONS §4:
 * same text → same vector on every machine, so rankings replay exactly).
 */

import { blend, cosineSimilarity, embed, rankBySimilarity } from "../shared/embeddings";
import { SkillError } from "../shared/errors";
import type { SkillRecordData } from "../storage/ports";
import { skillFilePath } from "./parser";
import type { CaptureCandidate, SkillChangeBus, SkillFile, SkillMatch, SkillsDeps } from "./types";

/** Default number of skills surfaced per goal. */
export const DEFAULT_MATCH_K = 3;

/** How many body characters feed the catalog embedding. */
export const BODY_EMBEDDING_CHARS = 400;

// ---------------------------------------------------------------------------
// Embedding helpers (shared with the loader and capture pipeline)
// ---------------------------------------------------------------------------

/**
 * The canonical text a skill is embedded over: name, description, whenToUse,
 * and the first {@link BODY_EMBEDDING_CHARS} chars of the body. Capture
 * candidates embed their steps instead of a body — same semantic fields.
 *
 * @param parts - the fields available (body optional).
 * @returns the deterministic embedding of the concatenated text.
 */
export function skillEmbedding(parts: {
  name: string;
  description: string;
  whenToUse: string;
  body?: string;
}): number[] {
  const bodyHead = parts.body ? parts.body.slice(0, BODY_EMBEDDING_CHARS) : "";
  return embed(`${parts.name} ${parts.description} ${parts.whenToUse} ${bodyHead}`.trim());
}

/**
 * Embedding for a capture candidate's full content (steps stand in for the
 * body) — used for batch-internal dedupe and full-content catalog checks.
 *
 * @param candidate - the mined procedure.
 */
export function captureCandidateEmbedding(candidate: CaptureCandidate): number[] {
  return skillEmbedding({
    name: candidate.name,
    description: candidate.description,
    whenToUse: candidate.whenToUse,
    body: candidate.steps.join(" "),
  });
}

/**
 * Embedding over a candidate's METADATA only (name + description +
 * whenToUse) — the apples-to-apples signal for catalog duplicate detection:
 * a re-proposed skill has near-identical metadata, so this crosses the 0.85
 * threshold reliably, while the stored record embedding (which includes the
 * body head, for goal matching) would not.
 *
 * @param candidate - the mined procedure.
 */
export function captureCandidateMetadataEmbedding(candidate: CaptureCandidate): number[] {
  return skillEmbedding({
    name: candidate.name,
    description: candidate.description,
    whenToUse: candidate.whenToUse,
  });
}

// ---------------------------------------------------------------------------
// Retriever
// ---------------------------------------------------------------------------

/**
 * Embedding-indexed retrieval over the approved skill catalog, plus the
 * hydration (disclosure) side that serves full bodies to the executor.
 */
export class SkillRetriever {
  private readonly deps: SkillsDeps;
  private readonly bus: SkillChangeBus;
  /** runId → (skill name → hydrated file). The `""` key is the global cache. */
  private readonly hydrationCache = new Map<string, Map<string, SkillFile>>();

  constructor(deps: SkillsDeps) {
    this.deps = deps;
    this.bus = deps.changeBus ?? { notify: () => undefined, subscribe: () => () => undefined };
    // Cache coherence: content reloads drop the single entry; lifecycle
    // transitions (proposed/approved/rejected) change eligibility for the
    // whole catalog, so the cache is flushed entirely.
    this.bus.subscribe((change) => {
      if (change.kind === "loaded" || change.kind === "updated") {
        this.dropName(change.name);
      } else {
        this.hydrationCache.clear();
      }
    });
  }

  /**
   * Retrieve the top-k approved skills for a goal.
   *
   * Emits `skill.matched` once per returned hit (skill + score). Scores are
   * cosine similarities rounded to 6 decimals so events replay identically.
   *
   * @param goal - the run goal (or step description) to match against.
   * @param k - maximum hits to return (default {@link DEFAULT_MATCH_K},
   *   clamped to ≥ 1).
   * @returns matches sorted by descending score; empty for an empty goal or
   *   an empty catalog.
   */
  async match(goal: string, k: number = DEFAULT_MATCH_K): Promise<SkillMatch[]> {
    const trimmed = goal.trim();
    if (trimmed.length === 0) return [];
    const limit = Math.max(1, Math.floor(k));

    const approved = await this.deps.store.list("approved");
    const query = embed(trimmed);
    const hits = rankBySimilarity(
      query,
      approved,
      (record) => (record.embedding && record.embedding.length > 0 ? record.embedding : null),
      limit,
    );

    const matches: SkillMatch[] = hits.map((hit) => ({
      name: hit.item.name,
      description: hit.item.description,
      score: round6(hit.score),
    }));
    for (const match of matches) {
      this.deps.events?.matched?.({ skill: match.name, score: match.score });
    }
    return matches;
  }

  /**
   * Hydrate the full {@link SkillFile} of an approved skill — the disclosure
   * boundary of Spec §3.2. Results are cached per run (the catalog is
   * immutable within a run in practice); a promote/reject flushes the cache.
   *
   * @param name - the skill's stored name.
   * @param runId - optional run key for per-run caching; omit for the global
   *   cache slot.
   * @returns the full file (body included).
   * @throws {SkillError} code `skill.hydrate.not_found` /
   *   `skill.hydrate.not_approved` when the skill is missing or not approved.
   */
  async hydrate(name: string, runId?: string): Promise<SkillFile> {
    const cacheKey = runId ?? "";
    const runCache = this.hydrationCache.get(cacheKey);
    const cached = runCache?.get(name);
    if (cached) return cached;

    const record = await this.deps.store.get(name);
    if (!record) {
      throw new SkillError("skill.hydrate.not_found", `Skill "${name}" does not exist`, { name });
    }
    if (record.status !== "approved") {
      throw new SkillError(
        "skill.hydrate.not_approved",
        `Skill "${name}" has status "${record.status}"; only approved skills hydrate`,
        { name, status: record.status },
      );
    }

    const file = this.recordToFile(record);
    this.putCached(cacheKey, name, file);
    return file;
  }

  /**
   * Similarity of a candidate against the existing catalog — the capture
   * pipeline's duplicate detector.
   *
   * @param candidate - the mined procedure.
   * @returns the best (highest-similarity) existing record and its score, or
   *   null when the catalog (or its embeddings) is empty.
   */
  async closestExisting(
    candidate: CaptureCandidate,
  ): Promise<{ record: SkillRecordData; score: number } | null> {
    const existing = await this.deps.store.list();
    const live = existing.filter(
      (record) =>
        (record.status === "approved" || record.status === "proposed") &&
        record.embedding !== null &&
        record.embedding.length > 0,
    );
    if (live.length === 0) return null;

    const query = captureCandidateEmbedding(candidate);
    let best: { record: SkillRecordData; score: number } | null = null;
    for (const record of live) {
      const emb = record.embedding;
      if (!emb) continue;
      const score = cosineSimilarity(query, emb);
      if (!best || score > best.score) {
        best = { record, score };
      }
    }
    return best;
  }

  /**
   * Step-scoped retrieval: blend the run goal with one step's description
   * (goal-weighted 50/50 via the shared `blend`) and rank the catalog — the
   * call the executor makes when a step wants skill support mid-run. Emits
   * `skill.matched` per hit, exactly like {@link SkillRetriever.match}.
   *
   * @param goal - the run goal (broad intent).
   * @param step - the step description (immediate need).
   * @param k - maximum hits (default {@link DEFAULT_MATCH_K}).
   * @returns matches sorted by descending blended score.
   */
  async matchForStep(goal: string, step: string, k: number = DEFAULT_MATCH_K): Promise<SkillMatch[]> {
    const goalText = goal.trim();
    const stepText = step.trim();
    if (goalText.length === 0 && stepText.length === 0) return [];
    const limit = Math.max(1, Math.floor(k));

    let query: number[];
    if (goalText.length === 0) query = embed(stepText);
    else if (stepText.length === 0) query = embed(goalText);
    else query = blend(embed(goalText), embed(stepText), 0.5);

    const approved = await this.deps.store.list("approved");
    const hits = rankBySimilarity(
      query,
      approved,
      (record) => (record.embedding && record.embedding.length > 0 ? record.embedding : null),
      limit,
    );
    const matches: SkillMatch[] = hits.map((hit) => ({
      name: hit.item.name,
      description: hit.item.description,
      score: round6(hit.score),
    }));
    for (const match of matches) {
      this.deps.events?.matched?.({ skill: match.name, score: match.score });
    }
    return matches;
  }

  /**
   * Explain one skill's affinity to a goal — the "why this skill?" panel in
   * the UI. Never emits events (a diagnostic, not a retrieval).
   *
   * @param goal - the query text.
   * @param name - the skill to score.
   * @returns the match with whenToUse/scripts attached, or null when the
   *   skill is missing or not approved.
   */
  async explainMatch(goal: string, name: string): Promise<
    { name: string; description: string; whenToUse: string; scripts: string[]; score: number } | null
  > {
    const record = await this.deps.store.get(name);
    if (!record || record.status !== "approved" || !record.embedding || record.embedding.length === 0) {
      return null;
    }
    const score = round6(cosineSimilarity(embed(goal.trim()), record.embedding));
    return {
      name: record.name,
      description: record.description,
      whenToUse: record.whenToUse,
      scripts: [...record.scripts],
      score,
    };
  }

  /**
   * Drop cached hydration entries. With a name, only that skill's entries are
   * dropped (across runs); without, the whole cache is flushed.
   *
   * @param name - optional skill name to invalidate.
   */
  invalidate(name?: string): void {
    if (name === undefined) {
      this.hydrationCache.clear();
      return;
    }
    this.dropName(name);
  }

  /** Number of cached hydrations (diagnostics for tests). */
  cachedCount(): number {
    let total = 0;
    for (const cache of this.hydrationCache.values()) total += cache.size;
    return total;
  }

  // -- internals ------------------------------------------------------------

  /** Rebuild a SkillFile from a store record (version lives only in the file). */
  private recordToFile(record: SkillRecordData): SkillFile {
    return {
      name: record.name,
      description: record.description,
      whenToUse: record.whenToUse,
      scripts: [...record.scripts],
      body: record.body,
      sourcePath: record.dir ? skillFilePath(record.dir) : undefined,
    };
  }

  private putCached(cacheKey: string, name: string, file: SkillFile): void {
    let runCache = this.hydrationCache.get(cacheKey);
    if (!runCache) {
      runCache = new Map();
      this.hydrationCache.set(cacheKey, runCache);
    }
    runCache.set(name, file);
  }

  private dropName(name: string): void {
    for (const cache of this.hydrationCache.values()) {
      cache.delete(name);
    }
  }
}

/** Round to 6 decimals (event-payload determinism). */
function round6(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
