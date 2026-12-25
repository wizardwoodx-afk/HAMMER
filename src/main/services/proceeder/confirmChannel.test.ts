import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ProceederService,
  createProceederService,
  resetProceederService,
  type ProceederServiceDeps
} from '../proceeder'
import type { ConfirmRoundTripRequest } from '../proceeder/engine'
import type { ActuatorPort, PlannerProvider, ScreenFrame } from '@shared/proceeder/core'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proceeder-confirm-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  resetProceederService()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

function fakeActuator(): ActuatorPort & { typed: string[] } {
  const typed: string[] = []
  let shots = 0
  const frame = (): ScreenFrame => {
    shots += 1
    return {
      id: `frame-${shots}`,
      width: 800,
      height: 600,
      png: new Uint8Array([shots]),
      hash: `hash-${shots}`,
      takenAt: Date.now()
    }
  }
  return {
    typed,
    screenshot: async () => frame(),
    windows: async () => [],
    focusWindow: async () => undefined,
    click: async () => undefined,
    type: async (text) => {
      typed.push(text)
    },
    hotkey: async () => undefined,
    scroll: async () => undefined,
    drag: async () => undefined,
    movePointer: async () => undefined
  }
}

function fakePlanner(lines: string[]): PlannerProvider {
  return {
    id: 'fake-planner',
    async *plan(): AsyncIterable<string> {
      for (const line of lines) yield `${line}\n`
    }
  }
}

function makeService(
  dir: string,
  lines: string[],
  extra?: Partial<ProceederServiceDeps>
): { service: ProceederService; actuator: ReturnType<typeof fakeActuator> } {
  const actuator = fakeActuator()
  const service = new ProceederService({
    actuator,
    plannerFor: () => fakePlanner(lines),
    settingsPath: join(dir, 'settings.json'),
    journalFile: join(dir, 'journal.jsonl'),
    ...extra
  })
  return { service, actuator }
}

describe('Proceeder confirmation round-trip', () => {
  it('pushes an ask-classified action and executes it once approved', async () => {
    const dir = await tempDir()
    const requests: ConfirmRoundTripRequest[] = []
    let releaseEmit!: () => void
    const emitted = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })
    const { service, actuator } = makeService(dir, ['TYPE "send the report to the team"', 'DONE "sent"'], {
      confirmChannel: {
        emit: (request) => {
          requests.push(request)
          releaseEmit()
        }
      }
    })

    const pending = service.run({ task: 'send it', mode: 'drive', planner: 'demo:scripted' })
    await emitted

    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ kind: 'send', risk: 'high', countdownSeconds: 15 })
    expect(requests[0]?.summary).toContain('redacted')
    expect(requests[0]?.summary).not.toContain('report')
    expect(service.status().pendingConfirms).toBe(1)
    expect(service.pendingConfirms().map((request) => request.id)).toEqual([requests[0]?.id])

    expect(service.answerConfirm(requests[0]!.id, true)).toBe(true)
    // A duplicate answer is ignored, never applied twice.
    expect(service.answerConfirm(requests[0]!.id, false)).toBe(false)

    const result = await pending
    expect(result.ok).toBe(true)
    expect(actuator.typed).toEqual(['send the report to the team'])
    expect(service.status().pendingConfirms).toBe(0)
  })

  it('denies the action when the answer is no', async () => {
    const dir = await tempDir()
    let request: ConfirmRoundTripRequest | null = null
    let releaseEmit!: () => void
    const emitted = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })
    const { service, actuator } = makeService(dir, ['TYPE "send the report"', 'DONE "x"'], {
      confirmChannel: {
        emit: (req) => {
          request = req
          releaseEmit()
        }
      }
    })
    const pending = service.run({ task: 'send', mode: 'drive', planner: 'demo:scripted' })
    await emitted
    expect(service.answerConfirm(request!.id, false)).toBe(true)
    const result = await pending
    expect(result.ok).toBe(false)
    expect(actuator.typed).toEqual([])
    expect(result.error).toContain('Confirmation denied')
  })

  it('stop() denies a pending confirmation instead of leaving the run waiting', async () => {
    const dir = await tempDir()
    let releaseEmit!: () => void
    const emitted = new Promise<void>((resolve) => {
      releaseEmit = resolve
    })
    const { service, actuator } = makeService(dir, ['TYPE "send the report"', 'DONE "x"'], {
      // A long countdown: the run must end through stop(), not the timer.
      confirmChannel: {
        emit: () => releaseEmit()
      }
    })
    const pending = service.run({
      task: 'send',
      mode: 'drive',
      planner: 'demo:scripted',
      confirmCountdownSeconds: 120
    })
    await emitted
    expect(service.pendingConfirms()).toHaveLength(1)
    expect(service.stop()).toBe(true)
    expect(service.pendingConfirms()).toHaveLength(0)
    const result = await pending
    expect(result.ok).toBe(false)
    expect(actuator.typed).toEqual([])
  })

  it('fails closed when the confirm surface throws', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, ['TYPE "send the report"', 'DONE "x"'], {
      confirmChannel: {
        emit: () => {
          throw new Error('renderer window is gone')
        }
      }
    })
    const result = await service.run({ task: 'send', mode: 'drive', planner: 'demo:scripted' })
    expect(result.ok).toBe(false)
    expect(actuator.typed).toEqual([])
    expect(result.error).toContain('Confirmation denied')
  })

  it('answerConfirm without a wired channel is a typed error', () => {
    const service = createProceederService({
      actuator: fakeActuator(),
      plannerFor: () => fakePlanner(['DONE "x"'])
    })
    expect(() => service.answerConfirm('missing', true)).toThrowError(
      expect.objectContaining({ code: 'proceeder/confirm-unavailable' })
    )
    expect(service.pendingConfirms()).toEqual([])
  })
})

describe('Proceeder settings: sttRef', () => {
  it('persists and validates the preferred STT ref', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    await service.updateSettings({ sttRef: 'openai:whisper-1' })
    expect((await service.getSettings()).sttRef).toBe('openai:whisper-1')

    const reopened = createProceederService({
      actuator: fakeActuator(),
      plannerFor: () => fakePlanner(['DONE "ok"']),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    expect((await reopened.getSettings()).sttRef).toBe('openai:whisper-1')
    const stored = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')) as Record<string, unknown>
    expect(stored.sttRef).toBe('openai:whisper-1')

    await expect(service.updateSettings({ sttRef: 'not-a-ref' })).rejects.toMatchObject({
      code: 'proceeder/invalid-settings'
    })
    // Clearing removes the field instead of persisting an empty string.
    await service.updateSettings({ sttRef: '' })
    expect((await service.getSettings()).sttRef).toBeUndefined()
  })
})
