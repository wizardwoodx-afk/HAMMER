/**
 * SelfImpulse OS — memory barrel
 *
 * Public surface of the memory module: the deterministic local embedding
 * driver + similarity helpers, the redaction rules, the conflict question
 * vocabulary, and the `MemoryServiceImpl` plus its `memoryFor` factory.
 * Everything else in `src/os/memory/**` stays module-private.
 *
 * Import policy (binding): nothing here imports `next/*`, `react`,
 * `src/app/**` or any SDK — the memory service is a Node-runtime leaf that
 * only depends on the kernel, the wall, the schemas and the storage engine.
 */

import { systemClock } from "@/main/os/kernel/clock";
import { osConfig } from "@/main/os/kernel/config";
import type { Space } from "@/main/os/kernel/space";
import type { SpaceStore } from "@/main/os/storage";
import { keyringFor } from "@/main/os/wall/keys";
import { LocalEmbedding } from "./embeddings";
import { MemoryServiceImpl } from "./store";
import type { MemoryServiceDeps } from "./store";

export { CONFLICT_SIMILARITY, conflictQuestion } from "./conflicts";
export { cosine, jaccard, tokenize, LocalEmbedding } from "./embeddings";
export { luhn, redactCheck } from "./redact";
export type { RedactCheckResult, RedactRejectionReason } from "./redact";
export {
  AGENT_INFERRED_CONFIDENCE,
  FORGOTTEN_SUMMARY,
  MemoryServiceImpl,
  RECALL_DEFAULT_LIMIT,
  RECALL_RECENCY_HALF_LIFE_DAYS,
  RECALL_WEIGHTS,
  SUMMARY_MAX_CHARS,
} from "./store";
export type {
  MemoryDeletedPayload,
  MemoryProposedPayload,
  MemoryServiceDeps,
  MemoryWrittenPayload,
  RecallFactor,
} from "./store";
export {
  LOCAL_EMBEDDING_DEFAULTS,
} from "./types";
export type {
  EmbeddingDriver,
  LocalEmbeddingConfig,
  MemoryForgetOptions,
  MemoryService,
  MemoryWriteResult,
  RecalledMemory,
  RecallQuery,
} from "./types";

/**
 * Build the memory service for one space over an already-opened store.
 * Defaults (all overridable through `deps`): the system clock, the
 * deterministic `LocalEmbedding`, the space keyring derived from
 * `osConfig().keySecret`, and ask-first for sensitive data exactly when the
 * space is Home. The bus stays unset unless passed — a memory service with
 * no bus simply emits nothing.
 */
export function memoryFor(
  space: Space,
  store: SpaceStore,
  deps: Partial<MemoryServiceDeps> = {}
): MemoryServiceImpl {
  return new MemoryServiceImpl(space, store, {
    clock: deps.clock ?? systemClock,
    embedding: deps.embedding ?? new LocalEmbedding(),
    keyring: deps.keyring ?? keyringFor(space, osConfig().keySecret),
    bus: deps.bus,
    sensitiveAskFirst: deps.sensitiveAskFirst ?? space === "home",
    userId: deps.userId,
  });
}
