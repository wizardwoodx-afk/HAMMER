/**
 * Hybrid retrieval pipeline. Documents are hashed, chunked, indexed and
 * fact-extracted on ingest; searches fuse lexical BM25 and vector cosine
 * scores, optionally boost graph entity joins, and can rerank for diversity.
 *
 * All inputs are validated and every data-backed operation returns a Result.
 */

import { z } from 'zod';
import { estimateTokens } from '../llm';
import {
  GRAPH_JOIN_BOOST,
  HYBRID_WEIGHT_LEXICAL,
  HYBRID_WEIGHT_VECTOR,
  KNOWLEDGE_SOURCE_KINDS,
  RETRIEVAL_MODES,
  type KnowledgeSourceKind,
  type RetrievalMode,
} from '../shared/domainConstants';
import { domainError } from '../shared/wireErrors';
import {
  knowledgeRepository,
  unboundKnowledgeRepository,
  type KnowledgeDocumentRow,
  type KnowledgeQueryRow,
  type Result,
} from './types';
import { err, ok } from './types';
import { chunkDocument } from './chunker';
import { extractEntities, extractFacts, factGraph } from './fact-graph';
import { cosineSparse, hashedTfIdf, lexIndex, vecIndex, VECTOR_DIMS } from './indexer';
import { analyze, contentTokens } from './tokenizer';
import { summarizeCitations } from './citations';

// ---------------------------------------------------------------------------
// Public view types
// ---------------------------------------------------------------------------

/** One hydrated, scored chunk returned by search. */
export interface RetrievalHit {
  readonly chunkId: string;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly seq: number;
  readonly content: string;
  readonly score: number;
  readonly lexicalScore: number;
  readonly vectorScore: number;
  readonly matchedTerms: readonly string[];
}

export interface IngestInput {
  readonly workspaceId: string;
  readonly title: string;
  readonly content: string;
  readonly sourceKind?: KnowledgeSourceKind;
  readonly sourceRef?: string;
  readonly language?: string;
  readonly mimeType?: string;
}

export interface IngestResult {
  readonly documentId: string;
  readonly chunks: number;
  readonly facts: number;
}

export interface SearchOptions {
  readonly mode?: RetrievalMode;
  readonly limit?: number;
  readonly rerank?: boolean;
  readonly diversity?: boolean;
}

