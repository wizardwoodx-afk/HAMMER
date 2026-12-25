/**
 * Behavioral tests for the knowledge module: tokenization, chunk boundaries,
 * index scoring, hybrid/graph retrieval, citation verification and fact-graph
 * traversal. Persistence is supplied by an in-memory repository.
 */

import { beforeEach, describe, expect, it } from 'vitest';
import {
  analyze,
  assembleContextBlock,
  bindCitations,
  bindKnowledgeRepository,
  chunkDocument,
  contentTokens,
  cosineSparse,
  computeIdf,
  factGraph,
  fnv1a,
  hashedTfIdf,
  hasIndexableTerms,
  jaccard,
  lexIndex,
  ngrams,
  parseSparseVector,
  renderCitations,
  retrieval,
  splitSentences,
  stem,
  summarizeCitations,
  termFrequency,
  vecIndex,
  type EntityFactRow,
  type FactFilter,
  type KnowledgeChunkRow,
  type KnowledgeDocumentRow,
  type KnowledgeQueryRow,
  type KnowledgeRepository,
  type NewEntityFact,
  type NewKnowledgeChunk,
  type NewKnowledgeDocument,
  type RetrievalHit,
} from './index';

type StoredDocument = { -readonly [K in keyof KnowledgeDocumentRow]: KnowledgeDocumentRow[K] };
type StoredChunk = { -readonly [K in keyof KnowledgeChunkRow]: KnowledgeChunkRow[K] };

/** In-memory implementation of the knowledge repository port. */
class MemoryRepository implements KnowledgeRepository {
  private counter = 0;
  private clockMs = 1_700_000_000_000;
  readonly documents = new Map<string, StoredDocument>();
  readonly chunks = new Map<string, StoredChunk>();
  readonly facts = new Map<string, EntityFactRow>();
  readonly queries: KnowledgeQueryRow[] = [];

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  now(): number {
    this.clockMs += 1;
    return this.clockMs;
  }

  findDocumentByHash(workspaceId: string, contentHash: string): KnowledgeDocumentRow | null {
    for (const doc of this.documents.values()) {
      if (doc.workspaceId === workspaceId && doc.contentHash === contentHash) return doc;
    }
    return null;
  }

  createDocument(input: NewKnowledgeDocument): KnowledgeDocumentRow {
    const at = this.now();
    const doc: StoredDocument = {
      id: this.nextId('doc'),
      workspaceId: input.workspaceId,
      title: input.title,
      sourceKind: input.sourceKind,
      status: input.status,
      language: input.language,
      chunkCount: input.chunkCount,
      contentHash: input.contentHash,
      mimeType: input.mimeType,
      createdAt: new Date(at),
      updatedAt: new Date(at),
    };
    this.documents.set(doc.id, doc);
    return doc;
  }

  createChunks(rows: readonly NewKnowledgeChunk[]): void {
    for (const row of rows) {
      const doc = this.documents.get(row.documentId);
      const chunk: StoredChunk = {
        id: this.nextId('chunk'),
        documentId: row.documentId,
        documentTitle: doc?.title ?? '',
        seq: row.seq,
        content: row.content,
        tokenCount: row.tokenCount,
        vectorJson: row.vectorJson,
        entitiesJson: row.entitiesJson,
        importance: row.importance,
        accessCount: 0,
        createdAt: new Date(this.now()),
      };
      this.chunks.set(chunk.id, chunk);
    }
  }

  findChunksByDocument(documentId: string): Array<{ id: string; content: string }> {
    return [...this.chunks.values()]
      .filter((chunk) => chunk.documentId === documentId)
      .sort((a, b) => a.seq - b.seq)
      .map((chunk) => ({ id: chunk.id, content: chunk.content }));
  }

  updateChunkVector(chunkId: string, vectorJson: string): void {
    const chunk = this.chunks.get(chunkId);
    if (chunk) chunk.vectorJson = vectorJson;
  }

