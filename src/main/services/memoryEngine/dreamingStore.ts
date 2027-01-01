/* ============================================================================
   DREAMING DISK STORE — real persistent nightly memory consolidation
   ----------------------------------------------------------------------------
   Stores daytime quick notes in `buffer.json` and consolidated durable facts
   in `consolidated.json` using atomic temp-file writes so crashes never
   corrupt memory state.
   ========================================================================= */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  consolidateDreamBuffer,
  createDreamNote,
  type ConsolidatedMemory,
  type DreamBufferNote,
  type DreamRunReceipt
} from './dreaming'

function readJsonArray<T>(filePath: string): T[] {
  if (!existsSync(filePath)) return []
  try {
    const raw = readFileSync(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmp, filePath)
}

export class DreamingDiskStore {
  private readonly dir: string
  private readonly bufferFile: string
  private readonly consolidatedFile: string

  constructor(baseDir: string) {
    this.dir = baseDir
    this.bufferFile = join(baseDir, 'dream-buffer.json')
    this.consolidatedFile = join(baseDir, 'dream-consolidated.json')
    mkdirSync(this.dir, { recursive: true })
  }

  appendNote(text: string, topic = 'general', source?: string, now = new Date()): DreamBufferNote {
    const note = createDreamNote(text, topic, source, now)
    const buffer = readJsonArray<DreamBufferNote>(this.bufferFile)
    buffer.push(note)
    writeJsonAtomic(this.bufferFile, buffer)
    return note
  }

  listBuffer(): DreamBufferNote[] {
    return readJsonArray<DreamBufferNote>(this.bufferFile)
  }

  listMemories(): ConsolidatedMemory[] {
    return readJsonArray<ConsolidatedMemory>(this.consolidatedFile)
  }

  runConsolidation(now = new Date()): DreamRunReceipt {
    const buffer = this.listBuffer()
    const existing = this.listMemories()
    const receipt = consolidateDreamBuffer(buffer, existing, now)
    writeJsonAtomic(this.consolidatedFile, receipt.memories)
    writeJsonAtomic(this.bufferFile, [])
    return receipt
  }
}
