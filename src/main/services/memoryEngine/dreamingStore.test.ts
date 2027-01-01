import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DreamingDiskStore } from './dreamingStore'

const tempDirs: string[] = []

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('DreamingDiskStore', () => {
  it('persists buffered notes, consolidates atomically, and clears buffer on disk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'si-dream-'))
    tempDirs.push(dir)

    const store = new DreamingDiskStore(dir)
    store.appendNote('Prefers concise bullet summaries', 'style', 'session-1')
    store.appendNote('likes concise bullet summaries', 'style', 'session-2')
    expect(store.listBuffer()).toHaveLength(2)

    const receipt = store.runConsolidation()
    expect(receipt.inputNotes).toBe(2)
    expect(receipt.uniqueFacts).toBe(1)
    expect(receipt.mergedDuplicates).toBe(1)
    expect(store.listBuffer()).toHaveLength(0)

    // Re-open from disk to prove persistence is real
    const reopened = new DreamingDiskStore(dir)
    const memories = reopened.listMemories()
    expect(memories).toHaveLength(1)
    expect(memories[0]!.mergedCount).toBe(2)
    expect(memories[0]!.sources).toEqual(['session-1', 'session-2'])
  })
})
