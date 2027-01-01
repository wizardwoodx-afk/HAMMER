/**
 * PTC-lite (Programmatic Tool Calling - Declarative Batch) for SelfImpulse.
 *
 * Executes a bounded declarative batch of tool calls where EVERY individual
 * call is routed through the caller's governed `executeTool` callback
 * (Nomos -> approvals -> receipts). Never uses eval/vm and never bypasses
 * policy checks.
 */

export const MAX_PTC_BATCH_SIZE = 8

export interface PtcCallSpec {
  id: string
  toolName: string
  args: Record<string, unknown>
}

export interface PtcCallOutcome {
  id: string
  toolName: string
  ok: boolean
  output?: string
  error?: string
  durationMs: number
}

export type GovernedToolDispatcher = (
  toolName: string,
  args: Record<string, unknown>,
  signal: AbortSignal
) => Promise<{ ok: boolean; output?: string; error?: string }>

export interface PtcBatchOptions {
  maxBatchSize?: number
  stopOnError?: boolean
  signal?: AbortSignal
}

export async function executePtcBatch(
  calls: readonly PtcCallSpec[],
  dispatch: GovernedToolDispatcher,
  options: PtcBatchOptions = {}
): Promise<PtcCallOutcome[]> {
  const limit = Math.min(options.maxBatchSize ?? MAX_PTC_BATCH_SIZE, MAX_PTC_BATCH_SIZE)
  if (calls.length > limit) {
    throw new RangeError(`PTC batch size ${calls.length} exceeds maximum ${limit}`)
  }

  const results: PtcCallOutcome[] = []
  const controller = new AbortController()
  const onAbort = (): void => controller.abort()
  options.signal?.addEventListener('abort', onAbort, { once: true })

  try {
    for (const call of calls) {
      if (controller.signal.aborted) {
        results.push({
          id: call.id,
          toolName: call.toolName,
          ok: false,
          error: 'Aborted',
          durationMs: 0
        })
        continue
      }

      const started = Date.now()
      try {
        const res = await dispatch(call.toolName, call.args, controller.signal)
        results.push({
          id: call.id,
          toolName: call.toolName,
          ok: res.ok,
          output: res.output,
          error: res.error,
          durationMs: Date.now() - started
        })
        if (!res.ok && options.stopOnError) {
          break
        }
      } catch (err) {
        results.push({
          id: call.id,
          toolName: call.toolName,
          ok: false,
          error: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - started
        })
        if (options.stopOnError) {
          break
        }
      }
    }
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
  }

  return results
}
