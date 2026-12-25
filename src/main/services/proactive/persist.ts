/**
 * Persistence: three JSON files under `data/proactive/`.
 *
 *   insights.json  — the durable proposal inbox (all statuses)
 *   activity.json  — the decision log the undo trail and the pane read from
 *   state.json     — level, budget counters, learned weights, last look
 *
 * Every write goes through the repo's own `atomicWriteJson` (unique temp file,
 * fsync, rename with Windows retry, serialized per-file write chain), so a
 * crash mid-write costs nothing and two writers cannot interleave. Loads are
 * forgiving the same way the old service was: a row that predates a field is
 * repaired on the way in, never trusted as-is.
 */
import { join } from 'node:path'
import { atomicWriteJson, readJsonTolerant } from '../../util'
import { localTimeZone } from './watcherPolicy'
import type { ActivityEntry, EngineState, InsightRecord, WatchRecord } from './types'
import { MAX_STORED_ACTIVITY, MAX_STORED_INSIGHTS } from './constants'

export const INSIGHTS_FILE = 'insights.json'
export const ACTIVITY_FILE = 'activity.json'
export const STATE_FILE = 'state.json'

export function defaultState(nowMs: number): EngineState {
  const date = new Date(nowMs)
  const dayKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return {
    version: 1,
    level: 'balanced',
    cadenceMinutes: 30,
    minSeverity: 'suggestion',
    quietHours: null,
    budgetPerDay: null,
    spentDay: 0,
    dayKey,
    llmCallsDay: 0,
    llmCallsDayKey: dayKey,
    weights: {},
    lastLookAt: null,
    watching: [],
    dailyBrief: false,
    briefTimezone: localTimeZone(),
    lastBriefOn: null,
    wakeDay: null,
    wakesOnDay: 0,
    lastWakeAt: null,
    lastRejectedCount: 0
  }
}

function isoOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && value ? value : fallback
}

/** A stored insight can predate any field added later; repair, do not trust. */
export function reviveInsight(row: InsightRecord): InsightRecord | null {
  if (!row || typeof row.id !== 'string' || typeof row.title !== 'string') return null
  const seenAt = isoOr(row.lastSeenAt, isoOr(row.timestamp, new Date(0).toISOString()))
  const status: InsightRecord['status'] =
    row.status === 'dismissed' || row.status === 'acted' ? row.status : 'open'
  return {
    ...row,
    severity: row.severity === 'warning' || row.severity === 'suggestion' || row.severity === 'info' ? row.severity : 'info',
    status,
    firstSeenAt: isoOr(row.firstSeenAt, seenAt),
    lastSeenAt: seenAt,
    origin: isoOr(row.origin, 'workspace'),
    triggerKind:
      row.triggerKind === 'task_event' || row.triggerKind === 'schedule_tick' || row.triggerKind === 'file_change'
        ? row.triggerKind
        : 'heartbeat',
    evidence: Array.isArray(row.evidence)
      ? row.evidence.filter((item) => item && typeof item.detail === 'string')
      : [],
    confidence: typeof row.confidence === 'number' && row.confidence >= 0 && row.confidence <= 1 ? row.confidence : 0.5,
    score: typeof row.score === 'number' && Number.isFinite(row.score) ? row.score : 0.5,
    surfaced: row.surfaced !== false,
    fingerprint:
      typeof row.fingerprint === 'string' && row.fingerprint
        ? row.fingerprint
        : `fp_legacy_${row.id.replace(/[^a-z0-9]/gi, '').slice(0, 24)}`
  }
}

export class ProactivePersistence {
  constructor(private readonly dir: () => string) {}

  file(name: string): string {
    return join(this.dir(), name)
  }

  async loadInsights(): Promise<InsightRecord[]> {
    const rows = await readJsonTolerant<InsightRecord[]>(this.file(INSIGHTS_FILE), [])
    return Array.isArray(rows) ? (rows.map(reviveInsight).filter(Boolean) as InsightRecord[]) : []
  }

