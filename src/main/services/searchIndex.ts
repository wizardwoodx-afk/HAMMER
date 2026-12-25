/**
 * Session Search Index — trigram inverted index over session transcripts.
 *
 * The index algorithm: text is normalized (lowercased, whitespace collapsed) and
 * decomposed into character trigrams (inputs shorter than three characters
 * are their own single token, so short ids stay findable), documents are
 * scored by the Dice coefficient `2·|Q ∩ D| / (|Q| + |D|)` over title+body
 * trigram sets, exact-substring hits add +1.0 (title) / +0.25 (body),
 * queries shorter than three characters fall back to substring matching,
 * and snippets are a bounded window (48 before / 120 after the match,
 * 200 chars max, ellipsized) around the best match.
 *
 * Restructured to this tree's service patterns (see goalGraph.ts): the
 * profile root resolves lazily through `getPaths()` on first use (never at
 * import time), persistence is one atomic JSON envelope written with
 * `atomicWriteFile`, and every operation is serialized on one promise
 * chain per index file, shared across instances in this process.
 *
 * On disk (atomically rewritten after every mutation):
 *
 *   <profile root>/search-index/index.json
 *   { version, savedAt, count, sessions: [{ sessionId, title, text, trigrams }] }
 *
 * `text` is the joined transcript texts (the snippet source). The index is
 * a derived cache — the task store is the source of truth. On first use,
 * when no persisted index exists or it loads empty, the index rebuilds
 * lazily from the task store (`listTasks()` + `getTask(id)`, indexing each
 * title plus its user/assistant, non-hidden message texts, capped per
 * session) and persists the result. A corrupt persisted file is
 * quarantined (renamed aside and logged) and rebuilt the same way, instead
 * of bricking search: a derived cache can always be rebuilt from the store.
 *
 * One instance backs the `search:query` IPC door — `sessionSearchIndex`
 * below, exported from this module (the lifecycleHooks precedent), so the
 * palette and any future caller share one in-memory index.
 */
import { readFile, rename } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { SessionSearchHit, Task, TaskSummary } from '@shared/types'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { nowIso } from '../util'
import { store, subscribeTaskChanges, type TaskChange } from '../store'

export type { SessionSearchHit }

export interface SessionIndexInput {
  sessionId: string
  title: string
  /** Transcript texts (user/assistant messages); joined with newlines. */
  texts: string[]
}

/** The read side of the task store the lazy rebuild needs. */
export interface SessionTaskSource {
  listTasks(): TaskSummary[]
  getTask(id: string): Task | undefined
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class SessionSearchIndexError extends Error {
  override readonly name: string = 'SessionSearchIndexError'
  constructor(message = 'Session search index operation failed.') {
    super(message)
  }
}

/* ── Constants (archived bounds kept; per-session caps added) ────────────── */

const INDEX_FILE_VERSION = 1
const MAX_SESSION_ID_LENGTH = 256
const MAX_TITLE_LENGTH = 1024
const MAX_SOURCE_LENGTH = 262_144
const MAX_QUERY_LENGTH = 1024
const MAX_LIMIT = 10_000
const DEFAULT_LIMIT = 20
/** Transcript texts indexed per session (the rebuild keeps the first many). */
const MAX_TEXTS_PER_SESSION = 200
/** Characters kept from any single text before the per-session cap applies. */
const MAX_TEXT_LENGTH = 8_000

/** Exact-substring bonus when the whole query appears in the title. */
const EXACT_TITLE_BONUS = 1.0
/** Exact-substring bonus when the whole query appears in the body. */
const EXACT_SOURCE_BONUS = 0.25
/** Substring-only match score for the short-query fallback path. */
const SUBSTRING_TITLE_SCORE = 1.0
const SUBSTRING_SOURCE_SCORE = 0.7

const SNIPPET_BEFORE = 48
const SNIPPET_AFTER = 120
const SNIPPET_MAX_LENGTH = 200

/* ── Tokenizer + scoring helpers (archived algorithm, verbatim logic) ────── */

/** Lowercase, collapse whitespace runs, trim. */
function normalizeText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim()
}

