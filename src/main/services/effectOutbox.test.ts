/**
 * Effect Outbox contract: staging is idempotent by idempotencyKey in every
 * status, commit/fail/cancel lifecycle rules (including idempotent repeats
 * that return the stored intent unchanged), compensation tool hand-back on
 * cancel, pending/task listing, pruning of old resolved intents only, and
 * persistence across instances. Tmp-dir backed; no profile touched.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  EffectOutbox,
  EffectOutboxError,
  effectOutbox,
  type EffectIntent,
  type EffectReversibility
} from './effectOutbox'

const DAY_MS = 24 * 60 * 60 * 1000
const START_MS = Date.parse('2026-01-05T12:00:00.000Z')

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString()
}

function makeService() {
  const dir = mkdtempSync(join(tmpdir(), 'si-effect-outbox-'))
  return {
    service: new EffectOutbox(dir),
    dir,
    statePath: join(dir, 'effect-outbox', 'outbox.json'),
    reopen: () => new EffectOutbox(dir)
  }
}

function baseInput(overrides: {
  taskId?: string
  tool?: string
  reversibility?: EffectReversibility
  idempotencyKey?: string
  target?: string
  compensationTool?: string
  detail?: string
} = {}) {
  return {
    taskId: 'task-a',
    tool: 'write_file',
    reversibility: 'compensable' as EffectReversibility,
    idempotencyKey: 'key-1',
    target: 'notes.txt',
    compensationTool: 'restore_file',
    detail: 'initial write',
    ...overrides
  }
}

function readStateFile(dir: string): { version: number; intents: EffectIntent[] } {
  return JSON.parse(
    readFileSync(join(dir, 'effect-outbox', 'outbox.json'), 'utf8')
  ) as { version: number; intents: EffectIntent[] }
}

function rewriteIntents(dir: string, mutate: (intents: EffectIntent[]) => void): void {
  const state = readStateFile(dir)
  mutate(state.intents)
  writeFileSync(
    join(dir, 'effect-outbox', 'outbox.json'),
    JSON.stringify(state, null, 2),
    'utf8'
  )
}

function writeIntents(dir: string, intents: EffectIntent[]): void {
  const stateDir = join(dir, 'effect-outbox')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(
    join(stateDir, 'outbox.json'),
    JSON.stringify({ version: 1, intents }, null, 2),
    'utf8'
  )
}

function fixtureIntent(
  id: string,
  createdAt: string,
  patch: Partial<EffectIntent> = {}
): EffectIntent {
  return {
    id,
    taskId: 'task-a',
    tool: 'write_file',
    reversibility: 'compensable',
    idempotencyKey: `key-${id}`,
    status: 'staged',
    createdAt,
    updatedAt: createdAt,
    ...patch
  }
}

describe('stage', () => {
  it('creates a staged intent and persists it across instances', async () => {
    const { service, dir, reopen } = makeService()
    const intent = await service.stage(baseInput())
    expect(intent.id).toBeTruthy()
    expect(intent).toMatchObject({
      taskId: 'task-a',
      tool: 'write_file',
      reversibility: 'compensable',
      idempotencyKey: 'key-1',
      status: 'staged',
      target: 'notes.txt',
      compensationTool: 'restore_file',
      detail: 'initial write'
    })
    expect(intent.createdAt).toBe(intent.updatedAt)
    expect(Number.isFinite(Date.parse(intent.createdAt))).toBe(true)
    expect(intent.resolvedAt).toBeUndefined()
    expect(intent.resolutionNote).toBeUndefined()

    const onDisk = readStateFile(dir)
    expect(onDisk.version).toBe(1)
    expect(onDisk.intents).toHaveLength(1)
    expect(onDisk.intents[0]?.id).toBe(intent.id)

    const fresh = reopen()
    expect(await fresh.get(intent.id)).toEqual(intent)
    expect(await fresh.get('effect-missing')).toBeNull()
    expect((await fresh.listForTask('task-a')).map((entry) => entry.id)).toEqual([intent.id])
  })

  it('omits optional fields that were not given', async () => {
    const { service } = makeService()
    const intent = await service.stage({
      taskId: 'task-a',
      tool: 'send_message',
      reversibility: 'irreversible',
      idempotencyKey: 'key-send'
    })
    expect(intent.reversibility).toBe('irreversible')
    expect('target' in intent).toBe(false)
    expect('compensationTool' in intent).toBe(false)
    expect('detail' in intent).toBe(false)
  })

  it('dedupes by idempotencyKey: same key returns the same intent, even after commit', async () => {
    const { service } = makeService()
    const first = await service.stage(baseInput())
    const again = await service.stage(
      baseInput({ tool: 'other_tool', target: 'elsewhere.txt', detail: 'different' })
    )
    expect(again.id).toBe(first.id)
    expect(again).toEqual(first)
    expect(await service.listForTask('task-a')).toHaveLength(1)

    const committed = await service.commit(first.id)
    const afterCommit = await service.stage(baseInput())
    expect(afterCommit.id).toBe(first.id)
    expect(afterCommit.status).toBe('committed')
    expect(afterCommit).toEqual(committed)
    expect(await service.listForTask('task-a')).toHaveLength(1)
  })

  it('never resurrects a failed or cancelled intent when its key is staged again', async () => {
    const { service } = makeService()
    const failed = await service.stage(baseInput({ idempotencyKey: 'key-failed' }))
    await service.fail(failed.id, 'boom')
    const restagedFailed = await service.stage(baseInput({ idempotencyKey: 'key-failed' }))
    expect(restagedFailed.id).toBe(failed.id)
    expect(restagedFailed.status).toBe('failed')

    const cancelled = await service.stage(baseInput({ idempotencyKey: 'key-cancelled' }))
    await service.cancel(cancelled.id)
    const restagedCancelled = await service.stage(baseInput({ idempotencyKey: 'key-cancelled' }))
    expect(restagedCancelled.id).toBe(cancelled.id)
    expect(restagedCancelled.status).toBe('cancelled')

    expect(await service.listForTask('task-a')).toHaveLength(2)
  })

  it('lets different idempotency keys coexist', async () => {
    const { service } = makeService()
    const first = await service.stage(baseInput({ idempotencyKey: 'key-one' }))
    const second = await service.stage(baseInput({ idempotencyKey: 'key-two' }))
    expect(second.id).not.toBe(first.id)
    expect((await service.listForTask('task-a')).map((entry) => entry.id)).toEqual([
      first.id,
      second.id
    ])
  })

  it('serializes concurrent stages so no update is lost and a shared key dedupes', async () => {
    const { service, reopen } = makeService()
    const other = reopen()
    const [first, second, firstAgain] = await Promise.all([
      service.stage(baseInput({ idempotencyKey: 'key-concurrent-1' })),
      other.stage(baseInput({ idempotencyKey: 'key-concurrent-2' })),
      service.stage(baseInput({ idempotencyKey: 'key-concurrent-1' }))
    ])
    expect(firstAgain.id).toBe(first.id)
    expect(second.id).not.toBe(first.id)
    expect(await reopen().listForTask('task-a')).toHaveLength(2)
  })

  it('rejects empty taskId, tool, and idempotencyKey without persisting anything', async () => {
    const { service, statePath } = makeService()
    await expect(service.stage(baseInput({ taskId: '   ' }))).rejects.toThrow(
      EffectOutboxError
    )
    await expect(service.stage(baseInput({ taskId: '' }))).rejects.toThrow(/Task id is required/)
    await expect(service.stage(baseInput({ tool: '' }))).rejects.toThrow(/Tool is required/)
    await expect(service.stage(baseInput({ idempotencyKey: '  ' }))).rejects.toThrow(
      /Idempotency key is required/
    )
    await expect(
      service.stage({
        ...baseInput(),
        reversibility: 'reversible' as unknown as EffectReversibility
      })
    ).rejects.toThrow(EffectOutboxError)
    expect(await service.listForTask('task-a')).toEqual([])
    expect(existsSync(statePath)).toBe(false)
  })

  it('hands back copies: mutating a returned intent does not change the stored one', async () => {
    const { service } = makeService()
    const intent = await service.stage(baseInput())
    intent.status = 'committed'
    expect((await service.get(intent.id))?.status).toBe('staged')
  })
})

describe('commit', () => {
  it('moves staged to committed, stamps the resolution, and stores the trimmed note', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const committed = await service.commit(staged.id, '  effect ran cleanly  ')
    expect(committed.status).toBe('committed')
    expect(committed.resolutionNote).toBe('effect ran cleanly')
    expect(committed.resolvedAt).toBeTruthy()
    expect(committed.updatedAt).toBe(committed.resolvedAt)
    expect(committed.createdAt).toBe(staged.createdAt)
    expect(await service.listPending()).toEqual([])
  })

  it('is idempotent: re-commit returns the committed intent unchanged', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const committed = await service.commit(staged.id, 'first note')
    const again = await service.commit(staged.id, 'second note')
    expect(again).toEqual(committed)
  })

  it('throws from failed and cancelled intents, and for an unknown id', async () => {
    const { service } = makeService()
    const failed = await service.stage(baseInput({ idempotencyKey: 'key-f' }))
    await service.fail(failed.id, 'boom')
    await expect(service.commit(failed.id)).rejects.toThrow(EffectOutboxError)
    await expect(service.commit(failed.id)).rejects.toThrow(/cannot be committed/)

    const cancelled = await service.stage(baseInput({ idempotencyKey: 'key-c' }))
    await service.cancel(cancelled.id)
    await expect(service.commit(cancelled.id)).rejects.toThrow(/cannot be committed/)

    await expect(service.commit('effect-missing')).rejects.toThrow(/No effect intent/)
    await expect(service.commit('   ')).rejects.toThrow(/required/)
  })
})

describe('fail', () => {
  it('moves staged to failed and stores the reason capped at 500 chars', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const failed = await service.fail(staged.id, '  tool exploded  ')
    expect(failed.status).toBe('failed')
    expect(failed.resolutionNote).toBe('tool exploded')
    expect(failed.resolvedAt).toBeTruthy()
    expect(failed.updatedAt).toBe(failed.resolvedAt)

    const longStaged = await service.stage(baseInput({ idempotencyKey: 'key-long' }))
    const longFailed = await service.fail(longStaged.id, 'x'.repeat(600))
    expect(longFailed.resolutionNote).toHaveLength(500)
    expect(longFailed.resolutionNote).toBe('x'.repeat(500))
  })

  it('is idempotent: re-fail returns the failed intent unchanged', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const failed = await service.fail(staged.id, 'first reason')
    const again = await service.fail(staged.id, 'second reason')
    expect(again).toEqual(failed)
  })

  it('throws from committed and cancelled intents, and for an unknown id', async () => {
    const { service } = makeService()
    const committed = await service.stage(baseInput({ idempotencyKey: 'key-ok' }))
    await service.commit(committed.id)
    await expect(service.fail(committed.id, 'too late')).rejects.toThrow(/cannot be failed/)

    const cancelled = await service.stage(baseInput({ idempotencyKey: 'key-no' }))
    await service.cancel(cancelled.id)
    await expect(service.fail(cancelled.id, 'too late')).rejects.toThrow(/cannot be failed/)

    await expect(service.fail('effect-missing', 'boom')).rejects.toThrow(/No effect intent/)
  })
})

describe('cancel', () => {
  it('cancels a staged intent and returns its compensation tool', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const result = await service.cancel(staged.id, '  user changed their mind  ')
    expect(result.intent.status).toBe('cancelled')
    expect(result.intent.resolutionNote).toBe('user changed their mind')
    expect(result.intent.resolvedAt).toBeTruthy()
    expect(result.compensationTool).toBe('restore_file')
    expect(await service.listPending()).toEqual([])
  })

  it('cancels a committed intent and returns its compensation tool', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    await service.commit(staged.id)
    const result = await service.cancel(staged.id)
    expect(result.intent.status).toBe('cancelled')
    expect(result.compensationTool).toBe('restore_file')
    expect(result.intent.resolutionNote).toBeUndefined()
  })

  it('returns no compensation tool for an intent that recorded none', async () => {
    const { service } = makeService()
    const staged = await service.stage({
      taskId: 'task-a',
      tool: 'send_message',
      reversibility: 'irreversible',
      idempotencyKey: 'key-send'
    })
    await service.commit(staged.id)
    const result = await service.cancel(staged.id)
    expect(result.intent.status).toBe('cancelled')
    expect(result.compensationTool).toBeUndefined()
    expect(result.intent.compensationTool).toBeUndefined()
  })

  it('is idempotent: re-cancel returns the cancelled intent unchanged', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    const first = await service.cancel(staged.id, 'first note')
    const again = await service.cancel(staged.id, 'second note')
    expect(again.intent).toEqual(first.intent)
    expect(again.compensationTool).toBe(first.compensationTool)
  })

  it('throws for a failed intent (nothing to compensate) and for an unknown id', async () => {
    const { service } = makeService()
    const staged = await service.stage(baseInput())
    await service.fail(staged.id, 'boom')
    await expect(service.cancel(staged.id)).rejects.toThrow(EffectOutboxError)
    await expect(service.cancel(staged.id)).rejects.toThrow(/cannot be cancelled/)
    expect((await service.get(staged.id))?.status).toBe('failed')

    await expect(service.cancel('effect-missing')).rejects.toThrow(/No effect intent/)
    await expect(service.cancel('')).rejects.toThrow(/required/)
  })
})

describe('listing', () => {
  it('listPending returns staged intents only, filtered by task when given', async () => {
    const { service } = makeService()
    const a1 = await service.stage(baseInput({ idempotencyKey: 'key-a1' }))
    const a2 = await service.stage(baseInput({ idempotencyKey: 'key-a2' }))
    const b1 = await service.stage(
      baseInput({ taskId: 'task-b', idempotencyKey: 'key-b1' })
    )
    await service.commit(a1.id)
    await service.fail(b1.id, 'boom')

    expect((await service.listPending()).map((entry) => entry.id)).toEqual([a2.id])
    expect((await service.listPending('task-a')).map((entry) => entry.id)).toEqual([a2.id])
    expect(await service.listPending('task-b')).toEqual([])
    expect(await service.listPending('task-z')).toEqual([])
  })

  it('listPending and listForTask order chronologically by createdAt', async () => {
    const { service, dir } = makeService()
    const first = await service.stage(baseInput({ idempotencyKey: 'key-t1' }))
    const second = await service.stage(baseInput({ idempotencyKey: 'key-t2' }))
    const third = await service.stage(baseInput({ idempotencyKey: 'key-t3' }))
    // Stored order stays first/second/third; createdAt is rewritten reversed
    // so the result can only be right if listing sorts by createdAt.
    rewriteIntents(dir, (intents) => {
      const byId = new Map(intents.map((entry) => [entry.id, entry]))
      byId.get(first.id)!.createdAt = '2026-01-01T00:00:03.000Z'
      byId.get(second.id)!.createdAt = '2026-01-01T00:00:02.000Z'
      byId.get(third.id)!.createdAt = '2026-01-01T00:00:01.000Z'
    })
    expect((await service.listForTask('task-a')).map((entry) => entry.id)).toEqual([
      third.id,
      second.id,
      first.id
    ])
    expect((await service.listPending('task-a')).map((entry) => entry.id)).toEqual([
      third.id,
      second.id,
      first.id
    ])
  })

  it('listForTask defaults the limit to 200 and clamps it to [1, 1000]', async () => {
    const { service, dir } = makeService()
    const entries = Array.from({ length: 1005 }, (_, index) =>
      fixtureIntent(
        `effect-${String(index).padStart(4, '0')}`,
        new Date(START_MS + index * 1000).toISOString()
      )
    )
    writeIntents(dir, [...entries].reverse())

    expect(await service.listForTask('task-a')).toHaveLength(200)
    expect((await service.listForTask('task-a', 3)).map((entry) => entry.id)).toEqual([
      'effect-0000',
      'effect-0001',
      'effect-0002'
    ])
    expect(await service.listForTask('task-a', 0)).toHaveLength(1)
    expect(await service.listForTask('task-a', -10)).toHaveLength(1)
    expect(await service.listForTask('task-a', 10000)).toHaveLength(1000)
    expect(await service.listForTask('task-a', Number.NaN)).toHaveLength(200)
    expect(await service.listForTask('task-z')).toEqual([])
  })
})

describe('pruneOlderThan', () => {
  it('removes only resolved intents older than the window and returns the count', async () => {
    const { service, dir } = makeService()
    const oldCommitted = await service.stage(baseInput({ idempotencyKey: 'key-old-ok' }))
    await service.commit(oldCommitted.id)
    const oldFailed = await service.stage(baseInput({ idempotencyKey: 'key-old-fail' }))
    await service.fail(oldFailed.id, 'boom')
    const oldCancelled = await service.stage(baseInput({ idempotencyKey: 'key-old-cancel' }))
    await service.cancel(oldCancelled.id)
    const oldStaged = await service.stage(baseInput({ idempotencyKey: 'key-old-staged' }))
    const recentCommitted = await service.stage(baseInput({ idempotencyKey: 'key-new-ok' }))
    await service.commit(recentCommitted.id)

    const oldIso = daysAgoIso(10)
    const ancientIso = daysAgoIso(30)
    const recentIso = daysAgoIso(1)
    rewriteIntents(dir, (intents) => {
      for (const intent of intents) {
        if (intent.id === oldStaged.id) {
          intent.createdAt = ancientIso
          intent.updatedAt = ancientIso
        } else if (intent.id === recentCommitted.id) {
          intent.createdAt = recentIso
          intent.updatedAt = recentIso
          intent.resolvedAt = recentIso
        } else {
          intent.createdAt = oldIso
          intent.updatedAt = oldIso
          intent.resolvedAt = oldIso
        }
      }
    })

    expect(await service.pruneOlderThan(7)).toBe(3)
    expect(await service.get(oldCommitted.id)).toBeNull()
    expect(await service.get(oldFailed.id)).toBeNull()
    expect(await service.get(oldCancelled.id)).toBeNull()
    expect((await service.get(oldStaged.id))?.status).toBe('staged')
    expect((await service.get(recentCommitted.id))?.status).toBe('committed')
    expect(readStateFile(dir).intents).toHaveLength(2)

    expect(await service.pruneOlderThan(7)).toBe(0)
    await expect(service.pruneOlderThan(-1)).rejects.toThrow(EffectOutboxError)
    await expect(service.pruneOlderThan(Number.NaN)).rejects.toThrow(EffectOutboxError)
  })
})

describe('tolerant load', () => {
  it('quarantines a corrupt (unparseable) state file instead of silently wiping it', async () => {
    const { service, dir, reopen } = makeService()
    const stateDir = join(dir, 'effect-outbox')
    mkdirSync(stateDir, { recursive: true })
    const corrupt = '{{{ not json'
    writeFileSync(join(stateDir, 'outbox.json'), corrupt, 'utf8')

    expect(await service.listForTask('task-a')).toEqual([])
    expect(await service.listPending()).toEqual([])
    expect(await service.get('effect-anything')).toBeNull()

    /* The bytes survive under the quarantine name; nothing was deleted. */
    const quarantined = readdirSync(stateDir).filter((name) =>
      name.startsWith('outbox.json.corrupt-')
    )
    expect(quarantined).toHaveLength(1)
    expect(readFileSync(join(stateDir, quarantined[0]!), 'utf8')).toBe(corrupt)
    expect(existsSync(join(stateDir, 'outbox.json'))).toBe(false)

    const intent = await service.stage(baseInput())
    expect(await reopen().get(intent.id)).toEqual(intent)
    expect(readStateFile(dir).intents).toHaveLength(1)
  })

  it('quarantines a wrong-shaped store and skips malformed entries', async () => {
    const { service, dir } = makeService()
    const stateDir = join(dir, 'effect-outbox')
    mkdirSync(stateDir, { recursive: true })
    const wrongVersion = JSON.stringify({
      version: 99,
      intents: [fixtureIntent('effect-x', '2026-01-01T00:00:00.000Z')]
    })
    writeFileSync(join(stateDir, 'outbox.json'), wrongVersion, 'utf8')
    expect(await service.listForTask('task-a')).toEqual([])
    const quarantined = readdirSync(stateDir).find((name) =>
      name.startsWith('outbox.json.corrupt-')
    )
    expect(quarantined).toBeTruthy()
    expect(readFileSync(join(stateDir, quarantined!), 'utf8')).toBe(wrongVersion)

    const valid = fixtureIntent('effect-valid', '2026-01-01T00:00:00.000Z')
    writeIntents(dir, [
      { id: 'effect-broken' } as unknown as EffectIntent,
      valid,
      { ...valid, idempotencyKey: 'key-other' }
    ])
    expect((await service.listForTask('task-a')).map((entry) => entry.id)).toEqual([
      'effect-valid'
    ])
  })
})

