import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
const { mkdtemp, rm } = fs
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createInMemoryStorage } from '../storage/memory'
import { createGovernance } from '../governance'
import type { Host, HostFileStat, HostListEntry } from '../host/types'
import type { EngineConfig } from '../runtime/types'
import type { RunRecord } from '../storage/ports'
import { stableStringify } from '../shared/json'
import { EnterpriseControlPlane } from './controlPlane'

const roots: string[] = []

function testHost(root: string): Host {
  const real = (path: string): string => {
    if (path === '/co-work') return root
    if (path.startsWith('/co-work/')) return join(root, path.slice('/co-work/'.length))
    return path
  }
  const fileSystem: Host['fs'] = {
    async readFile(path, options) {
      try {
        const content = await fs.readFile(real(path), 'utf8')
        if (options?.maxBytes && Buffer.byteLength(content) > options.maxBytes) {
          return { ok: false, code: 'too_large', message: 'too large' }
        }
        return { ok: true, content, bytes: Buffer.byteLength(content) }
      } catch (error) {
        return { ok: false, code: 'not_found', message: String(error) }
      }
    },
    async writeFile(path, content, options) {
      try {
        if (options?.createDirs !== false) await fs.mkdir(dirname(real(path)), { recursive: true })
        await fs.writeFile(real(path), content, 'utf8')
        return { ok: true, bytes: Buffer.byteLength(content) }
      } catch (error) {
        return { ok: false, code: 'write_failed', message: String(error) }
      }
    },
    async appendFile(path, content) {
      try {
        await fs.mkdir(dirname(real(path)), { recursive: true })
        await fs.appendFile(real(path), content, 'utf8')
        return { ok: true }
      } catch (error) {
        return { ok: false, code: 'append_failed', message: String(error) }
      }
    },
    async stat(path) {
      try {
        const stat = await fs.lstat(real(path))
        const kind: HostFileStat['kind'] = stat.isFile()
          ? 'file'
          : stat.isDirectory()
            ? 'dir'
            : stat.isSymbolicLink()
              ? 'symlink'
              : 'other'
        return { path, kind, bytes: stat.size, modifiedAt: stat.mtime.toISOString() }
      } catch {
        return null
      }
    },
    async list(path) {
      try {
        const entries = await fs.readdir(real(path), { withFileTypes: true })
        return entries.map<HostListEntry>((entry) => ({
          name: entry.name,
          path: `${path.replace(/\/$/, '')}/${entry.name}`,
          kind: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'
        }))
      } catch {
        return []
      }
    },
    async mkdir(path, options) {
      try {
        await fs.mkdir(real(path), { recursive: options?.recursive !== false })
        return { ok: true }
      } catch (error) {
        return { ok: false, code: 'mkdir_failed', message: String(error) }
      }
    },
    async rm(path, options) {
      try {
        await fs.rm(real(path), { recursive: options?.recursive === true, force: true })
        return { ok: true }
      } catch (error) {
        return { ok: false, code: 'rm_failed', message: String(error) }
      }
    },
    async rename(from, to) {
      try {
        await fs.rename(real(from), real(to))
        return { ok: true }
      } catch (error) {
        return { ok: false, code: 'rename_failed', message: String(error) }
      }
    },
    async exists(path) {
      try {
        await fs.access(real(path))
        return true
      } catch {
        return false
      }
    }
  }
  return {
    fs: fileSystem,
    process: {
      async spawn() {
        return { ok: false, code: 'unsupported', message: 'not used in this test' }
      }
    },
    crypto: {
      sha256Hex: (input) => createHash('sha256').update(input, 'utf8').digest('hex'),
      sha256HexOfParts: (parts) => createHash('sha256').update(parts.join('\0'), 'utf8').digest('hex'),
      hmacSha256Hex: (key, input) => createHmac('sha256', key).update(input, 'utf8').digest('hex'),
      randomBytes: (count) => new Uint8Array(randomBytes(count)),
      randomUuid: () => randomUUID(),
      timingSafeEqual: (a, b) => {
        const left = Buffer.from(a)
        const right = Buffer.from(b)
        return left.length === right.length && timingSafeEqual(left, right)
      },
      base64Encode: (input) => Buffer.from(input).toString('base64'),
      base64Decode: (input) => Buffer.from(input, 'base64').toString('utf8')
    },
    time: {
      nowIso: () => '2026-11-15T12:00:00.000Z',
      monotonicMs: () => 1000
    },
    net: {
      async fetch() {
        return { ok: false, code: 'unsupported', message: 'not used in this test' }
      }
    }
  }
}

function engineConfig(overrides: Partial<EngineConfig['enterprise']> = {}): EngineConfig {
  return {
    defaultWorkspaceRoot: '/co-work',
    principal: {
      id: 'owner-1',
      label: 'Owner',
      roles: ['owner'],
      scopes: ['fs:workspace', 'mcp:write']
    },
    modelNames: { big: 'test-big', small: 'test-small' },
    egress: { allowedHosts: ['api.example.com'] },
    enterprise: {
      orgId: 'acme',
      orgName: 'Acme Inc',
      workspaceId: 'finance',
      dataClassification: 'confidential',
      quotas: { maxConcurrentRuns: 1, dailyCostUsd: 5, dailyTokens: 10_000, retentionDays: 30 },
      approverRoles: ['owner'],
      ...overrides
    }
  }
}

