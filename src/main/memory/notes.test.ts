/**
 * SelfImpulse — Layer 2 (notes) tests: the shared tokenizer, stopword
 * list, trigram expansion, token estimates, excerpt collapse, version
 * history, tombstones, tag queries and full-text search with typo
 * tolerance.
 */

import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import {
  NoteStore,
  STOPWORDS,
  tokenizeText,
  tokenSetOf,
  trigramsOfToken,
  estimateNoteTokens,
  makeNoteExcerpt,
  NOTE_EXCERPT_CHARS
} from './notes'
import { makeTmpDir, testClock, expectReject } from './memory-test-env'

describe('the shared tokenizer', () => {
  it('lowercases, splits on non-letter/digit runs and drops short tokens', () => {
    expect(tokenizeText('Deploy the Release-Candidate!')).toEqual(['deploy', 'release', 'candidate'])
    expect(tokenizeText('a I we of to')).toEqual([])
    expect(tokenizeText('  ')).toEqual([])
    expect(tokenizeText('')).toEqual([])
  })

  it('is unicode-aware for non-ASCII scripts', () => {
    const tokens = tokenizeText('Übermäßige Änderungen im Bereich Größe')
    expect(tokens).toContain('übermäßige')
    expect(tokens).toContain('änderungen')
    expect(tokens).toContain('größe')
  })

  it('keeps duplicates in tokenizeText and dedupes in tokenSetOf', () => {
    expect(tokenizeText('test test test')).toEqual(['test', 'test', 'test'])
    expect(tokenSetOf('test test test release')).toEqual(['test', 'release'])
  })

  it('ships a stopword list of at least 60 English words and applies it', () => {
    expect(STOPWORDS.size).toBeGreaterThanOrEqual(60)
    for (const word of ['the', 'and', 'of', 'is', 'with', 'which']) {
      expect(STOPWORDS.has(word)).toBe(true)
      expect(tokenizeText(word)).toEqual([])
    }
    // Content words survive.
    expect(tokenizeText('which release')).toEqual(['release'])
  })

  it('trigramsOfToken yields every 3-char window; short tokens map to themselves', () => {
    expect(trigramsOfToken('deploy')).toEqual(['dep', 'epl', 'plo', 'loy'])
    expect(trigramsOfToken('ab')).toEqual(['ab'])
    expect(trigramsOfToken('a')).toEqual(['a'])
    expect(trigramsOfToken('')).toEqual([])
  })

  it('estimates tokens as ceil(chars/4)', () => {
    expect(estimateNoteTokens('')).toBe(0)
    expect(estimateNoteTokens('abcd')).toBe(1)
    expect(estimateNoteTokens('abcde')).toBe(2)
    expect(estimateNoteTokens('a'.repeat(100))).toBe(25)
  })

  it('collapses whitespace and truncates excerpts at 240 chars with an ellipsis', () => {
    expect(makeNoteExcerpt('  one   two\n\nthree  ')).toBe('one two three')
    const long = 'word '.repeat(100)
    const excerpt = makeNoteExcerpt(long)
    expect(excerpt.length).toBe(NOTE_EXCERPT_CHARS + 1)
    expect(excerpt.endsWith('…')).toBe(true)
    expect(excerpt.slice(0, -1).length).toBe(NOTE_EXCERPT_CHARS)
  })
})

describe('NoteStore — create / update / delete', () => {
  it('creates notes with excerpt, token count, tags and version 1', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new NoteStore({ file: join(dir, 'notes.json'), now: clock.now })
    const body = 'Deployment pipeline notes: the staging cluster rolls first, then production after sign-off. '.repeat(2)
    const ref = await store.create('Deployment pipeline', body, ['DevOps', ' releases '])
    expect(ref.id).toMatch(/^nte_[0-9a-z]{10,}$/)
    expect(ref.title).toBe('Deployment pipeline')
    expect(ref.excerpt.startsWith('Deployment pipeline notes')).toBe(true)
    expect(ref.tokens).toBe(Math.ceil(body.length / 4))
    expect(ref.tags).toEqual(['devops', 'releases'])
    expect(ref.createdAt).toBe(ref.updatedAt)
    const record = await store.get(ref.id)
    expect(record?.version).toBe(1)
    expect(record?.history).toHaveLength(0)
    expect(record?.deletedAt).toBeNull()
  })

  it('bumps version and keeps the previous body in history on update', async () => {
    const dir = await makeTmpDir()
    const clock = testClock()
    const store = new NoteStore({ file: join(dir, 'notes.json'), now: clock.now })
    const ref = await store.create('Weekly sync', 'first body about the weekly sync', ['meeting'])
    clock.advance(3_600_000)
    const updated = await store.update(ref.id, { body: 'second body with the new agenda' })
    const afterUpdate = await store.get(ref.id)
    expect(updated).not.toBeNull()
    expect(afterUpdate?.version).toBe(2)
    expect(afterUpdate!.updatedAt > afterUpdate!.createdAt).toBe(true)
    const record = await store.get(ref.id)
    expect(record?.history).toHaveLength(1)
    expect(record?.history[0]).toMatchObject({ version: 1, body: 'first body about the weekly sync' })
    clock.advance(3_600_000)
    const again = await store.update(ref.id, { title: 'Weekly sync — ops', body: 'third body' })
    expect(again.excerpt.startsWith('third body')).toBe(true)
    const afterAgain = await store.get(ref.id)
    expect(afterAgain?.version).toBe(3)
    const after = await store.get(ref.id)
    expect(after?.history).toHaveLength(2)
    expect(after?.history[0]?.body).toBe('second body with the new agenda')
    expect(after?.title).toBe('Weekly sync — ops')
  })

  it('tombstones on delete: invisible to list/search/get, recoverable via includeDeleted', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    const ref = await store.create('Scratch', 'temporary scratchpad content', ['tmp'])
    await store.delete(ref.id)
    // Idempotent double delete.
    await store.delete(ref.id)
    expect(await store.get(ref.id)).toBeNull()
    expect(await store.list()).toHaveLength(0)
    expect(await store.byTag('tmp')).toHaveLength(0)
    expect(await store.search('scratchpad')).toHaveLength(0)
    const audit = await store.get(ref.id, { includeDeleted: true })
    expect(audit?.deletedAt).not.toBeNull()
    expect(audit?.body).toBe('temporary scratchpad content')
    await expectReject(store.update(ref.id, { body: 'zombie' }), 'CONFLICT')
  })

  it('rejects invalid titles, bodies and tags', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await expectReject(store.create('', 'body'), 'INVALID_INPUT')
    await expectReject(store.create('ok', '   '), 'INVALID_INPUT')
    await expectReject(store.create('ok', 'body', ['']), 'INVALID_INPUT')
    await expectReject(store.create('ok', 'body', ['x'.repeat(49)]), 'INVALID_INPUT')
    await expectReject(store.update('nte_missing', { body: 'x' }), 'NOT_FOUND')
  })

  it('normalizes tags and answers tag queries + tag vocabulary', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await store.create('One', 'first note body text', ['Alpha', 'shared'])
    await store.create('Two', 'second note body text', ['beta', 'shared'])
    await store.create('Three', 'third note body text', ['shared'])
    const shared = await store.byTag('  Shared ')
    expect(shared).toHaveLength(3)
    expect(await store.byTag('alpha')).toHaveLength(1)
    expect(await store.byTag('nope')).toHaveLength(0)
    const tags = await store.tags()
    expect(tags.find((t) => t.tag === 'shared')?.count).toBe(3)
    expect(tags.map((t) => t.tag).sort()).toEqual(['alpha', 'beta', 'shared'])
  })
})

