/**
 * What already went out, across every chat, so the same message, order or
 * payment is not sent twice. Holds fingerprints and times only: no names, no
 * addresses, no text.
 */
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { SentBook } from '../agent/harness/outcome'
import { atomicWriteFile } from '../atomic'
import { getPaths } from '../paths'

const MAX_ENTRIES = 5_000
/** Longer than the longest window any space looks back over. */
const KEEP_MS = 90 * 24 * 3_600_000

export function createSentBook(file: string): SentBook {
  let entries: Map<string, number> | null = null
  let writing: Promise<void> = Promise.resolve()

  const load = (): Map<string, number> => {
    if (entries) return entries
    entries = new Map()
    if (existsSync(file)) {
      try {
        const saved: unknown = JSON.parse(readFileSync(file, 'utf8'))
        if (saved && typeof saved === 'object') {
          for (const [key, at] of Object.entries(saved)) if (typeof at === 'number') entries.set(key, at)
        }
      } catch (error) {
        console.warn('[sent-book] could not be read; starting a new one:', error)
      }
    }
    return entries
  }

  return {
    last: (key) => load().get(key) ?? null,
    add: (key, at) => {
      const book = load()
      book.delete(key)
      book.set(key, at)
      for (const [old, when] of book) if (book.size > MAX_ENTRIES || at - when > KEEP_MS) book.delete(old)
      const text = JSON.stringify(Object.fromEntries(book))
      writing = writing
        .then(async () => {
          mkdirSync(dirname(file), { recursive: true })
          await atomicWriteFile(file, text)
        })
        .catch((error) => console.warn('[sent-book] could not be saved:', error))
    }
  }
}

let shared: SentBook | null = null
export function sentBook(): SentBook {
  shared ??= createSentBook(join(getPaths().root, 'desk', 'sent.json'))
  return shared
}
