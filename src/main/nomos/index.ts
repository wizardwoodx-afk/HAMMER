/**
 * Nomos — the barrel, and the production wiring.
 *
 * `nomosGate()` hands out the one gate the app runs on. It is built lazily
 * so importing this module never touches the filesystem or Electron: probes
 * and unit tests construct a `GovernanceGate` directly with in-memory
 * parts, and only the running app gets the file-backed journal, the
 * persisted kill switch and the registered identities.
 */
import { existsSync, readFileSync, appendFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { atomicWriteFileSync } from '../atomic'
import { getPaths } from '../paths'
import { agentLabel } from '../agentLabel'
import { GovernanceGate } from './gate'
import { secureMemory } from '../services/secureMemory'
import { GovernanceJournal } from './journal'
import { IdentityRegistry } from './identity'
import { KillSwitch, type KillSwitchState, type KillSwitchStore } from './kill'
import { AskGrantAuthority } from './askGrant'
import {
  clearKillSwitchAnchorSync,
  readKillSwitchAnchorSync,
  writeKillSwitchAnchorSync
} from './killAnchor'
import { TrustEngine } from './trust'
import { killAuthorityFileFor } from '../audit/killAuthority'
import { auditIdentitySyncFrom } from '../audit/keyProvider'
import { chainKillSwitchStore } from './killAuthorityStore'
import { ALL_CAPABILITIES, type Capability } from './types'

export * from './types'
export { GovernanceGate } from './gate'
export { globAny, globMatch, GLOB_MAX_PATTERN, GLOB_MAX_VALUE, type GlobOptions } from './glob'
export {
  AskGrantAuthority,
  askGrantArgsDigest,
  DEFAULT_ASK_GRANT_TTL_MS,
  MAX_ASK_GRANT_TTL_MS,
  type AskGrantFailure,
  type AskGrantTarget,
  type AskGrantVerification
} from './askGrant'
export {
  CapabilityAuthority,
  CapabilityError,
  type CapabilityClaims,
  type CapabilityFailure,
  type CapabilityRequest,
  type IssuedCapability
} from './capabilityToken'
export {
  GovernanceJournal,
  JOURNAL_ZERO_HASH,
  type JournalLine,
  type JournalVerifyResult
} from './journal'
export { IdentityRegistry, narrowScopes, capabilitiesForTools } from './identity'
export {
  KillSwitch,
  memoryKillSwitchStore,
  hasReleaseAuthorization,
  type KillReleaseAuthorization,
  type KillSwitchState,
  type KillSwitchStore
} from './kill'
export {
  chainKillSwitchStore,
  RELEASE_AUTH_MAX_AGE_MS,
  type ChainKillSwitchStoreOptions
} from './killAuthorityStore'
export { TrustEngine, TRUST_FLOOR, bandFor, type TrustBand, type TrustView } from './trust'
export {
  CAPABILITY_BY_TOOL,
  capabilityForTool,
  evaluatePolicy,
  DEFAULT_RULES,
  killSwitchRule,
  identityRule,
  capabilityRule,
  sensitiveLocationRule,
  highRiskRule,
  shellApprovalRule,
  alwaysApprovalRule,
  policyApprovalRule,
  type PolicyRule,
  type PolicyVerdict
} from './policy'

/** The local owner every agent acts for in a single-user install. */
export const LOCAL_PRINCIPAL_ID = 'local-user'
export const LOCAL_PRINCIPAL_NAME = 'The local owner'

/** The top-level agent. Holds every capability. The id stays stable because
 *  the governance journal keys on it; the display name follows the owner's
 *  choice. */
export const CAPTAIN_AGENT_ID = 'Captain'

export function fileKillSwitchStore(file: string): KillSwitchStore {
  // Two independent copies plus an append-only ledger.
  // Deleting state files must not disarm an engaged switch; the append-only
  // ledger preserves the history. A genuine first install (all absent)
  // boots disengaged.
  const mirror = file + '.mirror'
  const ledger = file + '.ledger'

  const readOne = (p: string): KillSwitchState | 'missing' | 'broken' => {
    if (!existsSync(p)) return 'missing'
    try {
      const parsed = JSON.parse(readFileSync(p, 'utf8')) as KillSwitchState
      if (typeof parsed?.engaged === 'boolean') return parsed
    } catch (err) {
      console.warn(`[nomos] Kill switch file unreadable at ${p}: ${String(err)}`)
    }
    return 'broken'
  }

  const readLedger = (): KillSwitchState | null => {
    if (!existsSync(ledger)) return null
    try {
      const content = readFileSync(ledger, 'utf8').trim()
      if (!content) return null
      const lines = content.split('\n').map((l) => l.trim()).filter(Boolean)
      if (lines.length === 0) return null
      const lastLine = lines[lines.length - 1]
      const parsed = JSON.parse(lastLine) as KillSwitchState
      if (typeof parsed?.engaged === 'boolean') return parsed
    } catch (err) {
      console.warn(`[nomos] Kill switch ledger unreadable at ${ledger}: ${String(err)}`)
      return {
        engaged: true,
        reason: 'Corrupt or unreadable kill-switch ledger; engaged until cleared.',
        at: new Date().toISOString(),
        by: 'system:fail-safe'
      }
    }
    return null
  }

  return {
    load(): KillSwitchState | null {
      const ledgerState = readLedger()
      const copies = [readOne(file), readOne(mirror)]
      const states = copies.filter((c): c is KillSwitchState => typeof c === 'object')

      // If copies were deleted or missing, but ledger recorded state, honor the ledger
      if (states.length === 0) {
        if (ledgerState) return ledgerState
        if (copies.includes('broken')) {
          console.warn(`[nomos] Kill switch present but unparseable (${file}). Treating as engaged until cleared.`)
          return {
            engaged: true,
            reason: 'Unreadable or corrupt kill-switch state file; engaged until cleared.',
            at: new Date().toISOString(),
            by: 'system:fail-safe'
          }
        }
        /* The profile copies AND the ledger are gone. This is exactly the
           "delete the data folder" case, so the external anchor decides. If an
           anchor exists, the switch was engaged and must stay engaged; only a
           genuinely absent anchor means a fresh install. */
        const anchor = readKillSwitchAnchorSync()
        if (anchor) {
          console.warn('[nomos] Profile kill-switch state is absent but an external anchor exists; staying engaged.')
          return anchor
        }
        return null
      }

      // If ledger recorded engagement or any file copy recorded engagement, stay engaged
      if (ledgerState?.engaged) return ledgerState

      const engaged = states.find((s) => s.engaged)
      if (engaged) {
        if (states.length > 1 || copies.includes('missing') || copies.includes('broken') || (ledgerState && !ledgerState.engaged)) {
          console.warn('[nomos] Kill switch copies disagree; honouring the engaged one.')
        }
        return engaged
      }

      return ledgerState || states[0]
    },
    save(state: KillSwitchState): void {
      mkdirSync(dirname(file), { recursive: true })
      // Append-only ledger record first
      const ledgerEntry = JSON.stringify(state) + '\n'
      appendFileSync(ledger, ledgerEntry, 'utf8')

      // Persist state files; fail closed and throw on write failure
      for (const p of [file, mirror]) {
        atomicWriteFileSync(p, JSON.stringify(state), { mode: 0o600 })
      }

      /* The external anchor, outside the portable profile. Written on engage so
         deleting `data/` cannot stand the switch down; cleared on release. The
         profile copies above are written first, so a throw here leaves the
         in-profile state truthful and the operator told. */
      if (state.engaged) {
        writeKillSwitchAnchorSync(state.reason ?? 'Engaged', state.by ?? 'unknown', state.at ?? new Date().toISOString())
      } else {
        clearKillSwitchAnchorSync()
      }
    }
  }
}

/** Build the gate the app runs on, rooted at a profile directory. */
export function createProductionGate(root: string): GovernanceGate {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: LOCAL_PRINCIPAL_ID,
    kind: 'user',
    displayName: LOCAL_PRINCIPAL_NAME,
    createdAt: new Date().toISOString()
  })
  identities.registerAgent({
    agentId: CAPTAIN_AGENT_ID,
    principalId: LOCAL_PRINCIPAL_ID,
    displayName: agentLabel(),
    scopes: [...ALL_CAPABILITIES] as Capability[]
  })
  return new GovernanceGate({
    identities,
    trust: new TrustEngine(),
    /* F-00: the switch is anchored in the signed, append-only audit chain,
     * not in deletable profile JSON. The gate stays the runtime authority; its
     * effective state derives from the verified chain record (and, when the
     * chain is gone, from the external anchor / legacy record — fail closed).
     * `fileKillSwitchStore` stays exported for probes and the anchor tests. */
    kill: new KillSwitch(
      chainKillSwitchStore({
        file: killAuthorityFileFor(root),
        identity: auditIdentitySyncFrom(root),
        legacyFile: join(root, 'nomos', 'kill.json')
      })
    ),
    journal: new GovernanceJournal(join(root, 'nomos', 'governance.jsonl')),
    /* Approval proofs for retrying a steered action after a person approved
     * it. The key is per process on purpose: a proof is a five-minute
     * hand-off between the approval surface and the retry, not durable
     * authority, so there is nothing to persist and nothing to replay after
     * a restart. */
    askGrants: new AskGrantAuthority(),
    /* Kill-release re-authentication: the release proof is recent password
       knowledge — the Secured Memory vault unlocked (or re-unlocked with
       its password at the release prompt) within the last 10 minutes.
       Without it the gate refuses to mint a release authorization, so a
       bare renderer call can never disengage the emergency control. */
    killReleaseProof: () =>
      secureMemory.recentlyUnlocked(10 * 60_000)
        ? { by: LOCAL_PRINCIPAL_ID, at: new Date().toISOString() }
        : null
  })
}

let singleton: GovernanceGate | null = null

/** The one gate. Built on first use, rooted at the app profile. */
export function nomosGate(): GovernanceGate {
  if (!singleton) {
    singleton = createProductionGate(getPaths().root)
  }
  return singleton
}

/** Probe/test helper: replace the singleton. */
export function setNomosGate(gate: GovernanceGate | null): void {
  singleton = gate
}
