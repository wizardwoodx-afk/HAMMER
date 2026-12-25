/**
 * SelfImpulse — the 5-layer memory facade.
 *
 * `MemoryLayers` composes the five memory stores plus the local vector
 * engine into one surface:
 *
 * - Layer 1 `facts` — `FactStore` (verified, keyed, supersession chains)
 * - Layer 2 `notes` — `NoteStore` (tokenized, versioned, tombstoned)
 * - Layer 3 `graph` — `EntityGraph` (nodes, typed weighted links,
 *   aliases, pure BFS/path/subgraph algorithms)
 * - Layer 4 `lessons` — `LessonStore` (cosine-deduped, impact-tracked)
 * - Layer 5 `procedures` — `ProcedureStore` (versioned Markdown bodies)
 *
 * Over them sits the unified retrieval index: every layer's records
 * are embedded into one `VectorIndex` (dense cosine layer) and one
 * `TrigramIndex` (sparse tf-idf layer) under doc ids
 * `<layer-code>:<record-id>`; `retrieve(query)` runs both, fuses the
 * rankings with reciprocal-rank fusion (k = 60) and returns hits
 * tagged with their layer of origin plus the tokens/trigrams that
 * matched — every result is explainable.
 *
 * `rememberObservation` is the write-side heuristic heart: one
 * sentence of natural language becomes (a) a Layer 1 fact keyed by
 * its normalized slug, and (b) Layer 3 entities and links extracted
 * by twelve relation patterns ("X works on Y", "X owns Y", …) plus
 * capitalized-name extraction with suffix-based kind classification.
 *
 * All five stores persist under one root directory (`facts.json`,
 * `notes.json`, `graph.json`, `lessons.json`, `procedures.json`,
 * `vector-index.json`), each an `AtomicJsonFile` document validated on
 * read. Boot is self-healing: the unified index is reconciled against
 * the stores (stale entries removed, unchanged entries kept, new
 * entries embedded).
 *
 * Public surface: `MemoryLayers`, `MemoryLayersOptions`,
 * `MemoryLayerName`, `MemorySearchResult`, `RetrieveOptions`,
 * `RememberObservationResult`, `OBSERVATION_DEFAULT_CONFIDENCE`,
 * `slugifyText`, `extractRelationLinks`, `extractCapitalizedNames`,
 * `classifyEntityName`, `RELATION_PATTERNS`.
 */

import { join } from 'node:path'
import type { EntityLink, EntityNode, VerifiedFact } from '@shared/sovereign'
import { SelfImpulseError } from '../sovereign-support/contracts'
import { FactStore } from './facts'
import { NoteStore } from './notes'
import { EntityGraph } from './graph'
import { LessonStore, type LessonInput, type LessonRecord } from './lessons'
import { ProcedureStore } from './procedures'
import { reciprocalRankFusion, TrigramIndex, VectorIndex } from './vector'
import { makeNoteExcerpt, tokenSetOf } from './notes'

/** The five layer names, in canonical order. */
export const MEMORY_LAYER_NAMES = ['facts', 'notes', 'graph', 'lessons', 'procedures'] as const

/** One of the five memory layers. */
export type MemoryLayerName = (typeof MEMORY_LAYER_NAMES)[number]

/** Layer codes used as doc-id prefixes in the unified index. */
const LAYER_CODES: Readonly<Record<MemoryLayerName, string>> = {
  facts: 'fct',
  notes: 'nte',
  graph: 'ent',
  lessons: 'lsn',
  procedures: 'prd'
}

/** Confidence applied to remembered observations when none is given. */
export const OBSERVATION_DEFAULT_CONFIDENCE = 0.8

/** Options for `retrieve`. */
export interface RetrieveOptions {
  /** Restrict results to these layers (default: all five). */
  layers?: readonly MemoryLayerName[]
  /** Maximum number of results (default 8, minimum 1). */
  k?: number
}

/** One hybrid retrieval result, tagged with its layer of origin. */
export interface MemorySearchResult {
  layer: MemoryLayerName
  /** The record id inside its layer. */
  id: string
  /** Human-facing label (fact key, note title, entity name, topic, procedure name). */
  title: string
  /** The retrievable text (excerpt for long bodies). */
  text: string
  /** The fused RRF score. */
  score: number
  /** Query tokens/trigrams that matched this record (explanation). */
  matchedTokens: string[]
}

