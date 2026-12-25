import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { atomicWriteJson } from '../../util'
import { MAX_STORED_ACTIVITY, MAX_STORED_INSIGHTS } from './constants'
import { ProactivePersistence, reviveInsight } from './persist'
import type { ActivityEntry, InsightRecord } from './types'

const dirs: string[] = []

async function freshDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'si-proactive-persist-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

function insightRow(i: number, over: Partial<InsightRecord> = {}): InsightRecord {
  const stamp = new Date(Date.parse('2026-11-03T12:00:00.000Z') + i * 1000).toISOString()
  return {
    id: `ins_${i}`,
    title: `Finding ${i}`,
    description: 'because',
    severity: 'warning',
    timestamp: stamp,
    workspacePath: 'D:/watched',
    workspaceLabel: 'watched',
    fingerprint: `fp_${i}`,
    status: 'open',
    firstSeenAt: stamp,
    lastSeenAt: stamp,
    origin: 'workspace',
    triggerKind: 'heartbeat',
    evidence: [{ kind: 'scan', detail: 'seen' }],
    confidence: 0.8,
    score: 0.8,
    surfaced: true,
    ...over
  }
}

function activityRow(i: number): ActivityEntry {
  return {
    id: `act_${i}`,
    at: new Date(Date.parse('2026-11-03T12:00:00.000Z') + i * 1000).toISOString(),
    atMs: Date.parse('2026-11-03T12:00:00.000Z') + i * 1000,
    kind: 'raised',
    insightId: `ins_${i}`
  }
}

describe('proactive persistence', () => {
  it('round-trips insights, activity and state through the three files', async () => {
    const dir = await freshDir()
    const store = new ProactivePersistence(() => dir)
    await store.saveInsights([insightRow(1), insightRow(2, { status: 'dismissed' })])
    await store.saveActivity([activityRow(1)])
    await store.saveState({
      ...(await store.loadState(Date.now())),
      level: 'high',
      cadenceMinutes: 15,
      minSeverity: 'info',
      quietHours: { start: 22, end: 7 },
      weights: { workspace: 0.6 },
      spentDay: 2
    })

    const reloaded = new ProactivePersistence(() => dir)
    const insights = await reloaded.loadInsights()
    expect(insights).toHaveLength(2)
    expect(insights.find((row) => row.status === 'dismissed')).toBeTruthy()
    const activity = await reloaded.loadActivity()
    expect(activity).toHaveLength(1)
    const state = await reloaded.loadState(Date.now())
    expect(state.level).toBe('high')
    expect(state.quietHours).toEqual({ start: 22, end: 7 })
    expect(state.weights.workspace).toBe(0.6)

    for (const name of ['insights.json', 'activity.json', 'state.json']) {
      const raw = await readFile(store.file(name), 'utf8')
      expect(() => JSON.parse(raw)).not.toThrow()
    }
  })

  it('trims to the storage caps, newest first', async () => {
    const dir = await freshDir()
    const store = new ProactivePersistence(() => dir)
    const many = Array.from({ length: MAX_STORED_INSIGHTS + 20 }, (_, i) => insightRow(i))
    await store.saveInsights(many)
    const kept = await store.loadInsights()
    expect(kept.length).toBe(MAX_STORED_INSIGHTS)
    // The newest rows survive: lastSeenAt descending on save means ins_149..ins_20 are kept.
    expect(kept[0].id).toBe(`ins_${MAX_STORED_INSIGHTS + 19}`)

    const loud = Array.from({ length: MAX_STORED_ACTIVITY + 60 }, (_, i) => activityRow(i))
    await store.saveActivity(loud)
    const tail = await store.loadActivity()
    expect(tail.length).toBe(MAX_STORED_ACTIVITY)
    expect(tail[tail.length - 1].id).toBe(`act_${MAX_STORED_ACTIVITY + 59}`)
  })

  it('repairs rows that predate a field instead of trusting the file', async () => {
    const dir = await freshDir()
    const store = new ProactivePersistence(() => dir)
    // A legacy-ish row: no origin, no evidence, no confidence, unknown status.
    const legacy = {
      id: 'ins_old',
      title: 'Old finding',
      description: 'old',
      severity: 'warning',
      timestamp: '2026-10-01T00:00:00.000Z',
      workspacePath: 'D:/watched',
      workspaceLabel: 'watched',
      fingerprint: 'fp_old',
      status: 'wat?',
      firstSeenAt: '2026-10-01T00:00:00.000Z',
      lastSeenAt: '2026-10-01T00:00:00.000Z'
    }
    await atomicWriteJson(store.file('insights.json'), [legacy])
    const rows = await store.loadInsights()
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('open')
    expect(rows[0].origin).toBe('workspace')
    expect(rows[0].evidence).toEqual([])
    expect(rows[0].confidence).toBe(0.5)

    const broken = reviveInsight({ ...rows[0], id: undefined as unknown as string })
    expect(broken).toBeNull()
  })

  it('reads a corrupt file as empty rather than crashing the engine', async () => {
    const dir = await freshDir()
    const store = new ProactivePersistence(() => dir)
    await atomicWriteJson(store.file('state.json'), { level: 'nonsense', cadenceMinutes: 'thirty', quietHours: { start: 99 } })
    const state = await store.loadState(Date.parse('2026-11-03T12:00:00.000Z'))
    expect(state.level).toBe('balanced') // default restored
    expect(state.cadenceMinutes).toBe(30)
    expect(state.quietHours).toBeNull()
    expect(await store.hasAnyFile()).toBe(true)
  })

  it('hasAnyFile is false before the first save', async () => {
    const dir = await freshDir()
    const store = new ProactivePersistence(() => dir)
    expect(await store.hasAnyFile()).toBe(false)
  })
})
