/**
 * Home engine service — the invoke door under test.
 *
 * The door is what the renderer actually reaches, so it is exercised as a
 * whole: a real engine on a temp database, driven only through
 * `createCoThinkDispatcher` with contract-shaped payloads. The claims pinned:
 *
 *  1. a well-formed request round-trips (create → list → get);
 *  2. the per-channel zod contract refuses a bad payload as `{ ok: false }`,
 *     never a raw throw;
 *  3. an unknown channel is refused the same way;
 *  4. workspace channels (goals) round-trip through the same door.
 */
import { afterAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildEngine, startupEngine, type Engine } from '@co-think/agent-core'
import { InMemorySecretsResolver } from '@co-think/providers'
import { TEST_MODEL_CONFIG } from '@co-think/testkit'
import { nowIso } from '@co-think/contracts'
import { createCoThinkDispatcher } from './service'

vi.mock('../paths', async () => {
  const { mkdtempSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = mkdtempSync(join(tmpdir(), 'cothink-service-root-'))
  return { getPaths: () => ({ root }) }
})

const roots: string[] = []

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function environment(): { engine: Engine; dispatch: (input: { channel: string; payload: unknown }) => Promise<unknown> } {
  const dbDir = mkdtempSync(join(tmpdir(), 'cothink-service-db-'))
  roots.push(dbDir)
  const engine = buildEngine({
    dbOptions: { path: join(dbDir, 'service.db'), synchronous: 'OFF' },
    appVersion: 'test',
    modelConfig: () => TEST_MODEL_CONFIG,
    secrets: new InMemorySecretsResolver()
  })
  startupEngine(engine)
  return { engine, dispatch: createCoThinkDispatcher(engine) }
}

describe('cothink engine service door', () => {
  it('round-trips a run through the door: create -> list -> get', async () => {
    const { engine, dispatch } = environment()
    try {
      const info = (await dispatch({ channel: 'app:info', payload: {} })) as {
        ok: boolean
        engineReady?: boolean
      }
      expect(info.ok).toBe(true)
      expect(info.engineReady).toBe(true)

      const created = (await dispatch({
        channel: 'runs:create',
        payload: { goal: 'Prove the door works', budget: null }
      })) as { ok: boolean; runId?: string }
      expect(created.ok).toBe(true)
      expect(typeof created.runId).toBe('string')

      const listed = (await dispatch({
        channel: 'runs:list',
        payload: { limit: 50, activeOnly: false }
      })) as { ok: boolean; runs?: { id: string }[] }
      expect(listed.ok).toBe(true)
      expect(listed.runs?.map((run) => run.id)).toContain(created.runId)

      const got = (await dispatch({
        channel: 'runs:get',
        payload: { runId: created.runId! }
      })) as { ok: boolean; run?: { id: string; goal: string } | null }
      expect(got.ok).toBe(true)
      expect(got.run?.id).toBe(created.runId)
      expect(got.run?.goal).toBe('Prove the door works')
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('derives step counts from the persisted run records', async () => {
    const { engine, dispatch } = environment()
    try {
      const created = (await dispatch({
        channel: 'runs:create',
        payload: { goal: 'Count steps', budget: null }
      })) as { ok: boolean; runId: string }

      engine.events.append(created.runId, 'step.status', { stepId: 'step-1', from: 'running', to: 'verified' }, nowIso())
      engine.events.append(created.runId, 'step.status', { stepId: 'step-2', from: 'running', to: 'failed' }, nowIso())
      engine.events.append(created.runId, 'step.status', { stepId: 'step-3', from: 'planned', to: 'running' }, nowIso())
      // A later failure for step-1 supersedes its verified status (last wins).
      engine.events.append(created.runId, 'step.status', { stepId: 'step-1', from: 'verified', to: 'failed' }, nowIso())

      const listed = (await dispatch({
        channel: 'runs:list',
        payload: { limit: 50, activeOnly: false }
      })) as {
        ok: boolean
        runs?: { id: string; stepCounts: { total: number; verified: number; failed: number } }[]
      }
      expect(listed.ok).toBe(true)
      const summary = listed.runs?.find((run) => run.id === created.runId)
      expect(summary?.stepCounts).toEqual({ total: 3, verified: 0, failed: 2 })
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('reports a failed pause instead of resolving ok and leaking a rejection', async () => {
    const { engine, dispatch } = environment()
    try {
      const result = (await dispatch({
        channel: 'runs:pause',
        payload: { runId: 'run_that_does_not_exist' }
      })) as { ok: boolean; error?: { code: string } }
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBeDefined()
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('refuses an invalid payload as a contract error, not a throw', async () => {
    const { engine, dispatch } = environment()
    try {
      // runs:create requires a non-empty goal; an empty one must fail the
      // contract parse and come back in the { ok: false, error } shape.
      const result = (await dispatch({ channel: 'runs:create', payload: { goal: '' } })) as {
        ok: boolean
        error?: { code: string }
      }
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('ipc/invalid-payload')
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('refuses an unknown channel without touching the engine', async () => {
    const { engine, dispatch } = environment()
    try {
      const result = (await dispatch({ channel: 'runs:teleport', payload: {} })) as {
        ok: boolean
        error?: { code: string }
      }
      expect(result.ok).toBe(false)
      expect(result.error?.code).toBe('ipc/unknown-channel')
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('round-trips a workspace goal through the same door', async () => {
    const { engine, dispatch } = environment()
    try {
      const created = (await dispatch({
        channel: 'goals:create',
        payload: {
          title: 'Ship the unification',
          description: 'One app, two modes.',
          priority: 3,
          deadline: null,
          tags: ['unification']
        }
      })) as { ok: boolean; goal?: { id: string } }
      expect(created.ok).toBe(true)
      expect(typeof created.goal?.id).toBe('string')

      const listed = (await dispatch({ channel: 'goals:list', payload: {} })) as {
        ok: boolean
        goals?: { id: string }[]
      }
      expect(listed.ok).toBe(true)
      expect(listed.goals?.map((goal) => goal.id)).toContain(created.goal?.id)

      const overview = (await dispatch({ channel: 'home:overview', payload: {} })) as {
        ok: boolean
        overview?: unknown
      }
      expect(overview.ok).toBe(true)
      expect(overview.overview).not.toBeNull()
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('refuses settings patches outside the approval-policy surface', async () => {
    const { engine, dispatch } = environment()
    try {
      const denied = (await dispatch({
        channel: 'settings:set',
        payload: { patch: { networkFetchAllowed: true } }
      })) as { ok: boolean }
      expect(denied.ok).toBe(false)
      expect(engine.settings.get('networkFetchAllowed')).toBeUndefined()

      const applied = (await dispatch({
        channel: 'settings:set',
        payload: { patch: { reversibleWrite: 'always-ask' } }
      })) as { ok: boolean; settings?: { reversibleWrite: string } }
      expect(applied.ok).toBe(true)
      expect(applied.settings?.reversibleWrite).toBe('always-ask')
      expect(engine.settings.get('writePolicy')).toBe('strict')

      const read = (await dispatch({ channel: 'settings:get', payload: {} })) as {
        settings?: { reversibleWrite: string }
      }
      expect(read.settings?.reversibleWrite).toBe('always-ask')

      const invalid = (await dispatch({
        channel: 'settings:set',
        payload: { patch: { reversibleWrite: 'sounds-good' } }
      })) as { ok: boolean }
      expect(invalid.ok).toBe(false)
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('bounds artifact content by bytes, not UTF-16 code units', async () => {
    const { engine, dispatch } = environment()
    try {
      const files = mkdtempSync(join(tmpdir(), 'cothink-svc-files-'))
      roots.push(files)
      const created = (await dispatch({ channel: 'runs:create', payload: { goal: 'Read a file', budget: null } })) as {
        runId: string
      }
      const cjkPath = join(files, 'cjk.txt')
      writeFileSync(cjkPath, '漢'.repeat(1000), 'utf8') // 3000 UTF-8 bytes in 1000 code units
      const artifact = engine.artifacts.register({
        runId: created.runId,
        stepId: 'step-1',
        pathOrUri: cjkPath,
        contentHash: 'sha256:x',
        bytes: 3000,
        provenanceEventId: 'prov-1',
        at: nowIso()
      })
      const capped = (await dispatch({
        channel: 'artifact:content',
        payload: { artifactId: artifact.id, maxBytes: 1000 }
      })) as { ok: boolean; text?: string; truncated?: boolean }
      expect(capped.ok).toBe(true)
      expect(capped.truncated).toBe(true)
      expect(Buffer.byteLength(capped.text ?? '', 'utf8')).toBeLessThanOrEqual(1000)
      expect(capped.text).not.toContain('\uFFFD')

      const asciiPath = join(files, 'ascii.txt')
      writeFileSync(asciiPath, 'hello', 'utf8')
      const small = engine.artifacts.register({
        runId: created.runId,
        stepId: 'step-2',
        pathOrUri: asciiPath,
        contentHash: 'sha256:y',
        bytes: 5,
        provenanceEventId: 'prov-2',
        at: nowIso()
      })
      const complete = (await dispatch({
        channel: 'artifact:content',
        payload: { artifactId: small.id, maxBytes: 1000 }
      })) as { ok: boolean; text?: string; truncated?: boolean }
      expect(complete).toMatchObject({ ok: true, text: 'hello', truncated: false })
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('keeps a genuine replacement character at the byte cap and drops only split sequences', async () => {
    const { engine, dispatch } = environment()
    try {
      const files = mkdtempSync(join(tmpdir(), 'cothink-svc-fffd-'))
      roots.push(files)
      const created = (await dispatch({ channel: 'runs:create', payload: { goal: 'Read a file', budget: null } })) as {
        runId: string
      }
      const path = join(files, 'fffd.txt')
      writeFileSync(path, 'ab\uFFFDcd', 'utf8') // 7 bytes: a b [EF BF BD] c d
      const artifact = engine.artifacts.register({
        runId: created.runId,
        stepId: 'step-1',
        pathOrUri: path,
        contentHash: 'sha256:z',
        bytes: 7,
        provenanceEventId: 'prov-z',
        at: nowIso()
      })
      // The cap lands exactly after the real U+FFFD: it must be preserved.
      const kept = (await dispatch({
        channel: 'artifact:content',
        payload: { artifactId: artifact.id, maxBytes: 5 }
      })) as { ok: boolean; text?: string }
      expect(kept.ok).toBe(true)
      expect(kept.text).toBe('ab\uFFFD')
      // The cap splits the 3-byte sequence: drop the whole code point.
      const split = (await dispatch({
        channel: 'artifact:content',
        payload: { artifactId: artifact.id, maxBytes: 4 }
      })) as { ok: boolean; text?: string }
      expect(split.ok).toBe(true)
      expect(split.text).toBe('ab')
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })

  it('capsule export honors the selected artifact ids', async () => {
    const { engine, dispatch } = environment()
    try {
      const files = mkdtempSync(join(tmpdir(), 'cothink-svc-capsule-'))
      roots.push(files)
      const created = (await dispatch({ channel: 'runs:create', payload: { goal: 'Export a capsule', budget: null } })) as {
        runId: string
      }
      const firstPath = join(files, 'first.txt')
      writeFileSync(firstPath, 'first', 'utf8')
      const secondPath = join(files, 'second.txt')
      writeFileSync(secondPath, 'second', 'utf8')
      const first = engine.artifacts.register({
        runId: created.runId,
        stepId: 's1',
        pathOrUri: firstPath,
        contentHash: 'sha256:a',
        bytes: 5,
        provenanceEventId: 'p1',
        at: nowIso()
      })
      engine.artifacts.register({
        runId: created.runId,
        stepId: 's2',
        pathOrUri: secondPath,
        contentHash: 'sha256:b',
        bytes: 6,
        provenanceEventId: 'p2',
        at: nowIso()
      })

      const preview = (await dispatch({
        channel: 'capsule:exportPreview',
        payload: { runId: created.runId, artifactIds: [first.id] }
      })) as { ok: boolean; artifactCount?: number }
      expect(preview.ok).toBe(true)
      expect(preview.artifactCount).toBe(1)

      const exported = (await dispatch({
        channel: 'capsule:exportRun',
        payload: { runId: created.runId, artifactIds: [first.id] }
      })) as { ok: boolean; outputPath?: string }
      expect(exported.ok).toBe(true)
      const readBack = engine.capsules.previewImport(exported.outputPath!)
      expect(readBack.problem).toBeNull()
      expect(readBack.manifest?.artifacts.map((entry) => entry.artifactId)).toEqual([first.id])
    } finally {
      engine.lock.release()
      engine.db.close()
    }
  })
})