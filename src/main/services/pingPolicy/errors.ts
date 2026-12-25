/**
 * Typed failures for the learned ping policy.
 *
 * Codes are namespaced `pingPolicy/`; details are JSON-safe and never carry
 * message content (the learner sees kinds and counters, not what the ping
 * said).
 */
export type PingPolicyErrorCode =
  | 'pingPolicy/invalid-situation'
  | 'pingPolicy/invalid-response'
  | 'pingPolicy/cell-unknown'
  | 'pingPolicy/state-corrupt'
  | 'pingPolicy/state-write-failed'

/** One typed failure from the ping policy family. */
export class PingPolicyError extends Error {
  override readonly name: string = 'PingPolicyError'
  readonly code: PingPolicyErrorCode
  readonly details: Readonly<Record<string, unknown>>

  constructor(code: PingPolicyErrorCode, message: string, details: Record<string, unknown> = {}, cause?: unknown) {
    super(`${code}: ${message}`, cause === undefined ? undefined : { cause })
    this.code = code
    this.details = details
  }
}

/** True when `value` is a ping-policy failure. */
export function isPingPolicyError(value: unknown): value is PingPolicyError {
  return value instanceof PingPolicyError
}