function runRecord(runId: string): RunRecord {
  return {
    runId,
    goal: 'Close the month',
    workspaceRoot: '/co-work/task-1',
    principal: 'owner-1',
    status: 'completed',
    mode: 'auto',
    configJson: '{}',
    createdAt: '2026-11-15T11:00:00.000Z',
    updatedAt: '2026-11-15T11:05:00.000Z',
    endedAt: '2026-11-15T11:05:00.000Z',
    answer: 'Done',
    failure: null,
    costUsd: 0.25,
    parentRunId: null
  }
}

async function controlPlane(root: string): Promise<{
  control: EnterpriseControlPlane
  storage: ReturnType<typeof createInMemoryStorage>
  host: Host
  config: EngineConfig
}> {
  const host = testHost(root)
  const storage = createInMemoryStorage()
  const config = engineConfig()
  const governance = createGovernance({
    policyStore: storage.policies,
    approvalStore: storage.approvals,
    redactionVault: storage.redactionVault,
    crypto: host.crypto,
    clock: host.time,
    events: undefined,
    userPrompt: {
      async ask(question) {
        return { questionId: question.questionId, choice: 'deny' as const, at: host.time.nowIso() }
      }
    },
    principalResolver: () => config.principal
  })
  const control = new EnterpriseControlPlane({
    host,
    storage,
    config,
    policyEngine: governance.policyEngine
  })
  return { control, storage, host, config }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('EnterpriseControlPlane', () => {
  it('applies real policy packs into the policy store and records them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'si-enterprise-'))
    roots.push(root)
    const { control, storage } = await controlPlane(root)
    const result = await control.applyPack('least-privilege')
    expect(result.applied).toContain('ent-least-privilege-workspace')
    const policies = await storage.policies.list()
    expect(policies.map((policy) => policy.name)).toContain('ent-least-privilege-workspace')
    expect(policies.find((policy) => policy.name === 'ent-least-privilege-workspace')?.source).toContain(
      'outside workspace'
    )
    const packs = await control.listPacks()
    expect(packs.find((pack) => pack.id === 'least-privilege')?.installed).toBe(true)
  })

  it('exports a signed evidence bundle over the real ledger', async () => {
    const root = await mkdtemp(join(tmpdir(), 'si-enterprise-'))
    roots.push(root)
    const { control, storage, host } = await controlPlane(root)
    await storage.runs.upsert(runRecord('run-1'))
    const sink = storage.events.sinkFor('run-1')
    await sink.write({
      id: 'event-1',
      seq: 1,
      runId: 'run-1',
      type: 'run.completed',
      at: '2026-11-15T11:05:00.000Z',
      prevHash: null,
      hash: 'hash-1',
      payload: { answer: 'Done' }
    })
    await storage.budget.append({
      runId: 'run-1',
      at: '2026-11-15T11:01:00.000Z',
      task: 'plan',
      modelClass: 'big',
      model: 'test-big',
      provider: 'zai',
      inputTokens: 100,
      cachedInputTokens: 0,
      outputTokens: 50,
      costUsd: 0.25
    })
    const result = await control.exportEvidence('run-1')
    expect(result.eventCount).toBe(1)
    expect(result.sha256).toHaveLength(64)
    expect(result.signature).toHaveLength(64)
    const raw = await fs.readFile(join(root, '.co-work', 'enterprise', 'evidence', result.path.split('/').pop()!), 'utf8')
    const recomputed = host.crypto.sha256Hex(stableStringify(JSON.parse(raw)))
    expect(recomputed).toBe(result.sha256)
    const key = await fs.readFile(join(root, '.co-work', 'enterprise', 'audit.key'), 'utf8')
    expect(host.crypto.hmacSha256Hex(key.trim(), recomputed)).toBe(result.signature)
  })

  it('enforces concurrency and daily ceilings before a run starts', async () => {
    const root = await mkdtemp(join(tmpdir(), 'si-enterprise-'))
    roots.push(root)
    const { control, storage } = await controlPlane(root)
    await expect(control.assertAdmission(1)).rejects.toMatchObject({
      code: 'enterprise.quota_concurrent'
    })
    await storage.runs.upsert({ ...runRecord('run-1'), costUsd: 6 })
    await expect(control.assertAdmission(0)).rejects.toMatchObject({ code: 'enterprise.quota_cost' })
  })

  it('reports readiness from real controls rather than a static score', async () => {
    const root = await mkdtemp(join(tmpdir(), 'si-enterprise-'))
    roots.push(root)
    const { control } = await controlPlane(root)
    const before = await control.readiness()
    expect(before.checks.find((check) => check.id === 'policy-packs')?.ok).toBe(false)
    await control.applyPack('least-privilege')
    const after = await control.readiness()
    expect(after.checks.find((check) => check.id === 'policy-packs')?.ok).toBe(true)
    expect(after.checks.find((check) => check.id === 'isolation')?.ok).toBe(true)
    expect(after.score).toBeGreaterThan(before.score)
  })
})


