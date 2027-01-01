/**
 * SelfImpulse — memory Layer 2: searchable notes.
 *
 * The note layer is the unstructured half of long-term memory — prose,
 * observations, meeting snippets, anything not (yet) a verified fact.
 * Four properties:
 *
 * - **Real tokenization.** `tokenizeText` is the shared tokenizer for
 *   the whole memory stack: lowercase fold, unicode-aware letter/number
 *   runs via `\p{L}\p{N}` regexes, a 100-word English stopword list, a
 *   minimum token length of 2. The vector engine (vector.ts) embeds
 *   with the exact same tokenizer so layers cannot disagree about what
 *   a word is.
 * - **Trigram fuzzy indexing.** Every note is indexed by the char
 *   trigrams of its tokens, so "deploymant" still finds "deployment".
 * - **Versioned history + tombstones.** Updates bump a version and
 *   prepend the previous title/body/tags into a newest-first history
 *   array; delete marks the note with a tombstone (`deletedAt`), never
 *   a hard erase — the audit trail stays reconstructable.
 * - **Token-length accounting.** Each note carries its approximate model
 *   length (`chars / 4`, the standard heuristic) so callers can budget
 *   context before recalling.
 *
 * Excerpts are the first 240 characters of the body with whitespace
 * collapsed — safe to show anywhere, honest about truncation.
 *
 * Persistence: one `AtomicJsonFile` document (`notes.json` by
 * convention), zod-validated on read; the in-memory token and trigram
 * indexes are rebuilt from it on first use.
 *
 * Public surface: `NoteStore`, `NoteRecord`, `NoteVersion`,
 * `tokenizeText`, `tokenSetOf`, `trigramsOfToken`, `estimateNoteTokens`,
 * `makeNoteExcerpt`, `NOTE_EXCERPT_CHARS`, `STOPWORDS`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, zId, zIsoDate, zJson } from '../sovereign-support/contracts'
import type { NoteId, NoteRef } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'

/** Excerpt length: first 240 characters of collapsed body text. */
export const NOTE_EXCERPT_CHARS = 240

/** Minimum token length: single characters carry no signal. */
export const MIN_TOKEN_LENGTH = 2

/**
 * English stopwords removed before indexing. 100 words — large enough
 * that queries reduce to signal words, small enough that domain prose
 * ("the agent works on the repo") keeps its meaningful tokens.
 */
export const STOPWORDS: ReadonlySet<string> = new Set([
  'a', 'about', 'above', 'after', 'again', 'all', 'am', 'an', 'and', 'any',
  'are', 'as', 'at', 'be', 'because', 'been', 'before', 'being', 'below',
  'between', 'both', 'but', 'by', 'can', 'did', 'do', 'does', 'doing',
  'down', 'during', 'each', 'few', 'for', 'from', 'further', 'had', 'has',
  'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i',
  'if', 'in', 'into', 'is', 'it', 'its', 'just', 'me', 'more', 'most',
  'my', 'no', 'nor', 'not', 'now', 'of', 'off', 'on', 'once', 'only',
  'or', 'other', 'our', 'out', 'over', 'own', 'same', 'she', 'should',
  'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too',
  'under', 'until', 'up', 'very', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'whom', 'why', 'will', 'with', 'you',
  'your'
])

/** Unicode-aware run of letters and digits — the tokenizer atom. */
const WORD_RUN_RE = /[\p{L}\p{N}]+/gu

/**
 * The shared memory tokenizer.
 *
 * 1. lowercases (via `toLowerCase`, locale-independent for the BMP and
 *    covers common non-ASCII scripts),
 * 2. splits on anything that is not a letter or a digit (unicode-aware),
 * 3. drops tokens shorter than `MIN_TOKEN_LENGTH`,
 * 4. drops stopwords.
 *
 * Deterministic: the same text always yields the same token array in
 * the same order (duplicates preserved — callers dedupe when they need
 * a set).
 */
export function tokenizeText(text: string): string[] {
  if (typeof text !== 'string' || text.length === 0) return []
  const lowered = text.toLowerCase()
  const out: string[] = []
  const runs = lowered.match(WORD_RUN_RE)
  if (runs === null) return out
  for (const run of runs) {
    if (run.length < MIN_TOKEN_LENGTH) continue
    if (STOPWORDS.has(run)) continue
    out.push(run)
  }
  return out
}

