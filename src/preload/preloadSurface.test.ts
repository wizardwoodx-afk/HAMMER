/**
 * C010 — the renderer's bridge is a fixed list, not an open door.
 *
 * The audit counted a large preload surface and worried about which channels a
 * compromised renderer could reach. What matters is not the number of methods
 * but whether the bridge can reach a channel that was never declared:
 *
 *   - the bridge must expose exactly one namespace, with no raw `ipcRenderer`
 *     and no generic `invoke(channel, ...)` passthrough;
 *   - every `invoke` must name a declared constant, so a new channel cannot be
 *     reached by building a string at runtime and the catalog stays the single
 *     source of truth.
 *
 * This is a source-level test, like the registration-surface test: it reads the
 * shipped preload, so it fails if the shape changes rather than at runtime.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')

describe('the preload bridge', () => {
  it('exposes exactly one namespace', () => {
    const exposes = source.match(/exposeInMainWorld\(/g) ?? []
    expect(exposes).toHaveLength(1)
    expect(source).toContain("exposeInMainWorld('selfimpulse', api)")
  })

  it('never hands the renderer a raw ipcRenderer or a generic invoke', () => {
    // The one deliberate sync call is the Home handshake (the preload
    // pins its API version before renderer code runs). Nothing else may use
    // `sendSync`: it blocks the renderer's main thread.
    const sendSyncs = source.match(/ipcRenderer\.sendSync\([^)]*\)/g) ?? []
    expect(sendSyncs, 'the only sync call may be the Home handshake').toEqual([
      'ipcRenderer.sendSync(COTHINK_IPC.appInfo)'
    ])
    // Strip the import and the sanctioned calls; anything named `ipcRenderer`
    // left over is being exposed rather than used.
    const stripped = source
      .replace(/import\s*\{[^}]*\}\s*from\s*'electron'/g, '')
      .replace(/ipcRenderer\.(?:invoke|on|removeListener|sendSync)\(/g, '')
    expect(stripped).not.toMatch(/\bipcRenderer\b/)
    // `invoke:` as an object property is a generic caller; `invoke(` is fine.
    expect(source).not.toMatch(/\binvoke\s*:\s*/)
    // A bare `invoke(variable)` would let the renderer choose the channel.
    expect(source).not.toMatch(/invoke\(\s*[A-Za-z_$][\w$]*\s*[,)]/)
  })

  it('names a declared constant on every invoke', () => {
    const calls = source.match(/ipcRenderer\.invoke\(/g) ?? []
    expect(calls.length).toBeGreaterThan(250)
    const constant = /ipcRenderer\.invoke\(\s*[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+\s*[,)]/g
    const declared = source.match(constant) ?? []
    expect(
      declared.length,
      'every invoke must use a namespaced constant such as IPC.channel or AUDIT_IPC.channel'
    ).toBe(calls.length)
  })

  it('sends the directory listing as one validated object', () => {
    expect(source).toContain('ipcRenderer.invoke(IPC.fsListDirectory, { taskId, relPath })')
  })

  it('exposes no other electron primitives', () => {
    // Anything else from `electron` reaching the renderer is a new door.
    expect(source).not.toMatch(/\b(webContents|session|app|BrowserWindow|dialog|shell)\b\s*:/)
  })

  it('declares the sovereign bridge as fixed per-channel methods, never a generic caller', () => {
    // The ambient type is what a future edit copies from: it must not
    // advertise a channel-choosing method the preload deliberately lacks.
    const types = readFileSync(join(process.cwd(), 'src/preload/index.d.ts'), 'utf8')
    expect(types).not.toMatch(/\binvoke\s*[:(]/)
    expect(types).toContain('SovereignBridge')
  })

  it('resolves a Home channel only as an own property of the contract', () => {
    // A runtime string like `constructor` must not resolve an inherited member.
    expect(source).toContain('Object.hasOwn(IpcRequestSchemas, channel)')
  })
})