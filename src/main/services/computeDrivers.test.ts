import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  buildDefaultProbeTransport,
  ComputeDriverError,
  ComputeDriverRegistry,
  type ComputeExec
} from './computeDrivers'

let root: string
let nowMs: number

function registry(exec?: ComputeExec): ComputeDriverRegistry {
  return new ComputeDriverRegistry({
    rootDir: root,
    now: () => new Date(nowMs).toISOString(),
    nowMs: () => nowMs,
    ...(exec ? { exec } : {})
  })
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'compute-drivers-'))
  nowMs = Date.parse('2026-12-15T08:00:00.000Z')
})

afterEach(() => {
  // Temp dirs are left to the OS sweeper; nothing to clean up in-test.
})

describe('registration validation', () => {
  it('registers each kind with sensible defaults', () => {
    const reg = registry()
    const ssh = reg.register({ id: 'edge-1', label: 'Edge host', kind: 'ssh', endpoint: 'deploy@edge.example.com' })
    expect(ssh.capabilities).toEqual(['deploy', 'shell'])
    expect(ssh.probeState).toBe('unknown')
    expect(ssh.enabled).toBe(true)

    const kube = reg.register({
      id: 'prod-cluster',
      label: 'Prod',
      kind: 'kubernetes',
      endpoint: 'https://k8s.example.com:6443',
      namespace: 'agents',
      contextName: 'prod'
    })
    expect(kube.capabilities).toEqual(['deploy', 'scale'])

    const local = reg.register({ id: 'local-docker', label: 'This machine', kind: 'docker-local' })
    expect(local.endpoint).toBeUndefined()
  })

  it('refuses duplicates, unknown kinds, and malformed endpoints', () => {
    const reg = registry()
    reg.register({ id: 'edge-1', label: 'Edge', kind: 'ssh', endpoint: 'edge.example.com' })
    expect(() => reg.register({ id: 'EDGE-1', label: 'Again', kind: 'ssh', endpoint: 'edge.example.com' })).toThrow(
      /already registered/
    )
    expect(() => reg.register({ id: 'x1', label: 'X', kind: 'bogus' as never })).toThrow(/Unknown compute driver kind/)
    expect(() => reg.register({ id: 'x2', label: 'X', kind: 'ssh' })).toThrow(/needs an endpoint/)
    expect(() => reg.register({ id: 'x3', label: 'X', kind: 'ssh', endpoint: 'https://edge.example.com' })).toThrow(
      /Invalid ssh endpoint/
    )
    expect(() =>
      reg.register({ id: 'x4', label: 'X', kind: 'kubernetes', endpoint: 'http://k8s.example.com' })
    ).toThrow(/must be an https URL/)
    expect(() =>
      reg.register({ id: 'x5', label: 'X', kind: 'kubernetes', endpoint: 'https://user:pass@k8s.example.com' })
    ).toThrow(/must not embed credentials/)
    expect(() => reg.register({ id: 'x6', label: 'X', kind: 'docker-local', endpoint: 'edge.example.com' })).toThrow(
      /takes no endpoint/
    )
  })

  it('persists across instances and refuses a corrupt store unchanged', () => {
    const first = registry()
    first.register({ id: 'edge-1', label: 'Edge', kind: 'ssh', endpoint: 'edge.example.com' })
    const second = registry()
    expect(second.list().map((d) => d.id)).toEqual(['edge-1'])

    const file = join(root, 'compute-drivers', 'store.json')
    const corrupted = '{"version":1,"drivers":[{"id":"broken"}]}'
    writeFileSync(file, corrupted)
    const third = registry()
    expect(() => third.list()).toThrow(ComputeDriverError)
    expect(readFileSync(file, 'utf8')).toBe(corrupted)
  })
})

