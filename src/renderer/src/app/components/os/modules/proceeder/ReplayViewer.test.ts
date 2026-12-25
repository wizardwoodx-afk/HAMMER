import { describe, expect, it } from 'vitest'
import { formatJournalTime, journalEntryCommand, journalEntryLabel } from './ReplayViewer'
import type { JournalEntryLike } from './bridge'

const base: JournalEntryLike = { seq: 1, at: 0, kind: 'step' }

describe('replay viewer pure helpers', () => {
  it('formats a numeric timestamp as a local tape time', () => {
    const at = new Date(2026, 0, 2, 3, 4, 5).getTime()
    expect(formatJournalTime(at)).toBe('03:04:05')
  })

  it('shows a placeholder time for missing or invalid values', () => {
    expect(formatJournalTime(undefined)).toBe('--:--:--')
    expect(formatJournalTime(Number.NaN)).toBe('--:--:--')
  })

  it('falls back to the kind when an entry has no label', () => {
    expect(journalEntryLabel(base)).toBe('step')
    expect(journalEntryLabel({ ...base, label: 'click save' })).toBe('click save')
    expect(journalEntryLabel({ ...base, label: '  ' })).toBe('step')
  })

  it('prefers the stored raw line over the structured command', () => {
    expect(journalEntryCommand({ ...base, raw: 'click save', command: { type: 'click' } })).toBe('click save')
  })

  it('stringifies a structured command when no raw line is stored', () => {
    expect(journalEntryCommand({ ...base, command: 'click save' })).toBe('click save')
    expect(journalEntryCommand({ ...base, command: { type: 'click' } })).toContain('"type": "click"')
    expect(journalEntryCommand(base)).toBe('')
  })
})
