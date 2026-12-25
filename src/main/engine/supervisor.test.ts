import { describe, expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'

const testRoot = join(tmpdir(), `engine-supervisor-test-${Math.random().toString(36).slice(2)}`)
vi.mock('../paths', () => ({
  getPaths: () => ({ root: testRoot })
}))

let capturedSpawnEnv: Record<string, string | undefined> | undefined

vi.mock('node:child_process', () => ({
  spawn: vi.fn((_cmd: string, _args: string[], options?: { env?: Record<string, string | undefined> }) => {
    capturedSpawnEnv = options?.env
    const fakeChild = {
      exitCode: null,
      stdout: { setEncoding: vi.fn(), on: vi.fn() },
      stderr: { setEncoding: vi.fn(), on: vi.fn() },
      on: vi.fn(),
      once: vi.fn(),
      kill: vi.fn()
    }
    return fakeChild
  })
}))

vi.mock('./client', () => ({
  EngineClient: class {
    health = vi.fn(async () => true)
    startStream = vi.fn()
    close = vi.fn()
  }
}))

vi.mock('node:net', () => ({
  createServer: () => ({
    unref: vi.fn(),
    on: vi.fn(),
    listen: vi.fn((_port: number, _host: string, cb: () => void) => cb()),
    address: () => ({ port: 49152 }),
    close: vi.fn((cb: () => void) => cb())
  })
}))

import { engineSupervisor } from './supervisor'

describe('engine supervisor launch isolation', () => {
  it('isolates Windows user/app directories and applies SelfImpulse environment variables', async () => {
    /* The supervisor refuses to spawn a binary that is not there (it would
       otherwise wait the full 30s health deadline for a process that never
       starts), so the fake engine has to exist on disk for this test to reach
       the spawn at all. */
    const fakeEngine = join(testRoot, 'fake-selfimpulse-engine.exe')
    mkdirSync(testRoot, { recursive: true })
    writeFileSync(fakeEngine, 'not a real binary')
    process.env.SELFIMPULSE_ENGINE_BIN = fakeEngine
    process.env.USER_SOME_ENV = 'keep-me'

    try {
      await engineSupervisor.start({
        config: { providers: {} },
        env: { CUSTOM_PARAM: 'test-value' },
        providerCount: 1
      })

      expect(capturedSpawnEnv).toBeDefined()
      // Preserves normal env vars
      expect(capturedSpawnEnv!.USER_SOME_ENV).toBe('keep-me')
      // Custom params passed
      expect(capturedSpawnEnv!.CUSTOM_PARAM).toBe('test-value')

      // Windows home & appdata isolation
      const expectedEngineRoot = join(testRoot, 'engine')
      expect(capturedSpawnEnv!.USERPROFILE).toBe(join(expectedEngineRoot, 'home'))
      expect(capturedSpawnEnv!.HOME).toBe(join(expectedEngineRoot, 'home'))
      expect(capturedSpawnEnv!.APPDATA).toBe(join(expectedEngineRoot, 'appdata'))
      expect(capturedSpawnEnv!.LOCALAPPDATA).toBe(join(expectedEngineRoot, 'localappdata'))

      // SelfImpulse config & cache directories
      expect(capturedSpawnEnv!.SELFIMPULSE_CONFIG_DIR).toBe(join(expectedEngineRoot, 'config'))
      expect(capturedSpawnEnv!.SELFIMPULSE_DATA_DIR).toBe(join(expectedEngineRoot, 'data'))
      expect(capturedSpawnEnv!.SELFIMPULSE_CACHE_DIR).toBe(join(expectedEngineRoot, 'cache'))
      expect(capturedSpawnEnv!.SELFIMPULSE_STATE_DIR).toBe(join(expectedEngineRoot, 'state'))

      // Security variables
      expect(capturedSpawnEnv!.SELFIMPULSE_PASSWORD).toBeDefined()
      expect(capturedSpawnEnv!.SELFIMPULSE_DISABLE_AUTOUPDATE).toBe('1')
    } finally {
      delete process.env.SELFIMPULSE_ENGINE_BIN
      delete process.env.USER_SOME_ENV
      await engineSupervisor.stop()
      rmSync(fakeEngine, { force: true })
    }
  })

  /* The engine is optional. When it is missing the supervisor must say so
     immediately — not spawn a doomed child and make the user wait 30 seconds for
     a health deadline that can never be met. */
  it('fails fast with a plain-language error when the engine binary is absent', async () => {
    const missing = join(testRoot, 'definitely-not-here.exe')
    process.env.SELFIMPULSE_ENGINE_BIN = missing

    try {
      const started = Date.now()
      await expect(
        engineSupervisor.start({
          config: { providers: {} },
          env: {},
          providerCount: 1
        })
      ).rejects.toThrow(/not installed/i)
      expect(Date.now() - started).toBeLessThan(5_000)
      expect(engineSupervisor.status().state).toBe('error')
    } finally {
      delete process.env.SELFIMPULSE_ENGINE_BIN
    }
  })
})