export interface KnowledgeDocumentView {
  readonly id: string;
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

export interface KnowledgeChunkView {
  readonly id: string;
  readonly seq: number;
  readonly content: string;
  readonly tokenCount: number;
  readonly importance: number;
  readonly accessCount: number;
}

export interface KnowledgeDocumentDetail {
  readonly document: KnowledgeDocumentView;
  readonly chunks: readonly KnowledgeChunkView[];
}

export interface DocumentListView {
  readonly documents: readonly KnowledgeDocumentView[];
  readonly total: number;
}

export interface KnowledgeStats {
  readonly documents: number;
  readonly chunks: number;
  readonly facts: number;
  readonly termsIndexed: number;
  readonly avgChunkTokens: number;
  readonly queries24h: number;
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const ingestSchema = z.object({
  workspaceId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(300),
  content: z.string().min(1).max(4_000_000),
  sourceKind: z.enum(KNOWLEDGE_SOURCE_KINDS).optional(),
  sourceRef: z.string().trim().max(500).optional(),
  language: z.string().trim().max(16).optional(),
  mimeType: z.string().trim().max(100).optional(),
});

const searchSchema = z.object({
  mode: z.enum(RETRIEVAL_MODES).optional(),
  limit: z.number().int().min(1).max(50).optional(),
  rerank: z.boolean().optional(),
  diversity: z.boolean().optional(),
});

const listSchema = z.object({
  status: z.enum(['active', 'archived']).optional(),
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

function invalid(message: string, field: string) {
  return err(domainError('INVALID_INPUT', message, { details: { field } }));
}

// ---------------------------------------------------------------------------
// Normalization helpers
// ---------------------------------------------------------------------------

/** Whitespace-collapsed form for the dedupe fingerprint. Chunking still runs
 *  on the original text so paragraph and heading structure is preserved. */
function normalizedForHash(content: string): string {
  return content.trim().replace(/\s+/g, ' ');
}

/** Deterministic 64-bit fingerprint over UTF-16 code units. */
function contentFingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

/** Min-max normalize scores into [0, 1]; a flat list maps to 1 or 0. */
function minMaxNormalize(scores: readonly number[]): number[] {
  if (scores.length === 0) return [];
  let min = Infinity;
  let max = -Infinity;
  for (const score of scores) {
    if (score < min) min = score;
    if (score > max) max = score;
  }
  if (max - min < 1e-12) {
    return scores.map(() => (max > 0 ? 1 : 0));
  }
  const range = max - min;
  return scores.map((score) => (score - min) / range);
}

// ---------------------------------------------------------------------------
// MMR diversity reranking
// ---------------------------------------------------------------------------

const MMR_LAMBDA = 0.7;

/** Greedy Maximal Marginal Relevance selection over a candidate pool. */
function mmrSelect(
  candidates: readonly RetrievalHit[],
  vectors: ReadonlyMap<string, Readonly<Record<number, number>>>,
  limit: number,
): RetrievalHit[] {
  if (candidates.length <= limit) return [...candidates];
  const relevances = minMaxNormalize(candidates.map((hit) => hit.score));
  const remaining = candidates.map((hit, index) => ({ hit, relevance: relevances[index] ?? 0 }));
  const selected: RetrievalHit[] = [];

  while (selected.length < limit && remaining.length > 0) {
    let bestIndex = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const candidate = remaining[i];
      if (candidate === undefined) continue;
      const candidateVector = vectors.get(candidate.hit.chunkId);
      let maxSimilarity = 0;
      if (candidateVector) {
        for (const chosen of selected) {
          const chosenVector = vectors.get(chosen.chunkId);
          if (!chosenVector) continue;
          const similarity = cosineSparse(candidateVector, chosenVector);
          if (similarity > maxSimilarity) maxSimilarity = similarity;
        }
      }
      const mmrScore = MMR_LAMBDA * candidate.relevance - (1 - MMR_LAMBDA) * maxSimilarity;
      if (mmrScore > bestScore) {
        bestScore = mmrScore;
        bestIndex = i;
      }
    }
    const picked = remaining.splice(bestIndex, 1)[0];
    if (picked) selected.push(picked.hit);
  }
  return selected;
}

// ---------------------------------------------------------------------------
// Retrieval surface
// ---------------------------------------------------------------------------

export const retrieval = {
  /** Ingest a document end-to-end, rejecting duplicate normalized content. */
  async ingestDocument(input: IngestInput): Promise<Result<IngestResult>> {
    const parsed = ingestSchema.safeParse(input);
    if (!parsed.success) {
      return invalid(`ingest input failed validation (${parsed.error.issues.length} issues)`, 'input');
    }
    const sourceKind: KnowledgeSourceKind = parsed.data.sourceKind ?? 'manual';
    if (parsed.data.content.trim().length === 0) {
      return invalid('content is empty after trimming', 'content');
    }
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());

    const contentHash = contentFingerprint(normalizedForHash(parsed.data.content));
    try {
      const existing = await repo.findDocumentByHash(parsed.data.workspaceId, contentHash);
      if (existing !== null) {
        return err(
          domainError('KNOWLEDGE_DUPLICATE_CONTENT', `This content is already ingested as '${existing.title}'.`, {
            details: { existingId: existing.id, existingTitle: existing.title, status: existing.status },
          }),
        );
      }

      const chunks = chunkDocument(parsed.data.content, { strategy: 'semantic' });
      if (chunks.length === 0) {
        return invalid('content produced no chunks (empty after normalization)', 'content');
      }

      const document = await repo.createDocument({
        workspaceId: parsed.data.workspaceId,
        title: parsed.data.title,
        sourceKind,
        status: 'active',
        language: parsed.data.language ?? 'en',
        chunkCount: chunks.length,
        contentHash,
        mimeType: parsed.data.mimeType ?? 'text/markdown',
      });
      await repo.createChunks(chunks.map((chunk) => ({
        documentId: document.id,
        seq: chunk.seq,
        content: chunk.content,
        tokenCount: chunk.tokenCount,
        vectorJson: '{}',
        entitiesJson: JSON.stringify(extractEntities(chunk.content)),
        importance: 3,
      })));

      const built = await lexIndex.build(parsed.data.workspaceId);
      const idfFn = lexIndex.idfFn(parsed.data.workspaceId) ?? ((): number => 1);
      void built;

      const chunkRows = await repo.findChunksByDocument(document.id);
      for (const row of chunkRows) {
        const vector = hashedTfIdf(analyze(row.content), idfFn, VECTOR_DIMS);
        await repo.updateChunkVector(row.id, JSON.stringify(vector));
      }

      let facts = 0;
      for (const row of chunkRows) {
        const extracted = await extractFacts(row.content, row.id, document.id);
        if (!extracted.ok || extracted.value.length === 0) continue;
        await repo.createFacts(extracted.value.map((fact) => ({
          workspaceId: parsed.data.workspaceId,
          subject: fact.subject,
          predicate: fact.predicate,
          object: fact.object,
          origin: 'extracted',
          confidence: fact.confidence,
          sourceDocumentId: document.id,
          sourceChunkId: row.id,
          supersedesId: null,
        })));
        facts += extracted.value.length;
      }

      lexIndex.invalidate(parsed.data.workspaceId);
      vecIndex.invalidate(parsed.data.workspaceId);

      return ok({ documentId: document.id, chunks: chunks.length, facts });
    } catch (thrown) {
      return err(
        domainError('KNOWLEDGE_INGEST_FAILED', `document ingest failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`, {
          retryable: true,
        }),
      );
    }
  },

  /** Search the workspace knowledge base. */
  async search(
    workspaceId: string,
    query: string,
    opts: SearchOptions = {},
  ): Promise<Result<RetrievalHit[]>> {
    const parsed = searchSchema.safeParse(opts);
    if (!parsed.success) {
      return invalid(`search options failed validation (${parsed.error.issues.length} issues)`, 'opts');
    }
    const trimmedQuery = query.trim();
    if (trimmedQuery.length === 0) {
      return invalid('query is empty', 'query');
    }
    const mode: RetrievalMode = parsed.data.mode ?? 'hybrid';
    const limit = parsed.data.limit ?? 8;
    const rerank = parsed.data.rerank ?? true;
    const diversity = parsed.data.diversity ?? false;
    const poolSize = limit * 3;
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());

    try {
      const activeChunks = await repo.countActiveChunks(workspaceId);
      if (activeChunks === 0) {
        return err(
          domainError('RETRIEVAL_EMPTY_INDEX', 'The knowledge base for this workspace is empty — ingest documents first.', {
            details: { workspaceId },
          }),
        );
      }

      const started = repo.now();
      const queryTokens = analyze(trimmedQuery);
      if (queryTokens.length === 0) {
        return invalid('query contains no indexable terms (stopwords only)', 'query');
      }

      const wantLexical = mode === 'lexical' || mode === 'hybrid' || mode === 'graph';
      const wantVector = mode === 'vector' || mode === 'hybrid' || mode === 'graph';
      const [lexHits, vecHits] = await Promise.all([
        wantLexical ? lexIndex.search(workspaceId, trimmedQuery, poolSize) : Promise.resolve([]),
        wantVector ? vecIndex.search(workspaceId, queryTokens, poolSize) : Promise.resolve([]),
      ]);

      const lexById = new Map(lexHits.map((hit) => [hit.chunkId, hit]));
      const vecById = new Map(vecHits.map((hit) => [hit.chunkId, hit]));
      const candidateIds = new Set<string>([...lexById.keys(), ...vecById.keys()]);

      const mentionCounts = new Map<string, number>();
      const matchedEntities = new Set<string>();
      if (mode === 'graph') {
        const queryEntities = extractEntities(trimmedQuery);
        for (const entity of queryEntities) {
          const mentions = await factGraphSafeMentions(workspaceId, entity, poolSize);
          if (mentions.length === 0) continue;
          matchedEntities.add(entity);
          for (const mention of mentions) {
            mentionCounts.set(mention.chunkId, (mentionCounts.get(mention.chunkId) ?? 0) + 1);
            candidateIds.add(mention.chunkId);
          }
        }
      }

      if (candidateIds.size === 0) {
        await logQuery(repo, workspaceId, trimmedQuery, mode, [], started, 0);
        return ok([]);
      }

      const lexNorm = minMaxNormalize(lexHits.map((hit) => hit.score));
      const lexNormById = new Map(lexHits.map((hit, index) => [hit.chunkId, lexNorm[index] ?? 0]));
      const vecNorm = minMaxNormalize(vecHits.map((hit) => hit.score));
      const vecNormById = new Map(vecHits.map((hit, index) => [hit.chunkId, vecNorm[index] ?? 0]));

      const rows = await repo.hydrateChunks(workspaceId, [...candidateIds]);
      const fused: RetrievalHit[] = [];
      for (const [chunkId] of rows) {
        const lex = lexById.get(chunkId);
        const vec = vecById.get(chunkId);
        if (!lex && !vec && !mentionCounts.has(chunkId)) continue;
        const row = rows.get(chunkId);
        if (!row) continue;

        let score: number;
        const lexicalScore = lex?.score ?? 0;
        const vectorScore = vec?.score ?? 0;
        let matchedTerms = [...(lex?.matchedTerms ?? [])];

        if (mode === 'lexical') {
          score = lexicalScore;
        } else if (mode === 'vector') {
          score = vectorScore;
        } else {
          const normLex = lexNormById.get(chunkId) ?? 0;
          const normVec = vecNormById.get(chunkId) ?? 0;
          score = HYBRID_WEIGHT_LEXICAL * normLex + HYBRID_WEIGHT_VECTOR * normVec;
          if (mode === 'graph' && mentionCounts.has(chunkId)) {
            score += GRAPH_JOIN_BOOST;
            matchedTerms = [...matchedTerms, ...[...matchedEntities]];
          }
        }

        fused.push({
          chunkId,
          documentId: row.documentId,
          documentTitle: row.documentTitle,
          seq: row.seq,
          content: row.content,
          score,
          lexicalScore,
          vectorScore,
          matchedTerms,
        });
      }

      if (mode === 'graph') {
        for (const [chunkId, count] of mentionCounts) {
          if (fused.some((hit) => hit.chunkId === chunkId)) continue;
          const row = rows.get(chunkId);
          if (!row) continue;
          fused.push({
            chunkId,
            documentId: row.documentId,
            documentTitle: row.documentTitle,
            seq: row.seq,
            content: row.content,
            score: GRAPH_JOIN_BOOST * Math.min(count, 2),
            lexicalScore: 0,
            vectorScore: 0,
            matchedTerms: [...matchedEntities],
          });
        }
      }

      fused.sort((a, b) => b.score - a.score || (a.chunkId < b.chunkId ? -1 : 1));

      let finalHits: RetrievalHit[];
      if (rerank && diversity && fused.length > limit) {
        const vectors = await vecIndex.getVectors(workspaceId);
        finalHits = mmrSelect(fused, vectors, limit);
      } else {
        finalHits = fused.slice(0, limit);
      }

      const topScore = finalHits[0]?.score ?? 0;
      await logQuery(repo, workspaceId, trimmedQuery, mode, finalHits, started, topScore);
      await touchChunks(repo, finalHits.map((hit) => hit.chunkId));

      return ok(finalHits);
    } catch (thrown) {
      return err(
        domainError('INTERNAL', `retrieval search failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`, {
          retryable: true,
        }),
      );
    }
  },

