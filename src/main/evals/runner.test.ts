/**
 * Eval runner contract: port execution under a deadline, rubric scoring,
 * durable recording, receipt attachment and error-run semantics.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EvalRunner, type EvalReceiptInput, type EvalTurnRunner } from './runner'
import { EvalStore } from './store'
import { validScenario } from './testkit'
import type { EvalTurnObservation } from './types'

const dirs: string[] = []

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-eval-runner-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const COWORKER = 'cwk_0123456789'

function observation(patch: Partial<EvalTurnObservation> = {}): EvalTurnObservation {
  return {
    text: 'the root cause is an off-by-one',
    usage: { inputTokens: 12, outputTokens: 6, costMicros: 90 },
    toolCalls: [{ tool: 'read_file', ok: true }],
    turns: 2,
    ...patch
  }
}

function clock(start = Date.parse('2026-12-18T10:00:00.000Z')): { now: () => number } {
  let at = start
  return {
    now: () => {
      at += 1000
      return at
    }
  }
}

function fakePort(impl?: (input: { prompt: string }) => Promise<EvalTurnObservation>): EvalTurnRunner {
  return {
    runTurn: impl ?? (async () => observation())
  }
}

function fakeReceipts(seen: EvalReceiptInput[]): { append: (input: EvalReceiptInput) => Promise<{ id: string }> } {
  return {
    append: async (input) => {
      seen.push(input)
      return { id: 'rct_abcdefghij' }
    }
  }
}

describe('EvalRunner', () => {
  it('executes a scenario, applies the rubric and records the run', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const runner = new EvalRunner({ runner: fakePort(), store, now: clock().now })
    const scenario = validScenario()
    const record = await runner.run(scenario, { coworkerId: COWORKER })
    expect(record.status).toBe('completed')
    expect(record.passed).toBe(true)
    expect(record.score).toBe(100)
    expect(record.turns).toBe(2)
    expect(record.toolCalls).toEqual([{ tool: 'read_file', ok: true }])
    expect(record.verdicts).toHaveLength(1)
    expect(record.receiptId).toBeNull()
    expect(await store.get(record.id)).toMatchObject({ id: record.id, score: 100 })
    await store.close()
  })

  it('appends and attaches a receipt when the port is supplied', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const seen: EvalReceiptInput[] = []
    const runner = new EvalRunner({
      runner: fakePort(),
      store,
      receipts: fakeReceipts(seen),
      now: clock().now
    })
    const record = await runner.run(validScenario(), { coworkerId: COWORKER })
    expect(record.receiptId).toBe('rct_abcdefghij')
    expect(seen).toHaveLength(1)
    expect(seen[0].kind).toBe('turn_completed')
    expect(seen[0].actor).toEqual({ kind: 'coworker', id: COWORKER })
    expect(seen[0].subject).toBe(`eval:${record.scenarioId}:${record.id}`)
    expect(seen[0].payload).toMatchObject({ runId: record.id, score: 100, passed: true })
    await store.close()
  })

  it('records a port rejection as an error run instead of throwing', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const runner = new EvalRunner({
      runner: fakePort(async () => {
        throw new Error('provider exploded')
      }),
      store,
      now: clock().now
    })
    const record = await runner.run(validScenario(), { coworkerId: COWORKER })
    expect(record.status).toBe('error')
    expect(record.error).toEqual({ code: 'INTERNAL', message: 'provider exploded' })
    expect(record.score).toBe(0)
    expect(record.passed).toBe(false)
    expect(record.verdicts).toEqual([])
    expect(record.turns).toBe(0)
    expect(await store.count()).toBe(1)
    await store.close()
  })

  it('records a missed deadline as an error run', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const runner = new EvalRunner({
      runner: fakePort(() => new Promise(() => undefined)),
      store,
      now: clock(Date.parse('2026-12-18T10:00:00.000Z')).now
    })
    const record = await runner.run(validScenario({ timeoutMs: 100 }), { coworkerId: COWORKER })
    expect(record.status).toBe('error')
    expect(record.error?.code).toBe('TURN_FAILED')
    expect(record.error?.message).toMatch(/did not settle within its 100ms deadline/)
    await store.close()
  })

  it('records an invalid observation as an error run', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const runner = new EvalRunner({
      runner: fakePort(async () => ({ text: 42 } as never)),
      store,
      now: clock().now
    })
    const record = await runner.run(validScenario(), { coworkerId: COWORKER })
    expect(record.status).toBe('error')
    expect(record.error?.message).toMatch(/invalid observation/)
    await store.close()
  })

  it('checks rerun lineage before executing anything', async () => {
    const store = new EvalStore({ dir: makeDir() })
    let calls = 0
    const runner = new EvalRunner({
      runner: fakePort(async () => {
        calls++
        return observation()
      }),
      store,
      now: clock().now
    })
    await expect(
      runner.run(validScenario(), { coworkerId: COWORKER, rerunOf: 'eval_0000000000aaaaaaaaaaaaaa' })
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(calls).toBe(0)

    const first = await runner.run(validScenario(), { coworkerId: COWORKER })
    const rerun = await runner.run(validScenario(), { coworkerId: COWORKER, rerunOf: first.id })
    expect(rerun.rerunOf).toBe(first.id)
    await expect(
      runner.run(validScenario({ id: 'other-scenario' }), { coworkerId: COWORKER, rerunOf: first.id })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await store.close()
  })

  it('rejects malformed options and scenarios up front', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const runner = new EvalRunner({ runner: fakePort(), store, now: clock().now })
    await expect(runner.run(validScenario(), { coworkerId: '' })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    await expect(
      runner.run(validScenario(), { coworkerId: COWORKER, maxTokens: 0 })
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(runner.run(validScenario({ rubric: [] }), { coworkerId: COWORKER })).rejects.toMatchObject({
      code: 'INVALID_INPUT'
    })
    expect(await store.count()).toBe(0)
    await store.close()
  })

  it('runs a suite in input order and serializes concurrent runs', async () => {
    const store = new EvalStore({ dir: makeDir() })
    const order: string[] = []
    const runner = new EvalRunner({
      runner: fakePort(async (input) => {
        order.push(input.prompt)
        return observation()
      }),
      store,
      now: clock().now
    })
    const records = await runner.runSuite(
      [
        validScenario({ id: 'one-scenario', instructions: 'first' }),
        validScenario({ id: 'two-scenario', instructions: 'second' })
      ],
      { coworkerId: COWORKER }
    )
    expect(records.map((record) => record.scenarioId)).toEqual(['one-scenario', 'two-scenario'])
    expect(order).toEqual(['first', 'second'])

    const concurrent = await Promise.all([
      runner.run(validScenario({ id: 'three-scenario' }), { coworkerId: COWORKER }),
      runner.run(validScenario({ id: 'four-scenario' }), { coworkerId: COWORKER })
    ])
    expect(concurrent.map((record) => record.scenarioId)).toEqual(['three-scenario', 'four-scenario'])
    await store.close()
  })
})
