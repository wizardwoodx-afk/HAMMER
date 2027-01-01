import { describe, expect, it } from 'vitest'
import { DreamBuffer, consolidateDreamBuffer, createDreamNote } from './dreaming'

describe('Dreaming memory consolidator', () => {
  it('deduplicates similar facts across days and clears the buffer', () => {
    const buf = new DreamBuffer()
    buf.append('Prefers bullet summaries', 'style', 'dm-mon', new Date('2026-12-21T10:00:00Z'))
    buf.append('Code reviews: flag bugs, skip style nits', 'reviews', 'dm-tue', new Date('2026-12-22T11:00:00Z'))
    buf.append('Likes bullet summaries.', 'style', 'dm-wed', new Date('2026-12-23T09:00:00Z'))

    expect(buf.pendingCount()).toBe(3)
    const receipt = buf.run(new Date('2026-12-24T02:00:00Z'))

    expect(receipt.inputNotes).toBe(3)
    expect(receipt.uniqueFacts).toBe(2)
    expect(receipt.mergedDuplicates).toBe(1)
    expect(receipt.clearedBufferCount).toBe(3)
    expect(receipt.topics).toEqual(['reviews', 'style'])
    expect(buf.pendingCount()).toBe(0)
  })

  it('merges new buffer notes into existing memories without losing sources', () => {
    const first = consolidateDreamBuffer([
      createDreamNote('Use concise status updates', 'ops', 'chat-1', new Date('2026-12-20T08:00:00Z'))
    ])
    const second = consolidateDreamBuffer(
      [createDreamNote('use concise status updates!', 'ops', 'chat-2', new Date('2026-12-21T08:00:00Z'))],
      first.memories
    )
    expect(second.uniqueFacts).toBe(1)
    expect(second.mergedDuplicates).toBe(1)
    expect(second.memories[0]!.mergedCount).toBe(2)
    expect(second.memories[0]!.sources).toEqual(['chat-1', 'chat-2'])
  })

  it('rejects empty dream notes', () => {
    expect(() => createDreamNote('   ')).toThrow('Dream note text cannot be empty.')
  })
})
