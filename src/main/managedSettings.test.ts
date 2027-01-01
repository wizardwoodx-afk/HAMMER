import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { app } from 'electron'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PublicSettings } from '@shared/types'
import { applyManagedPolicy, loadManagedPolicy } from './managedSettings'

let dir: string
let file: string

function baseSettings(): PublicSettings {
  return {
    providers: [],
    mcpServers: [
      { id: 'alpha-id', name: 'Alpha', command: '', url: 'https://alpha.example/mcp', enabled: true },
      { id: 'beta-id', name: 'Beta', command: 'npx', enabled: true }
    ],
    connectors: { hasKey: false, enabled: true, toolkits: [], userId: 'u' },
    channels: [],
    defaultPermissionMode: 'manual',
    engineMode: 'engine',
    customInstructions: '',
    allowShell: true,
    dailyTokenCap: 5000,
    onboardingComplete: true,
    agentName: 'Nova',
    governance: { defaultRole: 'executor', custom: { capabilities: [], maxRisk: 'high', toolDenylist: [], toolAllowlist: [] } }
  } as unknown as PublicSettings
}

beforeEach(async () => {
  dir = await fs.mkdtemp(join(tmpdir(), 'si-managed-'))
  file = join(dir, 'managed-settings.json')
  process.env['SELFIMPULSE_MANAGED_SETTINGS'] = file
})

afterEach(async () => {
  delete process.env['SELFIMPULSE_MANAGED_SETTINGS']
  ;(app as unknown as { isPackaged: boolean }).isPackaged = false
  await fs.rm(dir, { recursive: true, force: true })
})

describe('managed settings policy', () => {
  it('treats an absent policy file as no policy', () => {
    expect(loadManagedPolicy()).toBeNull()
    expect(applyManagedPolicy(baseSettings()).managed).toBeUndefined()
  })

  it('treats a malformed policy file as no policy', async () => {
    await fs.writeFile(file, '{ not json', 'utf8')
    expect(loadManagedPolicy()).toBeNull()
  })

  it('overlays values, locks keys, and filters MCP servers to the allowlist', async () => {
    await fs.writeFile(
      file,
      JSON.stringify({ allowShell: false, dailyTokenCap: 200000, mcpAllowlist: ['Beta', 'https://alpha.example/mcp'] }),
      'utf8'
    )
    const policy = loadManagedPolicy()
    expect(policy?.lockedKeys).toEqual(['allowShell', 'dailyTokenCap', 'mcpAllowlist'])

    const applied = applyManagedPolicy(baseSettings())
    expect(applied.allowShell).toBe(false)
    expect(applied.dailyTokenCap).toBe(200000)
    expect(applied.mcpServers.map((server) => server.name)).toEqual(['Alpha', 'Beta'])
  })

  it('ignores unknown and invalid policy fields', async () => {
    await fs.writeFile(file, JSON.stringify({ allowShell: 'yes', agentName: 'Hacked', bogus: 1 }), 'utf8')
    expect(loadManagedPolicy()).toBeNull()
  })

  it('ignores the dev env override once the app is packaged', async () => {
    await fs.writeFile(file, JSON.stringify({ allowShell: false }), 'utf8')
    ;(app as unknown as { isPackaged: boolean }).isPackaged = true
    expect(loadManagedPolicy()).toBeNull()
  })

  it('denies instead of going unmanaged when an existing policy file cannot be read', async () => {
    /* A directory stats fine but cannot be read as a file. */
    await fs.mkdir(file)
    const policy = loadManagedPolicy()
    expect(policy).not.toBeNull()
    expect(policy?.allowShell).toBe(false)
    expect(policy?.mcpAllowlist).toEqual([])

    const applied = applyManagedPolicy(baseSettings())
    expect(applied.allowShell).toBe(false)
    expect(applied.mcpServers).toEqual([])
  })

  it('keeps the last readable policy when the file becomes unreadable', async () => {
    await fs.writeFile(file, JSON.stringify({ allowShell: false, dailyTokenCap: 1000 }), 'utf8')
    expect(loadManagedPolicy()?.dailyTokenCap).toBe(1000)

    await fs.rm(file)
    await fs.mkdir(file)
    const kept = loadManagedPolicy()
    expect(kept?.allowShell).toBe(false)
    expect(kept?.dailyTokenCap).toBe(1000)
  })
})
