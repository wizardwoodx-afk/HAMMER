import { describe, expect, it } from 'vitest'
import { ManualClock } from '../security/clock'
import { SecurityShell, vaultService, type SecretStoreLike } from './securityShell'
import { createSecurityIpcRegistry, type SecurityIpcRegistry } from './ipcRegistry'
import {
  SECURITY_SHELL_CHANNELS,
  SECURITY_SHELL_IPC,
  SECURITY_SHELL_IPC_SPECS,
  SECURITY_SHELL_UNLOCK_REQUIRED,
  bindSecurityShellHandlers,
  describeSecurityShellChannels,
  validateSecurityShellPlan,
  type SecurityShellHandlerDeps
} from './ipcPlan'
import { APP_CSP, ELECTRON_FUSE_PLAN, HARDENED_WEB_PREFERENCES } from './bootPlan'
import type { LockTimerHost } from './appLock'

const silentTimer: LockTimerHost = {
  setInterval: () => ({ unref: () => undefined }),
  clearInterval: () => undefined
}

const sender = { sender: 'main-frame' }

function fakeVault(): SecretStoreLike {
  const entries = new Map<string, string>()
  return {
    init: async () => undefined,
    get: async (key) => entries.get(key) ?? null,
    set: async (key, secret) => {
      entries.set(key, secret)
    },
    delete: async (key) => entries.delete(key),
    has: async (key) => entries.has(key),
    list: async () => [...entries.keys()].map((key) => ({ key, updatedAt: '2026-01-01T00:00:00.000Z' })),
    status: () => ({ unlocked: true, entries: entries.size, backend: 'test' })
  }
}

function harness(deps: SecurityShellHandlerDeps = {}) {
  const clock = new ManualClock(1_000)
  const vault = fakeVault()
  const shell = new SecurityShell({
    services: [vaultService(vault)],
    vault,
    clock,
    timer: silentTimer
  })
  const registry: SecurityIpcRegistry = createSecurityIpcRegistry({
    isUnlocked: () => shell.isUnlocked,
    isTrustedSender: () => true,
    clock
  })
  registry.registerAll(SECURITY_SHELL_IPC_SPECS)
  bindSecurityShellHandlers(registry, shell, deps)
  return { clock, vault, shell, registry }
}

describe('security shell plan', () => {
  it('is internally consistent: 13 channels, 12 invoke, 1 push, 6 unlock-gated', () => {
    expect(validateSecurityShellPlan()).toEqual({
      channels: 13,
      invoke: 12,
      push: 1,
      unlockRequired: 6
    })
  })

  it('derives the unlock-required set from the declarations', () => {
    expect([...SECURITY_SHELL_UNLOCK_REQUIRED].sort()).toEqual(
      [
        SECURITY_SHELL_IPC.vaultHas,
        SECURITY_SHELL_IPC.vaultList,
        SECURITY_SHELL_IPC.vaultSet,
        SECURITY_SHELL_IPC.vaultDelete,
        SECURITY_SHELL_IPC.auditTail,
        SECURITY_SHELL_IPC.policyCheck
      ].sort()
    )
    expect(SECURITY_SHELL_UNLOCK_REQUIRED.has(SECURITY_SHELL_IPC.unlock)).toBe(false)
    expect(SECURITY_SHELL_UNLOCK_REQUIRED.has(SECURITY_SHELL_IPC.lockChanged)).toBe(false)
  })

  it('declares every name in the channel map exactly once', () => {
    const declared = SECURITY_SHELL_IPC_SPECS.map((spec) => spec.channel)
    expect(new Set(declared).size).toBe(declared.length)
    expect([...declared].sort()).toEqual(Object.values(SECURITY_SHELL_IPC).sort())
  })

  it('publishes the same table it enforces', () => {
    const { registry } = harness()
    const manifest = registry.manifest()
    const described = describeSecurityShellChannels()
    expect(manifest.map((entry) => entry.channel)).toEqual(described.map((entry) => entry.channel))
    expect(
      manifest.map(({ direction, requiresUnlock, ratePerMinute }) => ({ direction, requiresUnlock, ratePerMinute }))
    ).toEqual(
      described.map(({ direction, unlockRequired, ratePerMinute }) => ({
        direction,
        requiresUnlock: unlockRequired,
        ratePerMinute
      }))
    )
  })

  it('refuses a plan with a second unlock door or a duplicated channel', () => {
    expect(() =>
      validateSecurityShellPlan([SECURITY_SHELL_CHANNELS.unlock, SECURITY_SHELL_CHANNELS.unlock])
    ).toThrow(/declared twice/)
    expect(() =>
      validateSecurityShellPlan([
        SECURITY_SHELL_CHANNELS.status,
        SECURITY_SHELL_CHANNELS.lockChanged
      ])
    ).toThrow(/unlock channel/)
  })
})

