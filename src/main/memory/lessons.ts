/**
 * SelfImpulse — memory Layer 4: distilled lessons.
 *
 * Lessons are the impact-tracked half of experience: what worked, what
 * failed, what to do differently, on which task class (topic). Two
 * behaviors separate them from a log:
 *
 * - **Semantic dedup.** Before a lesson is recorded, its correction is
 *   embedded with the vector engine and compared (cosine) against the
 *   corrections of existing lessons with the same topic. Above
 *   `LESSON_MERGE_SIMILARITY` (0.9) the lesson is MERGED, not
 *   duplicated: occurrence count and `mergedCorrections` grow, the
 *   original wording is kept — the lesson becomes stronger, not
 *   louder.
 * - **Impact accounting.** `markApplied` increments `appliedCount` —
 *   the honest counter of times this lesson actually changed a later
 *   decision. `topApplied` ranks by it, so the retrieval surface can
 *   surface battle-tested corrections first.
 *
 * Persistence: one `AtomicJsonFile` document (`lessons.json` by
 * convention), zod-validated on read.
 *
 * Public surface: `LessonStore`, `LessonRecord`, `LessonInput`,
 * `LESSON_MERGE_SIMILARITY`.
 */

import { z } from 'zod'
import { newId } from '@shared/sovereign'
import { SelfImpulseError, zId, zIsoDate } from '../sovereign-support/contracts'
import type { Lesson, LessonId, SovereignRunId } from '@shared/sovereign'
import { AtomicJsonFile } from '../sovereign-support'
import { cosineSimilarity, embedText } from './vector'

/** Corrections this similar (same topic) merge instead of creating a row. */
export const LESSON_MERGE_SIMILARITY = 0.9

/** Maximum topic length. */
export const LESSON_MAX_TOPIC = 160

/** The input shape for `LessonStore.record`. */
export interface LessonInput {
  /** Task class the lesson belongs to ('release-engineering', 'triage'…). */
  topic: string
  /** What worked (may be empty — a pure failure is still a lesson). */
  worked?: string
  /** What failed (may be empty — a pure success is still a lesson). */
  failed?: string
  /** The correction — the actionable takeaway. May be empty only when worked is present. */
  correction?: string
  /** The run that produced the lesson, when known. */
  runId?: string
}

/**
 * The internal lesson row: the wire `Lesson` plus merge bookkeeping
 * (occurrences + merged correction texts — the audit trail of every
 * near-duplicate absorbed into this row).
 */
export interface LessonRecord extends Lesson {
  /** How many raw observations folded into this row. */
  occurrences: number
  /** Correction texts merged into this row, in merge order. */
  mergedCorrections: string[]
}

interface LessonDoc {
  lessons: LessonRecord[]
}

const zLessonRecord = z.object({
  id: zId('lsn'),
  runId: zId('srun').nullable(),
  topic: z.string().min(1).max(LESSON_MAX_TOPIC),
  worked: z.string().max(1024),
  failed: z.string().max(1024),
  correction: z.string().max(1024),
  learnedAt: zIsoDate,
  appliedCount: z.number().int().nonnegative(),
  occurrences: z.number().int().positive(),
  mergedCorrections: z.array(z.string().max(1024))
})

const zLessonDoc = z.object({ lessons: z.array(zLessonRecord) })

function validateLessonDoc(raw: unknown): LessonDoc {
  const parsed = zLessonDoc.safeParse(raw)
  if (!parsed.success) {
    throw new SelfImpulseError('STORAGE_CORRUPT', 'lesson document failed validation', {
      details: { issues: parsed.error.issues.map((i: { path: PropertyKey[]; message: string }) => ({ path: i.path.join('.'), message: i.message })) }
    })
  }
  return parsed.data
}

/**
 * Layer 4 store: recorded, deduplicated, impact-tracked lessons.
 *
 * The dedup comparison embeds the correction text with the shared
 * vector engine — the same definition of similarity the retrieval
 * stack uses everywhere (near-duplicates in the corpus, near-dupes at
 * record time — one metric, no drift).
 */
export class LessonStore {
  private readonly file: AtomicJsonFile<LessonDoc>
  private readonly now: () => number
  private lessons: LessonRecord[] = []
  private readonly rowsById: Map<string, LessonRecord> = new Map()
  /** topic (normalized) → lesson ids, insertion order. */
  private readonly byTopic: Map<string, string[]> = new Map()
  /** lesson id → embedded correction vector (zero when no correction). */
  private readonly correctionVectors: Map<string, Float32Array> = new Map()
  private ready: Promise<void> | null = null

