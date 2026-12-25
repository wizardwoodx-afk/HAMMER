import { describe, expect, it } from 'vitest'
import { findTriggerToken, replaceTriggerToken, slashQueryMatches } from './composerTokens'

describe('findTriggerToken', () => {
  it('finds a slash token at the start of the field', () => {
    expect(findTriggerToken('/th')).toEqual({ kind: '/', start: 0, end: 3, query: 'th' })
    expect(findTriggerToken('/')).toEqual({ kind: '/', start: 0, end: 1, query: '' })
  })

  it('finds a slash token after existing text (the reported breakage)', () => {
    expect(findTriggerToken('draft the plan /wo')).toEqual({ kind: '/', start: 15, end: 18, query: 'wo' })
  })

  it('finds an @ token after whitespace and reads its query', () => {
    expect(findTriggerToken('ask @sco')).toEqual({ kind: '@', start: 4, end: 8, query: 'sco' })
  })

  it('honours an explicit caret inside the text', () => {
    // Caret after "/th" in "x /think more": the token ends at the caret.
    expect(findTriggerToken('x /think more', 5)).toEqual({ kind: '/', start: 2, end: 5, query: 'th' })
    // Caret before any trigger: nothing.
    expect(findTriggerToken('x /think', 1)).toBeNull()
  })

  it('retires at the first space after the token', () => {
    expect(findTriggerToken('/think now')).toBeNull()
    expect(findTriggerToken('hi @scout thanks')).toBeNull()
  })

  it('does not fire mid-word (email shapes stay plain text)', () => {
    expect(findTriggerToken('mail me at a@b.com')).toBeNull()
    expect(findTriggerToken('path/to/file')).toBeNull()
  })

  it('reads a bare trigger at the end of a longer draft', () => {
    expect(findTriggerToken('notes for later @')).toEqual({ kind: '@', start: 16, end: 17, query: '' })
  })
})

describe('replaceTriggerToken', () => {
  it('replaces only the token span and keeps surrounding text', () => {
    const token = findTriggerToken('draft /wo rest', 9)!
    expect(replaceTriggerToken('draft /wo rest', token, '/work ')).toBe('draft /work  rest')
  })

  it('replacing a whole-field token behaves like the old clear', () => {
    const token = findTriggerToken('/th')!
    expect(replaceTriggerToken('/th', token, '/think ')).toBe('/think ')
  })
})

describe('slashQueryMatches', () => {
  it('matches by command prefix first', () => {
    expect(slashQueryMatches('/think', 'Home · personal mode', 'th')).toBe(true)
    expect(slashQueryMatches('/work', 'Work · enterprise mode', 'wo')).toBe(true)
  })

  it('matches by blurb when no command carries the prefix', () => {
    expect(slashQueryMatches('/work', 'Work · enterprise mode', 'space')).toBe(true)
    expect(slashQueryMatches('/think', 'Home · personal mode', 'space')).toBe(true)
  })

  it('empty query matches everything; unrelated query matches nothing', () => {
    expect(slashQueryMatches('/plan', 'work plan first', '')).toBe(true)
    expect(slashQueryMatches('/plan', 'work plan first', 'zzz')).toBe(false)
  })
})
