/**
 * The chain-backed kill-switch store — the bridge between the Nomos gate and
 * the signed, append-only authority in `../audit/killAuthority.ts`.
 *
 * WHY THIS IS THE PRODUCTION STORE. The old store kept the switch in three
 * plain JSON files inside the portable profile. Deleting them (the whole point
 * of a portable `data/` folder) booted as a fresh install — disengaged. Here the
 * switch's effective state is the last signed event in the audit chain, and the
 * chain's signature is verified before any state is trusted. Two rules make the
 * "delete the files" attack fail closed:
 *
 *   1. A chain that no longer verifies (a line edited, deleted, reordered, or
 *      signed under a different key) is answered ENGAGED — we cannot prove a
 *      release, so the emergency control stays up.
 *   2. A chain with no kill event at all is only a *fresh install* when nothing
 *      outside the profile remembers an engagement. The external anchor
 *      (`killAnchor.ts`, written outside the portable profile) and any legacy
 *      in-profile record are that memory. If either is present, absence of the
 *      chain is evidence of tampering, not of a clean slate.
 *
 * RELEASES REQUIRE A FRESH AUTHORIZATION. An engagement is a one-line decision
 * and needs no ceremony. A disengagement is different: it re-arms everything
 * the emergency control stopped. The store refuses to write a `kill.released`
 * line unless the state carries a complete authorization minted by the gate
 * (`KillReleaseAuthorization` — principal, time and a fresh single-use nonce).
 * A bare file write can no longer stand the switch down.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { AuditIdentity } from '../audit/identity'
import {
  appendKillAuthority,
  readKillAuthority,
  type KillAuthorityState
} from '../audit/killAuthority'
import {
  hasReleaseAuthorization,
  type KillSwitchState,
  type KillSwitchStore
} from './kill'
import {
  clearKillSwitchAnchorSync,
  readKillSwitchAnchorSync,
  writeKillSwitchAnchorSync
} from './killAnchor'

/** How old a release authorization may be before it is no longer "fresh". */
export const RELEASE_AUTH_MAX_AGE_MS = 5 * 60 * 1000

export interface ChainKillSwitchStoreOptions {
  /** The signed authority file (see `killAuthorityFileFor`). */
  file: string
  /** The audit signing identity, loaded from the sealed keychain key. */
  identity: AuditIdentity
  /** Legacy `kill.json` (the profile copy the old store used), if any. */
  legacyFile?: string
  /** Timestamp source. Defaults to the wall clock. */
  now?: () => string
  /** Override the freshness window (tests seed fixed times). */
  maxAuthAgeMs?: number
}

function toKillState(state: KillAuthorityState): KillSwitchState {
  return {
    engaged: state.engaged,
    reason: state.reason,
    at: state.at,
    by: state.by,
    transition: state.transition,
    authorizedBy: state.authorizedBy,
    nonce: state.nonce
  }
}

/** Read any legacy engagement record. Present-and-engaged means "fail closed". */
function legacyEngaged(legacyFile: string | undefined): KillSwitchState | null {
  if (!legacyFile) return null
  for (const path of [legacyFile, `${legacyFile}.mirror`, `${legacyFile}.ledger`]) {
    let text: string
    try {
      if (!existsSync(path)) continue
      text = readFileSync(path, 'utf8')
    } catch {
      /* Unreadable evidence of a prior install is a reason to stay engaged. */
      return {
        engaged: true,
        reason: 'A prior kill-switch record could not be read; engaged until an authorized release is verified.',
        at: new Date().toISOString(),
        by: 'system:fail-safe'
      }
    }
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    /* Ledger: the last line is the latest transition. If any recorded
     * transition engaged the switch, absence of the chain is tampering. */
    const candidates = path.endsWith('.ledger') ? [lines[lines.length - 1]] : lines
    for (const line of candidates) {
      try {
        const parsed = JSON.parse(line) as { engaged?: unknown; reason?: unknown; at?: unknown; by?: unknown }
        if (parsed?.engaged === true) {
          return {
            engaged: true,
            reason:
              typeof parsed.reason === 'string' && parsed.reason
                ? parsed.reason
                : 'A prior engagement is recorded outside the chain; engaged until an authorized release is verified.',
            at: typeof parsed.at === 'string' ? parsed.at : new Date().toISOString(),
            by: typeof parsed.by === 'string' ? parsed.by : 'system:fail-safe'
          }
        }
      } catch {
        return {
          engaged: true,
          reason: 'A prior kill-switch record is corrupt; engaged until an authorized release is verified.',
          at: new Date().toISOString(),
          by: 'system:fail-safe'
        }
      }
    }
  }
  return null
}

