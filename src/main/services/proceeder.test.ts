import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ProceederService,
  createProceederService,
  getProceederService,
  initProceederService,
  proceederNotInitializedError,
  resetProceederService,
  type ProceederServiceDeps
} from './proceeder'
import type {
  ActuatorPort,
  PlannerProvider,
  PlannerRequest,
  ScreenFrame
} from '@shared/proceeder/core'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proceeder-svc-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  resetProceederService()
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true })
  }
})

interface FakeActuator extends ActuatorPort {
  calls: string[]
  typed: string[]
  clicks: number
}

function fakeActuator(): FakeActuator {
  const calls: string[] = []
  const typed: string[] = []
  let shots = 0
  let clicks = 0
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
    calls,
    typed,
    get clicks() {
      return clicks
    },
    screenshot: async () => frame(),
    windows: async () => [{ title: 'Test Window', pid: 123, x: 0, y: 0, w: 800, h: 600 }],
    focusWindow: async (title) => {
      calls.push(`focus:${title}`)
    },
    click: async (x, y, opts) => {
      clicks += 1
      calls.push(`click:${x},${y}:${opts?.button ?? 'left'}x${opts?.count ?? 1}`)
    },
    type: async (text) => {
      typed.push(text)
      calls.push(`type:${text}`)
    },
    hotkey: async (keys) => {
      calls.push(`press:${keys.join('+')}`)
    },
    scroll: async (direction, amount) => {
      calls.push(`scroll:${direction}:${amount}`)
    },
    drag: async (x1, y1, x2, y2) => {
      calls.push(`drag:${x1},${y1}->${x2},${y2}`)
    },
    movePointer: async (x, y) => {
      calls.push(`move:${x},${y}`)
    },
    pointerPosition: async () => ({ x: 1, y: 2 }),
    invokeByName: async () => false
  }
}

function fakePlanner(lines: string[]): PlannerProvider {
  return {
    id: 'fake-planner',
    async *plan(_req: PlannerRequest): AsyncIterable<string> {
      for (const line of lines) yield `${line}\n`
    }
  }
}