/** The outcome of `rememberObservation`. */
export interface RememberObservationResult {
  fact: VerifiedFact
  /** True when the fact landed on a conflicted key. */
  conflicted: boolean
  /** Entities created or merged by the heuristics. */
  entities: EntityNode[]
  /** Links created or strengthened by the heuristics. */
  links: EntityLink[]
}

/** Options for `MemoryLayers`. */
export interface MemoryLayersOptions {
  /** Directory holding the six layer documents. */
  rootDir: string
  /** Injected clock (epoch ms); defaults to `Date.now`. */
  now?: () => number
}

// ---------------------------------------------------------------------------
// Auto-link heuristics
// ---------------------------------------------------------------------------

/**
 * A capitalized proper-noun sequence: starts with a capital letter,
 * continues with word chars, apostrophes or hyphens; up to four words.
 */
const PROPER_NAME_RE = /[A-Z][A-Za-z0-9'-]*(?:\s+[A-Z][A-Za-z0-9'-]*){0,3}/g

/** Sentence-initial words that are capitalization artifacts, not names. */
const SENTENCE_INITIAL_BLOCKLIST: ReadonlySet<string> = new Set([
  'the', 'this', 'that', 'these', 'those', 'we', 'it', 'they', 'he', 'she',
  'i', 'if', 'when', 'while', 'after', 'before', 'today', 'tomorrow',
  'yesterday', 'next', 'last', 'now', 'then', 'also', 'however', 'and',
  'but', 'or', 'so', 'a', 'an', 'our', 'your', 'their', 'its', 'his', 'her'
])

/** Organization-suffix heuristic. */
const ORG_SUFFIX_RE =
  /\b(inc|corp|corporation|labs|ltd|llc|gmbh|foundation|group|systems|technologies|software|university|institute)\b/i

/** All-caps acronym heuristic (API, S3, CI, HRIS — short and uppercase). */
const ACRONYM_RE = /^[A-Z][A-Z0-9]{1,5}$/

/** One relation pattern: SUBJECT <verb phrase> OBJECT. */
export interface RelationPattern {
  /** The edge label written into the graph. */
  rel: string
  /** The pattern, with ${SUBJ} and ${OBJ} standing for proper-noun captures. */
  verb: string
  /** Entity kind inferred for the subject capture. */
  fromKind: EntityNode['kind']
  /** Entity kind inferred for the object capture. */
  toKind: EntityNode['kind']
}

/**
 * The twelve relation patterns behind `rememberObservation`'s
 * auto-linking. Each is compiled as
 * `^(SUBJ) <verb> (the |a |an )?(OBJ)` over one sentence, so
 * "Alice works on Project Phoenix" links Alice --works_on--> Project
 * Phoenix with kinds person→project.
 */
export const RELATION_PATTERNS: readonly RelationPattern[] = [
  { rel: 'works_on', verb: 'works on', fromKind: 'person', toKind: 'project' },
  { rel: 'owns', verb: 'owns', fromKind: 'person', toKind: 'project' },
  { rel: 'manages', verb: 'manages', fromKind: 'person', toKind: 'project' },
  { rel: 'reports_to', verb: 'reports to', fromKind: 'person', toKind: 'person' },
  { rel: 'depends_on', verb: 'depends on', fromKind: 'system', toKind: 'system' },
  { rel: 'uses', verb: 'uses', fromKind: 'project', toKind: 'system' },
  { rel: 'created', verb: 'created', fromKind: 'person', toKind: 'document' },
  { rel: 'decided', verb: 'decided', fromKind: 'person', toKind: 'decision' },
  { rel: 'part_of', verb: 'is part of', fromKind: 'project', toKind: 'org' },
  { rel: 'member_of', verb: 'is a member of', fromKind: 'person', toKind: 'org' },
  { rel: 'blocks', verb: 'blocks', fromKind: 'project', toKind: 'project' },
  { rel: 'reviews', verb: 'reviews', fromKind: 'person', toKind: 'repo' }
]

/** A relation extracted from a sentence. */
export interface ExtractedLink {
  rel: string
  fromName: string
  toName: string
  fromKind: EntityNode['kind']
  toKind: EntityNode['kind']
}