  async saveInsights(rows: InsightRecord[]): Promise<void> {
    const kept = rows
      .slice()
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
      .slice(0, MAX_STORED_INSIGHTS)
    await atomicWriteJson(this.file(INSIGHTS_FILE), kept)
  }

  async loadActivity(): Promise<ActivityEntry[]> {
    const rows = await readJsonTolerant<ActivityEntry[]>(this.file(ACTIVITY_FILE), [])
    return Array.isArray(rows)
      ? rows.filter((row) => row && typeof row.id === 'string' && typeof row.kind === 'string')
      : []
  }

  async saveActivity(entries: ActivityEntry[]): Promise<void> {
    await atomicWriteJson(this.file(ACTIVITY_FILE), entries.slice(-MAX_STORED_ACTIVITY))
  }

  async loadState(nowMs: number): Promise<EngineState> {
    const stored = await readJsonTolerant<Partial<EngineState>>(this.file(STATE_FILE), {})
    const base = defaultState(nowMs)
    const level = stored.level === 'off' || stored.level === 'balanced' || stored.level === 'high' ? stored.level : base.level
    return {
      ...base,
      ...stored,
      version: 1,
      level,
      cadenceMinutes:
        typeof stored.cadenceMinutes === 'number' && Number.isFinite(stored.cadenceMinutes)
          ? Math.min(720, Math.max(5, Math.round(stored.cadenceMinutes)))
          : base.cadenceMinutes,
      minSeverity:
        stored.minSeverity === 'info' || stored.minSeverity === 'suggestion' || stored.minSeverity === 'warning'
          ? stored.minSeverity
          : base.minSeverity,
      quietHours:
        stored.quietHours &&
        typeof stored.quietHours.start === 'number' &&
        typeof stored.quietHours.end === 'number' &&
        stored.quietHours.start >= 0 &&
        stored.quietHours.start <= 23 &&
        stored.quietHours.end >= 0 &&
        stored.quietHours.end <= 23
          ? { start: stored.quietHours.start, end: stored.quietHours.end }
          : null,
      budgetPerDay:
        typeof stored.budgetPerDay === 'number' && Number.isFinite(stored.budgetPerDay) && stored.budgetPerDay >= 0
          ? Math.round(stored.budgetPerDay)
          : null,
      spentDay: typeof stored.spentDay === 'number' && Number.isFinite(stored.spentDay) ? Math.max(0, Math.round(stored.spentDay)) : 0,
      dayKey: typeof stored.dayKey === 'string' ? stored.dayKey : base.dayKey,
      llmCallsDay: typeof stored.llmCallsDay === 'number' && Number.isFinite(stored.llmCallsDay) ? Math.max(0, Math.round(stored.llmCallsDay)) : 0,
      llmCallsDayKey: typeof stored.llmCallsDayKey === 'string' ? stored.llmCallsDayKey : base.llmCallsDayKey,
      weights:
        stored.weights && typeof stored.weights === 'object' && !Array.isArray(stored.weights)
          ? Object.fromEntries(
              Object.entries(stored.weights)
                .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]))
            )
          : {},
      lastLookAt: typeof stored.lastLookAt === 'number' && Number.isFinite(stored.lastLookAt) ? stored.lastLookAt : null,
      watching: Array.isArray(stored.watching)
        ? (stored.watching as unknown[]).filter(
            (record): record is WatchRecord =>
              Boolean(record) && typeof (record as WatchRecord).path === 'string' && typeof (record as WatchRecord).readable === 'boolean'
          )
        : []
    }
  }

  async saveState(state: EngineState): Promise<void> {
    await atomicWriteJson(this.file(STATE_FILE), state)
  }

  /** Whether the engine has ever persisted anything — the migration guard. */
  async hasAnyFile(): Promise<boolean> {
    const { promises: fs } = await import('node:fs')
    for (const name of [INSIGHTS_FILE, ACTIVITY_FILE, STATE_FILE]) {
      try {
        await fs.stat(this.file(name))
        return true
      } catch {
        // missing is fine
      }
    }
    return false
  }
}
