import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app } from 'electron'
import { NODE_RUNTIME_UNAVAILABLE, requireNodeRuntime, resolveNodeRuntime } from './nodeRuntime'

// The resolver reads process.versions.electron, process.resourcesPath and
// app.isPackaged to tell a development Electron binary (which still honours
// ELECTRON_RUN_AS_NODE) from a packaged one (whose fuse is removed).
const proc = process as unknown as {
  versions: Record<string, string | undefined>
  resourcesPath?: string
}
const appState = app as unknown as { isPackaged: boolean }

const nodeFileName = process.platform === 'win32' ? 'node.exe' : 'node'

describe('node runtime resolution', () => {
  let temp: string
  let originalResourcesPath: string | undefined

  function fakeElectron(packaged: boolean): void {
    proc.versions.electron = '44.0.0'
    appState.isPackaged = packaged
  }

  beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), 'si-node-runtime-'))
    originalResourcesPath = proc.resourcesPath
    Reflect.deleteProperty(proc, 'resourcesPath')
    Reflect.deleteProperty(proc.versions, 'electron')
    appState.isPackaged = false
    // An ambient override would win everywhere and mask what is being tested.
    vi.stubEnv('SELFIMPULSE_NODE_BIN', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    Reflect.deleteProperty(proc.versions, 'electron')
    if (originalResourcesPath === undefined) Reflect.deleteProperty(proc, 'resourcesPath')
    else proc.resourcesPath = originalResourcesPath
    appState.isPackaged = false
    rmSync(temp, { recursive: true, force: true })
  })

  it('uses the current process binary when it already is Node', () => {
    expect(resolveNodeRuntime()).toEqual({ command: process.execPath, env: {} })
  })

  it('keeps the Electron-as-Node runner in a development tree', () => {
    fakeElectron(false)
    expect(resolveNodeRuntime()).toEqual({
      command: process.execPath,
      env: { ELECTRON_RUN_AS_NODE: '1' }
    })
  })

  it('prefers the node binary bundled in the app resources in a packaged build', () => {
    fakeElectron(true)
    const resources = join(temp, 'resources')
    mkdirSync(join(resources, 'node'), { recursive: true })
    const bundled = join(resources, 'node', nodeFileName)
    writeFileSync(bundled, '')
    proc.resourcesPath = resources
    expect(resolveNodeRuntime()).toEqual({ command: bundled, env: {} })
  })

  it('falls back to a node on the PATH in a packaged build', () => {
    fakeElectron(true)
    const binDir = join(temp, 'bin')
    mkdirSync(binDir, { recursive: true })
    const onPath = join(binDir, nodeFileName)
    writeFileSync(onPath, '')
    proc.resourcesPath = join(temp, 'resources')
    vi.stubEnv('PATH', binDir)
    expect(resolveNodeRuntime()).toEqual({ command: onPath, env: {} })
  })

  it('honours SELFIMPULSE_NODE_BIN in a development tree', () => {
    fakeElectron(false)
    const override = join(temp, 'custom-node')
    writeFileSync(override, '')
    vi.stubEnv('SELFIMPULSE_NODE_BIN', override)
    expect(resolveNodeRuntime()).toEqual({ command: override, env: {} })
  })

  it('ignores SELFIMPULSE_NODE_BIN in a packaged build — the launch env never chooses code', () => {
    fakeElectron(true)
    const override = join(temp, 'custom-node')
    writeFileSync(override, '')
    vi.stubEnv('SELFIMPULSE_NODE_BIN', override)
    const resources = join(temp, 'resources')
    mkdirSync(join(resources, 'node'), { recursive: true })
    const bundled = join(resources, 'node', nodeFileName)
    writeFileSync(bundled, '')
    proc.resourcesPath = resources
    expect(resolveNodeRuntime()).toEqual({ command: bundled, env: {} })
  })

  it('reports null and throws a clear error when no runtime resolves in a packaged build', () => {
    fakeElectron(true)
    proc.resourcesPath = join(temp, 'resources')
    vi.stubEnv('PATH', '')
    expect(resolveNodeRuntime()).toBeNull()
    expect(() => requireNodeRuntime()).toThrow(NODE_RUNTIME_UNAVAILABLE)
  })
})
