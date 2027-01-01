/**
 * The memory system factory — the composed F3 memory surface (Spec §3.3).
 *
 * `createMemorySystem(deps)` bundles the recorder, retriever and workspace
 * index behind a facade the runtime uses per turn:
 *
 * - **record / recordLesson / recordPreferencesFromGoal** — atomic writes
 *   (one fact per record), each invalidating the retrieval cache so the
 *   next query sees the new fact;
 * - **retrieve / retrieveMemoryBlock** — top-k local retrieval and the
 *   assembly-ready `memoryBlock` string for `ContextInput`;
 * - **extractLessons / recordLessons** — the deterministic failure→lesson
 *   path the verifier meta loop calls at run end;
 * - **refreshIndex** — materialize the in-memory vector index, with
 *   count-based change detection.
 *
 * The facade keeps cross-component invariants in ONE place: writes
 * invalidate retrieval caches and bump the index's generation; nothing
 * else in the memory module needs to know about its siblings.
 */

import { MemoryRecorder } from "./recorder";
import { Retriever } from "./retrieval";
import { WorkspaceIndex, type RefreshResult } from "./indexBuilder";
import { extractLessonsFromRun, recordableLessons } from "./lessonExtractor";
import type {
  FailureSignal,
  LessonDraft,
  MemoryDeps,
  MemoryDigestLine,
  MemoryRecordInput,
  MemoryScope,
} from "./types";
import type { MemoryRecordData } from "../storage/ports";

/**
 * The composed memory system.
 *
 * Components stay exposed (`recorder`, `retriever`, `index`) for tooling
 * and tests; production code should go through the facade methods so cache
 * invalidation and index refresh always accompany writes.
 */
export interface MemorySystem {
  /** The atomic-record writer. */
  readonly recorder: MemoryRecorder;
  /** The top-k retrieval engine. */
  readonly retriever: Retriever;
  /** The materialized workspace+org vector index. */
  readonly index: WorkspaceIndex;

  /** Record one atomic fact (invalidates retrieval cache). */
  record(input: MemoryRecordInput): Promise<MemoryRecordData>;
  /** Record one lesson (invalidates retrieval cache). */
  recordLesson(input: {
    content: string;
    scope: MemoryScope;
    runId: string;
    eventId?: string;
  }): Promise<MemoryRecordData>;
  /** Extract and record preferences from a goal (workspace scope). */
  recordPreferencesFromGoal(goal: string, runId: string): Promise<MemoryRecordData[]>;
  /** Top-k retrieval (see Retriever.retrieve). */
  retrieve(query: string, scope?: MemoryScope, k?: number): Promise<MemoryDigestLine[]>;
  /** Retrieval rendered as the `ContextInput.memoryBlock` string. */
  retrieveMemoryBlock(
    query: string,
    options?: { scopes?: readonly MemoryScope[]; k?: number },
  ): Promise<string>;
  /** Deterministic failure→lesson extraction (no model, no writes). */
  extractLessons(signals: readonly FailureSignal[]): LessonDraft[];
  /** Extract + persist lessons from failure signals (meta-loop write path). */
  recordLessons(
    signals: readonly FailureSignal[],
    options: { runId: string; scope?: MemoryScope; minimumConfidence?: LessonDraft["confidence"] },
  ): Promise<MemoryRecordData[]>;
  /** Refresh the workspace index (count-based change detection). */
  refreshIndex(options?: { force?: boolean }): Promise<RefreshResult>;
  /** Clear the retrieval query cache. */
  invalidateRetrievalCache(): void;
}

/**
 * Build the composed memory system.
 *
 * @param deps - store, clock, optional gateway and event callbacks.
 * @returns the facade (see {@link MemorySystem}).
 */
export function createMemorySystem(deps: MemoryDeps): MemorySystem {
  const recorder = new MemoryRecorder(deps);
  const retriever = new Retriever(deps);
  const index = new WorkspaceIndex(deps.store, deps.clock);

  return {
    recorder,
    retriever,
    index,

    async record(input: MemoryRecordInput): Promise<MemoryRecordData> {
      const record = await recorder.record(input);
      // WHY invalidate: the new fact changes future rankings for queries
      // already cached this generation; a stale cache would silently omit
      // it from every upcoming memory block.
      retriever.invalidate();
      return record;
    },

    async recordLesson(input: {
      content: string;
      scope: MemoryScope;
      runId: string;
      eventId?: string;
    }): Promise<MemoryRecordData> {
      const record = await recorder.recordLesson(input);
      retriever.invalidate();
      return record;
    },

    async recordPreferencesFromGoal(goal: string, runId: string): Promise<MemoryRecordData[]> {
      const records = await recorder.recordPreferencesFromGoal(goal, runId);
      if (records.length > 0) retriever.invalidate();
      return records;
    },

    retrieve(query: string, scope?: MemoryScope, k?: number): Promise<MemoryDigestLine[]> {
      return retriever.retrieve(query, scope, k);
    },

    retrieveMemoryBlock(
      query: string,
      options?: { scopes?: readonly MemoryScope[]; k?: number },
    ): Promise<string> {
      return retriever.retrieveForPrompt(query, options);
    },

    extractLessons(signals: readonly FailureSignal[]): LessonDraft[] {
      return extractLessonsFromRun(signals);
    },

    async recordLessons(
      signals: readonly FailureSignal[],
      options: {
        runId: string;
        scope?: MemoryScope;
        minimumConfidence?: LessonDraft["confidence"];
      },
    ): Promise<MemoryRecordData[]> {
      const scope = options.scope ?? "workspace";
      const drafts = recordableLessons(extractLessonsFromRun(signals), options.minimumConfidence);
      const records: MemoryRecordData[] = [];
      for (const draft of drafts) {
        records.push(
          await recorder.recordLesson({
            content: draft.content,
            scope,
            runId: options.runId,
          }),
        );
      }
      if (records.length > 0) retriever.invalidate();
      return records;
    },

    async refreshIndex(options?: { force?: boolean }): Promise<RefreshResult> {
      return index.refresh(options);
    },

    invalidateRetrievalCache(): void {
      retriever.invalidate();
    },
  };
}
