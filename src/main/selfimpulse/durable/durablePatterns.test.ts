import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DurableSaga, VirtualObjectRegistry, createDurableStore } from './index'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'si-durable-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('VirtualObjectRegistry & DurableSaga', () => {
  it('serializes concurrent calls per object key and deduplicates idempotent calls', async () => {
    const store = createDurableStore(tempDir())
    const registry = new VirtualObjectRegistry(store)
    const order: string[] = []

    const p1 = registry.runExclusive('session-1', async () => {
      order.push('start-1')
      await new Promise((r) => setTimeout(r, 20))
      order.push('end-1')
      return 1
    })
    const p2 = registry.runExclusive('session-1', async () => {
      order.push('start-2')
      order.push('end-2')
      return 2
    })

    expect(await Promise.all([p1, p2])).toEqual([1, 2])
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])

    let calls = 0
    const first = await registry.invokeIdempotent('session-1', 'req-42', async () => {
      calls += 1
      return 'ok'
    })
    const second = await registry.invokeIdempotent('session-1', 'req-42', async () => {
      calls += 1
      return 'ok-2'
    })
    expect(first).toBe('ok')
    expect(second).toBe('ok')
    expect(calls).toBe(1)
  })

  it('runs saga compensations in reverse order on failure', async () => {
    const log: string[] = []
    const saga = new DurableSaga()
      .addStep({
        name: 'reserve-budget',
        execute: async () => {
          log.push('fwd:budget')
          return 'b1'
        },
        compensate: async (id) => {
          log.push(`comp:budget:${id}`)
        }
      })
      .addStep({
        name: 'create-record',
        execute: async () => {
          log.push('fwd:record')
          return 'r1'
        },
        compensate: async (id) => {
          log.push(`comp:record:${id}`)
        }
      })
      .addStep({
        name: 'dispatch-webhook',
        execute: async () => {
          throw new Error('upstream 503')
        }
      })

    const res = await saga.run()
    expect(res.ok).toBe(false)
    expect(res.error).toBe('upstream 503')
    expect(res.compensatedSteps).toEqual(['create-record', 'reserve-budget'])
    expect(log).toEqual([
      'fwd:budget',
      'fwd:record',
      'comp:record:r1',
      'comp:budget:b1'
    ])
  })
})