describe('startup reconciliation', () => {
  it('surfaces leftover staged intents once (never executing them) and prunes old resolved ones', async () => {
    const { service, dir } = makeService()
    const oldResolved = daysAgoIso(45)
    writeIntents(dir, [
      fixtureIntent('effect-staged', daysAgoIso(40), {
        tool: 'send_email',
        taskId: 'task-z',
        compensationTool: 'recall_email'
      }),
      fixtureIntent('effect-old-committed', daysAgoIso(60), {
        status: 'committed',
        resolvedAt: oldResolved,
        updatedAt: oldResolved
      }),
      fixtureIntent('effect-recent-committed', daysAgoIso(2), {
        status: 'committed',
        resolvedAt: daysAgoIso(2),
        updatedAt: daysAgoIso(2)
      })
    ])
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      /* The first operation on the instance is the startup reconciliation. */
      expect((await service.listPending()).map((entry) => entry.id)).toEqual([
        'effect-staged'
      ])
      expect(warn).toHaveBeenCalledTimes(1)
      const message = String(warn.mock.calls[0]![0])
      expect(message).toContain('effect-staged')
      expect(message).toContain('send_email')
      expect(message).toContain('never executed automatically')
      /* Surfaced, not executed: the staged intent keeps its status. */
      expect((await service.get('effect-staged'))?.status).toBe('staged')
    } finally {
      warn.mockRestore()
    }
    expect(readStateFile(dir).intents.map((entry) => entry.id).sort()).toEqual([
      'effect-recent-committed',
      'effect-staged'
    ])

    /* Once per instance: a later operation does not re-log the leftovers. */
    const warnAgain = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      await service.listForTask('task-z')
      expect(warnAgain).not.toHaveBeenCalled()
    } finally {
      warnAgain.mockRestore()
    }
  })

  it('reconcile() reports leftovers, honours a custom retention, and is idempotent by key', async () => {
    const { service, dir } = makeService()
    writeIntents(dir, [
      fixtureIntent('effect-staged', daysAgoIso(10), { idempotencyKey: 'key-keep' }),
      fixtureIntent('effect-resolved', daysAgoIso(10), {
        status: 'committed',
        resolvedAt: daysAgoIso(10),
        updatedAt: daysAgoIso(10)
      })
    ])
    const report = await service.reconcile({ retentionDays: 7 })
    expect(report.leftover.map((entry) => entry.id)).toEqual(['effect-staged'])
    expect(report.pruned).toBe(1)
    expect(readStateFile(dir).intents.map((entry) => entry.id)).toEqual(['effect-staged'])

    /* Idempotent by key: staging the leftover's key returns that same intent. */
    const restaged = await service.stage(
      baseInput({ idempotencyKey: 'key-keep', taskId: 'task-other' })
    )
    expect(restaged.id).toBe('effect-staged')
    expect(restaged.taskId).toBe('task-a')
    expect((await service.reconcile({ retentionDays: 7 })).pruned).toBe(0)
  })
})

describe('singleton', () => {
  it('exports one lazily-resolved shared instance', () => {
    expect(effectOutbox).toBeInstanceOf(EffectOutbox)
    expect(new EffectOutbox()).toBeInstanceOf(EffectOutbox)
  })
})
