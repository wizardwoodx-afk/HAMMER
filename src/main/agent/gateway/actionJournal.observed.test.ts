import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ActionJournal } from './actionJournal'

/**
 * B003 regression suite.
 *
 * The journal is the product's tamper-evident record of what the agent did. It
 * must be able to say "this was observed" without that reading as "this ran".
 * These tests pin the distinction at the storage boundary: an observation is
 * persisted as `observed`, and an execution is still persisted as `executed`.
 */

const dirs: string[] = []

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

function journal(): { j: ActionJournal; file: string } {
  const dir = mkdtempSync(join(tmpdir(), 'si-journal-'))
  dirs.push(dir)
  const file = join(dir, 'action-journal.jsonl')
  const j = new ActionJournal(dir)
  j.setPath(file)
  return { j, file }
}

describe('ActionJournal lifecycle vocabulary', () => {
  it('persists an observed event as observed, not executed', async () => {
    const { j, file } = journal()
    await j.append({
      actionId: 'autonomous:workspace-signal:1',
      agentId: 'system',
      tool: 'autonomous.workspace-signal',
      timestamp: new Date().toISOString(),
      argsDigest: ActionJournal.digest({ vector: 'workspace-signal' }),
      status: 'observed'
    })

    const line = JSON.parse(readFileSync(file, 'utf8').trim())
    expect(line.status).toBe('observed')
    expect(line.status).not.toBe('executed')
    expect(line.tool).toBe('autonomous.workspace-signal')
    expect(line.argsDigest).toMatch(/^[0-9a-f]{64}$/)
  })

  it('still records a real execution as executed', async () => {
    const { j, file } = journal()
    await j.append({
      actionId: 'tool:file-read:1',
      agentId: 'captain',
      tool: 'file_read',
      timestamp: new Date().toISOString(),
      argsDigest: ActionJournal.digest({ path: 'a.txt' }),
      status: 'executed',
      durationMs: 4,
      resultDigest: ActionJournal.digest('contents')
    })

    const line = JSON.parse(readFileSync(file, 'utf8').trim())
    expect(line.status).toBe('executed')
    expect(line.durationMs).toBe(4)
  })

  it('appends without rewriting earlier lines', async () => {
    const { j, file } = journal()
    await j.append({
      actionId: 'a1',
      agentId: 'system',
      tool: 't',
      timestamp: new Date().toISOString(),
      argsDigest: ActionJournal.digest({}),
      status: 'observed'
    })
    await j.append({
      actionId: 'a2',
      agentId: 'system',
      tool: 't',
      timestamp: new Date().toISOString(),
      argsDigest: ActionJournal.digest({}),
      status: 'executed'
    })

    const lines = readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    expect(lines.map((l) => l.status)).toEqual(['observed', 'executed'])
  })

  it('produces a stable digest for the same payload', () => {
    expect(ActionJournal.digest({ a: 1 })).toBe(ActionJournal.digest({ a: 1 }))
    expect(ActionJournal.digest({ a: 1 })).not.toBe(ActionJournal.digest({ a: 2 }))
  })
})