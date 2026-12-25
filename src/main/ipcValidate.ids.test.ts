import { describe, expect, it } from 'vitest'
import { Schemas, validateIpc } from './ipcValidate'

/**
 * 56 handlers took a bare `string` from the renderer with nothing between the
 * channel and the database: an empty id, a number, or a 5 KB blob arrived typed
 * `string` only because TypeScript said so. They now share one bound, so this
 * pins the bound rather than trusting that a schema must reject what it says.
 */
describe('the identifier bound single-argument handlers now share', () => {
  it('passes a real id through, trimmed', () => {
    expect(validateIpc(Schemas.ipcId, '  task_2f2a6d3e-91b7-4c0e-8a51-6f4d2b1c9a70  ', 'test:id')).toBe(
      'task_2f2a6d3e-91b7-4c0e-8a51-6f4d2b1c9a70'
    )
  })

  it('refuses an empty id, a non-string, and a blob that is not an id', () => {
    expect(() => validateIpc(Schemas.ipcId, '', 'test:id')).toThrow()
    expect(() => validateIpc(Schemas.ipcId, 42 as unknown, 'test:id')).toThrow()
    expect(() => validateIpc(Schemas.ipcId, 'x'.repeat(5000), 'test:id')).toThrow()
  })

  it('keeps an empty search term legal, because that is a real query', () => {
    expect(validateIpc(Schemas.ipcQuery, '', 'test:query')).toBe('')
    expect(() => validateIpc(Schemas.ipcQuery, 'x'.repeat(5000), 'test:query')).toThrow()
  })
})