function properNameFragment(): string {
  return '([A-Z][A-Za-z0-9\'-]*(?:\\s+[A-Z][A-Za-z0-9\'-]*){0,3})'
}

function compilePattern(pattern: RelationPattern): RegExp {
  return new RegExp(
    `^${properNameFragment()}\\s+${pattern.verb}\\s+(?:(?:the|a|an)\\s+)?${properNameFragment()}`
  )
}

const COMPILED_PATTERNS: ReadonlyArray<{ pattern: RelationPattern; re: RegExp }> =
  RELATION_PATTERNS.map((pattern) => ({ pattern, re: compilePattern(pattern) }))

/** Split prose into sentences (terminal punctuation or newlines). */
function splitSentences(text: string): string[] {
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * Extract relation links from an observation. Each sentence is tested
 * against every pattern; each pattern fires at most once per sentence
 *(first match wins). Pure function — the graph store is not touched.
 */
export function extractRelationLinks(observation: string): ExtractedLink[] {
  const out: ExtractedLink[] = []
  for (const sentence of splitSentences(observation)) {
    for (const { pattern, re } of COMPILED_PATTERNS) {
      const match = re.exec(sentence)
      if (match === null) continue
      const fromName = match[1]?.trim()
      const toName = match[2]?.trim()
      if (fromName === undefined || toName === undefined) continue
      if (fromName.length === 0 || toName.length === 0) continue
      out.push({
        rel: pattern.rel,
        fromName,
        toName,
        fromKind: pattern.fromKind,
        toKind: pattern.toKind
      })
      break
    }
  }
  return out
}

/**
 * Extract capitalized proper-noun names from an observation.
 *
 * A name counts when it is mid-sentence (deliberate capitalization),
 * or spans multiple capitalized words, and its first word is not a
 * sentence-initial blocklist word. Single capitalized words at the
 * very start of a sentence are skipped — sentence-initial
 * capitalization is grammar, not naming.
 */
export function extractCapitalizedNames(observation: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const sentence of splitSentences(observation)) {
    PROPER_NAME_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = PROPER_NAME_RE.exec(sentence)) !== null) {
      let name = match[0].trim()
      const atStart = match.index === 0
      const words = name.split(/\s+/)
      if (atStart && words.length === 1) continue
      if (words[0] !== undefined && SENTENCE_INITIAL_BLOCKLIST.has(words[0].toLowerCase())) {
        words.shift()
        name = words.join(' ').trim()
      }
      if (name.length === 0) continue
      if (words.length === 1 && atStart) continue
      if (!seen.has(name)) {
        seen.add(name)
        out.push(name)
      }
    }
  }
  return out
}

/**
 * Classify a standalone proper name into an entity kind:
 * org-suffix (Acme Labs) → org; short all-caps acronym (API, S3) →
 * system; otherwise → project (products and projects are the most
 * common proper nouns in work observations).
 */
export function classifyEntityName(name: string): EntityNode['kind'] {
  if (ORG_SUFFIX_RE.test(name)) return 'org'
  if (ACRONYM_RE.test(name)) return 'system'
  return 'project'
}

/**
 * Slugify text for fact keys: lowercase, non-alphanumeric runs to
 * single hyphens, trimmed, capped at 120 characters.
 */
export function slugifyText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 120)
}

// ---------------------------------------------------------------------------
// The facade
// ---------------------------------------------------------------------------

/** One entry in the unified retrieval registry. */
interface IndexedDoc {
  layer: MemoryLayerName
  id: string
  title: string
  text: string
}

/**
 * The 5-layer memory facade over one root directory.
 *
 * Construct, then `initialize()` (or just call any method — every
 * public method awaits the shared lazy init). Writes through the
 * facade keep the unified index in sync; writes made directly to the
 * sub-stores are reconciled on the next `initialize()`/`reindex()`.
 */
export class MemoryLayers {
  readonly facts: FactStore
  readonly notes: NoteStore
  readonly graph: EntityGraph
  readonly lessons: LessonStore
  readonly procedures: ProcedureStore
  readonly vector: VectorIndex

  private readonly trigram: TrigramIndex = new TrigramIndex()
  private readonly registry: Map<string, IndexedDoc> = new Map()
  private readonly rootDir: string
  private readonly now: () => number
  private ready: Promise<void> | null = null

