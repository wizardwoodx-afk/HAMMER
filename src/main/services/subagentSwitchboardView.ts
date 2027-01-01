/**
 * The secret-free projection of the Sub-agent Switchboard for IPC.
 *
 * The switchboard's own records carry the mandate (objective, context, tool
 * lists, writable prefixes), the settled result text, call briefs and answers.
 * None of that belongs on a read-only renderer surface: this module keeps only
 * lifecycle metadata - a run's id, slot, role and timestamps, a call's id and
 * state - and drops everything that could quote agent content.
 *
 * The projection is pure and takes plain records, so it is tested without a
 * store or Electron. The role is an in-process hint (the run record does not
 * store the role it was spawned under): a caller that knows it passes it in,
 * and an unknown worker reads as null rather than a guessed role.
 */
import type { SubagentSwitchboardRole, SubagentSwitchboardView } from '@shared/types'
import type { CallRecord, SubagentRunRecord } from './subagentSwitchboard'

/** Newest runs/calls kept in one view: enough for the live board, bounded. */
export const SWITCHBOARD_VIEW_LIMIT = 200

export interface SwitchboardViewInput {
  runs: readonly SubagentRunRecord[]
  calls: readonly CallRecord[]
  /** Process-local role hint for one hired worker, when it is still known. */
  roleOf?: (childAgentId: string) => SubagentSwitchboardRole | null
  limit?: number
}

function newestFirst<T>(entries: readonly T[], at: (entry: T) => string): T[] {
  return [...entries].sort((a, b) => at(b).localeCompare(at(a)))
}

export function projectSwitchboardView(input: SwitchboardViewInput): SubagentSwitchboardView {
  const limit =
    typeof input.limit === 'number' && Number.isInteger(input.limit) && input.limit > 0
      ? input.limit
      : SWITCHBOARD_VIEW_LIMIT
  return {
    runs: newestFirst(input.runs, (run) => run.spawnedAt)
      .slice(0, limit)
      .map((run) => ({
        id: run.id,
        slot: run.slotName,
        role: input.roleOf?.(run.childAgentId) ?? null,
        status: run.status,
        started: run.startedAt,
        ended: run.settledAt ?? run.reapedAt
      })),
    calls: newestFirst(input.calls, (call) => call.placedAt)
      .slice(0, limit)
      .map((call) => ({ id: call.id, state: call.status }))
  }
}
