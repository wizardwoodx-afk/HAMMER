import { describe, expect, it } from 'vitest'
import {
  CaseJournal,
  JournalError,
  GENESIS_HASH,
  replayJournal,
  emptyJournal,
  type JournalEntry
} from './journal'

const at = (offsetMs: number) => new Date(1_700_000_000_000 + offsetMs).toISOString()

function record(journal: CaseJournal, from: Parameters<CaseJournal['append']>[0]['from'], to: Parameters<CaseJournal['append']>[0]['to'], i: number) {
  return journal.append({
    caseId: 'case-1',
    from,
    to,
    actor: { kind: 'person', id: 'local-user' },
    at: at(i * 1000)
  })
}

describe('the case journal', () => {
  it('starts in draft and has no entries', () => {
    const j = new CaseJournal('case-1')
    expect(j.head).toBe('draft')
    expect(j.length).toBe(0)
    expect(j.all()).toEqual([])
  })

  it('records a legal move and links it to genesis', () => {
    const j = new CaseJournal('case-1')
    const entry = record(j, 'draft', 'scoped', 0)
    expect(entry.seq).toBe(1)
    expect(entry.prevHash).toBe(GENESIS_HASH)
    expect(j.head).toBe('scoped')
    expect(j.length).toBe(1)
  })

  it('chains each entry to the one before it', () => {
    const j = new CaseJournal('case-1')
    const a = record(j, 'draft', 'scoped', 0)
    const b = record(j, 'scoped', 'planned', 1)
    const c = record(j, 'planned', 'queued', 2)

    expect(b.prevHash).toBe(a.hash)
    expect(c.prevHash).toBe(b.hash)
    expect(new Set([a.hash, b.hash, c.hash]).size).toBe(3)
  })

  it('refuses an illegal transition rather than recording it', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    expect(() => record(j, 'scoped', 'completed', 1)).toThrow()
    expect(j.length).toBe(1)
    expect(j.head).toBe('scoped')
  })

  it('refuses a move from a state the case is not in', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    expect(() => record(j, 'draft', 'planned', 1)).toThrow(JournalError)
  })

  it('refuses an entry for another case', () => {
    const j = new CaseJournal('case-1')
    expect(() =>
      j.append({
        caseId: 'case-2',
        from: 'draft',
        to: 'scoped',
        actor: { kind: 'person', id: 'x' },
        at: at(0)
      })
    ).toThrow(JournalError)
  })

  it('refuses an empty case id', () => {
    const j = new CaseJournal('case-1')
    expect(() =>
      j.append({ caseId: '', from: 'draft', to: 'scoped', actor: { kind: 'person', id: 'x' }, at: at(0) })
    ).toThrow(JournalError)
  })

  it('uses the table reason when none is supplied', () => {
    const j = new CaseJournal('case-1')
    const entry = record(j, 'draft', 'scoped', 0)
    expect(entry.reason).toMatch(/goal, constraints and success criteria/i)
  })

  it('prefers a caller-supplied reason when it is not blank', () => {
    const j = new CaseJournal('case-1')
    const entry = j.append({
      caseId: 'case-1',
      from: 'draft',
      to: 'scoped',
      actor: { kind: 'person', id: 'local-user' },
      at: at(0),
      reason: 'Scoped at the owner request after a phone call.'
    })
    expect(entry.reason).toBe('Scoped at the owner request after a phone call.')
  })

  it('falls back to the table when the caller reason is only whitespace', () => {
    const j = new CaseJournal('case-1')
    const entry = j.append({
      caseId: 'case-1',
      from: 'draft',
      to: 'scoped',
      actor: { kind: 'person', id: 'local-user' },
      at: at(0),
      reason: '   '
    })
    expect(entry.reason).toMatch(/goal, constraints/)
  })
})

