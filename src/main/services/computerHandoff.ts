/**
 * ComputerHandoff — the human-takeover state machine for the real desktop.
 *
 * One physical desktop means one keyboard: while a person holds it, the
 * agent's computer actions are refused outright (never queued, never raced).
 * The machine is scoped by a caller-chosen key (default: the desktop itself)
 * so a future isolated surface can keep its own handoff, but the desktop
 * tools always gate on the default scope — a task-scoped handoff that other
 * tasks on the same machine ignore would be a false boundary.
 *
 *   idle --request--> requested --take--> taken --release--> released (history, then idle)
 *                        |                     |
 *                        +-- ttl out --> expired (history, then idle)
 *                                          taken -- ttl out --> expired (STILL BLOCKING)
 *                                          expired --release--> released (history, then idle)
 *
 * Documented expiry choice: an unanswered *request* expires back to idle —
 * nobody took the keyboard, so a stale ask must not wedge the desktop. A
 * *taken* window that runs out its clock does NOT hand control back: the
 * person may be mid sign-in, and the clock alone never resumes the agent.
 * That expired record keeps the agent blocked (fail-closed) until an
 * explicit release. Expired requests prune out of the active slot into the
 * bounded history below.
 *
 * Single active handoff per scope. Every transition is recorded on the
 * record with an ISO timestamp and the reason it was given. Pure in-memory:
 * timestamps come from the injectable `now`, matching the other mechanism
 * services. The shared `computerHandoff` instance at the bottom is the one
 * every tool and cowork seat must use — never construct a second one for
 * live traffic (tests construct their own).
 */

export type HandoffState = 'idle' | 'requested' | 'taken' | 'released' | 'expired'

/**
 * Who is asking for a transition: the person at the machine (the attended
 * UI/IPC banner) or the agent itself (model-facing tools). The agent may ask
 * for a takeover and may cancel its own unanswered request, but it can never
 * declare that a person took control nor release a person's hold.
 */
export type HandoffActor = 'agent' | 'person'

export type HandoffEventKind = 'requested' | 'taken' | 'released' | 'expired'

export interface HandoffEvent {
  event: HandoffEventKind
  /** ISO timestamp of the transition. */
  at: string
  reason?: string
}

export interface HandoffRecord {
  id: string
  scope: string
  state: Exclude<HandoffState, 'idle'>
  reason: string
  requestedBy?: string
  takenBy?: string
  ttlMs: number
  createdAt: string
  expiresAt: string
  takenAt?: string
  finishedAt?: string
  events: HandoffEvent[]
}

export interface HandoffStatus {
  scope: string
  state: HandoffState
  blocked: boolean
  blockReason: string | null
  active: HandoffRecord | null
}

export class ComputerHandoffError extends Error {
  override readonly name: string = 'ComputerHandoffError'
}

export const DEFAULT_HANDOFF_SCOPE = 'desktop'
export const DEFAULT_HANDOFF_TTL_MS = 10 * 60 * 1000

const DEFAULT_MAX_HISTORY_PER_SCOPE = 100

function copyRecord(rec: HandoffRecord): HandoffRecord {
  return { ...rec, events: rec.events.map((evt) => ({ ...evt })) }
}

export class ComputerHandoff {
  private readonly nowFn: () => Date
  private readonly maxHistoryPerScope: number
  private readonly activeByScope = new Map<string, HandoffRecord>()
  private readonly historyByScope = new Map<string, HandoffRecord[]>()

  constructor(opts?: { now?: () => Date; maxHistoryPerScope?: number }) {
    const cap = opts?.maxHistoryPerScope ?? DEFAULT_MAX_HISTORY_PER_SCOPE
    if (!Number.isInteger(cap) || cap < 1) {
      throw new ComputerHandoffError('ComputerHandoff: maxHistoryPerScope must be a positive integer.')
    }
    this.maxHistoryPerScope = cap
    this.nowFn = typeof opts?.now === 'function' ? opts.now : () => new Date()
  }