  constructor(opts: { file: string; now?: () => number }) {
    this.file = new AtomicJsonFile<LessonDoc>(opts.file, validateLessonDoc, () => ({ lessons: [] }))
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load (or lazily create) the persisted lessons and cache vectors. */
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
    this.lessons = doc.lessons
    this.rowsById.clear()
    this.byTopic.clear()
    this.correctionVectors.clear()
    for (const lesson of doc.lessons) {
      this.index(lesson)
    }
  }

  /**
   * Record a lesson. When an existing lesson shares the topic and its
   * correction is ≥ `LESSON_MERGE_SIMILARITY` similar (cosine over
   * embedded corrections), the input merges into it: occurrences and
   * `mergedCorrections` grow, `learnedAt` refreshes, and the merged
   * record is returned. Otherwise a new lesson is created.
   *
   * `worked` and `failed`/`correction` cannot all be empty; both a
   * pure win and a pure failure are valid lessons.
   */
  async record(input: LessonInput): Promise<LessonRecord> {
    await this.initialize()
    const topic = this.normalizeTopic(input.topic)
    const worked = this.clampText(input.worked ?? '', 'worked', 1024)
    const failed = this.clampText(input.failed ?? '', 'failed', 1024)
    const correction = this.clampText(input.correction ?? '', 'correction', 1024)
    if (worked.length === 0 && failed.length === 0 && correction.length === 0) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        'a lesson needs at least one of worked / failed / correction'
      )
    }
    const runId = input.runId ?? null

    // Semantic dedup: same topic + a near-identical correction.
    if (correction.length > 0) {
      const vector = embedText(correction)
      const existing = this.findMergeCandidate(topic, vector)
      if (existing !== null) {
        existing.occurrences += 1
        existing.mergedCorrections.push(correction)
        existing.learnedAt = this.isoNow()
        if (runId !== null) existing.runId = runId
        await this.persist()
        return this.clone(existing)
      }
    }

    const lesson: LessonRecord = {
      id: newId<LessonId>('lsn'),
      runId,
      topic,
      worked,
      failed,
      correction,
      learnedAt: this.isoNow(),
      appliedCount: 0,
      occurrences: 1,
      mergedCorrections: []
    }
    this.lessons.push(lesson)
    this.index(lesson)
    await this.persist()
    return this.clone(lesson)
  }

  /** The lesson row by id (wire `Lesson` fields + merge bookkeeping). */
  async byId(lessonId: string): Promise<LessonRecord | null> {
    await this.initialize()
    const lesson = this.rowsById.get(lessonId)
    return lesson === undefined ? null : this.clone(lesson)
  }

  /**
   * Lessons, optionally filtered to a topic, sorted newest first.
   * The `topic` filter normalizes the same way `record` does.
   */
  async list(filter: { topic?: string } = {}): Promise<LessonRecord[]> {
    await this.initialize()
    let out = this.lessons
    if (filter.topic !== undefined) {
      const normalized = this.normalizeTopic(filter.topic)
      out = out.filter((l) => l.topic === normalized)
    }
    const sorted = [...out].sort((a, b) => (a.learnedAt < b.learnedAt ? 1 : a.learnedAt > b.learnedAt ? -1 : 0))
    return sorted.map((l) => this.clone(l))
  }

  /** Distinct topics with their lesson counts, most lessons first. */
  async topics(): Promise<Array<{ topic: string; count: number }>> {
    await this.initialize()
    const counts = new Map<string, number>()
    for (const lesson of this.lessons) {
      counts.set(lesson.topic, (counts.get(lesson.topic) ?? 0) + 1)
    }
    return [...counts.entries()]
      .map(([topic, count]) => ({ topic, count }))
      .sort((a, b) => (a.count !== b.count ? b.count - a.count : a.topic < b.topic ? -1 : 1))
  }

  /**
   * The impact tracker: mark that this lesson changed a decision on a
   * later run. `appliedCount` increments; the updated record returns.
   * Unknown ids throw NOT_FOUND.
   */
  async markApplied(lessonId: string): Promise<LessonRecord> {
    await this.initialize()
    const lesson = this.rowsById.get(lessonId)
    if (lesson === undefined) {
      throw new SelfImpulseError('NOT_FOUND', `lesson ${lessonId} not found`)
    }
    lesson.appliedCount += 1
    await this.persist()
    return this.clone(lesson)
  }

  /** The most battle-tested lessons (highest appliedCount, then newest). */
  async topApplied(limit = 5): Promise<LessonRecord[]> {
    await this.initialize()
    const sorted = [...this.lessons].sort((a, b) => {
      if (a.appliedCount !== b.appliedCount) return b.appliedCount - a.appliedCount
      return a.learnedAt < b.learnedAt ? 1 : a.learnedAt > b.learnedAt ? -1 : 0
    })
    return sorted.slice(0, Math.max(1, limit)).map((l) => this.clone(l))
  }

  /** Row count and total merged occurrences. */
  async stats(): Promise<{ lessons: number; occurrences: number; appliedTotal: number }> {
    await this.initialize()
    let occurrences = 0
    let appliedTotal = 0
    for (const lesson of this.lessons) {
      occurrences += lesson.occurrences
      appliedTotal += lesson.appliedCount
    }
    return { lessons: this.lessons.length, occurrences, appliedTotal }
  }

  // -----------------------------------------------------------------------
  // internals
  // -----------------------------------------------------------------------

  /** Index a lesson: maps + cached correction embedding. */
  private index(lesson: LessonRecord): void {
    this.rowsById.set(lesson.id, lesson)
    const list = this.byTopic.get(lesson.topic)
    if (list) list.push(lesson.id)
    else this.byTopic.set(lesson.topic, [lesson.id])
    this.correctionVectors.set(lesson.id, embedText(lesson.correction))
  }

  /**
   * Find a same-topic lesson whose cached correction vector is ≥ the
   * merge threshold. Returns the first hit in insertion order; ties do
   * not matter (the first absorbed observation wins, deterministically).
   */
  private findMergeCandidate(topic: string, vector: Float32Array): LessonRecord | null {
    const ids = this.byTopic.get(topic) ?? []
    for (const id of ids) {
      const lesson = this.rowsById.get(id)
      if (lesson === undefined) continue
      const existingVector = this.correctionVectors.get(id)
      if (existingVector === undefined) continue
      const similarity = cosineSimilarity(vector, existingVector)
      if (similarity >= LESSON_MERGE_SIMILARITY) return lesson
    }
    return null
  }

  private normalizeTopic(topic: string): string {
    if (typeof topic !== 'string' || topic.trim().length === 0) {
      throw new SelfImpulseError('INVALID_INPUT', 'lesson topic must be a non-empty string')
    }
    const normalized = topic.replace(/\s+/g, ' ').trim().toLowerCase()
    if (normalized.length > LESSON_MAX_TOPIC) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `lesson topic exceeds ${LESSON_MAX_TOPIC} characters`
      )
    }
    return normalized
  }

  private clampText(text: string, label: string, max: number): string {
    if (typeof text !== 'string') {
      throw new SelfImpulseError('INVALID_INPUT', `lesson ${label} must be a string`)
    }
    const trimmed = text.trim()
    if (trimmed.length > max) {
      throw new SelfImpulseError('INVALID_INPUT', `lesson ${label} exceeds ${max} characters`)
    }
    return trimmed
  }

  private clone(lesson: LessonRecord): LessonRecord {
    return {
      id: lesson.id,
      runId: lesson.runId,
      topic: lesson.topic,
      worked: lesson.worked,
      failed: lesson.failed,
      correction: lesson.correction,
      learnedAt: lesson.learnedAt,
      appliedCount: lesson.appliedCount,
      occurrences: lesson.occurrences,
      mergedCorrections: [...lesson.mergedCorrections]
    }
  }

  private isoNow(): string {
    return new Date(this.now()).toISOString()
  }

  private async persist(): Promise<void> {
    const doc: LessonDoc = {
      lessons: this.lessons.map((lesson) => ({
        id: lesson.id,
        runId: lesson.runId,
        topic: lesson.topic,
        worked: lesson.worked,
        failed: lesson.failed,
        correction: lesson.correction,
        learnedAt: lesson.learnedAt,
        appliedCount: lesson.appliedCount,
        occurrences: lesson.occurrences,
        mergedCorrections: [...lesson.mergedCorrections]
      }))
    }
    await this.file.write(doc)
  }
}
