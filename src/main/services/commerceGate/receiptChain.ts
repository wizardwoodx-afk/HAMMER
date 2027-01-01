/**
 * The receipt ledger's hash-chain primitives.
 *
 * A receipt is chained to the one before it: `hash = sha256(domain | prev |
 * canonical(payload))`, starting from a fixed genesis. Canonical JSON (sorted
 * keys, no whitespace) makes the bytes a pure function of the payload, so any
 * two processes compute the same hash from the same record - which is what
 * makes independent verification and replay meaningful.
 *
 * This is the commerce ledger's own chain format. The product's signed
 * runtime audit chain stays the system's evidence chain (see
 * `src/main/audit`); terminal commerce receipts are forwarded to it through
 * the injected audit port when a caller wires one.
 */
import { createHash } from 'node:crypto'

/** Fixed root every receipt chain starts from. */
export const RECEIPT_CHAIN_GENESIS = '0'.repeat(64)

/** Domain separation: a receipt hash can never collide with another chain's. */
const RECEIPT_CHAIN_DOMAIN = 'selfimpulse.commerceGate.receipt.v1'

/** Deterministic JSON: sorted keys recursively, no whitespace. */
export function canonicalJson(value: unknown): string {
  const walk = (input: unknown): unknown => {
    if (input === null || typeof input !== 'object') return input
    if (Array.isArray(input)) return input.map(walk)
    if (input instanceof Date) return input.toISOString()
    const record = input as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) sorted[key] = walk(record[key])
    return sorted
  }
  const text = JSON.stringify(walk(value))
  return text === undefined ? 'null' : text
}

/** SHA-256 hex of a string (UTF-8). */
export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex')
}

/** One chain link: the previous hash plus the canonical payload, domain-separated. */
export function receiptChainLink(prevHash: string, payload: unknown): string {
  return sha256Hex(`${RECEIPT_CHAIN_DOMAIN}|${prevHash}|${canonicalJson(payload)}`)
}

/**
 * Re-walk a receipt chain. Returns the index of the first record whose hash
 * does not match its payload and predecessor, or null when the chain is green.
 * Never throws on tampered data - verification reports, it does not refuse.
 */
export function verifyReceiptChain(
  records: ReadonlyArray<{ readonly hash: string; readonly payload: unknown }>
): number | null {
  let prev = RECEIPT_CHAIN_GENESIS
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]!
    if (receiptChainLink(prev, record.payload) !== record.hash) return index
    prev = record.hash
  }
  return null
}