  private now(): Date {
    const at = this.nowFn()
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) {
      throw new ComputerHandoffError('ComputerHandoff: now() must return a valid Date.')
    }
    return at
  }

  private scopeOf(scope?: string): string {
    const trimmed = String(scope ?? '').trim()
    return trimmed === '' ? DEFAULT_HANDOFF_SCOPE : trimmed
  }

  private retire(rec: HandoffRecord): void {
    this.activeByScope.delete(rec.scope)
    const history = this.historyByScope.get(rec.scope) ?? []
    history.unshift(rec)
    if (history.length > this.maxHistoryPerScope) history.length = this.maxHistoryPerScope
    this.historyByScope.set(rec.scope, history)
  }

  /**
   * Apply clock expiry to one scope. A requested window that lapses retires
   * to history (agent free again); a taken window that lapses becomes
   * 'expired' but stays active and blocking until release (see header).
   */
  private sweepScope(scope: string): void {
    const rec = this.activeByScope.get(scope)
    if (!rec) return
    const nowDate = this.now()
    if (nowDate.getTime() <= Date.parse(rec.expiresAt)) return
    if (rec.state === 'requested') {
      rec.state = 'expired'
      rec.finishedAt = nowDate.toISOString()
      rec.events.push({
        event: 'expired',
        at: rec.finishedAt,
        reason: 'No person took control before the request window ran out; the request expired.'
      })
      this.retire(rec)
    } else if (rec.state === 'taken') {
      rec.state = 'expired'
      rec.events.push({
        event: 'expired',
        at: nowDate.toISOString(),
        reason:
          'The control window timed out. The agent stays blocked (fail-closed) until the person hands control back with release.'
      })
    }
  }

  private sweepAll(): void {
    for (const scope of [...this.activeByScope.keys()]) this.sweepScope(scope)
  }

  /**
   * Ask a person to take the desktop — a sign-in or passkey prompt, a
   * CAPTCHA, or a judgment call only they can make. The agent is blocked
   * from acting from this moment until release or request expiry. One
   * active handoff per scope; a second request while one is active throws.
   */
  request(input: { scope?: string; reason: string; requestedBy?: string; ttlMs?: number }): HandoffRecord {
    const scope = this.scopeOf(input?.scope)
    this.sweepScope(scope)
    const reason = String(input?.reason ?? '').trim()
    if (reason === '') {
      throw new ComputerHandoffError('ComputerHandoff.request: a reason is required (what the person is being asked to do).')
    }
    const ttlMs = input.ttlMs ?? DEFAULT_HANDOFF_TTL_MS
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new ComputerHandoffError('ComputerHandoff.request: ttlMs must be a positive number of milliseconds.')
    }
    const existing = this.activeByScope.get(scope)
    if (existing) {
      throw new ComputerHandoffError(
        `ComputerHandoff.request: a handoff is already active for scope "${scope}" (state ${existing.state}, requested ${existing.createdAt}: "${existing.reason}"). Release it or let it expire before requesting another.`
      )
    }
    const nowDate = this.now()
    const rec: HandoffRecord = {
      id: `handoff_${nowDate.getTime()}_${Math.random().toString(36).substring(2, 7)}`,
      scope,
      state: 'requested',
      reason,
      ...(input.requestedBy ? { requestedBy: String(input.requestedBy) } : {}),
      ttlMs,
      createdAt: nowDate.toISOString(),
      expiresAt: new Date(nowDate.getTime() + ttlMs).toISOString(),
      events: [{ event: 'requested', at: nowDate.toISOString(), reason }]
    }
    this.activeByScope.set(scope, rec)
    return copyRecord(rec)
  }

  /**
   * The person takes the keyboard. Only valid from `requested` — a cold take
   * with no pending request is refused so the machine stays legible: ask
   * first (agent request or a person's own request), then take. Starts a
   * fresh control window of the record's ttl.
   *
   * `actor` names who is asserting the takeover. The default is the person
   * (the attended banner), and an agent-origin call is refused: a model can
   * ask for a handoff, but it cannot claim that the person took one.
   */
  take(input: { scope?: string; by?: string; reason?: string; actor?: HandoffActor } = {}): HandoffRecord {
    const scope = this.scopeOf(input.scope)
    this.sweepScope(scope)
    const rec = this.activeByScope.get(scope)
    if (!rec) {
      throw new ComputerHandoffError(
        `ComputerHandoff.take: no pending handoff request for scope "${scope}". Request one first, then take it.`
      )
    }
    if (rec.state === 'taken') {
      throw new ComputerHandoffError(
        `ComputerHandoff.take: control of scope "${scope}" is already taken by a person (since ${rec.takenAt ?? rec.createdAt}).`
      )
    }
    if (rec.state === 'expired') {
      throw new ComputerHandoffError(
        `ComputerHandoff.take: the previous handoff for scope "${scope}" expired and is still holding the block. Release it before taking control again.`
      )
    }
    if ((input.actor ?? 'person') === 'agent') {
      throw new ComputerHandoffError(
        'ComputerHandoff.take: the agent can request a handoff but never declare one taken; only the person can take control.'
      )
    }
    const nowDate = this.now()
    rec.state = 'taken'
    rec.takenAt = nowDate.toISOString()
    rec.expiresAt = new Date(nowDate.getTime() + rec.ttlMs).toISOString()
    if (input.by) rec.takenBy = String(input.by)
    rec.events.push({
      event: 'taken',
      at: rec.takenAt,
      reason: String(input.reason ?? '').trim() || 'Person took control of the desktop.'
    })
    return copyRecord(rec)
  }

  /**
   * The person hands the keyboard back (or the agent cancels its own pending
   * request). Valid from requested, taken, and expired-blocked. Returns the
   * finished record, or null when nothing was active.
   *
   * `actor` names who is releasing. The default is the person (the attended
   * banner); an agent-origin release is refused while a person holds the
   * keyboard (a `taken` window, including one whose clock ran out) so the
   * agent can never clear a human takeover unilaterally. An agent may still
   * cancel its own unanswered `requested` window.
   */
  release(input: { scope?: string; reason?: string; actor?: HandoffActor } = {}): HandoffRecord | null {
    const scope = this.scopeOf(input.scope)
    this.sweepScope(scope)
    const rec = this.activeByScope.get(scope)
    if (!rec) return null
    if (
      (input.actor ?? 'person') === 'agent' &&
      (rec.state === 'taken' || rec.state === 'expired')
    ) {
      throw new ComputerHandoffError(
        'ComputerHandoff.release: a person currently holds control, so only the person can hand it back; the agent cannot release a human takeover.'
      )
    }
    const nowDate = this.now()
    rec.state = 'released'
    rec.finishedAt = nowDate.toISOString()
    rec.events.push({
      event: 'released',
      at: rec.finishedAt,
      reason: String(input.reason ?? '').trim() || 'Control handed back to the agent.'
    })
    this.retire(rec)
    return copyRecord(rec)
  }

  /** Current state for a scope, after applying clock expiry. */
  status(scope?: string): HandoffStatus {
    const resolved = this.scopeOf(scope)
    this.sweepScope(resolved)
    const rec = this.activeByScope.get(resolved)
    if (!rec) {
      return { scope: resolved, state: 'idle', blocked: false, blockReason: null, active: null }
    }
    return {
      scope: resolved,
      state: rec.state,
      blocked: true,
      blockReason: this.describeBlock(rec),
      active: copyRecord(rec)
    }
  }

  private describeBlock(rec: HandoffRecord): string {
    const what =
      rec.state === 'taken'
        ? `A person has control of the desktop (handoff taken ${rec.takenAt ?? rec.createdAt}: "${rec.reason}").`
        : rec.state === 'expired'
          ? `A person's control window on the desktop timed out (handoff expired; originally: "${rec.reason}"). The agent stays blocked until the handoff is explicitly released.`
          : `A person is being asked to take the desktop (handoff requested ${rec.createdAt}: "${rec.reason}").`
    return `${what} Agent computer actions are refused while the human is in control — never queued. Read-only captures (screenshot, window list) still work.`
  }

  /** Why the agent may not act on a scope right now, or null when it may. */
  blockReason(scope?: string): string | null {
    return this.status(scope).blockReason
  }

  /** Throws ComputerHandoffError while a handoff blocks the scope. */
  assertAgentMayAct(scope?: string): void {
    const reason = this.blockReason(scope)
    if (reason !== null) throw new ComputerHandoffError(reason)
  }

  /**
   * Records for a scope (or every scope), newest first: the active record
   * when included by scope, plus retired history. Expired requests have
   * already pruned into history by the time this reads.
   */
  list(scope?: string): HandoffRecord[] {
    this.sweepAll()
    const collect = (key: string): HandoffRecord[] => {
      const out: HandoffRecord[] = []
      const active = this.activeByScope.get(key)
      if (active) out.push(active)
      out.push(...(this.historyByScope.get(key) ?? []))
      return out
    }
    const records = scope === undefined ? [...this.activeByScope.keys(), ...this.historyByScope.keys()] : [this.scopeOf(scope)]
    const uniqueScopes = [...new Set(records)]
    return uniqueScopes
      .flatMap((key) => collect(key))
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(copyRecord)
  }
}

/**
 * The one shared instance for live traffic. Every tool, the cowork kernel
 * seats, and the approver gate on this instance; agentSystems re-exports it
 * (never constructs a second) so the settings status surface can read the
 * same state.
 */
export const computerHandoff = new ComputerHandoff()