describe('security shell IPC end to end', () => {
  it('unlock → status → vault → audit tail through the registry', async () => {
    const { registry, shell } = harness()

    await expect(
      registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'correct horse battery' }, sender)
    ).resolves.toEqual({ ok: true, unlockedAt: 1_000 })
    expect(shell.isUnlocked).toBe(true)

    await expect(registry.invoke(SECURITY_SHELL_IPC.status, {}, sender)).resolves.toMatchObject({
      locked: false,
      lockedReason: null,
      services: [{ name: 'secret-vault', unlocked: true, lockCapability: 'gate-only' }],
      auditHead: 1
    })

    await expect(
      registry.invoke(SECURITY_SHELL_IPC.vaultSet, { key: 'provider.anthropic', secret: 'sk-test' }, sender)
    ).resolves.toEqual({ ok: true })
    await expect(
      registry.invoke(SECURITY_SHELL_IPC.vaultHas, { key: 'provider.anthropic' }, sender)
    ).resolves.toEqual({ has: true })
    await expect(registry.invoke(SECURITY_SHELL_IPC.vaultList, {}, sender)).resolves.toEqual({
      entries: [{ key: 'provider.anthropic', updatedAt: '2026-01-01T00:00:00.000Z' }]
    })
    await expect(
      registry.invoke(SECURITY_SHELL_IPC.vaultDelete, { key: 'provider.anthropic' }, sender)
    ).resolves.toEqual({ removed: true })

    await expect(registry.invoke(SECURITY_SHELL_IPC.auditTail, {}, sender)).resolves.toEqual({
      events: [{ seq: 1, at: 1_000, type: 'unlock' }],
      head: 1
    })
  })

  it('locks through the registry and refuses gated channels afterwards', async () => {
    const { registry, shell } = harness()
    await registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'correct horse battery' }, sender)

    await expect(registry.invoke(SECURITY_SHELL_IPC.lock, {}, sender)).resolves.toEqual({ ok: true, at: 1_000 })
    expect(shell.isUnlocked).toBe(false)
    await expect(registry.invoke(SECURITY_SHELL_IPC.vaultHas, { key: 'k' }, sender)).rejects.toMatchObject({
      kind: 'locked'
    })
    await expect(registry.invoke(SECURITY_SHELL_IPC.status, {}, sender)).resolves.toMatchObject({
      locked: true,
      lockedReason: 'user'
    })
  })

  it('rejects a malformed payload before it reaches the shell', async () => {
    const { registry } = harness()
    await expect(registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'short' }, sender)).rejects.toMatchObject({
      kind: 'invalid-payload'
    })
    await expect(
      registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'long enough', extra: true }, sender)
    ).rejects.toMatchObject({ kind: 'invalid-payload' })
  })

  it('rate-limits the unlock door to five attempts a minute', async () => {
    const { registry } = harness()
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'short' }, sender)
      ).rejects.toMatchObject({ kind: 'invalid-payload' })
    }
    await expect(
      registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'short' }, sender)
    ).rejects.toMatchObject({ kind: 'rate-limited' })
  })

  it('fails the policy door closed and honours an injected policy', async () => {
    const closed = harness()
    await closed.registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'correct horse battery' }, sender)
    await expect(
      closed.registry.invoke(SECURITY_SHELL_IPC.policyCheck, { action: 'read', resource: 'vault:/x' }, sender)
    ).resolves.toEqual({ effect: 'deny', ruleId: 'no-policy-configured' })

    const open = harness({ policy: () => ({ effect: 'allow', ruleId: 'allow-read' }) })
    await open.registry.invoke(SECURITY_SHELL_IPC.unlock, { passphrase: 'correct horse battery' }, sender)
    await expect(
      open.registry.invoke(SECURITY_SHELL_IPC.policyCheck, { action: 'read', resource: 'vault:/x' }, sender)
    ).resolves.toEqual({ effect: 'allow', ruleId: 'allow-read' })
  })

  it('audits the real boot configuration as matching the plan', async () => {
    const { registry } = harness()
    await expect(
      registry.invoke(
        SECURITY_SHELL_IPC.bootAudit,
        {
          fuses: ELECTRON_FUSE_PLAN,
          csp: APP_CSP,
          webPreferences: { ...HARDENED_WEB_PREFERENCES, preload: 'preload.js' }
        },
        sender
      )
    ).resolves.toEqual({
      ok: true,
      findings: [
        {
          code: 'boot.nothing-differs',
          severity: 'info',
          detail: 'every supplied section matches the hardened plan'
        }
      ]
    })
  })

  it('audits a drifted window configuration as failing', async () => {
    const { registry } = harness()
    const report = (await registry.invoke(
      SECURITY_SHELL_IPC.bootAudit,
      { webPreferences: { ...HARDENED_WEB_PREFERENCES, sandbox: false, preload: 'preload.js' } },
      sender
    )) as { ok: boolean; findings: Array<{ code: string; severity: string }> }
    expect(report.ok).toBe(false)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'webPreferences.sandbox.drift', severity: 'error' })
    )
  })

  it('serves the enforced manifest over IPC', async () => {
    const { registry } = harness()
    const response = (await registry.invoke(SECURITY_SHELL_IPC.ipcManifest, {}, sender)) as {
      channels: Array<{ channel: string; ratePerMinute: number | null }>
    }
    expect(response.channels).toHaveLength(13)
    const unlock = response.channels.find((entry) => entry.channel === SECURITY_SHELL_IPC.unlock)
    expect(unlock?.ratePerMinute).toBe(5)
  })

  it('validates a pushed lock event and refuses a mismatched one', () => {
    const { registry } = harness()
    expect(
      registry.publish(SECURITY_SHELL_IPC.lockChanged, { locked: true, reason: 'idle-timeout', at: 42 })
    ).toEqual({ locked: true, reason: 'idle-timeout', at: 42 })
    expect(() =>
      registry.publish(SECURITY_SHELL_IPC.lockChanged, { locked: true, reason: 'nonsense', at: 42 })
    ).toThrow(/payload/)
  })
})