/**
 * Trigram extraction over the normalized text. Inputs of 1-2 characters
 * produce themselves as a single token; empty input produces nothing.
 */
function extractTrigrams(text: string): string[] {
  const normalized = normalizeText(text)
  if (normalized.length === 0) return []
  if (normalized.length < 3) return [normalized]
  const trigrams: string[] = []
  for (let i = 0; i + 3 <= normalized.length; i++) {
    trigrams.push(normalized.slice(i, i + 3))
  }
  return trigrams
}

/** Dice coefficient over two set sizes and their intersection size. */
function diceCoefficient(intersection: number, leftSize: number, rightSize: number): number {
  if (leftSize === 0 || rightSize === 0) return 0
  return (2 * intersection) / (leftSize + rightSize)
}

/** Round to 1e-6 so scores are stable for assertions and serialization. */
function roundScore(score: number): number {
  return Math.round(score * 1_000_000) / 1_000_000
}

/**
 * Build a bounded snippet around the best match of the (normalized) query
 * in `source`. Prefers the full query, then its leading trigram, else the
 * start of the text. Whitespace is collapsed; the window is capped and
 * marked with ellipses when it does not cover the whole source.
 */
function buildSnippet(source: string, normalizedQuery: string): string {
  if (source.length === 0) return ''
  const lower = source.toLowerCase()
  let index = normalizedQuery.length > 0 ? lower.indexOf(normalizedQuery) : -1
  let matchLength = normalizedQuery.length
  if (index < 0 && normalizedQuery.length >= 3) {
    index = lower.indexOf(normalizedQuery.slice(0, 3))
    matchLength = 3
  }
  if (index < 0) {
    index = 0
    matchLength = 0
  }
  const start = Math.max(0, index - SNIPPET_BEFORE)
  const end = Math.min(source.length, index + Math.max(matchLength, 1) + SNIPPET_AFTER)
  let snippet = source.slice(start, end).replace(/\s+/g, ' ').trim()
  if (start > 0) snippet = `…${snippet}`
  if (end < source.length) snippet = `${snippet}…`
  if (snippet.length > SNIPPET_MAX_LENGTH) {
    snippet = `${snippet.slice(0, SNIPPET_MAX_LENGTH - 1)}…`
  }
  return snippet
}

/* ── Validation ──────────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertBoundedString(value: unknown, label: string, min: number, max: number): string {
  if (typeof value !== 'string') {
    throw new SessionSearchIndexError(`Session search index needs ${label} as a string.`)
  }
  if (value.length < min || value.length > max) {
    throw new SessionSearchIndexError(
      `Session search index needs ${label} length between ${min} and ${max} characters.`
    )
  }
  return value
}

/** Cap transcript texts per session: count, per-text length, then total. */
function capTexts(texts: string[]): string {
  const kept: string[] = []
  let total = 0
  for (const text of texts.slice(0, MAX_TEXTS_PER_SESSION)) {
    if (typeof text !== 'string') {
      throw new SessionSearchIndexError('Session search index needs every text to be a string.')
    }
    const capped = text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text
    if (total + capped.length > MAX_SOURCE_LENGTH) {
      const room = MAX_SOURCE_LENGTH - total
      if (room > 0) kept.push(capped.slice(0, room))
      break
    }
    kept.push(capped)
    total += capped.length + 1
  }
  return kept.join('\n')
}

/**
 * The transcript texts one task contributes to the index: user and assistant
 * messages that are visible and non-empty. Shared by the lazy rebuild and the
 * incremental refresh so the two can never disagree about what is indexed.
 */
export function sessionTexts(task: Pick<Task, 'messages'>): string[] {
  return (task.messages ?? [])
    .filter(
      (message) =>
        (message.role === 'user' || message.role === 'assistant') &&
        !message.hidden &&
        typeof message.content === 'string' &&
        message.content.trim().length > 0
    )
    .map((message) => message.content)
}

