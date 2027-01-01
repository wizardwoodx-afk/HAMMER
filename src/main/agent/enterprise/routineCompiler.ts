import { createHash } from 'node:crypto'
import type { ToolHistoryEntry } from '../harness/types'

/**
 * SelfImpulse Observation-Based Routine Compiler ("Show & Tell").
 *
 * Converts a successful task's executed tool sequence into a replay-safe,
 * parameterized routine template with a deterministic idempotency key.
 */

export interface RoutineStep {
  order: number
  tool: string
  targetTemplate?: string
}

export interface CompiledRoutine {
  routineId: string
  title: string
  steps: RoutineStep[]
  requiredTools: string[]
  idempotencyKey: string
  createdAt: string
}

export function compileRoutineFromTrace(input: {
  title: string
  trace: ToolHistoryEntry[]
}): CompiledRoutine {
  const successful = input.trace.filter((entry) => !entry.isError)
  const steps: RoutineStep[] = successful.map((entry, index) => ({
    order: index + 1,
    tool: entry.tool,
    ...(entry.target ? { targetTemplate: entry.target } : {})
  }))

  const requiredTools = [...new Set(successful.map((entry) => entry.tool))]
  const idempotencyKey = createHash('sha256')
    .update(JSON.stringify({ title: input.title.trim(), steps }))
    .digest('hex')

  return {
    routineId: `rt_${idempotencyKey.slice(0, 12)}`,
    title: input.title.trim() || 'Recorded workflow routine',
    steps,
    requiredTools,
    idempotencyKey,
    createdAt: new Date().toISOString()
  }
}
