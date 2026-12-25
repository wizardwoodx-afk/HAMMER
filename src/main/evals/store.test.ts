/**
 * Eval run store contract: durable recording, filtered listings, receipt
 * attachment and replay/heal across restarts.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EvalStore } from './store'
import { validRun } from './testkit'

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-evals-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function runId(n: number): string {
  return `eval_${String(n).padStart(2, '0')}${'a'.repeat(22)}`
}

function at(n: number): string {
  return new Date(Date.UTC(2026, 11, 18, 10, 0, n)).toISOString()
}

describe('EvalStore', () => {
  it('records, reads and lists runs with filters', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const first = await store.record(validRun({ id: runId(1), startedAt: at(1) }))
    await store.record(
      validRun({ id: runId(2), startedAt: at(2), passed: false, score: 40, status: 'error', error: { code: 'TURN_FAILED', message: 'boom' } })
    )
    await store.record(validRun({ id: runId(3), startedAt: at(3), scenarioId: 'other-scenario', scenarioName: 'Other' }))

    expect((await store.get(runId(1)))?.id).toBe(first.id)
    expect(await store.get(runId(9))).toBeNull()
    expect(await store.count()).toBe(3)
    expect((await store.list()).map((run) => run.id)).toEqual([runId(1), runId(2), runId(3)])
    expect((await store.list({ passed: true })).map((run) => run.id)).toEqual([runId(1), runId(3)])
    expect((await store.list({ status: 'error' })).map((run) => run.id)).toEqual([runId(2)])
    expect((await store.list({ scenarioId: 'other-scenario' })).map((run) => run.id)).toEqual([runId(3)])
    expect((await store.list({ limit: 1 })).map((run) => run.id)).toEqual([runId(3)])
    expect(await store.runsForScenario('engineer-fix-test')).toHaveLength(2)
    expect(await store.scenarioIds()).toEqual(['engineer-fix-test', 'other-scenario'])
    await store.close()
  })

  it('rejects bad filters and bad records before touching the log', async () => {
    const store = new EvalStore({ dir: makeDir() })
    await expect(store.list({ scenarioId: 'Nope' })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(store.list({ limit: 0 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(store.list({ status: 'odd' as never })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(store.record(validRun({ score: 200 }))).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
    expect(await store.eventCount()).toBe(0)
    await store.close()
  })

  it('attaches a receipt once', async () => {
    const store = new EvalStore({ dir: makeDir() })
    await store.record(validRun({ id: runId(1) }))
    const receipt = 'rct_0123456789'
    const updated = await store.attachReceipt(runId(1), receipt)
    expect(updated.receiptId).toBe(receipt)
    await expect(store.attachReceipt(runId(1), receipt)).rejects.toMatchObject({ code: 'CONFLICT' })
    await expect(store.attachReceipt(runId(2), receipt)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(store.attachReceipt(runId(1), 'bad')).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await store.close()
  })

  it('replays the log into identical state after a restart', async () => {
    const dir = makeDir()
    const first = new EvalStore({ dir })
    await first.record(validRun({ id: runId(1), startedAt: at(1) }))
    await first.record(validRun({ id: runId(2), startedAt: at(2) }))
    await first.attachReceipt(runId(1), 'rct_0123456789')
    const mirror = await first.mirrorText()
    await first.close()

    const second = new EvalStore({ dir })
    expect(await second.count()).toBe(2)
    expect((await second.get(runId(1)))?.receiptId).toBe('rct_0123456789')
    expect(await second.mirrorText()).toBe(mirror)
    await second.close()
  })

  it('heals a deleted mirror from the log', async () => {
    const dir = makeDir()
    const first = new EvalStore({ dir })
    await first.record(validRun({ id: runId(1) }))
    await first.close()
    rmSync(join(dir, 'eval-runs.json'))
    const second = new EvalStore({ dir })
    expect(await second.count()).toBe(1)
    await second.close()
  })

  it('refuses a corrupt mid-log line at boot', async () => {
    const dir = makeDir()
    const first = new EvalStore({ dir })
    await first.record(validRun({ id: runId(1) }))
    await first.close()
    const log = join(dir, 'eval-runs.ndjson')
    writeFileSync(log, 'not json\n', { flag: 'a' })
    const second = new EvalStore({ dir })
    await expect(second.ready()).rejects.toMatchObject({ code: 'STORAGE_CORRUPT' })
  })
})