  /** List documents (newest first) with a total for pagination. */
  async listDocuments(
    workspaceId: string,
    opts: { status?: 'active' | 'archived'; limit?: number; offset?: number } = {},
  ): Promise<Result<DocumentListView>> {
    const parsed = listSchema.safeParse(opts);
    if (!parsed.success) {
      return invalid(`list options failed validation (${parsed.error.issues.length} issues)`, 'opts');
    }
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const status = parsed.data.status ?? 'active';
      const limit = parsed.data.limit ?? 50;
      const offset = parsed.data.offset ?? 0;
      const result = await repo.listDocuments(workspaceId, status, limit, offset);
      return ok({ documents: result.rows.map(toDocumentView), total: result.total });
    } catch (thrown) {
      return err(internalFailure('document listing failed', thrown));
    }
  },

  /** One document with its chunks in sequence order. */
  async getDocument(workspaceId: string, documentId: string): Promise<Result<KnowledgeDocumentDetail>> {
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const found = await repo.findDocument(workspaceId, documentId);
      if (found === null) {
        return err(
          domainError('KNOWLEDGE_DOCUMENT_NOT_FOUND', `Document '${documentId}' was not found in this workspace.`, {
            details: { documentId },
          }),
        );
      }
      return ok({
        document: toDocumentView(found.document),
        chunks: found.chunks.map((chunk) => ({
          id: chunk.id,
          seq: chunk.seq,
          content: chunk.content,
          tokenCount: chunk.tokenCount,
          importance: chunk.importance,
          accessCount: chunk.accessCount,
        })),
      });
    } catch (thrown) {
      return err(internalFailure('document fetch failed', thrown));
    }
  },

  /** Archive a document and drop both index caches for the workspace. */
  async archiveDocument(workspaceId: string, documentId: string): Promise<Result<KnowledgeDocumentView>> {
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const updated = await repo.archiveDocument(workspaceId, documentId);
      if (updated === null) {
        return err(
          domainError('KNOWLEDGE_DOCUMENT_NOT_FOUND', `Document '${documentId}' was not found in this workspace.`, {
            details: { documentId },
          }),
        );
      }
      lexIndex.invalidate(workspaceId);
      vecIndex.invalidate(workspaceId);
      return ok(toDocumentView(updated));
    } catch (thrown) {
      return err(internalFailure('document archive failed', thrown));
    }
  },

  /** Workspace knowledge stats with the lazily-built lexical term count. */
  async stats(workspaceId: string): Promise<Result<KnowledgeStats>> {
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const since = repo.now() - 24 * 60 * 60 * 1000;
      const [documents, chunks, facts, queries24h, avg, lexStats] = await Promise.all([
        repo.countActiveDocuments(workspaceId),
        repo.countActiveChunks(workspaceId),
        repo.countFacts(workspaceId),
        repo.countQueriesSince(workspaceId, since),
        repo.averageChunkTokens(workspaceId),
        lexIndex.stats(workspaceId),
      ]);
      return ok({
        documents,
        chunks,
        facts,
        termsIndexed: lexStats.ok ? lexStats.value.terms : 0,
        avgChunkTokens: Math.round(avg),
        queries24h,
      });
    } catch (thrown) {
      return err(internalFailure('knowledge stats failed', thrown));
    }
  },
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Entity-mention lookup that degrades to [] when the fact store fails. */
async function factGraphSafeMentions(
  workspaceId: string,
  entity: string,
  limit: number,
): Promise<Array<{ chunkId: string; documentId: string; seq: number; content: string }>> {
  const mentions = await factGraph.entityMentions(workspaceId, entity, limit);
  if (!mentions.ok) return [];
  return mentions.value;
}