/* ── Indexed session + persistence envelope ──────────────────────────────── */

interface IndexedSession {
  sessionId: string
  title: string
  /** Joined transcript texts — the snippet source. */
  text: string
  trigrams: Set<string>
}

interface SearchIndexFile {
  version: number
  savedAt: string
  count: number
  sessions: Array<{ sessionId: string; title: string; text: string; trigrams: string[] }>
}

function parsePersistedSession(raw: unknown): IndexedSession {
  if (!isRecord(raw)) {
    throw new Error('session entry is not an object')
  }
  const sessionId = assertBoundedString(raw.sessionId, 'sessionId', 1, MAX_SESSION_ID_LENGTH)
  const title = assertBoundedString(raw.title, 'title', 0, MAX_TITLE_LENGTH)
  const text = assertBoundedString(raw.text, 'text', 0, MAX_SOURCE_LENGTH)
  if (sessionId.includes('\0')) {
    throw new Error('sessionId must not contain null bytes')
  }
  if (!Array.isArray(raw.trigrams)) {
    throw new Error('trigrams must be an array')
  }
  const trigrams = new Set<string>()
  for (const trigram of raw.trigrams) {
    if (typeof trigram !== 'string' || trigram.length === 0 || trigram.length > 3) {
      throw new Error('invalid trigram entry')
    }
    trigrams.add(trigram)
  }
  return { sessionId, title, text, trigrams }
}

function parseSearchIndexFile(raw: string): IndexedSession[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('the file is not valid JSON')
  }
  if (
    !isRecord(parsed) ||
    parsed.version !== INDEX_FILE_VERSION ||
    !Array.isArray(parsed.sessions)
  ) {
    throw new Error('malformed envelope')
  }
  const sessions: IndexedSession[] = []
  const seen = new Set<string>()
  for (const entry of parsed.sessions) {
    const session = parsePersistedSession(entry)
    if (seen.has(session.sessionId)) {
      throw new Error(`duplicate sessionId ${session.sessionId}`)
    }
    seen.add(session.sessionId)
    sessions.push(session)
  }
  return sessions
}

/**
 * One promise chain per index file, shared across instances in this
 * process, so two instances cannot interleave a load/persist and lose an
 * update (the goalGraph law).
 */
const fileChains = new Map<string, Promise<void>>()

/* ── The service ─────────────────────────────────────────────────────────── */

export class SessionSearchIndex {
  private readonly rootDirOverride?: string
  private readonly taskSource: SessionTaskSource
  private docs = new Map<string, IndexedSession>()
  private postings = new Map<string, Set<string>>()
  private loaded = false

  /**
   * @param opts.rootDir Directory holding `index.json`. Omit in production
   *   to resolve `<profile root>/search-index` through getPaths() lazily.
   * @param opts.taskSource Read side of the task store the lazy rebuild
   *   reads; defaults to the shared store singleton.
   */
  constructor(opts?: { rootDir?: string; taskSource?: SessionTaskSource }) {
    this.rootDirOverride = opts?.rootDir || undefined
    this.taskSource = opts?.taskSource ?? store
  }

  private rootDir(): string {
    return this.rootDirOverride ?? join(getPaths().root, 'search-index')
  }

  private filePath(): string {
    return join(this.rootDir(), 'index.json')
  }

  /** Serialize one operation per index file across instances in this process. */
  private enqueueOp<T>(operation: () => Promise<T>): Promise<T> {
    const key = this.filePath()
    const previous = fileChains.get(key) ?? Promise.resolve()
    const current = previous.then(operation, operation)
    const tail = current.then(
      () => undefined,
      () => undefined
    )
    fileChains.set(key, tail)
    void tail.then(() => {
      if (fileChains.get(key) === tail) fileChains.delete(key)
    })
    return current
  }