  createFacts(rows: readonly NewEntityFact[]): void {
    for (const row of rows) {
      const fact: EntityFactRow = { ...row, id: this.nextId('fact'), createdAt: new Date(this.now()) };
      this.facts.set(fact.id, fact);
    }
  }

  countActiveChunks(workspaceId: string): number {
    return this.activeChunks(workspaceId).length;
  }

  countActiveDocuments(workspaceId: string): number {
    return [...this.documents.values()].filter(
      (doc) => doc.workspaceId === workspaceId && doc.status === 'active',
    ).length;
  }

  findActiveChunks(workspaceId: string): Array<{ id: string; content: string }> {
    return this.activeChunks(workspaceId)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .map((chunk) => ({ id: chunk.id, content: chunk.content }));
  }

  findActiveChunkVectors(workspaceId: string): Array<{ id: string; vectorJson: string }> {
    return this.activeChunks(workspaceId).map((chunk) => ({ id: chunk.id, vectorJson: chunk.vectorJson }));
  }

  findActiveChunkEntities(workspaceId: string): Array<Pick<KnowledgeChunkRow, 'id' | 'documentId' | 'seq' | 'content' | 'entitiesJson'>> {
    return this.activeChunks(workspaceId).map((chunk) => ({
      id: chunk.id,
      documentId: chunk.documentId,
      seq: chunk.seq,
      content: chunk.content,
      entitiesJson: chunk.entitiesJson,
    }));
  }

  hydrateChunks(workspaceId: string, chunkIds: readonly string[]): ReadonlyMap<string, KnowledgeChunkRow> {
    const wanted = new Set(chunkIds);
    const result = new Map<string, KnowledgeChunkRow>();
    for (const chunk of this.activeChunks(workspaceId)) {
      if (wanted.has(chunk.id)) result.set(chunk.id, chunk);
    }
    return result;
  }

  listDocuments(
    workspaceId: string,
    status: string,
    limit: number,
    offset: number,
  ): { rows: readonly KnowledgeDocumentRow[]; total: number } {
    const matches = [...this.documents.values()]
      .filter((doc) => doc.workspaceId === workspaceId && doc.status === status)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return { rows: matches.slice(offset, offset + limit), total: matches.length };
  }

  findDocument(workspaceId: string, documentId: string): { document: KnowledgeDocumentRow; chunks: readonly KnowledgeChunkRow[] } | null {
    const doc = this.documents.get(documentId);
    if (!doc || doc.workspaceId !== workspaceId) return null;
    const chunks = [...this.chunks.values()]
      .filter((chunk) => chunk.documentId === documentId)
      .sort((a, b) => a.seq - b.seq);
    return { document: doc, chunks };
  }

  archiveDocument(workspaceId: string, documentId: string): KnowledgeDocumentRow | null {
    const doc = this.documents.get(documentId);
    if (!doc || doc.workspaceId !== workspaceId) return null;
    doc.status = 'archived';
    doc.updatedAt = new Date(this.now());
    return doc;
  }

  countFacts(workspaceId: string): number {
    return [...this.facts.values()].filter((fact) => fact.workspaceId === workspaceId).length;
  }

  countQueriesSince(workspaceId: string, sinceMs: number): number {
    return this.queries.filter(
      (row) => row.workspaceId === workspaceId && row.createdAt.getTime() >= sinceMs,
    ).length;
  }

  averageChunkTokens(workspaceId: string): number {
    const chunks = this.activeChunks(workspaceId);
    if (chunks.length === 0) return 0;
    return chunks.reduce((sum, chunk) => sum + chunk.tokenCount, 0) / chunks.length;
  }

  appendQuery(row: KnowledgeQueryRow): void {
    this.queries.push(row);
  }

  touchChunks(chunkIds: readonly string[], atMs: number): void {
    const wanted = new Set(chunkIds);
    for (const chunk of this.chunks.values()) {
      if (wanted.has(chunk.id)) chunk.accessCount += 1;
    }
    void atMs;
  }