describe('probing', () => {
  it('records an injected transport outcome on the descriptor', async () => {
    const reg = registry()
    reg.register({ id: 'edge-1', label: 'Edge', kind: 'ssh', endpoint: 'edge.example.com' })
    const failed = await reg.probe('edge-1', async () => ({ ok: false, detail: 'connection refused' }))
    expect(failed.ok).toBe(false)
    expect(reg.get('edge-1')?.probeState).toBe('failed')
    expect(reg.get('edge-1')?.lastProbeDetail).toContain('refused')

    const ok = await reg.probe('edge-1', async () => ({ ok: true, detail: 'answered' }))
    expect(ok.ok).toBe(true)
    expect(reg.get('edge-1')?.probeState).toBe('ok')
    expect(existsSync(join(root, 'compute-drivers', 'store.json'))).toBe(true)
  })

  it('default transport builds bounded per-kind checks', async () => {
    const calls: Array<{ file: string; args: string[] }> = []
    const exec: ComputeExec = async (file, args) => {
      calls.push({ file, args })
      return { exitCode: 0, stdout: file === 'docker' ? '27.1.0\n' : '', stderr: '' }
    }
    const transport = buildDefaultProbeTransport(exec)
    const base = {
      id: 'd1', label: 'D', enabled: true, capabilities: ['deploy'],
      probeState: 'unknown' as const, lastProbeAt: null, lastProbeDetail: null,
      createdAt: '', updatedAt: ''
    }
    expect(
      (await transport({ descriptor: { ...base, kind: 'ssh', endpoint: 'deploy@edge.example.com' } })).ok
    ).toBe(true)
    expect(calls.at(-1)).toEqual({
      file: 'ssh',
      args: ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', 'deploy@edge.example.com', 'true']
    })
    expect(
      (await transport({ descriptor: { ...base, kind: 'kubernetes', endpoint: 'https://k8s.example.com', contextName: 'prod' } })).ok
    ).toBe(true)
    expect(calls.at(-1)?.args).toContain('--context')
    expect((await transport({ descriptor: { ...base, kind: 'docker-local' } })).detail).toContain('27.1.0')
  })

  it('default transport reports exec failures honestly instead of throwing', async () => {
    const exec: ComputeExec = async () => ({ exitCode: 255, stdout: '', stderr: 'Permission denied (publickey).' })
    const transport = buildDefaultProbeTransport(exec)
    const result = await transport({
      descriptor: {
        id: 'd1', label: 'D', kind: 'ssh', endpoint: 'edge.example.com', enabled: true,
        capabilities: ['shell'], probeState: 'unknown', lastProbeAt: null,
        lastProbeDetail: null, createdAt: '', updatedAt: ''
      }
    })
    expect(result.ok).toBe(false)
    expect(result.detail).toContain('Permission denied')
  })
})

describe('assertReady gate', () => {
  it('refuses unknown, disabled, unprobed, failed, and stale drivers; admits a fresh ok probe', async () => {
    const reg = registry()
    reg.register({ id: 'edge-1', label: 'Edge', kind: 'ssh', endpoint: 'edge.example.com' })
    reg.register({ id: 'off-1', label: 'Off', kind: 'ssh', endpoint: 'edge.example.com', enabled: false })

    expect(() => reg.assertReady('nope')).toThrow(/not registered/)
    expect(() => reg.assertReady('off-1')).toThrow(/disabled/)
    expect(() => reg.assertReady('edge-1')).toThrow(/no successful probe/)

    await reg.probe('edge-1', async () => ({ ok: false, detail: 'down' }))
    expect(() => reg.assertReady('edge-1')).toThrow(/no successful probe/)

    await reg.probe('edge-1', async () => ({ ok: true, detail: 'up' }))
    expect(reg.assertReady('edge-1').id).toBe('edge-1')

    nowMs += 25 * 3_600_000
    expect(() => reg.assertReady('edge-1')).toThrow(/freshness window/)
    expect(reg.assertReady('edge-1', { maxProbeAgeMs: 48 * 3_600_000 }).id).toBe('edge-1')
  })

  it('remove deletes by id and reports misses honestly', () => {
    const reg = registry()
    reg.register({ id: 'edge-1', label: 'Edge', kind: 'ssh', endpoint: 'edge.example.com' })
    expect(reg.remove('edge-1')).toBe(true)
    expect(reg.remove('edge-1')).toBe(false)
    expect(reg.list()).toEqual([])
  })
})
