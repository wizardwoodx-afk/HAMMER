/**
 * Heartbeat selection: which queued wake, if any, each agent gets this tick.
 *
 * A heartbeat is a request to wake one agent for one reason. Agents can be
 * woken many ways at once, but a single turn should answer the most important
 * reason and let the rest wait: the selector coalesces per agent. Priority is
 * deliberate:
 *
 *   approval-resolution > comment > assignment > manual > schedule
 *
 * An approval resolution unblocks work that is already parked; a comment is a
 * person waiting; an assignment is new work; a manual nudge is an operator
 * choice; a schedule is routine. Within one priority the longest-waiting wake
 * goes first.
 */
import type { AgentMember, Heartbeat, HeartbeatTrigger } from './schemas'

export const HEARTBEAT_TRIGGER_PRIORITY: Record<HeartbeatTrigger, number> = {
  'approval-resolution': 5,
  comment: 4,
  assignment: 3,
  manual: 2,
  schedule: 1
}

export const DEFAULT_MAX_HEARTBEATS_PER_TICK = 20

/** A refused wake waits before it is tried again: 2 minutes, doubling, capped
 *  at half an hour. Without this a refusal would be re-selected on every tick. */
export const HEARTBEAT_RETRY_BASE_MS = 2 * 60_000
export const HEARTBEAT_RETRY_MAX_MS = 30 * 60_000

export function heartbeatRetryAt(nowIso: string, attempts: number): string {
  const base = Date.parse(nowIso)
  if (!Number.isFinite(base)) return nowIso
  const attempt = Math.max(1, Math.min(Math.floor(attempts), 16))
  const delay = Math.min(HEARTBEAT_RETRY_BASE_MS * 2 ** (attempt - 1), HEARTBEAT_RETRY_MAX_MS)
  return new Date(base + delay).toISOString()
}

export interface HeartbeatSelectionOptions {
  /** ISO time of the tick. */
  now: string
  /** When supplied, only agents with status `active` are eligible. */
  agents?: readonly Pick<AgentMember, 'id' | 'status'>[]
  maxPerTick?: number
  /** A wake refused this many times stays queued but is no longer selected:
   *  the parking lot, not a hot loop. */
  maxAttempts?: number
}

function dueAt(heartbeat: Heartbeat): number {
  return heartbeat.scheduledFor === null ? 0 : Date.parse(heartbeat.scheduledFor)
}

function createdAt(heartbeat: Heartbeat): number {
  return Date.parse(heartbeat.createdAt)
}

function compareHeartbeats(a: Heartbeat, b: Heartbeat): number {
  const priority = HEARTBEAT_TRIGGER_PRIORITY[b.trigger] - HEARTBEAT_TRIGGER_PRIORITY[a.trigger]
  if (priority !== 0) return priority
  const due = dueAt(a) - dueAt(b)
  if (due !== 0) return due
  const created = createdAt(a) - createdAt(b)
  if (created !== 0) return created
  return a.id.localeCompare(b.id)
}

export function isHeartbeatDue(heartbeat: Heartbeat, nowMs: number): boolean {
  if (heartbeat.status !== 'queued') return false
  return dueAt(heartbeat) <= nowMs
}

/**
 * The due wakes to hand to the runtime this tick, at most one per agent and
 * never for an agent that is paused or inactive.
 */
export function selectDueHeartbeats(
  heartbeats: readonly Heartbeat[],
  options: HeartbeatSelectionOptions
): Heartbeat[] {
  const nowMs = Date.parse(options.now)
  if (!Number.isFinite(nowMs)) throw new Error(`Heartbeat selection needs a valid time, got "${options.now}".`)

  const eligible = options.agents
    ? new Set(options.agents.filter((agent) => agent.status === 'active').map((agent) => agent.id))
    : null

  const bestPerAgent = new Map<string, Heartbeat>()
  for (const heartbeat of heartbeats) {
    if (!isHeartbeatDue(heartbeat, nowMs)) continue
    if (options.maxAttempts !== undefined && heartbeat.attempts >= options.maxAttempts) continue
    if (eligible && !eligible.has(heartbeat.agentId)) continue
    const current = bestPerAgent.get(heartbeat.agentId)
    if (!current || compareHeartbeats(heartbeat, current) < 0) bestPerAgent.set(heartbeat.agentId, heartbeat)
  }

  const limit = Math.max(1, options.maxPerTick ?? DEFAULT_MAX_HEARTBEATS_PER_TICK)
  return [...bestPerAgent.values()].sort(compareHeartbeats).slice(0, limit)
}