function makeService(dir: string, lines: string[], extra?: Partial<ProceederServiceDeps>): { service: ProceederService; actuator: FakeActuator } {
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

describe('ProceederService settings', () => {
  it('round-trips settings through a temp dir', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    await service.updateSettings({
      mode: 'drive',
      plannerRef: 'demo:scripted',
      deciderRef: 'demo:judge',
      confirmCountdownSeconds: 5,
      keyRefNames: ['PROCEEDER_TEST_KEY']
    })
    const reopened = createProceederService({
      actuator: fakeActuator(),
      plannerFor: () => fakePlanner(['DONE "ok"']),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    const loaded = await reopened.loadSettings()
    expect(loaded.mode).toBe('drive')
    expect(loaded.plannerRef).toBe('demo:scripted')
    expect(loaded.deciderRef).toBe('demo:judge')
    expect(loaded.confirmCountdownSeconds).toBe(5)
    expect(loaded.keyRefNames).toEqual(['PROCEEDER_TEST_KEY'])
  })

  it('status is secret-free even with a fake key reference set', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    await service.updateSettings({ keyRefNames: ['sk-fake-SECRETVALUE-12345'] })
    const status = service.status()
    const json = JSON.stringify(status)
    expect(json).not.toContain('sk-fake-SECRETVALUE-12345')
    expect(json).not.toContain('keyRefNames')
    expect(status.state).toBe('idle')
    expect(status.mode).toBe('dry-run')
    expect(status.plannerRef).toBe('demo:scripted')
  })

  it('serializes concurrent settings patches so neither is lost', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    await Promise.all([
      service.updateSettings({ mode: 'drive' }),
      service.updateSettings({ confirmCountdownSeconds: 5 })
    ])
    // The in-memory cache must reflect the file too, not the pre-update values.
    await expect(service.getSettings()).resolves.toMatchObject({
      mode: 'drive',
      confirmCountdownSeconds: 5
    })
    const reopened = createProceederService({
      actuator: fakeActuator(),
      plannerFor: () => fakePlanner(['DONE "ok"']),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    const loaded = await reopened.loadSettings()
    expect(loaded.mode).toBe('drive')
    expect(loaded.confirmCountdownSeconds).toBe(5)
  })

  it('rejects invalid settings without touching the file', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    await expect(service.updateSettings({ mode: 'bogus' as never })).rejects.toMatchObject({
      code: 'proceeder/invalid-settings'
    })
    await expect(service.updateSettings({ confirmCountdownSeconds: 999 })).rejects.toMatchObject({
      code: 'proceeder/invalid-settings'
    })
    expect(existsSync(join(dir, 'settings.json'))).toBe(false)
  })
})

describe('ProceederService run', () => {
  it('runs dry-run end-to-end through fake ports without actuating', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, [
      'TYPE "hello world"',
      'CLICK 10 20',
      'DONE "finished the dry run"'
    ])
    const result = await service.run({ task: 'type hello and click', mode: 'dry-run', planner: 'demo:scripted' })
    expect(result.ok).toBe(true)
    expect(result.summary).toBe('finished the dry run')
    expect(result.mode).toBe('dry-run')
    expect(actuator.typed).toEqual([])
    expect(actuator.clicks).toBe(0)
    expect(result.steps.map((s) => s.outcome)).toEqual(['skipped', 'skipped', 'done'])
    expect(result.steps[0]?.detail).toContain('dry-run: would execute type')
    expect(result.framesSent).toBe(1)
    const status = service.status()
    expect(status.stepsRun).toBe(3)
    expect(status.journalEntries).toBeGreaterThanOrEqual(3)
    expect(status.state).toBe('done')
    const journal = await readFile(join(dir, 'journal.jsonl'), 'utf8')
    expect(journal.trim().split('\n')).toHaveLength(status.journalEntries)
    expect(journal).toContain('"hash"')
  })

  it('defaults to dry-run when no mode is given, and actuates in drive mode', async () => {
    const dir = await tempDir()
    const first = makeService(dir, ['TYPE "hello world"', 'DONE "defaulted"'])
    const defaulted = await first.service.run({ task: 'type hello', planner: 'demo:scripted' })
    expect(defaulted.mode).toBe('dry-run')
    expect(first.actuator.typed).toEqual([])

    const second = makeService(dir, ['TYPE "hello world"', 'DONE "drove"'])
    const drove = await second.service.run({ task: 'type hello', mode: 'drive', planner: 'demo:scripted' })
    expect(drove.ok).toBe(true)
    expect(second.actuator.typed).toEqual(['hello world'])
  })

  it('denies gated (send) typing when no confirmer is wired', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, ['TYPE "send the report to the team"', 'DONE "tried"'])
    const result = await service.run({ task: 'send it', mode: 'drive', planner: 'demo:scripted' })
    expect(result.ok).toBe(false)
    expect(actuator.typed).toEqual([])
    expect(result.steps[0]?.outcome).toBe('blocked')
    expect(result.steps[0]?.detail).toContain('confirmation-denied')
  })

  it('blocks payments in every mode even with an allow-all confirmer', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, ['TYPE "pay $50 now with card"', 'DONE "tried"'], {
      confirmer: { confirm: async () => true }
    })
    const result = await service.run({ task: 'pay', mode: 'drive', planner: 'demo:scripted' })
    expect(result.ok).toBe(false)
    expect(actuator.typed).toEqual([])
    expect(result.steps[0]?.outcome).toBe('blocked')
    expect(result.steps[0]?.detail).toContain('payments')
  })

  it('stops the run when the blocker (human takeover) is active', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, ['CLICK 5 5', 'DONE "clicked"'], {
      blocker: { blockReason: () => 'A person has control of the desktop.' }
    })
    const result = await service.run({ task: 'click', mode: 'drive', planner: 'demo:scripted' })
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('person has control')
    expect(actuator.clicks).toBe(0)
    expect(result.steps[0]?.outcome).toBe('blocked')
  })

  it('answers ASK lines through the decider', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['ASK "Is the save button visible?"', 'DONE "checked"'], {
      deciderFor: () => ({
        judge: async (question: string) => question.includes('save button')
      })
    })
    const result = await service.run({
      task: 'check then finish',
      mode: 'dry-run',
      planner: 'demo:scripted',
      decider: 'demo:judge'
    })
    expect(result.ok).toBe(true)
    expect(result.steps[0]?.label).toContain('ask')
    expect(result.steps[0]?.outcome).toBe('done')
    expect(result.steps[0]?.detail).toBe('decider-approved')
  })

  it('stop() is idempotent, including before any run', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    expect(service.stop()).toBe(false)
    expect(service.stop()).toBe(false)
    const result = await service.run({ task: 'finish', mode: 'dry-run', planner: 'demo:scripted' })
    expect(result.ok).toBe(true)
    expect(service.stop()).toBe(false)
  })

  it('refuses a second concurrent run instead of racing the first onto the actuator', async () => {
    const dir = await tempDir()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let plannerCalls = 0
    const actuator = fakeActuator()
    const service = new ProceederService({
      actuator,
      plannerFor: () => ({
        id: 'gated-planner',
        async *plan(): AsyncIterable<string> {
          plannerCalls += 1
          await gate
          yield 'CLICK 1 2\nDONE "ok"\n'
        }
      }),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    const first = service.run({ task: 'first', mode: 'drive', planner: 'demo:scripted' })
    await expect(
      service.run({ task: 'second', mode: 'drive', planner: 'demo:scripted' })
    ).rejects.toMatchObject({ code: 'proceeder/busy' })
    release()
    const result = await first
    expect(result.ok).toBe(true)
    expect(plannerCalls).toBe(1)
    expect(actuator.clicks).toBe(1)
  })

  it('stop() during run startup aborts the run before it actuates', async () => {
    const dir = await tempDir()
    const actuator = fakeActuator()
    const service = new ProceederService({
      actuator,
      plannerFor: () => fakePlanner(['CLICK 1 2', 'DONE "x"']),
      settingsPath: join(dir, 'settings.json'),
      journalFile: join(dir, 'journal.jsonl')
    })
    const pending = service.run({ task: 'click', mode: 'drive', planner: 'demo:scripted' })
    expect(service.stop()).toBe(true)
    const result = await pending
    expect(result.ok).toBe(false)
    expect(actuator.clicks).toBe(0)
  })

  it('records the run planner as the frame ledger destination, not a false local-only', async () => {
    const dir = await tempDir()
    const ledgerFile = join(dir, 'frames.jsonl')
    const { service } = makeService(dir, ['CLICK 1 2', 'DONE "ok"'], {
      privacy: { config: {}, ledgerFile }
    })
    const result = await service.run({ task: 'click', mode: 'drive', planner: 'demo:scripted' })
    expect(result.ok).toBe(true)
    const entries = (await readFile(ledgerFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { destination: string })
    expect(entries.length).toBeGreaterThan(0)
    for (const entry of entries) expect(entry.destination).toBe('demo:scripted')
  })

  it('blocks a run whose decider is remote under a local-only sensitivity policy', async () => {
    const dir = await tempDir()
    const { service, actuator } = makeService(dir, ['ASK "ok?"', 'DONE "x"'], {
      privacy: { config: { sensitivity: () => 'local-only' } },
      deciderFor: () => ({ judge: async () => true })
    })
    const result = await service.run({
      task: 'check the screen',
      mode: 'dry-run',
      planner: 'local:small',
      decider: 'openai:gpt'
    })
    expect(result.ok).toBe(false)
    expect(result.summary).toContain('openai:gpt')
    expect(actuator.calls).toEqual([])
  })

  it('observe() returns the frame and windows, saving the frame when asked', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    const observed = await service.observe({ saveDir: join(dir, 'computer') })
    expect(observed.frame.width).toBe(800)
    expect(observed.windows).toHaveLength(1)
    expect(observed.windows[0]?.title).toBe('Test Window')
    expect(observed.framePath).toBeTruthy()
    expect(existsSync(observed.framePath as string)).toBe(true)
  })
})

