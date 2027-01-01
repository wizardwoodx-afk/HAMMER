import { afterEach, describe, expect, it } from 'vitest'
import { appendFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ProceederService, createProceederService, resetProceederService } from '../proceeder'
import type { ActuatorPort, PlannerProvider, ScreenFrame } from '@shared/proceeder/core'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proceeder-journal-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  resetProceederService()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function fakeActuator(): ActuatorPort {
  let shots = 0
  const frame = (): ScreenFrame => {
    shots += 1
    return {
      id: `frame-${shots}`,
      width: 640,
      height: 480,
      png: new Uint8Array([shots]),
      hash: `hash-${shots}`,
      takenAt: Date.now()
    }
  }
  return {
    screenshot: async () => frame(),
    windows: async () => [],
    focusWindow: async () => undefined,
    click: async () => undefined,
    type: async () => undefined,
    hotkey: async () => undefined,
    scroll: async () => undefined,
    drag: async () => undefined,
    movePointer: async () => undefined
  }
}

function planner(lines: string[]): PlannerProvider {
  return {
    id: 'fake',
    async *plan(): AsyncIterable<string> {
      for (const line of lines) yield `${line}\n`
    }
  }
}

function serviceIn(dir: string, lines: string[]): ProceederService {
  return new ProceederService({
    actuator: fakeActuator(),
    plannerFor: () => planner(lines),
    settingsPath: join(dir, 'settings.json'),
    journalFile: join(dir, 'journal.jsonl')
  })
}

describe('Proceeder journal replay channel', () => {
  it('reads a finished run back in order, capped to the latest limit', async () => {
    const dir = await tempDir()
    const service = serviceIn(dir, ['TYPE "password hunter2"', 'DONE "ok"'])
    await service.run({ task: 'type it', mode: 'dry-run', planner: 'demo:scripted' })

    const all = await service.readJournal()
    expect(all.length).toBeGreaterThanOrEqual(3)
    expect(all.map((entry) => entry.seq)).toEqual(all.map((_entry, index) => index + 1))
    expect(all[0]?.kind).toBe('run-start')
    expect(all[all.length - 1]?.kind).toBe('run-end')
    expect(all.some((entry) => entry.kind === 'step')).toBe(true)
    for (const entry of all) expect(entry.hash).toMatch(/^[0-9a-f]{64}$/)
    // Credential text never reaches the journal.
    expect(JSON.stringify(all)).not.toContain('hunter2')

    const capped = await service.readJournal(2)
    expect(capped.map((entry) => entry.seq)).toEqual(all.slice(-2).map((entry) => entry.seq))

    // A fresh service replays the same chain from disk.
    const reopened = createProceederService({
      actuator: fakeActuator(),
      plannerFor: () => planner(['DONE "ok"']),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    const replayed = await reopened.readJournal()
    expect(replayed.map((entry) => entry.hash)).toEqual(all.map((entry) => entry.hash))
  })

  it('fails with a typed journal error on a corrupt line instead of hiding it', async () => {
    const dir = await tempDir()
    await appendFile(join(dir, 'journal.jsonl'), 'not json\n', 'utf8')
    const service = serviceIn(dir, ['DONE "ok"'])
    await expect(service.readJournal()).rejects.toMatchObject({ code: 'journal' })
  })
})