  constructor(opts: MemoryLayersOptions) {
    this.rootDir = opts.rootDir
    this.now = opts.now ?? (() => Date.now())
    const file = (name: string): string => join(this.rootDir, name)
    this.facts = new FactStore({ file: file('facts.json'), now: this.now })
    this.notes = new NoteStore({ file: file('notes.json'), now: this.now })
    this.graph = new EntityGraph({ file: file('graph.json'), now: this.now })
    this.lessons = new LessonStore({ file: file('lessons.json'), now: this.now })
    this.procedures = new ProcedureStore({ file: file('procedures.json'), now: this.now })
    this.vector = new VectorIndex(file('vector-index.json'))
  }

  /** The root directory of the layer documents. */
  get dir(): string {
    return this.rootDir
  }

  /**
   * Initialize every store and reconcile the unified retrieval index
   * against the persisted layers. Idempotent; every public method
   * awaits it.
   */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.boot()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async boot(): Promise<void> {
    await Promise.all([
      this.facts.initialize(),
      this.notes.initialize(),
      this.graph.initialize(),
      this.lessons.initialize(),
      this.procedures.initialize(),
      this.vector.initialize()
    ])
    await this.reindex()
  }

  // -- unified retrieval ----------------------------------------------------

  /**
   * Hybrid retrieval across the layers: dense cosine ranking over the
   * embedded records, sparse trigram tf-idf ranking, fused with
   * reciprocal-rank fusion (k = 60). Results carry their layer of
   * origin, an excerpt, the fused score, and the matched tokens.
   *
   * Pass `layers` to restrict the search (e.g. `['notes', 'facts']`);
   * pass `k` to cap the result count (default 8).
   */
  async retrieve(query: string, options: RetrieveOptions = {}): Promise<MemorySearchResult[]> {
    await this.initialize()
    const k = Math.max(1, options.k ?? 8)
    const allowed =
      options.layers === undefined
        ? null
        : new Set<MemoryLayerName>(
            MEMORY_LAYER_NAMES.filter((name) => options.layers?.includes(name))
          )
    if (options.layers !== undefined && (allowed === null || allowed.size === 0)) {
      throw new SelfImpulseError('INVALID_INPUT', 'layers filter selected no known layers')
    }
    if (typeof query !== 'string' || query.trim().length === 0) return []
    const queryTokens = tokenSetOf(query)
    if (queryTokens.length === 0) return []

    const poolSize = Math.max(64, k * 8)
    const dense = (await this.vector.topK(query, poolSize)).filter((hit) => {
      const doc = this.registry.get(hit.id)
      return doc !== undefined && (allowed === null || allowed.has(doc.layer))
    })
    const sparse = this.trigram.search(query, poolSize).filter((hit) => {
      const doc = this.registry.get(hit.id)
      return doc !== undefined && (allowed === null || allowed.has(doc.layer))
    })
    if (dense.length === 0 && sparse.length === 0) return []

    const fused = reciprocalRankFusion([dense.map((h) => h.id), sparse.map((h) => h.id)])
    const trigramMatched = new Map<string, string[]>()
    for (const hit of sparse) trigramMatched.set(hit.id, hit.matchedTrigrams)

    const out: MemorySearchResult[] = []
    for (const candidate of fused) {
      if (out.length >= k) break
      const doc = this.registry.get(candidate.id)
      if (doc === undefined) continue
      if (allowed !== null && !allowed.has(doc.layer)) continue
      const matched = new Set<string>(trigramMatched.get(candidate.id) ?? [])
      for (const token of queryTokens) {
        if (doc.text.toLowerCase().includes(token) || doc.title.toLowerCase().includes(token)) {
          matched.add(token)
        }
      }
      out.push({
        layer: doc.layer,
        id: doc.id,
        title: doc.title,
        text: doc.text,
        score: candidate.score,
        matchedTokens: [...matched]
      })
    }
    return out
  }