describe('ProceederService singleton', () => {
  it('getProceederService throws a typed error before init', () => {
    expect(() => getProceederService()).toThrow(proceederNotInitializedError())
    try {
      getProceederService()
    } catch (error) {
      expect(error).toMatchObject({ code: 'proceeder/not-initialized' })
    }
  })

  it('initProceederService installs exactly one instance and reset clears it', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'])
    expect(initProceederService(service)).toBe(service)
    expect(getProceederService()).toBe(service)
    const other = makeService(dir, ['DONE "ok"']).service
    expect(() => initProceederService(other)).toThrow(/already initialized/)
    resetProceederService()
    expect(() => getProceederService()).toThrow(/not initialized/)
  })
})

describe('ProceederService service-level onEvent', () => {
  it('forwards live run events to deps.onEvent and req.onEvent', async () => {
    const dir = await tempDir()
    const serviceEvents: string[] = []
    const reqEvents: string[] = []
    const { service } = makeService(dir, ['CLICK 10 20', 'DONE "done"'], {
      onEvent: (event) => serviceEvents.push(event.type)
    })
    const result = await service.run({
      task: 'click once',
      mode: 'dry-run',
      onEvent: (event) => reqEvents.push(event.type)
    })
    expect(result.ok).toBe(true)
    expect(serviceEvents).toContain('state')
    expect(serviceEvents).toContain('step')
    expect(serviceEvents).toContain('done')
    expect(serviceEvents).toEqual(reqEvents)
  })

  it('isolates throwing service-level onEvent listeners without failing the run', async () => {
    const dir = await tempDir()
    const { service } = makeService(dir, ['DONE "ok"'], {
      onEvent: () => {
        throw new Error('listener boom')
      }
    })
    const result = await service.run({ task: 'safe run', mode: 'dry-run' })
    expect(result.ok).toBe(true)
  })
})