/** Persist a query-log row; observability must never fail a search. */
async function logQuery(
  repo: NonNullable<ReturnType<typeof knowledgeRepository>>,
  workspaceId: string,
  query: string,
  mode: string,
  hits: readonly RetrievalHit[],
  startedAt: number,
  topScore: number,
): Promise<void> {
  try {
    const row: KnowledgeQueryRow = {
      workspaceId,
      query: query.slice(0, 2000),
      mode,
      hits: hits.length,
      topScore,
      durationMs: repo.now() - startedAt,
      resultsJson: JSON.stringify(summarizeCitations(hits.slice(0, 10))),
      createdAt: new Date(repo.now()),
    };
    await repo.appendQuery(row);
  } catch {
    // Query logging is observability, not correctness.
  }
}

/** Bump access counters on retrieved chunks, best effort. */
async function touchChunks(
  repo: NonNullable<ReturnType<typeof knowledgeRepository>>,
  chunkIds: readonly string[],
): Promise<void> {
  if (chunkIds.length === 0) return;
  try {
    await repo.touchChunks(chunkIds, repo.now());
  } catch {
    // Usage telemetry is best effort.
  }
}

/** Row -> view mapping shared by every document surface. */
function toDocumentView(row: KnowledgeDocumentRow): KnowledgeDocumentView {
  return {
    id: row.id,
    title: row.title,
    sourceKind: row.sourceKind,
    status: row.status,
    language: row.language,
    chunkCount: row.chunkCount,
    contentHash: row.contentHash,
    mimeType: row.mimeType,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Normalize an unexpected failure into a domain error. */
function internalFailure(context: string, thrown: unknown) {
  return domainError('INTERNAL', `${context}: ${thrown instanceof Error ? thrown.message : String(thrown)}`, {
    retryable: true,
  });
}

/** Whether a query has any indexable terms. */
export function hasIndexableTerms(query: string): boolean {
  return contentTokens(query).length > 0;
}

/** Approximate context cost of a hit list for prompt budgeting. */
export function estimateHitsTokens(hits: readonly RetrievalHit[]): number {
  return hits.reduce(
    (sum, hit) => sum + estimateTokens(hit.content) + estimateTokens(hit.documentTitle) + 8,
    0,
  );
}