  /**
   * Rebuild the unified index from the persisted layers: remove
   * entries whose record vanished, keep entries whose text is
   * unchanged, (re-)embed everything else. Deterministic — the
   * embeddings are pure functions of the text.
   */
  async reindex(): Promise<void> {
    const desired = new Map<string, IndexedDoc>()

    // Layer 1 — every live fact head (the resolving row of each key;
    // conflicts are surfaced by the fact layer, not duplicated here).
    for (const hit of await this.facts.heads()) {
      desired.set(`${LAYER_CODES.facts}:${hit.fact.id}`, {
        layer: 'facts',
        id: hit.fact.id,
        title: hit.fact.key,
        text: `${hit.fact.key}: ${JSON.stringify(hit.fact.value)} (source: ${hit.fact.source})`
      })
    }

    // Layer 2 — active notes.
    for (const note of await this.notes.list()) {
      const record = await this.notes.get(note.id)
      if (record === null) continue
      desired.set(`${LAYER_CODES.notes}:${note.id}`, {
        layer: 'notes',
        id: note.id,
        title: note.title,
        text: `${note.title}\n${makeNoteExcerpt(record.body)}`
      })
    }

    // Layer 3 — every entity node.
    for (const node of await this.graph.listNodes()) {
      desired.set(`${LAYER_CODES.graph}:${node.id}`, {
        layer: 'graph',
        id: node.id,
        title: node.name,
        text: `${node.kind}: ${node.name}`
      })
    }

    // Layer 4 — lessons.
    for (const lesson of await this.lessons.list()) {
      desired.set(`${LAYER_CODES.lessons}:${lesson.id}`, {
        layer: 'lessons',
        id: lesson.id,
        title: lesson.topic,
        text: `lesson on ${lesson.topic}: worked: ${lesson.worked}; failed: ${lesson.failed}; correction: ${lesson.correction}`
      })
    }

    // Layer 5 — procedures (current bodies).
    for (const proc of await this.procedures.list()) {
      desired.set(`${LAYER_CODES.procedures}:${proc.id}`, {
        layer: 'procedures',
        id: proc.id,
        title: proc.name,
        text: `${proc.name}\n${makeNoteExcerpt(proc.body)}`
      })
    }

    // Reconcile: drop stale, keep unchanged, embed new/changed.
    for (const docId of [...this.registry.keys()]) {
      if (!desired.has(docId)) {
        await this.vector.remove(docId)
        this.trigram.remove(docId)
        this.registry.delete(docId)
      }
    }
    for (const [docId, doc] of desired) {
      const existing = this.registry.get(docId)
      if (existing !== undefined && existing.text === doc.text && existing.title === doc.title) {
        continue
      }
      if (existing !== undefined) {
        await this.vector.remove(docId)
        this.trigram.remove(docId)
      }
      await this.vector.add(docId, `${doc.title}\n${doc.text}`)
      this.trigram.add(docId, `${doc.title}\n${doc.text}`)
      this.registry.set(docId, doc)
    }
  }

  // -- write side -----------------------------------------------------------

  /**
   * Remember a natural-language observation:
   *
   * 1. A Layer 1 fact is upserted under the key `obs:<slug>` with the
   *    observation text, the extracted entity names and relations as
   *    its value — so the fact itself carries the evidence.
   * 2. Every relation match creates/merges the two entities (with the
   *    pattern's kind inference) and the link between them.
   * 3. Standalone capitalized names become entities with the suffix
   *    classifier (org / system / project).
   *
   * Confidence defaults to `OBSERVATION_DEFAULT_CONFIDENCE` (0.8) and
   * follows the fact layer's 0.5 floor.
   */
  async rememberObservation(
    observation: string,
    source: string,
    confidence: number = OBSERVATION_DEFAULT_CONFIDENCE
  ): Promise<RememberObservationResult> {
    await this.initialize()
    if (typeof observation !== 'string' || observation.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'observation must be a non-empty string')
    }
    const relations = extractRelationLinks(observation)
    const names = extractCapitalizedNames(observation)

    // 1. The fact (with the extraction evidence as its value).
    const key = `obs:${slugifyText(observation)}`
    const value = {
      text: observation,
      entities: names,
      relations: relations.map((r) => r.rel)
    }
    const fact = await this.facts.upsert(key, value, source, confidence)
    const conflicted = await this.facts.isConflicted(key)