  /**
   * Load the persisted index once per instance. A missing file — or a
   * persisted index that loads empty — rebuilds lazily from the task store
   * (titles + user/assistant, non-hidden message texts, capped per
   * session) and persists the rebuild. A corrupt file is quarantined
   * (renamed aside, logged) and then rebuilt the same way. Runs inside
   * `enqueueOp`, so no other instance in this process writes between the
   * load and this operation's persist.
   */
  private async ensureLoadedLocked(): Promise<void> {
    if (this.loaded) return
    const file = this.filePath()
    let raw: string | undefined
    try {
      raw = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw new SessionSearchIndexError(
          `Session search index cannot be opened: ${basename(file)} cannot be read.`
        )
      }
    }
    if (raw !== undefined) {
      try {
        for (const session of parseSearchIndexFile(raw)) {
          this.addToMaps(session)
        }
      } catch (error) {
        this.docs = new Map()
        this.postings = new Map()
        const aside = `${file}.corrupt-${Date.now()}`
        try {
          await rename(file, aside)
          console.error(
            `[search-index] corrupt index ${basename(file)} quarantined to ${basename(aside)} (${error instanceof Error ? error.message : String(error)}); rebuilding from the task store.`
          )
        } catch {
          console.error(
            `[search-index] corrupt index ${basename(file)} could not be quarantined (${error instanceof Error ? error.message : String(error)}); rebuilding from the task store.`
          )
        }
      }
    }
    this.loaded = true
    if (this.docs.size === 0) {
      this.rebuildFromStoreLocked()
      if (this.docs.size > 0) await this.persistLocked()
    }
  }

  /** Rebuild every session from the task store's titles + transcripts. */
  private rebuildFromStoreLocked(): void {
    let summaries: TaskSummary[]
    try {
      summaries = this.taskSource.listTasks()
    } catch {
      return
    }
    for (const summary of summaries) {
      const task = this.taskSource.getTask(summary.id)
      if (!task) continue
      try {
        this.upsertLocked({
          sessionId: task.id,
          title: typeof task.title === 'string' ? task.title : summary.title,
          texts: sessionTexts(task)
        })
      } catch (error) {
        // One malformed task must not brick search for every other session.
        console.error(
          `[search-index] rebuild skipped session ${task.id}: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }

  /** Insert (or replace) one session in both maps, rebuilding its postings. */
  private addToMaps(session: IndexedSession): void {
    this.docs.set(session.sessionId, session)
    for (const trigram of session.trigrams) {
      let posting = this.postings.get(trigram)
      if (!posting) {
        posting = new Set<string>()
        this.postings.set(trigram, posting)
      }
      posting.add(session.sessionId)
    }
  }

  /** Delete a session from both maps, pruning empty postings. */
  private removeFromMaps(sessionId: string): void {
    const session = this.docs.get(sessionId)
    if (!session) return
    for (const trigram of session.trigrams) {
      const posting = this.postings.get(trigram)
      if (!posting) continue
      posting.delete(sessionId)
      if (posting.size === 0) {
        this.postings.delete(trigram)
      }
    }
    this.docs.delete(sessionId)
  }

  /** Upsert one session: extraction over title + joined transcript texts. */
  private upsertLocked(input: SessionIndexInput): void {
    const sessionId = assertBoundedString(input?.sessionId, 'sessionId', 1, MAX_SESSION_ID_LENGTH)
    if (sessionId.includes('\0')) {
      throw new SessionSearchIndexError('Session search index needs a sessionId without null bytes.')
    }
    const title = assertBoundedString(input?.title ?? '', 'title', 0, MAX_TITLE_LENGTH)
    if (!Array.isArray(input?.texts)) {
      throw new SessionSearchIndexError('Session search index needs texts as a list of strings.')
    }
    const text = capTexts(input.texts)
    if (this.docs.has(sessionId)) {
      this.removeFromMaps(sessionId)
    }
    const trigrams = new Set<string>([...extractTrigrams(title), ...extractTrigrams(text)])
    this.addToMaps({ sessionId, title, text, trigrams })
  }

  /** Atomically persist the whole index as one JSON envelope. */
  private async persistLocked(): Promise<void> {
    const sessions = [...this.docs.values()]
      .sort((a, b) => (a.sessionId < b.sessionId ? -1 : 1))
      .map((session) => ({
        sessionId: session.sessionId,
        title: session.title,
        text: session.text,
        trigrams: [...session.trigrams].sort()
      }))
    const envelope: SearchIndexFile = {
      version: INDEX_FILE_VERSION,
      savedAt: nowIso(),
      count: sessions.length,
      sessions
    }
    await atomicWriteFile(this.filePath(), JSON.stringify(envelope, null, 2))
  }

  /**
   * Index one session (upsert): re-indexing a sessionId replaces its
   * previous content, so no stale trigrams survive. Persists atomically.
   */
  async indexSession(input: SessionIndexInput): Promise<void> {
    return this.enqueueOp(async () => {
      await this.ensureLoadedLocked()
      this.upsertLocked(input)
      await this.persistLocked()
    })
  }

  /**
   * Remove one session from the index (idempotent — an unknown sessionId
   * is a no-op). Persists atomically when anything changed. Note the index
   * is a cache of the task store: removing a session whose task still
   * exists is undone by the next empty-index rebuild; removal is for
   * sessions whose task is gone.
   */
  async removeSession(sessionId: string): Promise<void> {
    return this.enqueueOp(async () => {
      await this.ensureLoadedLocked()
      const id = assertBoundedString(sessionId, 'sessionId', 1, MAX_SESSION_ID_LENGTH)
      if (!this.docs.has(id)) return
      this.removeFromMaps(id)
      await this.persistLocked()
    })
  }

  /** Number of indexed sessions (0 until the first operation loads). */
  size(): number {
    return this.docs.size
  }

  /**
   * Query the index and return up to `limit` hits, best score first
   * (sessionId ascending breaks ties so ordering is deterministic). Scores
   * are Dice trigram overlap plus exact-substring bonuses; queries too
   * short to trigram fall back to substring matching. A blank query is no
   * hits (the IPC door enforces 1..200 first); `matchedField` names the
   * field that carried the match — title exact/substring wins, then body,
   * then whichever field shares a query trigram.
   */
  async search(query: string, limit = DEFAULT_LIMIT): Promise<SessionSearchHit[]> {
    return this.enqueueOp(async () => {
      await this.ensureLoadedLocked()
      return this.searchLoaded(query, limit)
    })
  }

  private searchLoaded(query: string, limit: number): SessionSearchHit[] {
    if (typeof query !== 'string') {
      throw new SessionSearchIndexError('Session search index needs a query string.')
    }
    if (query.length > MAX_QUERY_LENGTH) {
      throw new SessionSearchIndexError(
        `Session search index query exceeds ${MAX_QUERY_LENGTH} characters.`
      )
    }
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0 || limit > MAX_LIMIT) {
      throw new SessionSearchIndexError(
        `Session search index limit must be an integer between 0 and ${MAX_LIMIT}.`
      )
    }
    const normalized = normalizeText(query)
    if (normalized.length === 0 || limit === 0) return []

    const queryTrigrams = [...new Set(extractTrigrams(normalized))]
    const scored: Array<{ session: IndexedSession; score: number; matchedField: SessionSearchHit['matchedField'] }> = []

    if (normalized.length < 3) {
      // Short queries cannot trigram; scan by substring instead.
      for (const session of this.docs.values()) {
        const inTitle = session.title.toLowerCase().includes(normalized)
        const inBody = session.text.toLowerCase().includes(normalized)
        if (!inTitle && !inBody) continue
        scored.push({
          session,
          score: inTitle ? SUBSTRING_TITLE_SCORE : SUBSTRING_SOURCE_SCORE,
          matchedField: inTitle ? 'title' : 'body'
        })
      }
    } else {
      const overlap = new Map<string, number>()
      for (const trigram of queryTrigrams) {
        const posting = this.postings.get(trigram)
        if (!posting) continue
        for (const sessionId of posting) {
          overlap.set(sessionId, (overlap.get(sessionId) ?? 0) + 1)
        }
      }
      for (const [sessionId, shared] of overlap) {
        const session = this.docs.get(sessionId)
        if (!session) continue
        let score = diceCoefficient(shared, queryTrigrams.length, session.trigrams.size)
        let matchedField: SessionSearchHit['matchedField']
        if (session.title.toLowerCase().includes(normalized)) {
          score += EXACT_TITLE_BONUS
          matchedField = 'title'
        } else if (session.text.toLowerCase().includes(normalized)) {
          score += EXACT_SOURCE_BONUS
          matchedField = 'body'
        } else {
          const titleTrigrams = new Set(extractTrigrams(session.title))
          matchedField = queryTrigrams.some((trigram) => titleTrigrams.has(trigram)) ? 'title' : 'body'
        }
        scored.push({ session, score, matchedField })
      }
    }

    scored.sort((a, b) => b.score - a.score || (a.session.sessionId < b.session.sessionId ? -1 : a.session.sessionId > b.session.sessionId ? 1 : 0))
    const hits: SessionSearchHit[] = []
    for (const { session, score, matchedField } of scored.slice(0, limit)) {
      hits.push({
        sessionId: session.sessionId,
        title: session.title,
        snippet: buildSnippet(session.text, normalized),
        score: roundScore(score),
        matchedField
      })
    }
    return hits
  }
}

/** The one shared instance behind the `search:query` IPC door. */
export const sessionSearchIndex = new SessionSearchIndex()

/* ── Keeping the index current ──────────────────────────────────────────── */

/** Quiet window before a batch of task changes is folded into the index. */
export const SESSION_INDEX_REFRESH_DEBOUNCE_MS = 1_500

/**
 * Subscribes an index to the task store's change feed (a save upserts that
 * session, a delete removes it), debounced so a streaming turn - which saves
 * the task many times a second - costs at most one index write per quiet
 * window. Best-effort by design: a derived-cache failure is logged and never
 * breaks the task write that triggered it. Every collaborator is injectable
 * so the wiring is testable without the profile. Returns the detach function.
 */
export function attachSessionIndexRefresh(
  options: {
    index?: SessionSearchIndex
    source?: SessionTaskSource
    subscribe?: (listener: (change: TaskChange) => void) => () => void
    debounceMs?: number
  } = {}
): () => void {
  const index = options.index ?? sessionSearchIndex
  const source = options.source ?? store
  const subscribe = options.subscribe ?? subscribeTaskChanges
  const debounceMs = options.debounceMs ?? SESSION_INDEX_REFRESH_DEBOUNCE_MS
  let pending = new Map<string, 'upsert' | 'remove'>()
  let timer: NodeJS.Timeout | null = null
  const flush = async (): Promise<void> => {
    timer = null
    const batch = pending
    pending = new Map()
    for (const [sessionId, kind] of batch) {
      try {
        if (kind === 'remove') {
          await index.removeSession(sessionId)
          continue
        }
        const task = source.getTask(sessionId)
        if (!task) {
          // Deleted between the save event and the flush: drop it instead of
          // resurrecting a stale entry.
          await index.removeSession(sessionId)
          continue
        }
        await index.indexSession({
          sessionId: task.id,
          title: typeof task.title === 'string' ? task.title : '',
          texts: sessionTexts(task)
        })
      } catch (error) {
        console.error(
          `[search-index] refresh of session ${sessionId} failed: ${error instanceof Error ? error.message : String(error)}`
        )
      }
    }
  }
  return subscribe((change) => {
    pending.set(change.taskId, change.type === 'deleted' ? 'remove' : 'upsert')
    if (timer !== null) return
    timer = setTimeout(() => {
      void flush()
    }, debounceMs)
    timer.unref?.()
  })
}

/* Production wiring: ipc.ts imports this module for the search door, so the
   subscription is installed with it. Every save/delete of a task now keeps
   the shared index current instead of it going stale until a future rebuild. */
attachSessionIndexRefresh()
