/**
 * @cowork/engine/memory — the layered Memory System (F3, Spec §3.3).
 *
 * Public surface, one named export per symbol (CONVENTIONS §8):
 *
 * - recorder: `MemoryRecorder`, `extractPreferences`, `validateMemoryContent`,
 *   `countSentences`, `memoryRecordId`, `formatMemoryDigestLine`.
 * - retrieval: `Retriever`, `queryDigest`, `renderMemoryBlock`.
 * - index: `WorkspaceIndex`, `buildWorkspaceIndex`.
 * - lessons: `extractLesson`, `extractLessonsFromRun`, `matchFailureSignature`,
 *   `recordableLessons`, `rankLessonDrafts`, `FAILURE_SIGNATURES`.
 * - composition: `createMemorySystem`.
 */

// -- contracts ---------------------------------------------------------------
export type {
  Clock,
  FailureSignal,
  LessonDraft,
  MemoryDeps,
  MemoryDigestLine,
  MemoryEvents,
  MemoryKind,
  MemoryRecordInput,
  MemoryScope,
} from "./types";
export {
  DEFAULT_TOP_K,
  MAX_PREFERENCES_PER_GOAL,
  MAX_QUERY_CHARS,
  MAX_TOP_K,
  MEMORY_DIGEST_CHARS,
  MEMORY_KINDS,
  MEMORY_MAX_CONTENT_CHARS,
  MEMORY_MAX_SENTENCES,
  MEMORY_SCOPES,
} from "./types";

// -- recorder -----------------------------------------------------------------
export {
  MemoryRecorder,
  PREFERENCE_PATTERNS,
  TECH_VOCABULARY,
  USE_STOP_PREFIXES,
  countSentences,
  extractPreferences,
  formatMemoryDigestLine,
  looksLikeTechnology,
  memoryRecordId,
  normalizePreference,
  validateMemoryContent,
} from "./recorder";

// -- retrieval ----------------------------------------------------------------
export { Retriever, queryDigest, renderMemoryBlock } from "./retrieval";
export type { ScoredMemoryLine } from "./retrieval";

// -- index --------------------------------------------------------------------
export { WorkspaceIndex, buildWorkspaceIndex } from "./indexBuilder";
export type { RefreshResult, WorkspaceIndexEntry } from "./indexBuilder";

// -- lesson extractor ----------------------------------------------------------
export {
  FALLBACK_SIGNATURE,
  FAILURE_SIGNATURES,
  extractLesson,
  extractLessonsFromRun,
  lessonContent,
  matchFailureSignature,
  rankLessonDrafts,
  recordableLessons,
} from "./lessonExtractor";
export type { FailureSignature, SignatureMatch } from "./lessonExtractor";

// -- composition ---------------------------------------------------------------
export { createMemorySystem } from "./createMemorySystem";
export type { MemorySystem } from "./createMemorySystem";