/** The deduplicated token set of a text (insertion-ordered). */
export function tokenSetOf(text: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of tokenizeText(text)) {
    if (seen.has(token)) continue
    seen.add(token)
    out.push(token)
  }
  return out
}

/**
 * Char trigrams of a token: every 3-character substring. Tokens shorter
 * than 3 characters yield the token itself (still a usable fuzzy key).
 * These feed both the trigram index and the vector embedding.
 */
export function trigramsOfToken(token: string): string[] {
  if (token.length <= 3) return token.length === 0 ? [] : [token]
  const out: string[] = []
  for (let i = 0; i + 3 <= token.length; i++) {
    out.push(token.slice(i, i + 3))
  }
  return out
}

/**
 * Approximate model token count of a text: `ceil(chars / 4)`, the
 * standard heuristic that matches frontier tokenizers closely enough
 * for budgeting. Empty text is 0 tokens.
 */
export function estimateNoteTokens(text: string): number {
  if (text.length === 0) return 0
  return Math.ceil(text.length / 4)
}

/**
 * Excerpt: collapse all whitespace runs to single spaces, trim, take
 * the first `NOTE_EXCERPT_CHARS` characters, append an ellipsis when
 * truncation actually happened.
 */
export function makeNoteExcerpt(body: string): string {
  const collapsed = body.replace(/\s+/g, ' ').trim()
  if (collapsed.length <= NOTE_EXCERPT_CHARS) return collapsed
  return collapsed.slice(0, NOTE_EXCERPT_CHARS) + '…'
}

/** One historical version of a note (kept forever on update). */
export interface NoteVersion {
  version: number
  title: string
  body: string
  tags: string[]
  updatedAt: string
}

/**
 * The full internal note record (wire views are `NoteRef`). The
 * `history` array is newest-first: the immediately previous version of
 * the note sits at index 0, older versions follow — consumers reading
 * "what did this note say just before the last edit" take `[0]`.
 */
export interface NoteRecord {
  id: string
  title: string
  body: string
  excerpt: string
  tokens: number
  createdAt: string
  updatedAt: string
  tags: string[]
  version: number
  history: NoteVersion[]
  /** Tombstone timestamp; null while the note is alive. */
  deletedAt: string | null
}

/** A scored note hit from full-text search. */
export interface NoteSearchHit {
  note: NoteRef
  score: number
  /** Query tokens that matched this note (exact token layer). */
  matchedTokens: string[]
  /** Query trigrams that matched (fuzzy layer). */
  matchedTrigrams: string[]
}

interface NoteDoc {
  notes: NoteRecord[]
}

const zNoteVersion = z.object({
  version: z.number().int().positive(),
  title: z.string().min(1).max(256),
  body: z.string().min(1),
  tags: z.array(z.string().min(1).max(48)),
  updatedAt: zIsoDate
})

const zNoteRecord = z.object({
  id: zId('nte'),
  title: z.string().min(1).max(256),
  body: z.string().min(1),
  excerpt: z.string(),
  tokens: z.number().int().positive(),
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
  tags: z.array(z.string().min(1).max(48)),
  version: z.number().int().positive(),
  history: z.array(zNoteVersion),
  deletedAt: zIsoDate.nullable()
})

const zNoteDoc = z.object({ notes: z.array(zNoteRecord) })

