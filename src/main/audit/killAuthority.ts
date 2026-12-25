/**
 * The kill switch's chain-backed authority.
 *
 * WHY THIS EXISTS. The kill switch used to live in files inside the portable
 * profile (`kill.json`, its mirror and a plain append-only ledger). Deleting
 * those files made an engaged switch read as a fresh install. A kill switch
 * whose off-switch is "delete a file" is not a kill switch — and the enterprise
 * "verifiable authority" claim rests entirely on this one control.
 *
 * THE RULE. Every engagement and every authorized release is recorded here, in
 * the SAME signed, append-only JSONL chain format as the live runtime audit
 * ledger (`runtimeLedger.ts`, built on `chain.ts`). Each line carries its own
 * Ed25519 signature over the canonical `{ i, entry, prev, hash }` and the hash
 * of the line before it, so planting, editing, deleting or reordering a line
 * needs the sealed signing seed. Verification needs only the public key.
 *
 * THE STATE IS THE LAST EVENT. `kill.engaged` → engaged; `kill.released` →
 * disengaged. No event at all → a genuine fresh install, which may boot
 * disengaged. An event that no longer verifies (key changed, line edited, chain
 * truncated) is answered ENGAGED: "I cannot prove a release happened" is not a
 * reason to stand the emergency control down.
 *
 * NO SECRETS ON THE CHAIN. A record holds only the action, the actor, the
 * reason and a single-use nonce — the same non-secret facts the old kill files
 * held in plain JSON. The signing seed never leaves the keychain.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AuditEntry } from '@shared/audit'
import {
  AUDIT_ZERO_HASH,
  canonicalAuditJson,
  createChainedAuditLine,
  signAuditPayload
} from './chain'
import type { AuditIdentity } from './identity'
import { verifyRuntimeLedgerLines, type ParsedLedger } from './runtimeLedger'

/** The two transitions the authority recognises. */
export type KillAuthorityAction = 'kill.engaged' | 'kill.released'

/** The data carried by one signed chain line. No secret is ever included. */
export interface KillAuthorityEventData {
  action: KillAuthorityAction
  /** Who engaged, or (on release) who was acting. */
  by: string
  /** The operator's reason for engaging; null on a release. */
  reason: string | null
  /** Fresh single-use nonce tying a decision to its chain record. */
  nonce: string
  /** On a release: the authenticated principal whose decision authorized it. */
  authorizedBy?: string
}

/** The effective state reconstructed from the chain. Structurally a KillSwitchState. */
export interface KillAuthorityState {
  engaged: boolean
  reason: string | null
  at: string
  by: string
  transition?: 'engaged' | 'released'
  authorizedBy?: string | null
  nonce?: string | null
}

export interface KillAuthorityRead {
  /** Last recorded state, or null when the chain holds no kill event at all. */
  state: KillAuthorityState | null
  /** True when every line verified under `identity`. */
  verified: boolean
  /** True when at least one engagement is recorded anywhere in the chain. */
  everEngaged: boolean
  head: string
  count: number
  /** Every nonce recorded in the chain. Lets a release refuse a replayed
   *  authorization, not just one that happens to be the latest event. */
  nonces: string[]
  /** Human-readable reason when `verified` is false. */
  reason?: string
}

function splitLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean)
}

/** The authority file's path for a profile root. */
export function killAuthorityFileFor(profileRoot: string): string {
  return join(profileRoot, 'audit', 'kill-state.jsonl')
}

function stateFromEvent(
  entry: Pick<AuditEntry, 'ts'>,
  data: KillAuthorityEventData
): KillAuthorityState {
  const engaged = data.action === 'kill.engaged'
  return {
    engaged,
    reason: engaged ? data.reason : null,
    at: entry.ts,
    by: data.by,
    transition: engaged ? 'engaged' : 'released',
    authorizedBy: engaged ? null : (data.authorizedBy ?? null),
    nonce: data.nonce ?? null
  }
}

function failClosed(reason: string, head: string, count: number): KillAuthorityRead {
  return {
    state: {
      engaged: true,
      reason: `${reason}; the kill switch stays engaged until an authorized release can be verified.`,
      at: new Date().toISOString(),
      by: 'system:fail-safe',
      transition: 'engaged'
    },
    verified: false,
    everEngaged: true,
    head,
    count,
    nonces: [],
    reason
  }
}

/**
 * Read and verify the whole authority chain, returning the effective state.
 * Never throws: an unreadable file is reported as fail-closed so the caller can
 * boot engaged rather than crash into a disarmed-looking app.
 */
export function readKillAuthority(
  file: string,
  identity: AuditIdentity
): KillAuthorityRead {
  let text: string
  try {
    text = existsSync(file) ? readFileSync(file, 'utf8') : ''
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return failClosed(`the kill authority chain could not be read (${detail})`, '', 0)
  }

  const lines = splitLines(text)
  if (lines.length === 0) {
    /* The chain root must be the zero hash, exactly as the runtime ledger uses
     * it — an empty head would make the first appended line fail verification. */
    return {
      state: null,
      verified: true,
      everEngaged: false,
      head: AUDIT_ZERO_HASH,
      count: 0,
      nonces: []
    }
  }

  let parsed: ParsedLedger
  try {
    parsed = verifyRuntimeLedgerLines(lines, identity)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    return failClosed(`the kill authority chain could not be verified (${detail})`, '', lines.length)
  }
  if (!parsed.report.ok) {
    const reason = `the kill authority chain failed verification at line ${parsed.report.line ?? '?'} (${parsed.report.reason ?? 'unknown reason'})`
    return failClosed(reason, parsed.head, lines.length)
  }

  let state: KillAuthorityState | null = null
  let everEngaged = false
  const nonces: string[] = []
  for (const entry of parsed.entries) {
    const data = entry.data as unknown as KillAuthorityEventData
    if (typeof data?.nonce === 'string') nonces.push(data.nonce)
    if (data?.action === 'kill.engaged') {
      state = stateFromEvent(entry, data)
      everEngaged = true
    } else if (data?.action === 'kill.released') {
      state = stateFromEvent(entry, data)
    }
  }
  /* A chain whose only lines are unrecognised events proves no engagement, but
   * it is still a valid signed chain — treat the absence of a kill event as a
   * fresh install and let the caller's legacy store decide. */
  return {
    state,
    verified: true,
    everEngaged,
    head: parsed.head,
    count: parsed.entries.length,
    nonces
  }
}

/**
 * Append one signed transition. Refuses to write when the existing chain does
 * not verify — a release must never be recorded on top of a contradicted chain.
 * Returns the resulting state; throws on any write or signing failure so the
 * caller (the gate) does not report a success it cannot back with evidence.
 */
export function appendKillAuthority(
  file: string,
  identity: AuditIdentity,
  at: string,
  data: KillAuthorityEventData
): KillAuthorityState {
  const current = readKillAuthority(file, identity)
  if (!current.verified) {
    throw new Error(
      `Refusing to record a kill-switch transition: ${current.reason ?? 'the authority chain is unverified'}.`
    )
  }

  const entry: AuditEntry = { kind: 'runtime', ts: at, data: { ...data } }
  const chained = createChainedAuditLine(entry, current.count, current.head)
  const sig = signAuditPayload(chained.unsigned, identity)
  const line = `${canonicalAuditJson({ ...chained.unsigned, sig })}\n`

  mkdirSync(dirname(file), { recursive: true })
  appendFileSync(file, line, { mode: 0o600 })
  return stateFromEvent(entry, data)
}
