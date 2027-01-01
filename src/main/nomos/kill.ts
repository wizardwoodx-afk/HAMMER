/**
 * The kill switch — the emergency control.
 *
 * Engaged means EVERY governed action is denied, for every agent, until it is
 * released. It is persisted: engaging it survives an app restart, because a
 * kill switch that forgets itself on restart is not a kill switch. The
 * engage/disengage history is recorded so an auditor can see who stopped the
 * agent and when.
 *
 * In production the store is chain-backed (`../audit/killAuthority.ts`): every
 * transition is a signed, append-only audit event. The gate releases only on a
 * `KillReleaseAuthorization` minted from a fresh, authenticated decision, and
 * the store refuses to persist a release that has no such authorization. An
 * in-memory store remains available for probes and unit tests.
 */
export interface KillSwitchState {
  engaged: boolean
  reason: string | null
  at: string | null
  by: string | null
  /** Which transition produced this state. Absent on legacy/pre-first-use states. */
  transition?: 'engaged' | 'released'
  /** On a release: the authenticated principal whose decision authorized it. */
  authorizedBy?: string | null
  /** On a release: the fresh nonce tying that decision to its signed chain line. */
  nonce?: string | null
}

/** A fresh, single-use authorization to disengage. Minted by the gate from an
 *  authenticated principal's explicit decision; never supplied by a tool or an
 *  agent, and carried into the audit chain on the release. */
export interface KillReleaseAuthorization {
  by: string
  at: string
  nonce: string
}

/**
 * True when a would-be release carries a complete, freshly minted authorization.
 *
 * The chain-backed store calls this before persisting a disengagement. A state
 * with no authorization is either an old in-memory fixture releasing directly
 * against `KillSwitch` (allowed — there is nothing durable to forge) or an
 * attempt to write a release into the signed chain without the gate's decision
 * (refused). Keeping the guard here, next to the type, means there is one
 * definition of "authorized release" for the gate and the store to share.
 */
export function hasReleaseAuthorization(
  state: KillSwitchState
): state is KillSwitchState & { at: string; authorizedBy: string; nonce: string } {
  return (
    !state.engaged &&
    typeof state.at === 'string' && state.at.length > 0 &&
    typeof state.authorizedBy === 'string' && state.authorizedBy.length > 0 &&
    typeof state.nonce === 'string' && state.nonce.length > 0
  )
}

export interface KillSwitchStore {
  load(): KillSwitchState | null
  save(state: KillSwitchState): void
}

const DISENGAGED: KillSwitchState = { engaged: false, reason: null, at: null, by: null }

export class KillSwitch {
  private state: KillSwitchState

  constructor(
    private readonly store?: KillSwitchStore,
    private readonly now: () => string = () => new Date().toISOString()
  ) {
    this.state = store?.load() ?? DISENGAGED
  }

  get engaged(): boolean {
    return this.state.engaged
  }

  getState(): KillSwitchState {
    return { ...this.state }
  }

  engage(reason: string, by: string): KillSwitchState {
    const next: KillSwitchState = {
      engaged: true,
      reason,
      at: this.now(),
      by,
      transition: 'engaged'
    }
    this.store?.save(next)
    this.state = next
    return this.getState()
  }

  /** Release the switch. The gate is the only production caller and always
   *  supplies a fresh authorization; the store refuses to persist an
   *  unauthorized release. A bare `release(by)` stays available as a low-level
   *  fixture primitive (in-memory / legacy file stores) so existing probes work. */
  release(by: string, authorization?: KillReleaseAuthorization): KillSwitchState {
    const next: KillSwitchState = {
      engaged: false,
      reason: null,
      at: authorization?.at ?? this.now(),
      by,
      transition: 'released',
      authorizedBy: authorization?.by ?? null,
      nonce: authorization?.nonce ?? null
    }
    this.store?.save(next)
    this.state = next
    return this.getState()
  }

  /** Test/probe helper: set state directly, bypassing authorization. Never used
   *  by the gate; exists so fixtures can seed a kill state without the keychain. */
  setStateForTest(state: KillSwitchState): void {
    this.state = { ...state }
  }
}

/** In-memory store for probes and for hosts without a writable profile. */
export function memoryKillSwitchStore(initial: KillSwitchState | null = null): KillSwitchStore {
  let state = initial
  return {
    load: () => state,
    save: (next) => {
      state = next
    }
  }
}
