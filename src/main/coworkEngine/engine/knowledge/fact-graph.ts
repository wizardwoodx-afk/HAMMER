/**
 * Entity-fact graph. Deterministic regex-based open information extraction
 * plus a typed (subject, predicate, object) store over the bound repository.
 *
 * Extraction is intentionally free of model calls: the same document must
 * yield identical facts on every ingest so corrections and query analytics
 * stay meaningful, and a human can map every fact to the sentence that
 * produced it. Assertions supersede earlier heads but retain the old row.
 */

import { z } from 'zod';
import { domainError } from '../shared/wireErrors';
import {
  knowledgeRepository,
  unboundKnowledgeRepository,
  type EntityFactRow,
  type FactFilter,
  type Result,
} from './types';
import { err, ok } from './types';
import { splitSentences } from './chunker';

// ---------------------------------------------------------------------------
// Public shapes
// ---------------------------------------------------------------------------

/** A fact extracted from text, before persistence. */
export interface ExtractedFact {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly confidence: number;
}

/** A persisted fact view; supersedesId chains corrections. */
export interface FactView {
  readonly id: string;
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

/** An edge in the entity-neighborhood graph. */
export interface FactEdge {
  readonly subject: string;
  readonly predicate: string;
  readonly object: string;
  readonly confidence: number;
  readonly origin: string;
}

/** A chunk that mentions an entity. */
export interface EntityMentionView {
  readonly chunkId: string;
  readonly documentId: string;
  readonly seq: number;
  readonly content: string;
}

// ---------------------------------------------------------------------------
// Extraction patterns
// ---------------------------------------------------------------------------

interface FactPattern {
  readonly regex: RegExp;
  readonly predicate: string;
  readonly confidence: number;
}

/** Capitalized word possibly containing &, ., -, digits. */
const CAP_WORD = "[A-Z][A-Za-z0-9&.'\\u2019-]*";
/** A capitalized entity phrase: 1-5 capitalized words. */
const CAP_ENTITY = `${CAP_WORD}(?:\\s+${CAP_WORD}){0,4}`;
/** A place object: "Austin" or "Austin, Texas". */
const CAP_PLACE = `${CAP_ENTITY}(?:,\\s+${CAP_WORD})?`;
/** A short lowercase noun phrase for category objects. */
const LOWER_PHRASE = "[a-z][a-z0-9-]*(?:\\s+[a-z][a-z0-9-]*){0,3}";
/** Unit nouns that legitimately follow a measured value. */
const UNIT_NOUN = '(?:hours?|days?|weeks?|months?|years?|requests?|users?|customers?|transactions?|rows?|incidents?|tickets?|dollars?|cents?|points?|bps?)';
/** A number with optional currency, separators and a unit. */
const NUMBER_UNIT = `(?:[$€£]?\\d[\\d,.]*\\s*(?:%|percent|million|billion|thousand|k|m|b|usd|eur)?(?:\\s+${UNIT_NOUN})?)`;

const FACT_PATTERNS: ReadonlyArray<FactPattern> = [
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+was\\s+founded\\s+by\\s+([A-Z][A-Za-z.'\\u2019-]*(?:\\s+[A-Z][A-Za-z.'\\u2019-]*){0,3})`), predicate: 'founded_by', confidence: 0.8 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:was\\s+)?acquired\\s+by\\s+(${CAP_ENTITY})`), predicate: 'acquired_by', confidence: 0.8 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:is|are)\\s+a\\s+subsidiary\\s+of\\s+(${CAP_ENTITY})`), predicate: 'subsidiary_of', confidence: 0.75 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:is|are)\\s+(?:a|an)\\s+(${LOWER_PHRASE})`), predicate: 'is_a', confidence: 0.7 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+is\\s+(?:located|headquartered)\\s+in\\s+(${CAP_PLACE})`), predicate: 'located_in', confidence: 0.75 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:is\\s+)?owned\\s+by\\s+(${CAP_ENTITY})`), predicate: 'owned_by', confidence: 0.7 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:is\\s+)?part\\s+of\\s+(${CAP_ENTITY})`), predicate: 'part_of', confidence: 0.65 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+depends\\s+on\\s+(${CAP_ENTITY})`), predicate: 'depends_on', confidence: 0.65 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+is\\s+used\\s+by\\s+(${CAP_ENTITY})`), predicate: 'used_by', confidence: 0.6 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+reported\\s+(${NUMBER_UNIT})`), predicate: 'reported', confidence: 0.6 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+increased\\s+to\\s+(${NUMBER_UNIT})`), predicate: 'increased_to', confidence: 0.6 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+decreased\\s+to\\s+(${NUMBER_UNIT})`), predicate: 'decreased_to', confidence: 0.6 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+(?:costs?|charges)\\s+(${NUMBER_UNIT})`), predicate: 'costs', confidence: 0.6 },
  { regex: new RegExp(`\\b(${CAP_ENTITY})\\s+is\\s+((?:the\\s+|a\\s+|an\\s+)?[A-Za-z][A-Za-z0-9-]*(?:\\s+[A-Za-z0-9-]+){0,4})`), predicate: 'is', confidence: 0.45 },
];

/** Bullet-list label pairs: "- Payment terms: Net 45". */
const BULLET_LABEL = /^\s*(?:[-*•]|\d+[.)])\s+\*{0,2}([^:\n]{2,60}?)\*{0,2}:\s*(.{1,200})$/;

const MAX_FACTS_PER_CALL = 200;
const MAX_SENTENCES_PER_CALL = 600;
const MAX_SUBJECT_CHARS = 120;
const MAX_OBJECT_CHARS = 240;
const MAX_GRAPH_NODES = 200;
const MAX_EDGES = 400;

/** Normalize a captured span: collapse whitespace, strip punctuation edges. */
function cleanSpan(value: string, maxChars: number): string {
  const collapsed = value.replace(/\s+/g, ' ').trim();
  const stripped = collapsed.replace(/^[\s,:;.\-–—]+|[\s,:;.\-–—]+$/g, '');
  return stripped.slice(0, maxChars);
}

/** Drop a leading article from an object span. */
function stripArticle(value: string): string {
  return value.replace(/^(the|a|an)\s+/i, '');
}

function factKey(fact: ExtractedFact): string {
  return `${fact.subject.toLowerCase()}\u0000${fact.predicate}\u0000${fact.object.toLowerCase()}`;
}

/** Keep the highest-confidence fact per (subject, predicate, object) key. */
function keepBestFact(best: Map<string, ExtractedFact>, fact: ExtractedFact): void {
  const key = factKey(fact);
  const existing = best.get(key);
  if (existing === undefined || existing.confidence < fact.confidence) {
    best.set(key, fact);
  }
}

/**
 * Split content into processing units. Wrapped prose is reflowed into
 * paragraphs first so names straddling a line break survive; headings and
 * bullets stay atomic.
 */
function contentUnits(content: string): string[] {
  const units: string[] = [];
  let paragraph: string[] = [];

  const flush = (): void => {
    if (paragraph.length === 0) return;
    for (const sentence of splitSentences(paragraph.join(' '))) {
      units.push(sentence);
    }
    paragraph = [];
  };

  for (const line of content.split('\n')) {
    const trimmedLine = line.trim();
    if (trimmedLine.length === 0) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(trimmedLine) || /^(?:[-*•]|\d+[.)])\s/.test(trimmedLine)) {
      flush();
      units.push(trimmedLine);
      continue;
    }
    paragraph.push(trimmedLine);
  }
  flush();
  return units.slice(0, MAX_SENTENCES_PER_CALL);
}

/** Deterministic open information extraction over prose and bullet lists. */
export async function extractFacts(
  content: string,
  _chunkId?: string,
  _documentId?: string,
): Promise<Result<ExtractedFact[]>> {
  const best = new Map<string, ExtractedFact>();

  for (const unit of contentUnits(content)) {
    let matched = false;
    for (const pattern of FACT_PATTERNS) {
      const match = pattern.regex.exec(unit);
      if (match === null || match.length < 3) continue;
      const subject = cleanSpan(match[1] ?? '', MAX_SUBJECT_CHARS);
      const objectRaw = cleanSpan(match[2] ?? '', MAX_OBJECT_CHARS);
      const object =
        pattern.predicate === 'is_a' || pattern.predicate === 'is'
          ? stripArticle(objectRaw)
          : objectRaw;
      if (subject.length < 2 || object.length < 1) continue;
      keepBestFact(best, {
        subject,
        predicate: pattern.predicate,
        object,
        confidence: pattern.confidence,
      });
      matched = true;
      break;
    }
    if (matched) continue;

    const bullet = BULLET_LABEL.exec(unit);
    if (bullet !== null) {
      const subject = cleanSpan(bullet[1] ?? '', MAX_SUBJECT_CHARS);
      const object = cleanSpan(bullet[2] ?? '', MAX_OBJECT_CHARS);
      if (subject.length >= 2 && object.length >= 1) {
        keepBestFact(best, {
          subject,
          predicate: 'is',
          object: stripArticle(object),
          confidence: 0.4,
        });
      }
    }
  }

  return ok([...best.values()].slice(0, MAX_FACTS_PER_CALL));
}

// ---------------------------------------------------------------------------
// Entity mention extraction
// ---------------------------------------------------------------------------

const ENTITY_MULTI_WORD = new RegExp(`${CAP_WORD}(?:\\s+${CAP_WORD})+`, 'g');
const ENTITY_ACRONYM = /\b[A-Z]{2,6}\b/g;

/** Sentence-initial words that pollute multi-word capitalization matches. */
const LEADING_BLOCKLIST: ReadonlySet<string> = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'we', 'they', 'it',
  'our', 'your', 'their', 'its', 'if', 'when', 'then', 'and', 'but', 'for',
  'with', 'during', 'after', 'before', 'each', 'all', 'any', 'no', 'yes',
  'note', 'warning', 'important', 'step', 'figure', 'table', 'use', 'using',
]);

const MAX_ENTITIES_PER_CHUNK = 16;
const SENTENCE_GLUE = /\.\s+(?=[A-Z][A-Za-z])/;

/** Extract the top entity mentions of a chunk for the graph-join index. */
export function extractEntities(content: string): string[] {
  const counts = new Map<string, number>();
  const bump = (raw: string): void => {
    const name = raw.replace(/\s+/g, ' ').trim().split(SENTENCE_GLUE)[0] ?? '';
    if (name.length < 2 || name.length > 80) return;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  };

  for (const unit of contentUnits(content)) {
    for (const match of unit.matchAll(ENTITY_MULTI_WORD)) {
      const first = (match[0].split(/\s+/)[0] ?? '').toLowerCase();
      if (LEADING_BLOCKLIST.has(first)) continue;
      bump(match[0]);
    }
    for (const match of unit.matchAll(ENTITY_ACRONYM)) {
      bump(match[0]);
    }
  }

  const ranked = [...counts.entries()];
  ranked.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return ranked.slice(0, MAX_ENTITIES_PER_CHUNK).map(([name]) => name);
}

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

const assertSchema = z.object({
  subject: z.string().trim().min(1).max(120),
  predicate: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .regex(/^[a-z][a-z0-9_]*$/, 'predicate must be snake_case'),
  object: z.string().trim().min(1).max(240),
  confidence: z.number().min(0).max(1).optional(),
});

/** Row -> view mapping. */
function toFactView(row: EntityFactRow): FactView {
  return {
    id: row.id,
    subject: row.subject,
    predicate: row.predicate,
    object: row.object,
    origin: row.origin,
    confidence: row.confidence,
    sourceDocumentId: row.sourceDocumentId,
    sourceChunkId: row.sourceChunkId,
    supersedesId: row.supersedesId,
    createdAt: row.createdAt,
  };
}

/** Rows no other row supersedes are the live heads of a correction chain. */
function liveHeads(rows: readonly EntityFactRow[]): EntityFactRow[] {
  const superseded = new Set<string>();
  for (const row of rows) {
    if (row.supersedesId !== null) superseded.add(row.supersedesId);
  }
  const heads = rows.filter((row) => !superseded.has(row.id));
  if (heads.length > 1) {
    heads.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return [heads[0]!];
  }
  return heads;
}

/** Sort rows by creation time, oldest first. */
function byCreatedAt(rows: readonly EntityFactRow[]): EntityFactRow[] {
  return [...rows].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/** Wrap an unexpected failure with a stable code. */
function failure(context: string, thrown: unknown) {
  return domainError('INTERNAL', `${context}: ${thrown instanceof Error ? thrown.message : String(thrown)}`, {
    retryable: true,
  });
}

// ---------------------------------------------------------------------------
// factGraph
// ---------------------------------------------------------------------------

export const factGraph = {
  extractFacts,

  /** Assert a fact, superseding a differing live head for the same pair. */
  async assert(
    workspaceId: string,
    fact: { subject: string; predicate: string; object: string; confidence?: number },
  ): Promise<Result<FactView>> {
    const parsed = assertSchema.safeParse(fact);
    if (!parsed.success) {
      return err(
        domainError('INVALID_INPUT', 'fact assertion failed validation', {
          details: { issues: parsed.error.issues.length },
        }),
      );
    }
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const rows = byCreatedAt(await repo.findFacts(workspaceId, {
        subject: parsed.data.subject,
        predicate: parsed.data.predicate,
      }, 10_000));
      const head = liveHeads(rows)[0];
      if (head && head.object === parsed.data.object) {
        return ok(toFactView(head));
      }
      const created = await repo.createFact({
        workspaceId,
        subject: parsed.data.subject,
        predicate: parsed.data.predicate,
        object: parsed.data.object,
        origin: 'asserted',
        confidence: parsed.data.confidence ?? 1.0,
        sourceDocumentId: null,
        sourceChunkId: null,
        supersedesId: head ? head.id : null,
      });
      return ok(toFactView(created));
    } catch (thrown) {
      return err(failure('fact assertion failed', thrown));
    }
  },

  /** Query live fact heads with exact filters and a subject/object prefix. */
  async query(
    workspaceId: string,
    opts: {
      subject?: string;
      predicate?: string;
      object?: string;
      prefix?: string;
      limit?: number;
    } = {},
  ): Promise<Result<FactView[]>> {
    const limit = Math.min(Math.max(1, opts.limit ?? 50), 200);
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const filter: FactFilter = {
        ...(opts.subject ? { subject: opts.subject } : {}),
        ...(opts.predicate ? { predicate: opts.predicate } : {}),
        ...(opts.object ? { object: opts.object } : {}),
        ...(opts.prefix ? { prefix: opts.prefix } : {}),
      };
      const rows = [...(await repo.findFacts(workspaceId, filter, limit * 3))].sort(
        (a, b) => b.confidence - a.confidence || a.createdAt.getTime() - b.createdAt.getTime(),
      );
      const superseded = new Set<string>();
      for (const row of rows) {
        if (row.supersedesId !== null) superseded.add(row.supersedesId);
      }
      const heads = rows.filter((row) => !superseded.has(row.id));
      return ok(heads.slice(0, limit).map(toFactView));
    } catch (thrown) {
      return err(failure('fact query failed', thrown));
    }
  },

  /** Bounded BFS entity-neighborhood expansion over live facts. */
  async neighbors(
    workspaceId: string,
    entity: string,
    depth: 1 | 2 = 1,
  ): Promise<Result<{ nodes: string[]; edges: FactEdge[] }>> {
    const trimmed = entity.trim();
    if (trimmed.length === 0) {
      return err(domainError('INVALID_INPUT', 'entity must be a non-empty string', { details: { field: 'entity' } }));
    }
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const nodes = new Set<string>([trimmed]);
      const edgeById = new Map<string, FactEdge>();
      let frontier: string[] = [trimmed];
      const rounds = depth === 2 ? 2 : 1;

      for (let round = 0; round < rounds; round += 1) {
        if (frontier.length === 0 || nodes.size >= MAX_GRAPH_NODES) break;
        const rows = byCreatedAt(await repo.findFacts(workspaceId, { entities: frontier }, MAX_EDGES * 2));
        const superseded = new Set<string>();
        for (const row of rows) {
          if (row.supersedesId !== null) superseded.add(row.supersedesId);
        }
        const nextFrontier: string[] = [];
        for (const row of rows) {
          if (superseded.has(row.id)) continue;
          if (edgeById.size >= MAX_EDGES) break;
          if (!edgeById.has(row.id)) {
            edgeById.set(row.id, {
              subject: row.subject,
              predicate: row.predicate,
              object: row.object,
              confidence: row.confidence,
              origin: row.origin,
            });
          }
          const other = row.subject === trimmed || nodes.has(row.subject) ? row.object : row.subject;
          if (!nodes.has(other) && nodes.size < MAX_GRAPH_NODES) {
            nodes.add(other);
            nextFrontier.push(other);
          }
        }
        frontier = nextFrontier;
      }
      return ok({ nodes: [...nodes], edges: [...edgeById.values()] });
    } catch (thrown) {
      return err(failure('neighbor expansion failed', thrown));
    }
  },

  /** Chunks whose extracted entity list mentions the given entity. */
  async entityMentions(
    workspaceId: string,
    entity: string,
    limit: number = 20,
  ): Promise<Result<EntityMentionView[]>> {
    const trimmed = entity.trim();
    if (trimmed.length === 0) {
      return err(domainError('INVALID_INPUT', 'entity must be a non-empty string', { details: { field: 'entity' } }));
    }
    const boundedLimit = Math.min(Math.max(1, limit), 100);
    const repo = knowledgeRepository();
    if (!repo) return err(unboundKnowledgeRepository());
    try {
      const rows = await repo.findActiveChunkEntities(workspaceId);
      const lowered = trimmed.toLowerCase();
      const mentions: EntityMentionView[] = [];
      const caseInsensitive: EntityMentionView[] = [];
      for (const row of rows) {
        let entities: unknown;
        try {
          entities = JSON.parse(row.entitiesJson);
        } catch {
          continue;
        }
        if (!Array.isArray(entities)) continue;
        const names = entities.filter((name): name is string => typeof name === 'string');
        const view: EntityMentionView = {
          chunkId: row.id,
          documentId: row.documentId,
          seq: row.seq,
          content: row.content,
        };
        if (names.includes(trimmed)) {
          mentions.push(view);
        } else if (names.some((name) => name.toLowerCase() === lowered)) {
          caseInsensitive.push(view);
        }
      }
      return ok([...mentions, ...caseInsensitive].slice(0, boundedLimit));
    } catch (thrown) {
      return err(failure('entity mention scan failed', thrown));
    }
  },
};
