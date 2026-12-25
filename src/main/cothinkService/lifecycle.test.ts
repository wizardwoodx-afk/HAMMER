/**
 * Engine boot failure path: a failed startup must not leave the coordinator
 * lock or the database handle behind. The next boot in the same process would
 * otherwise trip over its own abandoned lock for the full stale window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const harness = vi.hoisted(() => {
  const lockRelease = vi.fn()
  const dbClose = vi.fn()
  const engine = {
    lock: { release: lockRelease },
    db: { close: dbClose }
  }
  const startupEngine = vi.fn(() => {
    throw new Error('reconciliation failed')
  })
  const buildEngine = vi.fn(() => engine)
  return { engine, lockRelease, dbClose, startupEngine, buildEngine }
})

vi.mock('@co-think/agent-core', () => ({
  buildEngine: harness.buildEngine,
  startupEngine: harness.startupEngine
}))

const paths = vi.hoisted(() => {
  // A hoisted mutable holder so the mock factory can see the per-test root.
  return { root: '' }
})

vi.mock('../paths', () => ({ getPaths: () => ({ root: paths.root }) }))

import { closeCoThinkEngine, coThinkEngineStatus, initCoThinkEngine } from './service'

describe('engine boot failure', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cothink-boot-'))
    paths.root = root
    vi.stubEnv('SELFIMPULSE_ALLOW_FAKE_MODEL', '1')
    harness.lockRelease.mockClear()
    harness.dbClose.mockClear()
  })

  afterEach(() => {
    closeCoThinkEngine()
    vi.unstubAllEnvs()
    rmSync(root, { recursive: true, force: true })
  })

  it('releases the lock and closes the database when startup throws', async () => {
    const status = await initCoThinkEngine()
    expect(status.ready).toBe(false)
    expect(status.problem).toContain('common/internal')
    expect(coThinkEngineStatus().ready).toBe(false)
    expect(harness.lockRelease).toHaveBeenCalledTimes(1)
    expect(harness.dbClose).toHaveBeenCalledTimes(1)
  })
})
