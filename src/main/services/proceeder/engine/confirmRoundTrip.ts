/**
 * ConfirmRoundTripConfirmer — the interactive {@link ConfirmerPort}.
 *
 * The engine (and the browser service) call `confirm(req)` for every
 * ask-classified action. This confirmer turns that call into one request
 * pushed to the human surface and a promise that settles only when:
 *  - the human answers through `answer(id, approved)`,
 *  - the countdown elapses (DENY by default), or
 *  - the run is stopped (`cancelAll`, DENY).
 *
 * Fail-closed rules:
 *  - a request the surface could not even receive is denied immediately;
 *  - an unanswered request is denied after `countdownSeconds` (0 waits
 *    indefinitely, per the contract);
 *  - late, duplicate or unknown answers are ignored (`answer` returns
 *    false) and never flip an already-settled decision;
 *  - a throwing listener is settled as a denial, never left pending.
 *
 * The request carries no secret: summaries are produced by the safety gate
 * (credentials are described by length only) and every field is copied
 * as a plain value.
 */
import type {
  ConfirmKind,
  ConfirmRequest,
  ConfirmerPort
} from '@shared/proceeder/core'

/** Risk class for a confirmation kind, shown alongside the summary. */
export type ConfirmRisk = 'high' | 'critical'

export function confirmRiskFor(kind: ConfirmKind): ConfirmRisk {
  return kind === 'pay' || kind === 'credential' || kind === 'password'
    ? 'critical'
    : 'high'
}

/** One pending confirmation as pushed to the human surface. */
export interface ConfirmRoundTripRequest {
  id: string
  kind: ConfirmKind
  /** Human-readable, secret-free description of the exact action. */
  summary: string
  /** Seconds before the default (deny) applies; 0 waits indefinitely. */
  countdownSeconds: number
  /** Risk class derived from the kind (never from the summary text). */
  risk: ConfirmRisk
  /** Epoch ms when the deny-by-default answer takes effect (absent when 0). */
  expiresAt?: number
}

export type ConfirmResolutionReason = 'answered' | 'timeout' | 'cancelled' | 'unavailable'

/** Why and how a pending confirmation settled (secret-free). */
export interface ConfirmRoundTripResolution {
  id: string
  approved: boolean
  reason: ConfirmResolutionReason
  request: ConfirmRoundTripRequest
}

export interface ConfirmRoundTripOptions {
  /** Push one request to the human surface. Throwing denies the request. */
  emit: (request: ConfirmRoundTripRequest) => void
  /** Observational: called after a request settles. Errors are swallowed. */
  onResolved?: (resolution: ConfirmRoundTripResolution) => void
  now?: () => number
  /** Deterministic ids for tests; default is time + sequence. */
  idFactory?: () => string
  setTimeoutFn?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutFn?: (handle: ReturnType<typeof setTimeout>) => void
}

interface PendingConfirm {
  request: ConfirmRoundTripRequest
  resolve: (approved: boolean) => void
  timer?: ReturnType<typeof setTimeout>
}

/** Countdown bound: the contract is seconds; anything else is clamped. */
export const CONFIRM_COUNTDOWN_MAX_SECONDS = 600

function boundedCountdown(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return 0
  return Math.min(Math.floor(value), CONFIRM_COUNTDOWN_MAX_SECONDS)
}

function boundedSummary(summary: unknown): string {
  const text = typeof summary === 'string' ? summary.trim() : ''
  return text.length > 500 ? `${text.slice(0, 500)}…` : text
}

export class ConfirmRoundTripConfirmer implements ConfirmerPort {
  private readonly emit: (request: ConfirmRoundTripRequest) => void
  private readonly onResolved?: (resolution: ConfirmRoundTripResolution) => void
  private readonly nowFn: () => number
  private readonly idFactory: () => string
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimer: (handle: ReturnType<typeof setTimeout>) => void
  private readonly pendingMap = new Map<string, PendingConfirm>()
  private seq = 0

  constructor(options: ConfirmRoundTripOptions) {
    if (!options || typeof options.emit !== 'function') {
      throw new TypeError('ConfirmRoundTripConfirmer requires an emit(request) function.')
    }
    this.emit = options.emit
    if (options.onResolved) this.onResolved = options.onResolved
    this.nowFn = options.now ?? (() => Date.now())
    this.idFactory = options.idFactory ?? (() => `confirm-${this.nowFn().toString(36)}-${++this.seq}`)
    this.setTimer = options.setTimeoutFn ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = options.clearTimeoutFn ?? ((handle) => clearTimeout(handle))
  }

  /** Pending requests, oldest first. */
  get pending(): ConfirmRoundTripRequest[] {
    return [...this.pendingMap.values()].map((entry) => ({ ...entry.request }))
  }

  get pendingCount(): number {
    return this.pendingMap.size
  }

  confirm(req: ConfirmRequest): Promise<boolean> {
    const countdownSeconds = boundedCountdown(req?.countdownSeconds)
    const id = this.idFactory()
    if (this.pendingMap.has(id)) {
      // A colliding id would let one answer settle the wrong request.
      return Promise.resolve(false)
    }
    const request: ConfirmRoundTripRequest = {
      id,
      kind: req.kind,
      summary: boundedSummary(req.summary),
      countdownSeconds,
      risk: confirmRiskFor(req.kind),
      ...(countdownSeconds > 0
        ? { expiresAt: this.nowFn() + countdownSeconds * 1000 }
        : {})
    }
    return new Promise<boolean>((resolve) => {
      const pending: PendingConfirm = { request, resolve }
      this.pendingMap.set(id, pending)
      if (countdownSeconds > 0) {
        pending.timer = this.setTimer(
          () => this.settle(id, false, 'timeout'),
          countdownSeconds * 1000
        )
      }
      try {
        this.emit({ ...request })
      } catch {
        // The surface could not receive the request: deny now, never hang.
        this.settle(id, false, 'unavailable')
      }
    })
  }

  /**
   * Answer a pending request. Returns whether the answer was accepted:
   * false for unknown/late/duplicate ids (fail-closed, never throws).
   */
  answer(id: string, approved: boolean): boolean {
    return this.settle(id, approved === true, 'answered')
  }

  /** Deny every pending request (run stopped / service shut down). */
  cancelAll(): number {
    const ids = [...this.pendingMap.keys()]
    for (const id of ids) this.settle(id, false, 'cancelled')
    return ids.length
  }

  isPending(id: string): boolean {
    return this.pendingMap.has(id)
  }

  private settle(id: string, approved: boolean, reason: ConfirmResolutionReason): boolean {
    const pending = this.pendingMap.get(id)
    if (!pending) return false
    this.pendingMap.delete(id)
    if (pending.timer !== undefined) {
      try {
        this.clearTimer(pending.timer)
      } catch {
        /* A broken timer host must not leave the request pending. */
      }
      pending.timer = undefined
    }
    try {
      pending.resolve(approved)
    } catch {
      /* Promise resolvers do not throw; never fail the caller over it. */
    }
    if (this.onResolved) {
      try {
        this.onResolved({ id, approved, reason, request: { ...pending.request } })
      } catch {
        /* Observational only. */
      }
    }
    return true
  }
}
