import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { ChildProcess, SpawnOptions } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }))

// Capture the real spawn boundary without downloading or starting a browser.
vi.mock('node:child_process', () => ({ spawn: spawnMock }))

import { installPlaywrightBrowsers } from './automation'
import { installSearchBrowserRuntime } from './searchBrowser'
import { launchEgoLiteInstaller, runEgo } from './egoLite'
import { nodeRunner } from './launch'

const BASE_ENV_KEYS = [
  'PATH',
  'Path',
  'PATHEXT',
  'SystemRoot',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'ComSpec',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOME',
  'LANG',
  'LC_ALL',
  'TERM',
  'SHELL'
]

const FORBIDDEN_ENV = {
  OPENAI_API_KEY: 'canary-openai-key',
  GITHUB_TOKEN: 'canary-github-token',
  AWS_ACCESS_KEY_ID: 'canary-aws-key-id',
  AWS_SECRET_ACCESS_KEY: 'canary-aws-secret',
  AWS_SESSION_TOKEN: 'canary-aws-session-token',
  AZURE_CLIENT_ID: 'canary-azure-client',
  AZURE_CLIENT_SECRET: 'canary-azure-secret',
  AZURE_TENANT_ID: 'canary-azure-tenant',
  HTTP_PROXY: 'http://canary-user:canary-password@proxy.example',
  HTTPS_PROXY: 'http://canary-user:canary-password@proxy.example',
  NODE_OPTIONS: '--max-old-space-size=64 --max-semi-space-size=1',
  ELECTRON_RUN_AS_NODE: 'ambient-value-must-not-win',
  LD_PRELOAD: 'canary-preload.so',
  LD_LIBRARY_PATH: 'canary-library-path',
  DYLD_INSERT_LIBRARIES: 'canary-dylib',
  DYLD_LIBRARY_PATH: 'canary-dylib-path',
  NODE_PATH: 'canary-node-path',
  UNRELATED_SETTING: 'not-required-by-a-browser-tool'
} as const

function capturedEnv(index = 0): NodeJS.ProcessEnv {
  const call = spawnMock.mock.calls[index]
  expect(call, 'a browser tool must reach the spawn boundary').toBeDefined()
  const options = call?.[2] as SpawnOptions | undefined
  expect(options?.env, 'every browser spawn must provide an explicit environment').toBeDefined()
  return options?.env ?? {}
}

function expectMinimalEnv(env: NodeJS.ProcessEnv, additions: readonly string[] = []): void {
  const allowed = new Set([...BASE_ENV_KEYS, ...additions])
  expect(Object.keys(env).filter((key) => !allowed.has(key))).toEqual([])
  for (const name of Object.keys(FORBIDDEN_ENV)) {
    expect(env[name], `${name} must not reach a browser subprocess`).toBeUndefined()
  }
}

describe('browser subprocess environment', () => {
  let temp: string

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'si-browser-env-'))
    spawnMock.mockReset()
    spawnMock.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: vi.fn(),
        unref: vi.fn()
      }) as unknown as ChildProcess
      queueMicrotask(() => child.emit('close', 0))
      return child
    })
    vi.stubEnv('SELFIMPULSE_BROWSERS_DIR', join(temp, 'browsers'))
    vi.stubEnv('PLAYWRIGHT_BROWSERS_PATH', join(temp, 'playwright-browsers'))
    vi.stubEnv('CAMOUFOX_INSTALL_DIR', join(temp, 'camoufox-runtime'))
    for (const [name, value] of Object.entries(FORBIDDEN_ENV)) vi.stubEnv(name, value)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(temp, { recursive: true, force: true })
  })

  it('captures a minimal Playwright installer environment with only its reviewed cache path', async () => {
    await installPlaywrightBrowsers()

    expect(spawnMock).toHaveBeenCalledTimes(1)
    const env = capturedEnv()
    expectMinimalEnv(env, ['PLAYWRIGHT_BROWSERS_PATH'])
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.PLAYWRIGHT_BROWSERS_PATH).toBe(join(temp, 'playwright-browsers'))
  })

  it('captures a minimal Camoufox installer environment with only its reviewed install directory', async () => {
    await installSearchBrowserRuntime()

    expect(spawnMock).toHaveBeenCalledTimes(1)
    const env = capturedEnv()
    expectMinimalEnv(env, ['CAMOUFOX_INSTALL_DIR'])
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.CAMOUFOX_INSTALL_DIR).toBe(join(temp, 'camoufox-runtime'))
  })

  it('captures a minimal environment for a directly executable credentials browser', async () => {
    const binDir = join(temp, 'bin')
    mkdirSync(binDir, { recursive: true })
    const executable = join(binDir, process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser')
    writeFileSync(executable, '')
    vi.stubEnv('PATH', [binDir, process.env.PATH].filter(Boolean).join(delimiter))

    const result = await runEgo({ args: ['--version'], timeoutMs: 1000 })

    expect(result.ok).toBe(true)
    expect(spawnMock).toHaveBeenCalledTimes(1)
    const env = capturedEnv()
    expectMinimalEnv(env)
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it.runIf(process.platform === 'win32')('captures a minimal environment for a credentials JavaScript shim', async () => {
    const binDir = join(temp, 'shim-bin')
    const entry = join(binDir, 'node_modules', 'ego', 'dist', 'cli.js')
    mkdirSync(join(binDir, 'node_modules', 'ego', 'dist'), { recursive: true })
    writeFileSync(entry, '')
    writeFileSync(
      join(binDir, 'ego-browser.cmd'),
      '@ECHO off\r\n"%_prog%" "%dp0%\\node_modules\\ego\\dist\\cli.js" %*\r\n'
    )
    vi.stubEnv('PATH', binDir)

    const result = await runEgo({ args: ['--version'], timeoutMs: 1000 })

    expect(result.ok).toBe(true)
    const env = capturedEnv()
    expectMinimalEnv(env)
    // The shim's entrypoint runs under a resolved Node runtime, so no Electron
    // Node flag is needed or allowed here.
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('captures a minimal environment when opening the downloaded credentials installer', () => {
    const installer = join(temp, 'egoliteSetup.exe')
    writeFileSync(installer, '')

    expect(launchEgoLiteInstaller(installer)).toBe(installer)

    const env = capturedEnv()
    expectMinimalEnv(env)
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
  })

  it('ignores unreviewed additions and never passes the ambient Electron Node flag through', () => {
    const run = nodeRunner(['-e', ''], {
      CAMOUFOX_INSTALL_DIR: join(temp, 'reviewed-runtime'),
      OPENAI_API_KEY: 'injected-key',
      NODE_OPTIONS: '--require injected.js',
      LD_PRELOAD: 'injected.so'
    })
    spawnMock(run.command, run.args, { env: run.env, shell: false })

    const env = capturedEnv()
    expectMinimalEnv(env, ['CAMOUFOX_INSTALL_DIR'])
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.CAMOUFOX_INSTALL_DIR).toBe(join(temp, 'reviewed-runtime'))
  })
})
