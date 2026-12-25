/**
 * SelfImpulse — Layer 4 (lessons) tests: semantic dedup via cosine over
 * embedded corrections, topic normalization, impact tracking with
 * appliedCount and the topApplied ranking, plus persistence.
 */

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { LessonStore, LESSON_MERGE_SIMILARITY, LESSON_MAX_TOPIC } from './lessons'
import { cosineSimilarity, embedText } from './vector'
import { makeTmpDir, testClock, expectReject } from './memory-test-env'

/** A valid sovereign run id shape for persistence. */
const RUN_ID = 'srun_0000000000aaaaa'

describe('LessonStore — record', () => {
  it('records a lesson with defaults, occurrences 1 and no merge trail', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new LessonStore({ file: join(dir, 'lessons.json'), now: clock.now })
    const lesson = await store.record({
      topic: 'Release Engineering',
      worked: 'the staging deploy ran cleanly',
      failed: 'the production deploy timed out',
      correction: 'run the migration check before deploying to production',
      runId: RUN_ID
    })
    expect(lesson.id).toMatch(/^lsn_[0-9a-z]{10,}$/)
    expect(lesson.topic).toBe('release engineering') // normalized
    expect(lesson.worked).toBe('the staging deploy ran cleanly')
    expect(lesson.failed).toBe('the production deploy timed out')
    expect(lesson.correction).toBe('run the migration check before deploying to production')
    expect(lesson.runId).toBe(RUN_ID)
    expect(learnedAtIsIso(lesson.learnedAt)).toBe(true)
    expect(lesson.appliedCount).toBe(0)
    expect(lesson.occurrences).toBe(1)
    expect(lesson.mergedCorrections).toEqual([])
  })

  it('accepts a pure win (worked only) and a pure failure (failed only)', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    const win = await store.record({ topic: 'triage', worked: 'batching worked well' })
    expect(win.failed).toBe('')
    const failure = await store.record({ topic: 'triage', failed: 'retry storms at midnight' })
    expect(failure.worked).toBe('')
  })

  it('rejects empty lessons, bad topics and over-long text', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    await expectReject(store.record({ topic: 'x' }), 'INVALID_INPUT')
    await expectReject(store.record({ topic: '  ', worked: 'w' }), 'INVALID_INPUT')
    await expectReject(store.record({ topic: 'x'.repeat(161), worked: 'w' }), 'INVALID_INPUT')
    expect(LESSON_MAX_TOPIC).toBe(160)
    await expectReject(
      store.record({ topic: 'x', correction: 'c'.repeat(1025) }),
      'INVALID_INPUT'
    )
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract probe
    await expectReject(store.record({ topic: 'x', worked: 5 as any }), 'INVALID_INPUT')
  })

  it('normalizes topics (case/whitespace) for the dedup gate', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    await store.record({ topic: '  Release   Engineering ', worked: 'one' })
    await store.record({ topic: 'release engineering', worked: 'two' })
    const topics = await store.topics()
    expect(topics).toEqual([{ topic: 'release engineering', count: 2 }])
  })
})

describe('LessonStore — semantic dedup (cosine > 0.9 merges)', () => {
  it('an identical correction on the same topic MERGES: occurrences grow, wording kept', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new LessonStore({ file: join(dir, 'lessons.json'), now: clock.now })
    const first = await store.record({
      topic: 'release-engineering',
      failed: 'deploy timed out',
      correction: 'run the migration check before deploying to production'
    })
    clock.advance(60_000)
    const second = await store.record({
      topic: 'release-engineering',
      failed: 'deploy timed out again',
      correction: 'run the migration check before deploying to production'
    })

    // Merged, not duplicated: same row id, occurrences 2.
    expect(second.id).toBe(first.id)
    expect(second.occurrences).toBe(2)
    expect(second.mergedCorrections).toEqual([
      'run the migration check before deploying to production'
    ])
    // The original wording is kept (the lesson gets stronger, not louder).
    expect(second.correction).toBe(first.correction)
    // learnedAt refreshed by the injected clock.
    expect(second.learnedAt > first.learnedAt).toBe(true)
    // A runId provided on merge replaces the stored one.
    const third = await store.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production',
      runId: RUN_ID
    })
    expect(third.id).toBe(first.id)
    expect(third.runId).toBe(RUN_ID)
    expect(third.occurrences).toBe(3)
    const stats = await store.stats()
    expect(stats).toEqual({ lessons: 1, occurrences: 3, appliedTotal: 0 })
  })

  it('the merge threshold is the documented 0.9 (verified against the shared embedder)', () => {
    expect(LESSON_MERGE_SIMILARITY).toBe(0.9)
    // The fixtures used below for merging sit above the threshold…
    const same = 'run the migration check before deploying to production'
    expect(cosineSimilarity(embedText(same), embedText(same))).toBeGreaterThan(LESSON_MERGE_SIMILARITY)
  })

  it('a clearly different correction on the same topic creates a SEPARATE row', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    const a = await store.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production'
    })
    const b = await store.record({
      topic: 'release-engineering',
      correction: 'rotate the database credentials every thirty days'
    })
    expect(b.id).not.toBe(a.id)
    expect((await store.stats()).lessons).toBe(2)
  })

  it('the same correction under a DIFFERENT topic does not merge (topic gate)', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    const a = await store.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production'
    })
    const b = await store.record({
      topic: 'incident-response',
      correction: 'run the migration check before deploying to production'
    })
    expect(b.id).not.toBe(a.id)
  })

  it('a lesson without a correction never enters the dedup path', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    await store.record({ topic: 'triage', worked: 'only a win, no correction text' })
    await store.record({ topic: 'triage', worked: 'another pure win with no correction' })
    expect((await store.stats()).lessons).toBe(2)
  })
})

