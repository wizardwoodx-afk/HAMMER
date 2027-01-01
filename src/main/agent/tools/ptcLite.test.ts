import { describe, expect, it } from 'vitest'
import { executePtcBatch, MAX_PTC_BATCH_SIZE } from './ptcLite'

describe('executePtcBatch (PTC-lite)', () => {
  it('routes every call through the governed dispatcher in order', async () => {
    const seen: string[] = []
    const outcomes = await executePtcBatch(
      [
        { id: 'c1', toolName: 'read_file', args: { path: 'a.ts' } },
        { id: 'c2', toolName: 'search_files', args: { query: 'foo' } }
      ],
      async (toolName) => {
        seen.push(toolName)
        return { ok: true, output: `ran:${toolName}` }
      }
    )
    expect(seen).toEqual(['read_file', 'search_files'])
    expect(outcomes.every((o) => o.ok)).toBe(true)
  })

  it('rejects batches exceeding MAX_PTC_BATCH_SIZE', async () => {
    const tooMany = Array.from({ length: MAX_PTC_BATCH_SIZE + 1 }, (_, i) => ({
      id: `c${i}`,
      toolName: 'read_file',
      args: {}
    }))
    await expect(
      executePtcBatch(tooMany, async () => ({ ok: true }))
    ).rejects.toThrow(/exceeds maximum/)
  })

  it('stops early when stopOnError is true and a governed call is denied', async () => {
    const outcomes = await executePtcBatch(
      [
        { id: 'c1', toolName: 'read_file', args: {} },
        { id: 'c2', toolName: 'write_file', args: {} },
        { id: 'c3', toolName: 'read_file', args: {} }
      ],
      async (toolName) =>
        toolName === 'write_file'
          ? { ok: false, error: 'Nomos denied' }
          : { ok: true, output: 'ok' },
      { stopOnError: true }
    )
    expect(outcomes).toHaveLength(2)
    expect(outcomes[1].ok).toBe(false)
    expect(outcomes[1].error).toBe('Nomos denied')
  })
})