function validateNoteDoc(raw: unknown): NoteDoc {
  const parsed = zNoteDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'note document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/** Internal index entry: a note's token and trigram sets. */
interface NoteIndexEntry {
  noteId: string
  tokens: string[]
  trigrams: string[]
}

/**
 * Layer 2 store: searchable, versioned, tombstoned notes.
 *
 * Full-text search runs a two-pass rank: exact token overlap (each
 * query token present in the note scores proportionally to its rarity
 * across notes — a miniature tf-idf), then trigram overlap for typo
 * tolerance. Both numbers are exposed on the hit so callers can
 * explain why a note surfaced.
 */
export class NoteStore {
  private readonly file: AtomicJsonFile<NoteDoc>
  private readonly now: () => number
  private notes: NoteRecord[] = []
  private readonly byId: Map<string, NoteRecord> = new Map()
  /** token → notes containing it (active notes only). */
  private readonly tokenIndex: Map<string, Set<string>> = new Map()
  /** trigram → notes containing it (active notes only). */
  private readonly trigramIndex: Map<string, Set<string>> = new Map()
  /** Per-note token/trigram sets for scoring (active notes only). */
  private readonly noteIndex: Map<string, NoteIndexEntry> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<NoteDoc>(opts.file, validateNoteDoc, () => ({ notes: [] }))
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load (or lazily create) the document and rebuild the indexes. */
  async initialize(): Promise<void> {
    if (this.ready === null) {
      const loading = this.load()
      loading.catch(() => undefined)
      this.ready = loading
    }
    await this.ready
  }

  private async load(): Promise<void> {
    const doc = await this.file.read()
    this.notes = doc.notes
    this.byId.clear()
    this.tokenIndex.clear()
    this.trigramIndex.clear()
    this.noteIndex.clear()
    for (const note of doc.notes) {
      this.byId.set(note.id, note)
      if (note.deletedAt === null) this.indexNote(note)
    }
  }

  /**
   * Create a note. Title must be non-empty (≤ 256 chars), body non-empty,
   * tags are normalized (lowercased, trimmed, deduped, ≤ 48 chars each,
   * max 32 tags). Returns the wire `NoteRef`.
   */
  async create(title: string, body: string, tags: readonly string[] = []): Promise<NoteRef> {
    await this.initialize()
    this.assertTitle(title)
    this.assertBody(body)
    const normalizedTags = this.normalizeTags(tags)
    const at = this.isoNow()
    const note: NoteRecord = {
      id: newId<NoteId>('nte'),
      title,
      body,
      excerpt: makeNoteExcerpt(body),
      tokens: estimateNoteTokens(body),
      createdAt: at,
      updatedAt: at,
      tags: normalizedTags,
      version: 1,
      history: [],
      deletedAt: null
    }
    this.notes.push(note)
    this.byId.set(note.id, note)
    this.indexNote(note)
    await this.persist()
    return this.toRef(note)
  }

  /**
   * Update a note's title/body/tags. The previous state is prepended to
   * the version history (newest-first, kept forever), `updatedAt` and
   * `version` advance. Updating a tombstoned note throws CONFLICT;
   * updating an unknown note throws NOT_FOUND.
   */
  async update(
    noteId: string,
    patch: { title?: string; body?: string; tags?: readonly string[] }
  ): Promise<NoteRef> {
    await this.initialize()
    const note = this.byId.get(noteId)
    if (note === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `note ${noteId} not found`)
    }
    if (note.deletedAt !== null) {
      throw new SelfImpulseError('CONFLICT', `note ${noteId} is deleted (tombstoned)`)
    }
    const title = patch.title ?? note.title
    const body = patch.body ?? note.body
    const tags = patch.tags === undefined ? note.tags : this.normalizeTags(patch.tags)
    this.assertTitle(title)
    this.assertBody(body)
    if (title === note.title && body === note.body && this.sameTags(tags, note.tags)) {
      return this.toRef(note)
    }
    note.history.unshift({
      version: note.version,
      title: note.title,
      body: note.body,
      tags: [...note.tags],
      updatedAt: note.updatedAt
    })
    note.title = title
    note.body = body
    note.tags = tags
    note.excerpt = makeNoteExcerpt(body)
    note.tokens = estimateNoteTokens(body)
    note.updatedAt = this.isoNow()
    note.version += 1
    this.reindexNote(note)
    await this.persist()
    return this.toRef(note)
  }

  /**
   * Tombstone a note. Nothing is erased: the record stays with
   * `deletedAt` set and drops out of search and listing. The full text
   * remains on disk for audit.
   */
  async delete(noteId: string): Promise<void> {
    await this.initialize()
    const note = this.byId.get(noteId)
    if (note === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `note ${noteId} not found`)
    }
    if (note.deletedAt !== null) return
    note.deletedAt = this.isoNow()
    this.deindexNote(note)
    await this.persist()
  }

  /**
   * Get a note by id. Tombstoned notes return `null` unless
   * `includeDeleted` is set (they then come back with their full record
   * so the audit surface is complete).
   */
  async get(noteId: string, opts: { includeDeleted?: boolean } = {}): Promise<NoteRecord | null> {
    await this.initialize()
    const note = this.byId.get(noteId)
    if (note === undefined) return null
    if (note.deletedAt !== null && opts.includeDeleted !== true) return null
    return { ...note, history: note.history.map((h) => ({ ...h, tags: [...h.tags] })) }
  }

  /** All active notes, newest first. */
  async list(): Promise<NoteRef[]> {
    await this.initialize()
    const active = this.notes.filter((n) => n.deletedAt === null)
    const sorted = [...active].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    return sorted.map((n) => this.toRef(n))
  }

  /** All notes carrying a tag (exact match after normalization). */
  async byTag(tag: string): Promise<NoteRef[]> {
    await this.initialize()
    const normalized = this.normalizeTag(tag)
    if (normalized === null) return []
    const active = this.notes.filter((n) => n.deletedAt === null && n.tags.includes(normalized))
    const sorted = [...active].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
    return sorted.map((n) => this.toRef(n))
  }

  /** The distinct tag vocabulary with per-tag counts (active notes). */
  async tags(): Promise<Array<{ tag: string; count: number }>> {
    await this.initialize()
    const counts = new Map<string, number>()
    for (const note of this.notes) {
      if (note.deletedAt !== null) continue
      for (const tag of note.tags) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => (a.count !== b.count ? b.count - a.count : (a.tag < b.tag ? -1 : 1)))
  }

  /**
   * Full-text search over active notes: token overlap (rarity-weighted)
   * plus trigram overlap (typo-tolerant), combined as
   * `0.6 * tokenScore + 0.4 * trigramScore`. Both layers report what
   * matched. Results are ranked, then ordered deterministically
   * (score desc, then id).
   */
  async search(query: string, opts: { limit?: number } = {}): Promise<NoteSearchHit[]> {
    await this.initialize()
    const limit = opts.limit ?? 10
    const queryTokens = tokenSetOf(query)
    if (queryTokens.length === 0) return []
    const queryTrigrams = new Set<string>()
    for (const token of queryTokens) {
      for (const tri of trigramsOfToken(token)) queryTrigrams.add(tri)
    }
    const activeCount = this.notes.filter((n) => n.deletedAt === null).length
    if (activeCount === 0) return []

    const hits: Array<{ note: NoteRecord; score: number; matchedTokens: string[]; matchedTrigrams: string[] }> = []
    for (const note of this.notes) {
      if (note.deletedAt !== null) continue
      const entry = this.noteIndex.get(note.id)
      if (entry === undefined) continue
      const tokenSet = new Set(entry.tokens)
      const trigramSet = new Set(entry.trigrams)
      const matchedTokens = queryTokens.filter((t) => tokenSet.has(t))
      const matchedTrigrams = [...queryTrigrams].filter((t) => trigramSet.has(t))
      if (matchedTokens.length === 0 && matchedTrigrams.length === 0) continue

      // Rarity-weighted token score: rare query tokens that hit count
      // more (miniature inverse document frequency).
      let tokenScore = 0
      for (const token of matchedTokens) {
        const df = this.tokenIndex.get(token)?.size ?? 1
        const idf = Math.log(1 + activeCount / df)
        tokenScore += idf
      }
      tokenScore = tokenScore / (queryTokens.length * Math.log(1 + activeCount))

      // Trigram score: fraction of query trigrams present.
      const trigramScore = queryTrigrams.size === 0 ? 0 : matchedTrigrams.length / queryTrigrams.size
      const score = 0.6 * tokenScore + 0.4 * trigramScore
      hits.push({ note, score, matchedTokens, matchedTrigrams })
    }

    hits.sort((a, b) =>
      b.score !== a.score ? b.score - a.score : a.note.id < b.note.id ? -1 : 1
    )
    return hits.slice(0, Math.max(1, limit)).map((h) => ({
      note: this.toRef(h.note),
      score: Math.round(h.score * 1e6) / 1e6,
      matchedTokens: h.matchedTokens,
      matchedTrigrams: h.matchedTrigrams
    }))
  }

  /** Counts: active notes, tombstoned notes, distinct tags, index sizes. */
  async stats(): Promise<{
    active: number
    deleted: number
    totalVersions: number
    tokenIndexSize: number
    trigramIndexSize: number
  }> {
    await this.initialize()
    let deleted = 0
    let totalVersions = 0
    for (const note of this.notes) {
      if (note.deletedAt !== null) deleted++
      totalVersions += note.version
    }
    return {
      active: this.notes.length - deleted,
      deleted,
      totalVersions,
      tokenIndexSize: this.tokenIndex.size,
      trigramIndexSize: this.trigramIndex.size
    }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  private indexNote(note: NoteRecord): void {
    const tokens = tokenSetOf(`${note.title} ${note.body}`)
    const trigrams = new Set<string>()
    for (const token of tokens) {
      for (const tri of trigramsOfToken(token)) trigrams.add(tri)
    }
    this.noteIndex.set(note.id, { noteId: note.id, tokens, trigrams: [...trigrams] })
    for (const token of tokens) {
      const set = this.tokenIndex.get(token)
      if (set) set.add(note.id)
      else this.tokenIndex.set(token, new Set([note.id]))
    }
    for (const tri of trigrams) {
      const set = this.trigramIndex.get(tri)
      if (set) set.add(note.id)
      else this.trigramIndex.set(tri, new Set([note.id]))
    }
  }

  private deindexNote(note: NoteRecord): void {
    const entry = this.noteIndex.get(note.id)
    if (entry === undefined) return
    for (const token of entry.tokens) {
      const set = this.tokenIndex.get(token)
      if (set) {
        set.delete(note.id)
        if (set.size === 0) this.tokenIndex.delete(token)
      }
    }
    for (const tri of entry.trigrams) {
      const set = this.trigramIndex.get(tri)
      if (set) {
        set.delete(note.id)
        if (set.size === 0) this.trigramIndex.delete(tri)
      }
    }
    this.noteIndex.delete(note.id)
  }

  private reindexNote(note: NoteRecord): void {
    this.deindexNote(note)
    this.indexNote(note)
  }

  private toRef(note: NoteRecord): NoteRef {
    return {
      id: note.id,
      title: note.title,
      excerpt: note.excerpt,
      tokens: note.tokens,
      createdAt: note.createdAt,
      updatedAt: note.updatedAt,
      tags: [...note.tags]
    }
  }

  private assertTitle(title: string): void {
    if (typeof title !== 'string' || title.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'note title must be a non-empty string')
    }
    if (title.length > 256) {
      throw new SelfImpulseError('INVALID_INPUT', 'note title exceeds 256 characters')
    }
  }

  private assertBody(body: string): void {
    if (typeof body !== 'string' || body.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'note body must be a non-empty string')
    }
  }

  private normalizeTag(tag: string): string | null {
    if (typeof tag !== 'string') return null
    const t = tag.trim().toLowerCase()
    if (t.length === 0 || t.length > 48) return null
    if (t.includes('\0')) return null
    return t
  }

  private normalizeTags(tags: readonly string[]): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of tags) {
      const tag = this.normalizeTag(raw)
      if (tag === null) {
        throw new SelfImpulseError('INVALID_INPUT', `invalid tag: ${JSON.stringify(raw)}`)
      }
      if (seen.has(tag)) continue
      seen.add(tag)
      out.push(tag)
      if (out.length > 32) {
        throw new SelfImpulseError('INVALID_INPUT', 'a note carries at most 32 tags')
      }
    }
    return out
  }

  private sameTags(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false
    }
    return true
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persist(): Promise<void> {
    const doc: NoteDoc = {
      notes: this.notes.map((note) => ({
        id: note.id,
        title: note.title,
        body: note.body,
        excerpt: note.excerpt,
        tokens: note.tokens,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
        tags: [...note.tags],
        version: note.version,
        history: note.history.map((h) => ({ ...h, tags: [...h.tags] })),
        deletedAt: note.deletedAt
      }))
    }
    await this.file.write(doc)
  }
}
