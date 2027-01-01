/* ============================================================================
   DREAMING — nightly memory consolidation engine
   ----------------------------------------------------------------------------
   Captures lightweight daytime notes into a staging buffer, then consolidates
   them into deduplicated, topic-grouped durable memory entries and clears the
   merged notes so the buffer stays tiny and clean.
   ========================================================================= */

import { randomUUID } from 'node:crypto'

export interface DreamBufferNote {
  id: string
  topic: string
  text: string
  source?: string
  createdAt: string
}

export interface ConsolidatedMemory {
  id: string
  topic: string
  text: string
  sources: string[]
  mergedCount: number
  firstSeenAt: string
  lastSeenAt: string
}

export interface DreamRunReceipt {
  ranAt: string
  inputNotes: number
  uniqueFacts: number
  mergedDuplicates: number
  clearedBufferCount: number
  memories: ConsolidatedMemory[]
  topics: string[]
}

/** Normalize a fact for deterministic deduplication across casing/punctuation. */
export function normalizeFactKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\b(the|a|an|that|is|are|prefers?|likes?|to|in|on|for|with|not)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function createDreamNote(
  text: string,
  topic = 'general',
  source?: string,
  now = new Date()
): DreamBufferNote {
  const cleanText = text.trim()
  if (!cleanText) throw new Error('Dream note text cannot be empty.')
  const cleanTopic = topic.trim().toLowerCase() || 'general'
  return {
    id: randomUUID(),
    topic: cleanTopic,
    text: cleanText,
    ...(source ? { source } : {}),
    createdAt: now.toISOString()
  }
}

/**
 * Consolidates a buffer of daytime notes into unique, topic-grouped memories.
 * Existing memories are preserved and merged when a new note matches them.
 */
export function consolidateDreamBuffer(
  buffer: readonly DreamBufferNote[],
  existing: readonly ConsolidatedMemory[] = [],
  now = new Date()
): DreamRunReceipt {
  const byKey = new Map<string, ConsolidatedMemory>()

  const seed = (mem: ConsolidatedMemory) => {
    const key = `${mem.topic}::${normalizeFactKey(mem.text) || mem.text.toLowerCase()}`
    byKey.set(key, {
      ...mem,
      sources: [...mem.sources]
    })
  }

  for (const mem of existing) seed(mem)

  let mergedDuplicates = 0

  for (const note of buffer) {
    const cleanText = note.text.trim()
    if (!cleanText) continue
    const topic = note.topic.trim().toLowerCase() || 'general'
    const key = `${topic}::${normalizeFactKey(cleanText) || cleanText.toLowerCase()}`
    const current = byKey.get(key)

    if (current) {
      mergedDuplicates += 1
      current.mergedCount += 1
      if (note.source && !current.sources.includes(note.source)) {
        current.sources.push(note.source)
      }
      if (note.createdAt < current.firstSeenAt) current.firstSeenAt = note.createdAt
      if (note.createdAt > current.lastSeenAt) current.lastSeenAt = note.createdAt
      // Keep the clearer/more specific wording when lengths differ noticeably
      if (cleanText.length > current.text.length && cleanText.length <= current.text.length * 2) {
        current.text = cleanText
      }
    } else {
      byKey.set(key, {
        id: randomUUID(),
        topic,
        text: cleanText,
        sources: note.source ? [note.source] : [],
        mergedCount: 1,
        firstSeenAt: note.createdAt,
        lastSeenAt: note.createdAt
      })
    }
  }

  const memories = Array.from(byKey.values()).sort(
    (a, b) => a.topic.localeCompare(b.topic) || b.lastSeenAt.localeCompare(a.lastSeenAt)
  )
  const topics = Array.from(new Set(memories.map((m) => m.topic))).sort()

  return {
    ranAt: now.toISOString(),
    inputNotes: buffer.length,
    uniqueFacts: memories.length,
    mergedDuplicates,
    clearedBufferCount: buffer.length,
    memories,
    topics
  }
}

/** In-memory/serializable Dreaming scheduler buffer helper. */
export class DreamBuffer {
  private notes: DreamBufferNote[] = []
  private memories: ConsolidatedMemory[] = []

  append(text: string, topic = 'general', source?: string, now?: Date): DreamBufferNote {
    const note = createDreamNote(text, topic, source, now)
    this.notes.push(note)
    return note
  }

  pendingCount(): number {
    return this.notes.length
  }

  allMemories(): readonly ConsolidatedMemory[] {
    return this.memories
  }

  run(now = new Date()): DreamRunReceipt {
    const receipt = consolidateDreamBuffer(this.notes, this.memories, now)
    this.memories = receipt.memories
    this.notes = []
    return receipt
  }
}