  findFacts(workspaceId: string, filter: FactFilter, limit: number): readonly EntityFactRow[] {
    const entities = filter.entities ? new Set(filter.entities) : null;
    const prefix = filter.prefix?.toLowerCase();
    const matches = [...this.facts.values()].filter((fact) => {
      if (fact.workspaceId !== workspaceId) return false;
      if (filter.subject !== undefined && fact.subject !== filter.subject) return false;
      if (filter.predicate !== undefined && fact.predicate !== filter.predicate) return false;
      if (filter.object !== undefined && fact.object !== filter.object) return false;
      if (entities && !entities.has(fact.subject) && !entities.has(fact.object)) return false;
      if (prefix !== undefined && !fact.subject.toLowerCase().startsWith(prefix) && !fact.object.toLowerCase().startsWith(prefix)) return false;
      return true;
    });
    return matches.slice(0, limit);
  }

  createFact(row: NewEntityFact): EntityFactRow {
    const fact: EntityFactRow = { ...row, id: this.nextId('fact'), createdAt: new Date(this.now()) };
    this.facts.set(fact.id, fact);
    return fact;
  }

  private activeChunks(workspaceId: string): StoredChunk[] {
    return [...this.chunks.values()].filter((chunk) => {
      const doc = this.documents.get(chunk.documentId);
      return doc?.workspaceId === workspaceId && doc.status === 'active';
    });
  }
}

let repo: MemoryRepository;
let workspaceCounter = 0;

function workspace(): string {
  workspaceCounter += 1;
  return `ws-${workspaceCounter}`;
}

function hit(overrides: Partial<RetrievalHit> = {}): RetrievalHit {
  return {
    chunkId: 'chunk-0001',
    documentId: 'doc-1',
    documentTitle: 'Doc A',
    seq: 1,
    content: 'content',
    score: 0.9,
    lexicalScore: 0.8,
    vectorScore: 0.7,
    matchedTerms: ['term'],
    ...overrides,
  };
}

async function ingest(
  ws: string,
  title: string,
  content: string,
): Promise<{ documentId: string; chunks: number; facts: number }> {
  const result = await retrieval.ingestDocument({ workspaceId: ws, title, content });
  expect(result.ok, result.ok ? '' : result.error.message).toBe(true);
  if (!result.ok) throw new Error('ingest failed');
  return result.value;
}

beforeEach(() => {
  repo = new MemoryRepository();
  bindKnowledgeRepository(repo);
});

describe('tokenizer', () => {
  it('reduces inflections to one vocabulary key and drops stopwords', () => {
    expect(stem('manage')).toBe(stem('managed'));
    expect(stem('manage')).toBe(stem('managing'));
    expect(analyze('The manager is managing payments')).toEqual(
      analyze('managers managed payment'),
    );
    expect(contentTokens('the a and of')).toEqual([]);
    expect(hasIndexableTerms('the and of')).toBe(false);
  });

  it('builds n-grams, term frequencies and set similarity', () => {
    expect(ngrams(['alpha', 'beta', 'gamma'], 2)).toEqual(['alpha_beta', 'beta_gamma']);
    expect(termFrequency(['a', 'b', 'a']).get('a')).toBe(2);
    expect(jaccard(new Set(['a', 'b']), new Set(['b', 'c']))).toBeCloseTo(1 / 3);
    expect(jaccard(new Set<string>(), new Set<string>())).toBe(0);
  });
});