describe('LessonStore — impact accounting', () => {
  it('markApplied increments appliedCount; unknown ids are NOT_FOUND', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    const lesson = await store.record({ topic: 'triage', correction: 'c' })
    expect((await store.markApplied(lesson.id)).appliedCount).toBe(1)
    expect((await store.markApplied(lesson.id)).appliedCount).toBe(2)
    await expectReject(store.markApplied('lsn_missing000000'), 'NOT_FOUND')
    expect((await store.stats()).appliedTotal).toBe(2)
  })

  it('topApplied ranks by appliedCount, then newest', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new LessonStore({ file: join(dir, 'lessons.json'), now: clock.now })
    const oldest = await store.record({ topic: 'a', correction: 'alpha lesson text here' })
    clock.advance(1_000)
    const best = await store.record({ topic: 'b', correction: 'bravo lesson text goes here' })
    clock.advance(1_000)
    const newest = await store.record({ topic: 'c', correction: 'charlie lesson text lives' })

    await store.markApplied(best.id)
    await store.markApplied(best.id)
    await store.markApplied(newest.id)

    const top = await store.topApplied(2)
    expect(top.map((l) => l.id)).toEqual([best.id, newest.id])
    const all = await store.topApplied(10)
    expect(all.map((l) => l.id)).toEqual([best.id, newest.id, oldest.id])
    // The applied counter survives the merge path (merged rows keep it).
    const mergedBest = await store.record({ topic: 'b', correction: 'bravo lesson text goes here' })
    expect(mergedBest.appliedCount).toBe(2)
    expect((await store.topApplied(1))[0]?.id).toBe(best.id)
  })

  it('list filters by topic, newest first; byId returns null for unknown', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new LessonStore({ file: join(dir, 'lessons.json'), now: clock.now })
    const first = await store.record({ topic: 'triage', correction: 'one lesson text' })
    clock.advance(1_000)
    const second = await store.record({ topic: 'triage', correction: 'two lesson text' })
    clock.advance(1_000)
    const other = await store.record({ topic: 'ops', correction: 'three lesson text' })

    const triage = await store.list({ topic: '  TRIAGE ' })
    expect(triage.map((l) => l.id)).toEqual([second.id, first.id])
    expect((await store.list()).length).toBe(3)
    expect((await store.byId(other.id))?.topic).toBe('ops')
    expect(await store.byId('lsn_missing000000')).toBeNull()
  })

  it('topics() counts per normalized topic, most lessons first', async () => {
    const dir = await makeTmpDir()
    const store = new LessonStore({ file: join(dir, 'lessons.json') })
    await store.record({ topic: 'triage', correction: 'a lesson text' })
    await store.record({ topic: 'triage', correction: 'a completely different lesson text' })
    await store.record({ topic: 'triage', correction: 'yet another unrelated lesson text' })
    await store.record({ topic: 'ops', correction: 'ops lesson one text' })
    const topics = await store.topics()
    expect(topics).toEqual([
      { topic: 'triage', count: 3 },
      { topic: 'ops', count: 1 }
    ])
  })
})

describe('LessonStore — persistence', () => {
  it('round trips lessons, merge bookkeeping and applied counts through disk', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'lessons.json')
    const clock = testClock()
    const first = new LessonStore({ file, now: clock.now })
    const base = await first.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production',
      runId: RUN_ID
    })
    await first.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production'
    })
    await first.record({ topic: 'ops', failed: 'the cron overlapped itself' })
    await first.markApplied(base.id)

    const reopened = new LessonStore({ file, now: clock.now })
    expect(await reopened.stats()).toEqual(await first.stats())
    expect((await reopened.byId(base.id))?.occurrences).toBe(2)
    expect((await reopened.byId(base.id))?.appliedCount).toBe(1)
    expect((await reopened.list({ topic: 'release-engineering' })).length).toBe(1)

    // The dedup vector cache is rebuilt on load: a repeat still merges.
    const again = await reopened.record({
      topic: 'release-engineering',
      correction: 'run the migration check before deploying to production'
    })
    expect(again.id).toBe(base.id)
    expect(again.occurrences).toBe(3)
  })

  it('quarantines a corrupt document and recovers to empty', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'lessons.json')
    const { writeFile } = await import('node:fs/promises')
    await writeFile(file, 'not json', 'utf8')
    const store = new LessonStore({ file })
    expect((await store.stats()).lessons).toBe(0)
    const fresh = await store.record({ topic: 'fresh', worked: 'w' })
    expect((await store.byId(fresh.id))?.topic).toBe('fresh')
  })
})

/** Whether the string is a parseable ISO instant. */
function learnedAtIsIso(value: string): boolean {
  return !Number.isNaN(Date.parse(value))
}