export function chainKillSwitchStore(options: ChainKillSwitchStoreOptions): KillSwitchStore {
  const { file, identity, legacyFile, now = () => new Date().toISOString() } = options
  const maxAuthAgeMs = options.maxAuthAgeMs ?? RELEASE_AUTH_MAX_AGE_MS

  const isFresh = (at: string): boolean => {
    const ts = Date.parse(at)
    return Number.isFinite(ts) && Date.now() - ts <= maxAuthAgeMs && ts <= Date.now() + maxAuthAgeMs
  }

  return {
    load(): KillSwitchState | null {
      const read = readKillAuthority(file, identity)
      /* A verified chain state (engaged OR released) is authoritative. An
       * unverified chain already comes back from readKillAuthority as a
       * fail-closed ENGAGED state, which this branch returns verbatim. */
      if (read.state) return toKillState(read.state)

      /* No kill event in the chain. Only a genuine fresh install may boot
       * disengaged: something outside the chain must still remember an
       * engagement before we call this "deleted". */
      const anchor = readKillSwitchAnchorSync()
      if (anchor) return anchor as KillSwitchState
      const legacy = legacyEngaged(legacyFile)
      if (legacy) return legacy
      return null
    },

    save(state: KillSwitchState): void {
      if (state.engaged) {
        appendKillAuthority(file, identity, state.at ?? now(), {
          action: 'kill.engaged',
          by: state.by ?? 'unknown',
          reason: state.reason ?? null,
          /* Engagement needs no authorization; the nonce simply makes the line
           * unique and ties the decision to its signed record. */
          nonce: state.nonce ?? randomBytes(16).toString('hex')
        })
        writeKillSwitchAnchorSync(
          state.reason ?? 'Engaged',
          state.by ?? 'unknown',
          state.at ?? now()
        )
        return
      }

      /* DISENGAGEMENT — the whole reason this store exists. No authorization,
       * a stale one, or a replayed nonce is refused before anything is signed. */
      if (!hasReleaseAuthorization(state)) {
        throw new Error(
          'Refusing to record a kill-switch release without a fresh authorization. ' +
            'Disengage only through the gate, with an explicit authenticated decision.'
        )
      }
      if (!isFresh(state.at)) {
        throw new Error(
          'Refusing to record a kill-switch release: the authorization is no longer fresh.'
        )
      }
      const current = readKillAuthority(file, identity)
      if (!current.verified) {
        throw new Error(
          `Refusing to record a kill-switch release on a chain that failed verification: ${current.reason ?? 'unknown reason'}.`
        )
      }
      /* Single-use: a nonce already on ANY line of the chain is a replay, not
       * a new decision. A captured authorization cannot be reused even after a
       * subsequent re-engagement changed the last recorded event. */
      if (current.nonces.includes(state.nonce)) {
        throw new Error('Refusing to record a kill-switch release: the authorization nonce was already used.')
      }

      appendKillAuthority(file, identity, state.at, {
        action: 'kill.released',
        by: state.by ?? state.authorizedBy,
        reason: null,
        authorizedBy: state.authorizedBy,
        nonce: state.nonce
      })
      clearKillSwitchAnchorSync()
    }
  }
}