describe('chunk boundaries', () => {
  it('packs paragraphs up to the target and folds a trailing sliver', () => {
    const paragraph = 'x'.repeat(60);
    const text = [paragraph, paragraph, paragraph].join('\n\n');
    const chunks = chunkDocument(text, { strategy: 'paragraph', targetTokens: 32, minTokens: 8 });
    expect(chunks.length).toBe(2);
    expect(chunks.map((chunk) => chunk.seq)).toEqual([1, 2]);
    expect(chunks.every((chunk) => chunk.tokenCount <= 32)).toBe(true);

    const folded = chunkDocument(text, { strategy: 'paragraph', targetTokens: 32, minTokens: 20 });
    expect(folded.length).toBe(1);
    expect(folded[0]?.content).toContain(paragraph);
  });

  it('injects heading breadcrumbs in semantic chunks', () => {
    const text = '# Alpha\n\nfirst section body\n\n## Beta\n\nsecond section body';
    const chunks = chunkDocument(text, { strategy: 'semantic', targetTokens: 64 });
    expect(chunks.length).toBe(2);
    expect(chunks[0]?.content).toContain('# Alpha');
    expect(chunks[0]?.content).toContain('first section body');
    expect(chunks[1]?.content).toContain('## Beta');
    expect(chunks[1]?.content).toContain('second section body');
    expect(chunks[1]?.content).not.toContain('first section body');
  });

  it('shares a seam sentence between sliding windows', () => {
    const sentences = [
      'The first sentence explains setup.',
      'The second sentence covers inputs.',
      'The third sentence covers outputs.',
      'The fourth sentence states limits.',
    ];
    const chunks = chunkDocument(sentences.join(' '), {
      strategy: 'sliding',
      targetTokens: 24,
      overlapTokens: 8,
      minTokens: 8,
    });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]?.content).toContain(sentences[2]);
    expect(chunks[1]?.content).toContain(sentences[2]);
  });

  it('protects abbreviations and decimals when splitting sentences', () => {
    const sentences = splitSentences('Dr. Smith arrived at 6 p.m. The plan started. Version 3.5 shipped.');
    expect(sentences).toHaveLength(2);
    expect(sentences[0]).toBe('Dr. Smith arrived at 6 p.m. The plan started.');
    expect(sentences[1]).toBe('Version 3.5 shipped.');
    expect(splitSentences('Acme Corp was founded in 1998. It grew.')[0]).toBe('Acme Corp was founded in 1998.');
  });

  it('returns no chunks for empty text and one for short text', () => {
    expect(chunkDocument('   ')).toEqual([]);
    const chunks = chunkDocument('A short note.', { strategy: 'paragraph' });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.seq).toBe(1);
  });
});

describe('index primitives', () => {
  it('hashes deterministically and normalizes sparse vectors', () => {
    expect(fnv1a('alpha')).toBe(fnv1a('alpha'));
    expect(fnv1a('alpha')).not.toBe(fnv1a('beta'));
    const vector = hashedTfIdf(['alpha', 'alpha', 'beta'], () => 1);
    const magnitude = Math.sqrt(Object.values(vector).reduce((sum, v) => sum + v * v, 0));
    expect(magnitude).toBeCloseTo(1);
    expect(cosineSparse(vector, vector)).toBeCloseTo(1);
    expect(cosineSparse(vector, {})).toBe(0);
  });

  it('computes smoothed IDF and rejects malformed vector payloads', () => {
    expect(computeIdf(10, 1)).toBeGreaterThan(computeIdf(10, 5));
    expect(parseSparseVector('{"3":0.5,"bad":1}')).toEqual({ 3: 0.5 });
    expect(parseSparseVector('not json')).toBeNull();
  });
});

describe('citations', () => {
  it('numbers the context block and drops the lowest-scored tail', () => {
    const hits = [
      hit({ chunkId: 'c1', score: 0.9, content: 'x'.repeat(1200) }),
      hit({ chunkId: 'c2', score: 0.5, content: 'y'.repeat(1200) }),
      hit({ chunkId: 'c3', score: 0.1, content: 'z'.repeat(1200) }),
    ];
    const block = assembleContextBlock(hits, { maxChars: 1400 });
    expect(block.citations).toHaveLength(1);
    expect(block.citations[0]).toMatchObject({ n: 1, chunkId: 'c1', score: 0.9 });
    expect(block.context).toContain('[1]');
    expect(block.context).not.toContain('[2]');
  });

  it('strips unbacked markers and renders a sources footer', () => {
    const citations = assembleContextBlock([hit(), hit({ chunkId: 'c2', seq: 2, score: 0.4 })]).citations;
    const bound = bindCitations('Use [1] and [2], not [7] or [999].', citations);
    expect(bound.unresolved).toBe(2);
    expect(bound.answer).toContain('[1]');
    expect(bound.answer).toContain('[2]');
    expect(bound.answer).not.toContain('[7]');

    const none = bindCitations('Claim [1] here.', []);
    expect(none.unresolved).toBe(1);
    expect(none.answer).not.toContain('[1]');
    expect(renderCitations([])).toContain('Sources: none');
    expect(renderCitations(citations)).toContain('[1] Doc A');
    expect(summarizeCitations([hit({ score: 0.91234 })])[0]?.score).toBe(0.9123);
  });
});

