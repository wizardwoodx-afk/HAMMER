/**
 * Instant command table: deterministic utterance -> grammar-line mapping,
 * browser-only gating, quoted re-emission of user text, "again" replay and
 * the multilingual stop words.
 */
import { describe, expect, it } from 'vitest'
import { InstantCommands, isStopWord } from './instant'

const instant = new InstantCommands()

function lines(utterance: string, appKind: 'browser' | 'editor' = 'editor', lastActingLine: string | null = null) {
  const match = instant.match(utterance, { appKind, lastActingLine })
  expect(match?.kind).toBe('lines')
  if (match === null || match.kind !== 'lines') throw new Error('expected lines')
  return match.lines
}

describe('InstantCommands - matching', () => {
  it('maps scroll up/down to signed scroll lines', () => {
    expect(lines('scroll down')[0]).toMatchObject({ name: 'scroll', args: [3] })
    expect(lines('scroll up')[0]).toMatchObject({ name: 'scroll', args: [-3] })
    expect(lines('desplaza abajo')[0]).toMatchObject({ name: 'scroll', args: [3] })
  })

  it('maps press and tab commands', () => {
    expect(lines('press ctrl+c')[0]).toMatchObject({ name: 'press', args: ['ctrl', 'c'] })
    expect(lines('next tab', 'browser')[0]).toMatchObject({ name: 'press', args: ['ctrl', 'tab'] })
  })

  it('re-emits find queries as strictly quoted type lines', () => {
    const out = lines('find say "hi"')
    expect(out).toHaveLength(2)
    expect(out[0]?.name).toBe('press')
    expect(out[1]?.name).toBe('type')
    const typed = String(out[1]?.args[0] ?? '')
    expect(typed).not.toContain('"')
    expect(typed).toContain('say')
  })

  it('requires a browser for browser-only commands', () => {
    expect(instant.match('next tab', { appKind: 'editor', lastActingLine: null })).toEqual({
      kind: 'needs_browser',
    })
    expect(instant.match('reload', { appKind: 'editor', lastActingLine: null })).toEqual({
      kind: 'needs_browser',
    })
    expect(lines('reload', 'browser')[0]?.name).toBe('press')
  })

  it('opens domains only in a browser, and apps anywhere', () => {
    expect(instant.match('open example.com', { appKind: 'editor', lastActingLine: null })).toEqual({
      kind: 'needs_browser',
    })
    expect(lines('open example.com', 'browser')[0]).toMatchObject({ name: 'open', args: ['example.com'] })
    expect(lines('open notepad')[0]).toMatchObject({ name: 'open', args: ['notepad'] })
  })

  it('repeats the last acting line, and falls back when there is none', () => {
    expect(lines('again', 'editor', 'click 5 5')[0]).toMatchObject({ name: 'click', args: [5, 5] })
    expect(instant.match('again', { appKind: 'editor', lastActingLine: null })).toBeNull()
    expect(instant.match('again', { appKind: 'editor', lastActingLine: 'not a command' })).toBeNull()
  })

  it('returns null for ordinary speech and over-long utterances', () => {
    expect(instant.match('what is on the screen', { appKind: 'editor', lastActingLine: null })).toBeNull()
    expect(instant.match('a'.repeat(300), { appKind: 'editor', lastActingLine: null })).toBeNull()
  })
})

describe('isStopWord', () => {
  it('recognizes the multilingual stop words with punctuation', () => {
    for (const word of ['stop', 'Stop!', 'alto', 'arrete', 'стоп', 'توقف', '停止']) {
      expect(isStopWord(word), word).toBe(true)
    }
  })

  it('does not match words that merely contain a stop word', () => {
    expect(isStopWord('stopwatch')).toBe(false)
    expect(isStopWord('please continue')).toBe(false)
  })
})
