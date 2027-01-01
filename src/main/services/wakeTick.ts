/**
 * Wake Tick — one deterministic sweep of the Wake Queue's due timers.
 *
 * `runWakeTick` asks the queue which agents' opt-in timers are due, drains
 * each due agent's pending wakes (oldest first, capped per agent), and
 * hands the batch to a caller-supplied `dispatch`. It holds no state of
 * its own and touches nothing but the queue and the callback, so the
 * autonomous engine's heartbeat can call it on every tick and tests can
 * drive it with a fake queue clock.
 *
 * Semantics worth knowing:
 * - `dueTimerAgents()` marks a timer fired as it reports it, so a due
 *   agent with no queued entries still appears in `dueAgents` (and its
 *   timer is consumed) even though nothing is dispatched for it. That is
 *   the queue's documented behaviour, not a tick-level decision.
 * - Entries are drained before `dispatch` runs. If `dispatch` throws for
 *   one agent, that agent is skipped from `dispatched` (its drained
 *   entries are not requeued) and the remaining agents are still
 *   processed — one failing consumer must not starve the others.
 * - Agents that are not due are never drained: their pending entries
 *   stay queued for a later tick.
 * - After the wake processing above, the tick also kicks the teammate
 *   handoff drain (`teammateExecutor.drainPending()`) fire-and-forget: the
 *   pending-handoff list is the truth and the `handoff` wake is only a
 *   trigger, so the drain — idempotent and per-teammate serialized — runs
 *   regardless of which timers were due. A drain failure is warned and
 *   swallowed; it must never break the caller's watcher loop.
 */
import type { WakeEntry, WakeQueue } from './wakeQueue'
import { teammateExecutor } from './teammateExecutor'

export interface WakeTickResult {
  dueAgents: string[]
  dispatched: { agentId: string; entries: WakeEntry[] }[]
}

const DEFAULT_MAX_PER_AGENT = 10

/**
 * Drain and dispatch the pending wakes of every agent whose timer is due.
 * `opts.maxPerAgent` caps how many entries one agent may drain in a
 * single tick (default 10); anything beyond the cap stays queued.
 */
export function runWakeTick(
  queue: WakeQueue,
  dispatch: (agentId: string, entries: WakeEntry[]) => void,
  opts?: { maxPerAgent?: number }
): WakeTickResult {
  const maxPerAgent = opts?.maxPerAgent ?? DEFAULT_MAX_PER_AGENT
  const dueAgents = queue.dueTimerAgents()
  const dispatched: { agentId: string; entries: WakeEntry[] }[] = []
  for (const agentId of dueAgents) {
    const entries = queue.drain(agentId, maxPerAgent)
    if (entries.length === 0) continue
    try {
      dispatch(agentId, entries)
    } catch {
      /* Skipped from `dispatched`; the entries are already drained, and
         the remaining due agents still get their turn. */
      continue
    }
    dispatched.push({ agentId, entries })
  }
  /* Teammate handoffs are consumed here, after the wake processing above:
     creating a handoff only queues it (plus a `handoff` wake), and this
     tick — driven by the autonomous heartbeat — is the loop that exists
     to run it. Fire-and-forget so `runWakeTick` stays synchronous for its
     existing callers: the drain is idempotent (the pending list is the
     truth) and serialized per teammate, and any failure is warn-only, so
     a broken drain can never break the watcher loop. */
  void teammateExecutor.drainPending().catch((error: unknown) => {
    console.warn(
      '[wakeTick] teammate handoff drain failed:',
      error instanceof Error ? error.message : String(error)
    )
  })
  return { dueAgents, dispatched }
}