describe('retrieval', () => {
  it('reports an unbound repository and an empty index explicitly', async () => {
    bindKnowledgeRepository(null);
    const unbound = await retrieval.search('ws-unbound', 'reconciliation');
    expect(unbound.ok).toBe(false);
    if (!unbound.ok) expect(unbound.error.message).toContain('No knowledge repository is bound');

    bindKnowledgeRepository(repo);
    const ws = workspace();
    const empty = await retrieval.search(ws, 'reconciliation');
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.error.code).toBe('RETRIEVAL_EMPTY_INDEX');

    const stopwords = await retrieval.ingestDocument({ workspaceId: ws, title: 'Doc', content: 'The and of are.' });
    expect(stopwords.ok).toBe(true);
    const query = await retrieval.search(ws, 'the and of');
    expect(query.ok).toBe(false);
    if (!query.ok) expect(query.error.code).toBe('INVALID_INPUT');
  });

  it('ranks a term-rich document first in lexical search and rejects duplicates', async () => {
    const ws = workspace();
    await ingest(ws, 'Close Playbook', 'Reconciliation reconciliation reconciliation close variance report.');
    await ingest(ws, 'Garden Notes', 'Gardening weather and soil notes for the season.');

    const result = await retrieval.search(ws, 'reconciliation', { mode: 'lexical' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.length).toBeGreaterThan(0);
    expect(result.value[0]?.documentTitle).toBe('Close Playbook');
    expect(result.value[0]?.matchedTerms).toContain('reconciliation');

    const duplicate = await retrieval.ingestDocument({
      workspaceId: ws,
      title: 'Copy',
      content: 'Reconciliation reconciliation reconciliation close variance report.',
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe('KNOWLEDGE_DUPLICATE_CONTENT');
  });

  it('applies graph entity-join boost over hybrid fusion', async () => {
    const ws = workspace();
    await ingest(ws, 'Vendor Terms', 'Acme Corp is a preferred hardware vendor.');

    const hybrid = await retrieval.search(ws, 'Acme Corp', { mode: 'hybrid', limit: 5 });
    const graph = await retrieval.search(ws, 'Acme Corp', { mode: 'graph', limit: 5 });
    expect(hybrid.ok && graph.ok).toBe(true);
    if (!hybrid.ok || !graph.ok) return;
    const topHybrid = hybrid.value[0];
    const topGraph = graph.value.find((candidate) => candidate.chunkId === topHybrid?.chunkId);
    expect(topGraph).toBeDefined();
    expect(topGraph?.score).toBeGreaterThan(topHybrid?.score ?? 0);
    expect(topGraph?.matchedTerms).toContain('Acme Corp');
  });

  it('exposes document surfaces, stats and diversity reranking', async () => {
    const ws = workspace();
    const first = await ingest(ws, 'Runbook A', 'Incident response runbook with severity levels.');
    await ingest(ws, 'Runbook B', 'Incident response runbook with escalation contacts.');

    const list = await retrieval.listDocuments(ws);
    expect(list.ok && list.value.total).toBe(2);
    const detail = await retrieval.getDocument(ws, first.documentId);
    expect(detail.ok && detail.value.chunks.length).toBeGreaterThan(0);

    const stats = await retrieval.stats(ws);
    expect(stats.ok && stats.value.documents).toBe(2);
    if (stats.ok) {
      expect(stats.value.termsIndexed).toBeGreaterThan(0);
      expect(stats.value.avgChunkTokens).toBeGreaterThan(0);
    }

    const diverse = await retrieval.search(ws, 'incident response runbook', {
      limit: 1,
      diversity: true,
      rerank: true,
    });
    expect(diverse.ok && diverse.value).toHaveLength(1);

    const archived = await retrieval.archiveDocument(ws, first.documentId);
    expect(archived.ok && archived.value.status).toBe('archived');
    const afterArchive = await retrieval.listDocuments(ws);
    expect(afterArchive.ok && afterArchive.value.total).toBe(1);
    lexIndex.invalidate(ws);
    vecIndex.invalidate(ws);
  });
});

describe('fact graph', () => {
  it('extracts relational facts and bullet label pairs deterministically', async () => {
    const first = await factGraph.extractFacts(
      'Acme Corp was founded by Elena Vazquez in 1998. Acme Corp is located in Austin, Texas. Northwind Logistics is a shipping partner.',
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const predicates = first.value.map((fact) => fact.predicate);
    expect(predicates).toContain('founded_by');
    expect(predicates).toContain('located_in');
    expect(predicates).toContain('is_a');
    expect(first.value.find((fact) => fact.predicate === 'founded_by')?.object).toBe('Elena Vazquez');

    const second = await factGraph.extractFacts('- Payment terms: Net 45');
    expect(second.ok && second.value[0]).toMatchObject({ predicate: 'is', object: 'Net 45' });
  });

  it('supersedes assertions and queries only live heads', async () => {
    const ws = workspace();
    const initial = await factGraph.assert(ws, { subject: 'Acme Corp', predicate: 'status', object: 'active' });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const repeat = await factGraph.assert(ws, { subject: 'Acme Corp', predicate: 'status', object: 'active' });
    expect(repeat.ok && repeat.value.id).toBe(initial.value.id);

    const correction = await factGraph.assert(ws, { subject: 'Acme Corp', predicate: 'status', object: 'inactive' });
    expect(correction.ok && correction.value.supersedesId).toBe(initial.value.id);

    const query = await factGraph.query(ws, { subject: 'Acme Corp', predicate: 'status' });
    expect(query.ok && query.value).toHaveLength(1);
    if (query.ok) expect(query.value[0]?.object).toBe('inactive');
  });

  it('expands a bounded two-hop neighborhood', async () => {
    const ws = workspace();
    await factGraph.assert(ws, { subject: 'Acme Corp', predicate: 'depends_on', object: 'Meridian' });
    await factGraph.assert(ws, { subject: 'Meridian', predicate: 'part_of', object: 'Helios Systems' });
    await factGraph.assert(ws, { subject: 'Helios Systems', predicate: 'located_in', object: 'Austin' });

    const oneHop = await factGraph.neighbors(ws, 'Acme Corp', 1);
    expect(oneHop.ok && oneHop.value.nodes).toEqual(['Acme Corp', 'Meridian']);
    const twoHops = await factGraph.neighbors(ws, 'Acme Corp', 2);
    expect(twoHops.ok).toBe(true);
    if (twoHops.ok) {
      expect(twoHops.value.nodes).toContain('Helios Systems');
      expect(twoHops.value.nodes).not.toContain('Austin');
      expect(twoHops.value.edges).toHaveLength(2);
    }
  });

  it('finds chunks by extracted entity mention', async () => {
    const ws = workspace();
    const stored = await ingest(ws, 'Vendor Terms', 'Acme Corp is a vendor. Northwind Logistics is a partner.');
    const mentions = await factGraph.entityMentions(ws, 'Acme Corp', 10);
    expect(mentions.ok && mentions.value.length).toBeGreaterThan(0);
    if (mentions.ok) {
      expect(mentions.value[0]?.documentId).toBe(stored.documentId);
      expect(mentions.value[0]?.content).toContain('Acme Corp');
    }
  });
});