describe('NoteStore — full-text search', () => {
  it('finds notes by rare query tokens with rarity-weighted ranking', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await store.create('Groceries', 'buy oat milk and spinach at the corner store', ['errand'])
    await store.create(
      'Kubernetes rollout',
      'the canary rollout paused because the ingress controller crashed in staging',
      ['devops']
    )
    await store.create('Rollout meeting', 'sync about the rollout calendar', ['devops'])
    const hits = await store.search('rollout ingress')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]?.note.title).toBe('Kubernetes rollout')
    // 'rollout' appears in two notes; 'ingress' only in one — the rare
    // token drives the top hit.
    expect(hits[0]?.matchedTokens).toContain('rollout')
    expect(hits[0]?.matchedTokens).toContain('ingress')
  })

  it('matches through trigrams when the query is misspelled', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await store.create('Pipeline', 'the deployment pipeline rolls staging then production', ['ci'])
    await store.create('Lunch', 'soup and bread for lunch', ['food'])
    const hits = await store.search('deploymant')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits[0]?.note.title).toBe('Pipeline')
    expect(hits[0]?.matchedTrigrams).toContain('dep')
    expect(hits[0]?.matchedTrigrams).toContain('plo')
  })

  it('returns nothing for stopword-only or empty queries', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await store.create('Note', 'some real content here about releases', [])
    expect(await store.search('the of and')).toEqual([])
    expect(await store.search('   ')).toEqual([])
    expect(await store.search('zzz-unknown-word')).toEqual([])
  })

  it('excludes tombstoned notes from search and indexes', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    const ref = await store.create('Secret', 'confidential vault combination numbers', ['secret'])
    await store.delete(ref.id)
    expect(await store.search('confidential vault')).toEqual([])
    const stats = await store.stats()
    expect(stats.active).toBe(0)
    expect(stats.deleted).toBe(1)
  })
})

describe('NoteStore — persistence + stats', () => {
  it('round trips notes, history and tombstones through disk', async () => {
    const dir = await makeTmpDir()
    const file = join(dir, 'notes.json')
    const clock = testClock()
    const first = new NoteStore({ file, now: clock.now })
    const ref = await first.create('Persisted', 'persistent note body for the round trip', ['keep'])
    clock.advance(1_000)
    await first.update(ref.id, { body: 'updated body for the round trip' })
    await first.create('Doomed', 'this note will be deleted', [])
    const doomed = (await first.list()).find((n) => n.title === 'Doomed')
    expect(doomed).toBeDefined()
    await first.delete(doomed?.id ?? '')
    const before = await first.stats()

    const reopened = new NoteStore({ file, now: clock.now })
    const after = await reopened.stats()
    expect(after).toEqual(before)
    const record = await reopened.get(ref.id)
    expect(record?.version).toBe(2)
    expect(record?.history[0]?.body).toBe('persistent note body for the round trip')
    const search = await reopened.search('round trip updated')
    expect(search.map((h) => h.note.id)).toContain(ref.id)
  })

  it('reports index sizes in stats', async () => {
    const dir = await makeTmpDir()
    const store = new NoteStore({ file: join(dir, 'notes.json') })
    await store.create('A', 'alpha beta gamma words', [])
    await store.create('B', 'alpha delta epsilon words', [])
    const stats = await store.stats()
    expect(stats.active).toBe(2)
    expect(stats.totalVersions).toBe(2)
    expect(stats.tokenIndexSize).toBeGreaterThan(0)
    expect(stats.trigramIndexSize).toBeGreaterThan(stats.tokenIndexSize)
  })
})
