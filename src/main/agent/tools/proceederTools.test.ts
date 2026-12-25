import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { proceederTools, proceederObserveTool, proceederRunTool, proceederStatusTool, proceederStopTool } from './proceederTools'
import type { ToolContext } from './types'
import {
  ProceederService,
  initProceederService,
  resetProceederService
} from '../../services/proceeder'
import type { ActuatorPort, PlannerProvider, ScreenFrame } from '@shared/proceeder/core'

const tempDirs: string[] = []

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'proceeder-tools-test-'))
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
  typed: string[]
  clicks: number
}

function fakeActuator(): FakeActuator {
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
    typed,
    get clicks() {
      return clicks
    },
    screenshot: async () => frame(),
    windows: async () => [{ title: 'Test Window', pid: 123, x: 0, y: 0, w: 800, h: 600 }],
    focusWindow: async () => undefined,
    click: async () => {
      clicks += 1
    },
    type: async (text) => {
      typed.push(text)
    },
    hotkey: async () => undefined,
    scroll: async () => undefined,
    drag: async () => undefined,
    movePointer: async () => undefined,
    pointerPosition: async () => ({ x: 1, y: 2 }),
    invokeByName: async () => false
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

async function initFakeService(lines: string[]): Promise<{ actuator: FakeActuator; service: ProceederService }> {
  const dir = await tempDir()
  const actuator = fakeActuator()
  const service = new ProceederService({
    actuator,
    plannerFor: () => fakePlanner(lines),
    settingsPath: join(dir, 'settings.json'),
    journalFile: join(dir, 'journal.jsonl')
  })
  initProceederService(service)
  return { actuator, service }
}

function fakeCtx(workspace: string): { ctx: ToolContext; artifacts: string[]; plans: string[] } {
  const artifacts: string[] = []
  const plans: string[] = []
  const ctx: ToolContext = {
    task: { id: 'task-1' },
    workspace,
    roots: [workspace],
    addArtifact: async (absPath) => {
      artifacts.push(absPath)
      return { id: 'art-1', name: 'screen.png', relPath: 'computer/screen-test.png', kind: 'image', size: 3, createdAt: new Date().toISOString() }
    },
    toast: () => undefined,
    setPlan: (steps) => {
      plans.push(...steps)
    }
  }
  return { ctx, artifacts, plans }
}

describe('proceeder tools metadata', () => {
  it('registers all four tools with the required risk/approval shape', () => {
    expect(proceederTools.map((t) => t.name)).toEqual([
      'proceeder_run',
      'proceeder_observe',
      'proceeder_stop',
      'proceeder_status'
    ])
    expect(proceederRunTool.sideEffect).toBe('execute')
    expect(proceederRunTool.risk).toBe('high')
    expect(proceederRunTool.approval).toBe('always')
    expect(proceederRunTool.description).toMatch(/dry-run/i)
    expect(proceederRunTool.description).toMatch(/confirmation is required/i)
    expect(proceederObserveTool.sideEffect).toBe('read')
    expect(proceederObserveTool.approval).toBe('never')
    expect(proceederStatusTool.sideEffect).toBe('read')
  })
})

describe('proceeder tools behavior', () => {
  it('proceeder_run defaults to dry-run and actuates nothing', async () => {
    const { actuator } = await initFakeService(['TYPE "hello world"', 'DONE "typed (would be)"'])
    const workspace = await tempDir()
    const { ctx, plans } = fakeCtx(workspace)
    const result = await proceederRunTool.execute({ task: 'type hello world' }, ctx)
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('dry-run')
    expect(result.content).toContain('would execute')
    expect(actuator.typed).toEqual([])
    expect(plans.length).toBe(1)
  })

  it('proceeder_run actuates only when mode is explicit', async () => {
    const { actuator } = await initFakeService(['TYPE "hello world"', 'DONE "typed"'])
    const workspace = await tempDir()
    const { ctx } = fakeCtx(workspace)
    const result = await proceederRunTool.execute({ task: 'type hello world', mode: 'drive' }, ctx)
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('drive')
    expect(actuator.typed).toEqual(['hello world'])
  })

  it('proceeder_observe saves via the workspace and registers an artifact', async () => {
    await initFakeService(['DONE "ok"'])
    const workspace = await tempDir()
    const { ctx, artifacts } = fakeCtx(workspace)
    const result = await proceederObserveTool.execute({ question: 'is the editor open?' }, ctx)
    expect(result.isError).toBeFalsy()
    expect(result.content).toContain('Test Window')
    expect(result.content).toContain('computer/screen-test.png')
    expect(result.content).toContain('is the editor open?')
    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]).toContain(join('computer'))
    expect(existsSync(artifacts[0] as string)).toBe(true)
    expect(result.imagePath).toBe(artifacts[0])
  })

  it('proceeder_status is secret-free', async () => {
    const { service } = await initFakeService(['DONE "ok"'])
    await service.updateSettings({ keyRefNames: ['sk-fake-SECRETVALUE-999'] })
    const workspace = await tempDir()
    const { ctx } = fakeCtx(workspace)
    const result = await proceederStatusTool.execute({}, ctx)
    expect(result.isError).toBeFalsy()
    expect(result.content).not.toContain('sk-fake-SECRETVALUE-999')
    const parsed = JSON.parse(result.content) as Record<string, unknown>
    expect(parsed.state).toBe('idle')
    expect(parsed.mode).toBe('dry-run')
    expect(parsed.stepsRun).toBe(0)
  })

  it('proceeder_stop is idempotent when idle', async () => {
    await initFakeService(['DONE "ok"'])
    const workspace = await tempDir()
    const { ctx } = fakeCtx(workspace)
    const first = await proceederStopTool.execute({}, ctx)
    const second = await proceederStopTool.execute({}, ctx)
    expect(first.content).toMatch(/no run was in progress/i)
    expect(second.content).toMatch(/no run was in progress/i)
  })

  it('surfaces an uninitialized service as a tool error, never a crash', async () => {
    resetProceederService()
    const workspace = await tempDir()
    const { ctx } = fakeCtx(workspace)
    const status = await proceederStatusTool.execute({}, ctx)
    expect(status.isError).toBe(true)
    expect(status.content).toMatch(/not initialized/i)
    const run = await proceederRunTool.execute({ task: 'anything' }, ctx)
    expect(run.isError).toBe(true)
    expect(run.content).toMatch(/not initialized/i)
    const observe = await proceederObserveTool.execute({}, ctx)
    expect(observe.isError).toBe(true)
  })
})
