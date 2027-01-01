/**
 * The receipt verifier — independent of everything that minted the receipts.
 *
 * Two modes:
 *  - Offline/file mode (no trustedKeyIds): the chain check needs nothing
 *    but the file, including issuer keys embedded in receipts.
 *  - Pinned mode (trustedKeyIds): every signed receipt's issuer must be a
 *    member of trustedKeyIds. An attacker who rewrites the whole file and
 *    re-signs with their own key fails. This is the user-facing audit door —
 *    without pinning, a full-file rewrite verifies green.
 */
import type { ActionReceipt } from './schema'
import { RECEIPT_FORMAT, receiptHash } from './schema'
import { keyIdFor, verifyDigestSignature } from './signer'

export interface ReceiptVerificationReport {
  ok: boolean
  /** Structural/cryptographic chain integrity independent of keychain trust pinning. */
  integrity?: boolean
  /** True when every receipt carried a verifying signature. */
  signed: boolean
  receipts: number
  /** Human-readable problems, one per finding. */
  problems: string[]
}

const ZERO_HASH = '0'.repeat(64)

function isHex64(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
}

function isHex128(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{128}$/.test(value)
}

export interface ReceiptVerificationOptions {
  trustedKeyIds?: ReadonlySet<string>
  /** Explicit opt-in for offline chain-only checks without keychain key pinning. */
  allowUnpinned?: boolean
  /**
   * Documented anchor for a compacted journal. When provided, the chain
   * verifies from this anchor hash rather than ZERO_HASH, and an initial result
   * split across the compaction boundary is verified against the anchor.
   */
  anchor?: { prevHash: string; splitActionId?: string } | string
}

export function verifyReceiptChain(
  entries: readonly ActionReceipt[],
  opts: ReceiptVerificationOptions = {}
): ReceiptVerificationReport {
  const problems: string[] = []
  if (entries.length === 0) {
    return { ok: false, signed: false, receipts: 0, problems: ['the receipt journal is empty'] }
  }

  const openIntents = new Set<string>()
  const closedIntents = new Set<string>()
  let allSigned = true

  const anchorHash = typeof opts.anchor === 'string' ? opts.anchor : opts.anchor?.prevHash
  const splitActionId = typeof opts.anchor === 'object' ? opts.anchor?.splitActionId : undefined
  let prev = anchorHash ?? ZERO_HASH

  if (!opts.trustedKeyIds && !opts.allowUnpinned) {
    problems.push('trust is not pinned to trustedKeyIds ("not pinned")')
  }

  entries.forEach((entry, index) => {
    const at = `receipt ${index + 1} (seq ${entry?.seq ?? '?'})`
    if (entry.format !== RECEIPT_FORMAT) {
      problems.push(`${at}: unknown receipt format "${String(entry.format)}"`)
      return
    }
    if (!isHex64(entry.hash)) {
      problems.push(`${at}: carries no chain hash`)
      return
    }
    if (entry.prev !== prev) {
      problems.push(
        `${at}: the chain breaks here — an entry was deleted, inserted or reordered`
      )
    }
    const recomputed = receiptHash(entry)
    if (recomputed !== entry.hash) {
      problems.push(`${at}: its bytes do not hash to its recorded hash — it was modified after signing`)
    }
    if (!entry.signature || !entry.issuer?.publicKeyHex) {
      allSigned = false
      problems.push(
        `${at}: carries no issuer signature${entry.signatureNote ? ` (${entry.signatureNote})` : ''} — the chain is tamper-evident but authorship is not attested`
      )
    } else if (!isHex128(entry.signature)) {
      problems.push(`${at}: its signature is not a valid Ed25519 signature`)
    } else if (opts.trustedKeyIds && !entry.issuer.keyId) {
      // Pinned mode requires a keyId to match against the trusted set. A receipt
      // that omits it cannot be pinned, so it is rejected rather than skipped.
      problems.push(
        `${at}: signed but carries no issuer keyId — key pinning cannot be enforced, so the receipt is rejected`
      )
    } else if (entry.issuer.keyId && keyIdFor(entry.issuer.publicKeyHex) !== entry.issuer.keyId) {
      // The keyId is a LABEL derived from the public key, not the identity itself.
      // A forger who rewrites the journal can sign with their own key and copy a
      // trusted keyId onto the receipt; pinning on the label alone would accept
      // it. The label must be the id of the key that actually signed.
      problems.push(
        `${at}: its issuer keyId "${entry.issuer.keyId}" is not the id of the public key it carries — the receipt names a key that did not sign it`
      )
    } else if (opts.trustedKeyIds && !opts.trustedKeyIds.has(entry.issuer.keyId)) {
      problems.push(
        `${at}: signed by an untrusted key "${entry.issuer.keyId}" — the journal was rewritten and re-signed, or minted elsewhere`
      )
    } else if (!verifyDigestSignature(entry.hash, entry.signature, entry.issuer.publicKeyHex)) {
      problems.push(`${at}: signature verification FAILED — the receipt was not signed by the issuer it names`)
    }

    if (entry.kind === 'intent') {
      if (openIntents.has(entry.ids.actionId)) {
        problems.push(`${at}: a second intent for action "${entry.ids.actionId}" before its first closed`)
      }
      openIntents.add(entry.ids.actionId)
    } else if (entry.kind === 'result') {
      if (!openIntents.has(entry.ids.actionId)) {
        // Documented compaction anchor: if an intent/result pair was split by compaction
        // (the intent was archived in the previous segment), allow the initial anchored result at index 0.
        if (anchorHash && index === 0 && (!splitActionId || splitActionId === entry.ids.actionId)) {
          closedIntents.add(entry.ids.actionId)
        } else {
          problems.push(
            `${at}: a result for action "${entry.ids.actionId}" has no preceding intent receipt`
          )
        }
      }
      openIntents.delete(entry.ids.actionId)
      closedIntents.add(entry.ids.actionId)
    } else {
      problems.push(`${at}: unknown receipt kind "${String(entry.kind)}"`)
    }
    prev = entry.hash
  })

  for (const actionId of openIntents) {
    problems.push(
      `action "${actionId}" has an intent receipt with no result — the run ended mid-action; reconcile before retrying (do not replay blind)`
    )
  }

  return { ok: problems.length === 0, signed: allSigned, receipts: entries.length, problems }
}

/** One receipt, checked on its own: hash and signature. Used by the audit
 *  pane when it shows a single receipt's verification state. */
export function verifyReceipt(entry: ActionReceipt): { ok: boolean; reason?: string } {
  if (entry.format !== RECEIPT_FORMAT) return { ok: false, reason: 'unknown receipt format' }
  if (receiptHash(entry) !== entry.hash) return { ok: false, reason: 'the receipt was modified after signing' }
  if (!entry.signature || !entry.issuer?.publicKeyHex) {
    return { ok: false, reason: 'the receipt carries no issuer signature' }
  }
  if (!verifyDigestSignature(entry.hash, entry.signature, entry.issuer.publicKeyHex)) {
    return { ok: false, reason: 'signature verification failed' }
  }
  return { ok: true }
}