describe('journal verification', () => {
  it('passes for an untouched chain', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)
    record(j, 'planned', 'queued', 2)
    expect(j.verify()).toEqual({ ok: true })
  })

  it('passes for an empty journal', () => {
    expect(new CaseJournal('case-1').verify()).toEqual({ ok: true })
  })

  it('detects an altered entry', () => {
    const j = new CaseJournal('case-1')
    const a = record(j, 'draft', 'scoped', 0)
    const b = record(j, 'scoped', 'planned', 1)

    /* Rewrite the reason in place, leaving the hash. That is what a casual edit
       looks like, and it must be caught. */
    const entries = j.all() as JournalEntry[]
    entries[0] = { ...a, reason: 'quietly rewritten' }

    const result = j.verify()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.brokenAt).toBe(0)
      expect(result.reason).toMatch(/altered/i)
    }
    /* The second entry's link is now stale too, but the first break is reported. */
    expect(b.hash.length).toBe(64)
  })

  it('detects a removed entry', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)
    record(j, 'planned', 'queued', 2)

    const entries = j.all() as JournalEntry[]
    entries.splice(1, 1)

    const result = j.verify()
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.reason).toMatch(/sequence|link/i)
  })

  it('detects a reordered entry', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)
    record(j, 'planned', 'queued', 2)

    const entries = j.all() as JournalEntry[]
    entries.reverse()

    expect(j.verify().ok).toBe(false)
  })
})

describe('journal history', () => {
  it('lists every distinct state in first-appearance order', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)
    record(j, 'planned', 'waiting-approval', 2)
    record(j, 'waiting-approval', 'queued', 3)

    expect(j.history()).toEqual(['scoped', 'planned', 'waiting-approval', 'queued'])
  })

  it('reports the last entry', () => {
    const j = new CaseJournal('case-1')
    expect(j.last()).toBeUndefined()
    const entry = record(j, 'draft', 'scoped', 0)
    expect(j.last()).toEqual(entry)
  })
})

describe('replayJournal', () => {
  it('rebuilds an identical journal', () => {
    const j = new CaseJournal('case-1')
    record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)

    const rebuilt = replayJournal('case-1', j.all())
    expect(rebuilt.all()).toEqual(j.all())
    expect(rebuilt.head).toBe('planned')
    expect(rebuilt.verify()).toEqual({ ok: true })
  })

  it('rejects an entry whose hash was altered in the file', () => {
    const j = new CaseJournal('case-1')
    const a = record(j, 'draft', 'scoped', 0)
    record(j, 'scoped', 'planned', 1)

    const tampered = [{ ...a, hash: '0'.repeat(64) }, ...j.all().slice(1)]
    expect(() => replayJournal('case-1', tampered)).toThrow(JournalError)
  })

  it('rejects an entry belonging to another case', () => {
    const j = new CaseJournal('case-1')
    const a = record(j, 'draft', 'scoped', 0)

    expect(() => replayJournal('case-2', [a])).toThrow(JournalError)
  })

  it('rejects an illegal transition smuggled into the file', () => {
    const j = new CaseJournal('case-1')
    const a = record(j, 'draft', 'scoped', 0)
    const b = record(j, 'scoped', 'planned', 1)

    /* A forged entry: draft -> completed, with hashes that chain correctly as
       far as the shape goes. The transition itself must be refused. */
    const forged: JournalEntry = {
      seq: 3,
      caseId: 'case-1',
      from: 'planned',
      to: 'completed',
      reason: 'forged',
      actor: { kind: 'system', id: 'x' },
      at: at(9),
      prevHash: b.hash,
      hash: 'f'.repeat(64)
    }

    expect(() => replayJournal('case-1', [a, b, forged])).toThrow()
  })

  it('replays an empty journal', () => {
    const rebuilt = replayJournal('case-1', [])
    expect(rebuilt.length).toBe(0)
    expect(rebuilt.head).toBe('draft')
  })
})

describe('emptyJournal', () => {
  it('is a journal for a case that has not started', () => {
    const j = emptyJournal('case-9')
    expect(j.caseId).toBe('case-9')
    expect(j.head).toBe('draft')
  })
})