    // 2. Pattern-derived entities and links.
    const entityIds = new Map<string, EntityNode>()
    for (const relation of relations) {
      const from = await this.graph.addNode(relation.fromKind, relation.fromName)
      const to = await this.graph.addNode(relation.toKind, relation.toName)
      entityIds.set(relation.fromName, from.node)
      entityIds.set(relation.toName, to.node)
    }
    const links: EntityLink[] = []
    for (const relation of relations) {
      const fromNode = entityIds.get(relation.fromName)
      const toNode = entityIds.get(relation.toName)
      if (fromNode === undefined || toNode === undefined) continue
      links.push(await this.graph.addLink(fromNode.id, toNode.id, relation.rel, 1))
    }

    // 3. Standalone names (skip ones the patterns already placed).
    for (const name of names) {
      if (entityIds.has(name)) continue
      const node = await this.graph.addNode(classifyEntityName(name), name)
      entityIds.set(name, node.node)
    }

    await this.reindex()
    return {
      fact,
      conflicted,
      entities: [...entityIds.values()],
      links
    }
  }

  /** Upsert a fact through the facade (keeps the unified index in sync). */
  async addFact(
    key: string,
    value: unknown,
    source: string,
    confidence: number
  ): Promise<VerifiedFact> {
    await this.initialize()
    const fact = await this.facts.upsert(key, value, source, confidence)
    await this.reindex()
    return fact
  }

  /** Create a note through the facade. */
  async addNote(
    title: string,
    body: string,
    tags: readonly string[] = []
  ): Promise<ReturnType<NoteStore['create']>> {
    await this.initialize()
    const ref = await this.notes.create(title, body, tags)
    await this.reindex()
    return ref
  }

  /** Record a lesson through the facade (semantic dedup included). */
  async recordLesson(input: LessonInput): Promise<LessonRecord> {
    await this.initialize()
    const lesson = await this.lessons.record(input)
    await this.reindex()
    return lesson
  }

  /** Create or update a procedure through the facade. */
  async saveProcedure(name: string, body: string): Promise<ReturnType<ProcedureStore['create'] | ProcedureStore['update']>> {
    await this.initialize()
    const existing = await this.procedures.get(name)
    const saved =
      existing === null ? await this.procedures.create(name, body) : await this.procedures.update(name, body)
    await this.reindex()
    return saved
  }

  /** Add an entity through the facade. */
  async addEntity(
    kind: EntityNode['kind'],
    name: string,
    attrs: Record<string, unknown> = {}
  ): Promise<EntityNode> {
    await this.initialize()
    const { node } = await this.graph.addNode(kind, name, attrs)
    await this.reindex()
    return node
  }

  /** Add a link through the facade. */
  async addLink(from: string, to: string, rel: string, weight = 1): Promise<EntityLink> {
    await this.initialize()
    const link = await this.graph.addLink(from, to, rel, weight)
    await this.reindex()
    return link
  }

  // -- stats ----------------------------------------------------------------

  /** Per-layer record counts plus the unified index sizes. */
  async stats(): Promise<{
    layers: Record<MemoryLayerName, number>
    indexes: { vectorDocs: number; trigramDocs: number; trigramKeys: number }
    facts: { rows: number; heads: number; conflictedKeys: number }
    notes: { active: number; deleted: number }
    graph: { nodes: number; links: number; aliases: number }
    lessons: { lessons: number; occurrences: number; appliedTotal: number }
    procedures: { procedures: number; versions: number }
  }> {
    await this.initialize()
    const factStats = await this.facts.stats()
    const noteStats = await this.notes.stats()
    const graphStats = await this.graph.stats()
    const lessonStats = await this.lessons.stats()
    const procedureStats = await this.procedures.stats()
    const vectorDocs = await this.vector.size()
    return {
      layers: {
        facts: factStats.heads,
        notes: noteStats.active,
        graph: graphStats.nodes,
        lessons: lessonStats.lessons,
        procedures: procedureStats.procedures
      },
      indexes: {
        vectorDocs,
        trigramDocs: this.trigram.size,
        trigramKeys: this.trigram.keySize
      },
      facts: { rows: factStats.rows, heads: factStats.heads, conflictedKeys: factStats.conflictedKeys },
      notes: { active: noteStats.active, deleted: noteStats.deleted },
      graph: graphStats,
      lessons: lessonStats,
      procedures: procedureStats
    }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------
}
