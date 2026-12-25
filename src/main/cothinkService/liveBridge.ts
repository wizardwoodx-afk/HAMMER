/**
 * Feeds the shared systems runtime from live Home engine events.
 *
 * Only data the envelope actually carries is forwarded. Where an event has no
 * matching input for an operation, the mapping is skipped and the reason is
 * written below, so a quiet no-op is never mistaken for a wiring failure.
 * Nothing here throws: the engine's event push must not depend on this module.
 */

import type { RunEventEnvelope } from '@co-think/contracts'
import type { CothinkSystemsOperation, CothinkSystemsRequest } from '@shared/cothink'
import { getSharedRuntime, type SystemsRuntime } from './systemsRuntime'

/** The systems door bounds a statement to this many characters. */
const MAX_STATEMENT = 2_000

/** Cap the warnings so a noisy engine cannot flood the console. */
const MAX_WARNINGS = 5
let warningCount = 0

type ObservationRecorded = RunEventEnvelope<'observation.recorded'>

function isObservationRecorded(envelope: RunEventEnvelope): envelope is ObservationRecorded {
  return envelope.type === 'observation.recorded'
}

/** A short, fixed message: neither the envelope nor its text is ever logged. */
function boundedWarn(operation?: CothinkSystemsOperation): void {
  if (warningCount >= MAX_WARNINGS) return
  warningCount += 1
  console.warn(operation === undefined
    ? '[cothink] systems observation skipped'
    : `[cothink] systems observation failed for ${operation}`)
}

/**
 * Map one envelope to a systems operation, or null when the data is missing.
 */
function mapEvent(envelope: RunEventEnvelope): CothinkSystemsRequest | null {
  if (isObservationRecorded(envelope)) {
    // A recorded observation is already a bounded statement of what was seen.
    const statement = envelope.payload.summary.trim().slice(0, MAX_STATEMENT)
    if (statement.length === 0) return null
    return {
      op: 'surfaces.write',
      input: { kind: 'fact', statement, source: 'capture' }
    }
  }

  /*
   * Skipped mappings, each with the data the envelope does not carry:
   *
   * - run.created / step.status -> pursuit.tick: the tick needs a campaign id
   *   bound to the shared pursuit engine, plus spoon and deadline figures. The
   *   envelope has a run id and step ids, but no bound campaign; supplying one
   *   would mean inventing state the engine never produced.
   * - step.status / plan.revised -> focus: an attention observation needs
   *   minutes, a productive flag and an attention label. None are present, and
   *   focus.evaluate only reads, so calling it would just report no data.
   * - artifact.registered -> ambient.ingest: an item needs a work surface and
   *   that surface needs a granted permission in the shared fabric. The event
   *   carries a path and a hash, not a surface, and no permission is granted.
   * - user.message / assistant.message -> surfaces.write: the text exists,
   *   but forwarding whole conversation lines would copy their content into
   *   another store. Only recorded observations are surfaced as facts here.
   * - every other event: no field maps to a systems input without a guess.
   */
  return null
}

/**
 * Observe one engine event against the shared runtime. The returned promise
 * settles when the operation has been applied; a rejected runtime call is
 * contained here so the caller (the engine event push) is never interrupted.
 */
export function observeCoThinkEvent(
  envelope: RunEventEnvelope,
  runtime: Pick<SystemsRuntime, 'run'> = getSharedRuntime()
): Promise<void> {
  let mapped: CothinkSystemsRequest
  try {
    const request = mapEvent(envelope)
    if (request === null) return Promise.resolve()
    mapped = request
  } catch {
    boundedWarn()
    return Promise.resolve()
  }

  try {
    return runtime.run(mapped).then(
      () => undefined,
      () => boundedWarn(mapped.op)
    )
  } catch {
    boundedWarn(mapped.op)
    return Promise.resolve()
  }
}
