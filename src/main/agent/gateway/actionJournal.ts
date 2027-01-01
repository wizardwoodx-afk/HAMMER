/**
 * Persistent Action Journal for the Tool Execution Gateway.
 *
 * Append-only fail-closed record of all tool calls, parameters digest,
 * idempotency metadata, execution duration, and outcome hashes.
 */
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getPaths } from '../../paths'

export interface ActionJournalRecord {
  actionId: string
  agentId: string
  tool: string
  timestamp: string
  idempotencyKey?: string
  resourceVersion?: string
  argsDigest: string
  /**
   * The lifecycle position of the action. `observed` means the line records
   * something that happened in the process — an engine event, a signal — not a
   * tool call that ran. Keeping it distinct from `executed` is what stops the
   * journal from testifying that an effect occurred when none did.
   */
  status: 'allowed' | 'denied' | 'executed' | 'failed' | 'observed'
  resultDigest?: string
  durationMs?: number
  error?: string
}

export class ActionJournal {
  private logPath: string

  constructor(baseDir?: string) {
    let resolved = baseDir
    if (!resolved) {
      try {
        const root = getPaths()?.root
        if (typeof root === 'string' && root.length > 0) resolved = root
      } catch {
        /* ignore */
      }
    }
    // No profile (probes, unit tests): the temp directory, never the launch
    // directory, which in production can be System32 or the install folder.
    this.logPath = join(resolved || join(tmpdir(), 'selfimpulse'), 'action-journal.jsonl')
  }

  setPath(path: string): void {
    this.logPath = path
  }

  /**
   * Appends an action entry to the persistent journal.
   */
  async append(record: ActionJournalRecord): Promise<void> {
    const line = JSON.stringify(record) + '\n'
    await fs.mkdir(join(this.logPath, '..'), { recursive: true })
    await fs.appendFile(this.logPath, line, 'utf8')
  }

  /**
   * Calculates a SHA-256 digest of arbitrary data.
   */
  static digest(data: unknown): string {
    const text = typeof data === 'string' ? data : JSON.stringify(data)
    return createHash('sha256').update(text).digest('hex')
  }
}

export const actionJournal = new ActionJournal()
