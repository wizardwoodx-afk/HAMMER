/**
 * The Missions journal — append-only JSONL on disk, one file per mission.
 *
 * Every append is awaited by the caller, so a transition is durable before
 * the code that caused it moves on. A torn final line (a crash mid-append)
 * is skipped on read rather than failing the mission: the last transition
 * is lost, and losing the last transition is survivable — inventing one is
 * not.
 */
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import type { JournalRecord, MissionJournal } from './workflow'

export class FileMissionJournal implements MissionJournal {
  private queue: Promise<void> = Promise.resolve()

  constructor(private readonly file: string) {}

  async append(record: JournalRecord): Promise<void> {
    const line = `${JSON.stringify(record)}\n`
    this.queue = this.queue.then(async () => {
      await fs.mkdir(dirname(this.file), { recursive: true })
      await fs.appendFile(this.file, line, 'utf8')
    })
    await this.queue
  }

  async read(): Promise<JournalRecord[]> {
    const text = await fs.readFile(this.file, 'utf8').catch(() => '')
    const out: JournalRecord[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as JournalRecord)
      } catch {
        /* torn tail — skip */
      }
    }
    return out
  }

  async exists(): Promise<boolean> {
    return fs
      .access(this.file)
      .then(() => true)
      .catch(() => false)
  }

  async compact(): Promise<{ originalCount: number; compactedCount: number }> {
    const records = await this.read()
    const compacted = compactJournalRecords(records)
    if (compacted.length < records.length) {
      const tmp = `${this.file}.compact.tmp`
      const content = compacted.map((r) => JSON.stringify(r)).join('\n') + '\n'
      await fs.writeFile(tmp, content, 'utf8')
      await fs.rename(tmp, this.file)
    }
    return { originalCount: records.length, compactedCount: compacted.length }
  }
}

/** In-memory journal for probes. Same contract, no disk. The records are
 *  public and readonly so a test can assert exactly what a mission appended
 *  without reaching into a private field. */
export class MemoryMissionJournal implements MissionJournal {
  constructor(readonly records: JournalRecord[] = []) {}

  async append(record: JournalRecord): Promise<void> {
    this.records.push(record)
  }

  async read(): Promise<JournalRecord[]> {
    return [...this.records]
  }

  async exists(): Promise<boolean> {
    return this.records.length > 0
  }

  async compact(): Promise<{ originalCount: number; compactedCount: number }> {
    const originalCount = this.records.length
    const compacted = compactJournalRecords(this.records)
    this.records.length = 0
    this.records.push(...compacted)
    return { originalCount, compactedCount: compacted.length }
  }
}

/**
 * Compact journal records by discarding superseded attempts and redundant intermediate records,
 * preserving exact state derivation under foldMission.
 */
export function compactJournalRecords(records: JournalRecord[]): JournalRecord[] {
  if (records.length <= 2) return [...records]

  const out: JournalRecord[] = []
  const succeededSteps = new Set<string>()
  const compensatedSteps = new Set<string>()

  // 1. Identify which steps reached terminal success or compensation
  for (const r of records) {
    if (r.type === 'step.succeeded') succeededSteps.add(r.stepId)
    else if (r.type === 'step.compensated') compensatedSteps.add(r.stepId)
  }

  // 2. Filter records:
  // - Drop step.started for steps that already succeeded or compensated
  // - Drop step.failed for steps that later succeeded (retried and won)
  for (let i = 0; i < records.length; i++) {
    const r = records[i]
    if (r.type === 'step.started') {
      if (succeededSteps.has(r.stepId) || compensatedSteps.has(r.stepId)) {
        continue // redundant start record
      }
    } else if (r.type === 'step.failed') {
      if (succeededSteps.has(r.stepId)) {
        continue // transient retry failure superseded by eventual success
      }
    }
    out.push(r)
  }

  return out
}
