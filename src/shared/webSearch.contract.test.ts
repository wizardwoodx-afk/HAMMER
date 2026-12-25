/**
 * The webSearch contract, shared by the preload bridge and the main handler.
 *
 * One bounded door, one honest outcome shape: the carrier that actually ran is
 * named, an empty result set means no carrier could answer (never a fake
 * result), and the renderer never receives a raw error or a remote DOM.
 */
import { describe, expect, it } from 'vitest'
import { IPC } from '@shared/ipc'
import { Schemas, validateIpc, WebToolsResponseSchemas } from '../main/ipcValidate'

describe('webSearch shared contract', () => {
  it('declares exactly one bounded IPC channel', () => {
    expect(IPC.webSearch).toBe('web:search')
  })

  it('accepts a 1..500 char query and an optional integer limit of 1..20', () => {
    expect(validateIpc(Schemas.webSearch, { query: 'hello world' }, 'webSearch')).toEqual({
      query: 'hello world'
    })
    expect(validateIpc(Schemas.webSearch, { query: 'cats', limit: 20 }, 'webSearch')).toEqual({
      query: 'cats',
      limit: 20
    })
    // The schema trims, so a padded query is bounded on its real length.
    expect(validateIpc(Schemas.webSearch, { query: '  spaced  ' }, 'webSearch')).toEqual({
      query: 'spaced'
    })
    expect(validateIpc(Schemas.webSearch, { query: 'x'.repeat(500) }, 'webSearch')).toHaveProperty(
      'query'
    )
  })

  it('refuses empty / oversized queries and out-of-range or fractional limits', () => {
    const invalid: unknown[] = [
      {},
      { query: '' },
      { query: '   ' },
      { query: 'x'.repeat(501) },
      { query: 'ok', limit: 0 },
      { query: 'ok', limit: 21 },
      { query: 'ok', limit: 1.5 },
      { query: 'ok', limit: '5' },
      { query: 123 }
    ]
    for (const input of invalid) {
      expect(() => validateIpc(Schemas.webSearch, input, 'webSearch')).toThrow(
        /Invalid webSearch input/
      )
    }
  })

  it('pins the honest response shape across all three carriers', () => {
    const outcome = {
      query: 'cats',
      results: [
        {
          title: 'Cats',
          url: 'https://example.com/cats',
          snippet: 'All about cats',
          engine: 'DuckDuckGo',
          verifiedSource: true
        }
      ],
      sourceEngine: 'DuckDuckGo (plain guarded request)',
      note: 'Ran as a plain guarded request, not in a browser.',
      durationMs: 12,
      stealthEvaded: false
    }
    for (const carrier of ['search-browser', 'plain-request', 'none'] as const) {
      expect(WebToolsResponseSchemas.webSearch.safeParse({ ...outcome, carrier }).success).toBe(true)
    }
    // A failed search has empty results but still answers in the same shape.
    expect(
      WebToolsResponseSchemas.webSearch.safeParse({
        ...outcome,
        results: [],
        carrier: 'none',
        sourceEngine: 'unavailable'
      }).success
    ).toBe(true)
    // A carrier the UI cannot name is refused rather than shown as a badge.
    expect(WebToolsResponseSchemas.webSearch.safeParse({ ...outcome, carrier: 'magic' }).success).toBe(
      false
    )
  })
})
