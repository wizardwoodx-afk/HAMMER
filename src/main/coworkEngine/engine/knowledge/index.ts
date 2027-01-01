/**
 * Knowledge module barrel. Exposes the local retrieval stack: tokenization,
 * chunking, BM25/vector indexing, the entity-fact graph, hybrid retrieval and
 * citation assembly, plus the repository binding used by data-backed calls.
 */

export {
  tokenize,
  STOPWORDS,
  contentTokens,
  stem,
  stemAll,
  analyze,
  ngrams,
  termFrequency,
  jaccard,
} from './tokenizer';

export { chunkDocument, splitSentences, splitParagraphs } from './chunker';
export type { ChunkInput, ChunkOptions, ChunkStrategy } from './chunker';

export {
  lexIndex,
  vecIndex,
  fnv1a,
  hashedTfIdf,
  cosineSparse,
  parseSparseVector,
  computeIdf,
  VECTOR_DIMS,
} from './indexer';
export type { LexHit, VecHit, LexBuildStats, LexIndexStats, SparseVector } from './indexer';

export { factGraph, extractFacts, extractEntities } from './fact-graph';
export type {
  ExtractedFact,
  FactView,
  FactEdge,
  EntityMentionView,
} from './fact-graph';

export {
  retrieval,
  hasIndexableTerms,
  estimateHitsTokens,
} from './retrieval';
export type {
  RetrievalHit,
  IngestInput,
  IngestResult,
  SearchOptions,
  KnowledgeDocumentView,
  KnowledgeChunkView,
  KnowledgeDocumentDetail,
  DocumentListView,
  KnowledgeStats,
} from './retrieval';

export {
  assembleContextBlock,
  bindCitations,
  renderCitations,
  summarizeCitations,
  CONTEXT_MAX_CHARS,
  CHUNK_RENDER_CAP,
} from './citations';
export type {
  CitationRef,
  ContextBlock,
  ContextOptions,
  BindResult,
  CitationSummary,
} from './citations';

export {
  bindKnowledgeRepository,
  knowledgeRepository,
  unboundKnowledgeRepository,
} from './types';
export type {
  Result,
  Awaitable,
  KnowledgeRepository,
  KnowledgeDocumentRow,
  KnowledgeChunkRow,
  NewKnowledgeDocument,
  NewKnowledgeChunk,
  NewEntityFact,
  EntityFactRow,
  KnowledgeQueryRow,
  FactFilter,
} from './types';
