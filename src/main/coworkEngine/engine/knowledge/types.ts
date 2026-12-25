/**
 * Local contracts for the knowledge module.
 *
 * The result envelope is re-pinned to the wire-level `DomainError` used by
 * every knowledge operation. Persistence is reached through an injected
 * repository port: the module ships with no binding, so every data-backed
 * call reports an explicit error until a host supplies one.
 */

import type { DomainError } from '../shared/wireErrors';
import type { Result as SharedResult } from '../shared/result';
import { domainError } from '../shared/wireErrors';

/** Result envelope whose error channel defaults to `DomainError`. */
export type Result<T, E = DomainError> = SharedResult<T, E>;
export { err, ok } from '../shared/result';
export type { Err, Ok } from '../shared/result';

/** A value that a repository may return synchronously or asynchronously. */
export type Awaitable<T> = T | Promise<T>;

/** Persisted document row. */
export interface KnowledgeDocumentRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly title: string;
  readonly sourceKind: string;
  readonly status: string;
  readonly language: string;
  readonly chunkCount: number;
  readonly contentHash: string;
  readonly mimeType: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

/** Persisted chunk row together with the title of its parent document. */
export interface KnowledgeChunkRow {
  readonly id: string;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly seq: number;
  readonly content: string;
  readonly tokenCount: number;
  readonly vectorJson: string;
  readonly entitiesJson: string;
  readonly importance: number;
  readonly accessCount: number;
  readonly createdAt: Date;
}

/** Persisted entity-fact row. */
export interface EntityFactRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly origin: string;
  readonly confidence: number;
  readonly sourceDocumentId: string | null;
  readonly sourceChunkId: string | null;
  readonly supersedesId: string | null;
  readonly createdAt: Date;
}

/** Persisted query-log row. */
export interface KnowledgeQueryRow {
  readonly workspaceId: string;
  readonly query: string;
  readonly mode: string;
  readonly hits: number;
  readonly topScore: number;
  readonly durationMs: number;
  readonly resultsJson: string;
  readonly createdAt: Date;
}

/** Data needed to insert a document. */
export interface NewKnowledgeDocument {
  readonly workspaceId: string;
  readonly title: string;
  readonly sourceKind: string;
  readonly status: string;
  readonly language: string;
  readonly chunkCount: number;
  readonly contentHash: string;
  readonly mimeType: string;
}

/** Data needed to insert a chunk. */
export interface NewKnowledgeChunk {
  readonly documentId: string;
  readonly seq: number;
  readonly content: string;
  readonly tokenCount: number;
  readonly vectorJson: string;
  readonly entitiesJson: string;
  readonly importance: number;
}

/** Data needed to insert a fact. */
export interface NewEntityFact {
  readonly workspaceId: string;
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly origin: string;
  readonly confidence: number;
  readonly sourceDocumentId: string | null;
  readonly sourceChunkId: string | null;
  readonly supersedesId: string | null;
}

/** Filters accepted by the fact store. All supplied fields are ANDed. */
export interface FactFilter {
  readonly subject?: string;
  readonly predicate?: string;
  readonly object?: string;
  readonly prefix?: string;
  readonly entities?: readonly string[];
}

/**
 * Persistence port for the knowledge module.
 *
 * Implementations may use any storage engine. All methods are optional to
 * await so in-memory and async stores share the same contract.
 */
export interface KnowledgeRepository {
  /** Current wall-clock milliseconds, used for cache metadata and logs. */
  now(): number;
  /** Find a document by its normalized content fingerprint. */
  findDocumentByHash(workspaceId: string, contentHash: string): Awaitable<KnowledgeDocumentRow | null>;
  /** Insert a document and return the stored row. */
  createDocument(input: NewKnowledgeDocument): Awaitable<KnowledgeDocumentRow>;
  /** Insert chunks for a document in one batch. */
  createChunks(rows: readonly NewKnowledgeChunk[]): Awaitable<void>;
  /** Read a document's chunks in sequence order for vector/fact backfill. */
  findChunksByDocument(documentId: string): Awaitable<ReadonlyArray<{ readonly id: string; readonly content: string }>>;
  /** Replace a chunk's persisted sparse-vector payload. */
  updateChunkVector(chunkId: string, vectorJson: string): Awaitable<void>;
  /** Insert facts in one batch. */
  createFacts(rows: readonly NewEntityFact[]): Awaitable<void>;
  /** Count active chunks in a workspace. */
  countActiveChunks(workspaceId: string): Awaitable<number>;
  /** Count active documents in a workspace. */
  countActiveDocuments(workspaceId: string): Awaitable<number>;
  /** Active chunks with their analyzed content, in stable id order. */
  findActiveChunks(workspaceId: string): Awaitable<ReadonlyArray<{ readonly id: string; readonly content: string }>>;
  /** Active chunks with their persisted vector payloads. */
  findActiveChunkVectors(workspaceId: string): Awaitable<ReadonlyArray<{ readonly id: string; readonly vectorJson: string }>>;
  /** Active chunks with their extracted entity lists. */
  findActiveChunkEntities(workspaceId: string): Awaitable<ReadonlyArray<Pick<KnowledgeChunkRow, 'id' | 'documentId' | 'seq' | 'content' | 'entitiesJson'>>>;
  /** Hydrate chunk rows by id, scoped to active documents of a workspace. */
  hydrateChunks(workspaceId: string, chunkIds: readonly string[]): Awaitable<ReadonlyMap<string, KnowledgeChunkRow>>;
  /** List documents with a total for pagination. */
  listDocuments(
    workspaceId: string,
    status: string,
    limit: number,
    offset: number,
  ): Awaitable<{ readonly rows: readonly KnowledgeDocumentRow[]; readonly total: number }>;
  /** One document with its chunks in sequence order. */
  findDocument(
    workspaceId: string,
    documentId: string,
  ): Awaitable<{ readonly document: KnowledgeDocumentRow; readonly chunks: readonly KnowledgeChunkRow[] } | null>;
  /** Archive a document; return null when it does not exist in the workspace. */
  archiveDocument(workspaceId: string, documentId: string): Awaitable<KnowledgeDocumentRow | null>;
  /** Count facts in a workspace. */
  countFacts(workspaceId: string): Awaitable<number>;
  /** Count query-log rows at or after the given timestamp. */
  countQueriesSince(workspaceId: string, sinceMs: number): Awaitable<number>;
  /** Average token count over active chunks. */
  averageChunkTokens(workspaceId: string): Awaitable<number>;
  /** Append a query-log row. */
  appendQuery(row: KnowledgeQueryRow): Awaitable<void>;
  /** Increment access counters for retrieved chunks. */
  touchChunks(chunkIds: readonly string[], atMs: number): Awaitable<void>;
  /** Find facts matching a filter. */
  findFacts(workspaceId: string, filter: FactFilter, limit: number): Awaitable<readonly EntityFactRow[]>;
  /** Insert one fact and return the stored row. */
  createFact(row: NewEntityFact): Awaitable<EntityFactRow>;
}

let boundRepository: KnowledgeRepository | null = null;

/** Bind the persistence port. Passing null detaches it again. */
export function bindKnowledgeRepository(repository: KnowledgeRepository | null): void {
  boundRepository = repository;
}

/** The currently bound repository, or null when none was supplied. */
export function knowledgeRepository(): KnowledgeRepository | null {
  return boundRepository;
}

/** Error returned by data-backed operations while no repository is bound. */
export function unboundKnowledgeRepository(): DomainError {
  return domainError('INTERNAL', 'No knowledge repository is bound to this module.', {
    details: { component: 'knowledge' },
  });
}
