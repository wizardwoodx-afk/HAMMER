import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { FuseV1Options } from '@electron/fuses'
import { FUSE_POLICY, fuseWireSummary, changedFuses } from './afterPack.mjs'

const fuseName = (rawIndex) => FuseV1Options[Number(rawIndex)]

describe('the fuse policy table', () => {
  it('keys are fuse indices and every one names a real fuse', () => {
    for (const rawIndex of Object.keys(FUSE_POLICY)) {
      expect(Number(rawIndex)).toBeGreaterThan(-1)
      expect(fuseName(rawIndex)).toBeTypeOf('string')
    }
    expect(Object.keys(FUSE_POLICY).length).toBe(8)
    expect(new Set(Object.keys(FUSE_POLICY).map(fuseName)).size).toBe(8)
  })

  it('the hardening fuses are all set to their production hardened values', () => {
    expect(FUSE_POLICY[FuseV1Options.RunAsNode]).toBe(false)
    expect(FUSE_POLICY[FuseV1Options.EnableNodeOptionsEnvironmentVariable]).toBe(false)
    expect(FUSE_POLICY[FuseV1Options.EnableNodeCliInspectArguments]).toBe(false)
    expect(FUSE_POLICY[FuseV1Options.OnlyLoadAppFromAsar]).toBe(true)
    expect(FUSE_POLICY[FuseV1Options.EnableEmbeddedAsarIntegrityValidation]).toBe(true)
    expect(FUSE_POLICY[FuseV1Options.GrantFileProtocolExtraPrivileges]).toBe(false)
    expect(FUSE_POLICY[FuseV1Options.EnableCookieEncryption]).toBe(true)
    expect(FUSE_POLICY[FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]).toBe(false)
  })
})

describe('the app:// custom protocol renderer load', () => {
  it('loads the desktop renderer via app://selfimpulse/ so GrantFileProtocolExtraPrivileges stays disabled', () => {
    const windowSrc = readFileSync(join(process.cwd(), 'src/main/window.ts'), 'utf8')
    expect(windowSrc).toContain('app://selfimpulse/index.html')
    expect(FUSE_POLICY[FuseV1Options.GrantFileProtocolExtraPrivileges]).toBe(false)
  })
})

describe('fuse summary helpers', () => {
  it('summarizes a fuse wire buffer and counts changed fuses by name', () => {
    const wire = Buffer.alloc(8, 48) // '0'
    wire[FuseV1Options.EnableCookieEncryption] = 49 // '1'
    wire[FuseV1Options.OnlyLoadAppFromAsar] = 49
    wire[FuseV1Options.EnableEmbeddedAsarIntegrityValidation] = 49
    const summary = fuseWireSummary(wire)
    expect(summary.RunAsNode).toBe(false)
    expect(summary.GrantFileProtocolExtraPrivileges).toBe(false)
    expect(summary.EnableCookieEncryption).toBe(true)
    expect(changedFuses({ ...summary, RunAsNode: true }, summary)).toEqual(['RunAsNode'])
  })
})
