/**
 * The receipt service — mints, journals and verifies action receipts.
 *
 * The service is the only writer of the journal. It assigns sequence and
 * chain linkage, signs with the injected signer, and appends. Verification
 * never goes through it: the verifier reads the journal back and checks it
 * independently (see ./verify.ts) — a successful mint is NOT proof that the
 * chain verifies, which is why the audit pane runs the verifier separately.
 */
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { atomicWriteFile } from '../atomic'
import type { ActionIds } from '../nomos/types'
import {
  RECEIPT_FORMAT,
  UNSIGNED_NOTE,
  digestOfValue,
  receiptHash,
  type ActionReceipt,
  type ReceiptAuthorization,
  type ReceiptOutcome,
  type Reversibility
} from './schema'
import { loadKeychainSigner, type ReceiptSigner } from './signer'
import { verifyReceiptChain, type ReceiptVerificationReport } from './verify'

const ZERO_HASH = '0'.repeat(64)

export interface ReceiptServiceDeps {
  signer: ReceiptSigner | null
  /** The journal file (JSONL, one receipt per line). */
  file: string
  now?: () => string
}

export interface RecordIntentInput {
  ids: ActionIds
  tool: string
  /** The resolved capability — the action class. */
  action: string
  /** The raw arguments; only their digest is stored. */
  args: Record<string, unknown>
  authorization: ReceiptAuthorization
  reversibility?: Reversibility | null
  /** Delegation chain (worker → … → human issuer) when a mandate governs
   *  this action; stamped onto both the intent and its result receipt. */
  delegationChain?: string[]
  mandateId?: string | null
}

export interface ReceiptSummary {
  intents: number
  results: number
  signed: number
  unsigned: number
  openIntents: number
  lastTs: string | null
  keyId: string | null
}

export class ReceiptService {
  private entries: ActionReceipt[] = []
  /** The single in-flight load. Every mint path awaits THIS promise, so no
   *  receipt can be assigned seq 0 / prev ZERO_HASH while a pre-existing
   *  journal is still being read (which would fork the chain). */
  private loading: Promise<void> | null = null
  /** Serialises whole mints (load → seq/prev assignment → durable append),
   *  not merely the file writes: two concurrent mints must never read the
   *  same head and fork the chain. */
  private mintQueue: Promise<void> = Promise.resolve()
  private queue: Promise<void> = Promise.resolve()
  private now: () => string

  constructor(private readonly deps: ReceiptServiceDeps) {
    this.now = deps.now ?? (() => new Date().toISOString())
  }

  /** Read the journal back. Idempotent and safe to call concurrently: the
   *  first caller starts the read and everyone awaits the same promise. On a
   *  read failure the promise is cleared so a later call can retry; no
   *  receipt is minted off a half-loaded chain. Public so a host can settle
   *  the summary before showing it — a fresh process has read nothing yet,
   *  and reporting zeros for a full journal would be a lie. */
  async load(): Promise<void> {
    if (!this.loading) {
      this.loading = this.readJournal().catch((error: unknown) => {
        this.loading = null
        throw error
      })
    }
    await this.loading
  }

  private async readJournal(): Promise<void> {
    const text = await fs.readFile(this.deps.file, 'utf8').catch(() => '')
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        this.entries.push(JSON.parse(line) as ActionReceipt)
      } catch {
        /* a torn final line from a crash is skipped, not fatal */
      }
    }
  }

  /** Mint an intent receipt — BEFORE the side effect. */
  async recordIntent(input: RecordIntentInput): Promise<ActionReceipt> {
    return this.serializeMint(async () => {
      await this.load()
      const last = this.entries[this.entries.length - 1]
      const receipt: ActionReceipt = {
        format: RECEIPT_FORMAT,
        kind: 'intent',
        seq: last ? last.seq + 1 : 0,
        ts: this.now(),
        ids: input.ids,
        action: input.action,
        tool: input.tool,
        inputDigest: digestOfValue(input.args),
        authorization: input.authorization,
        reversibility: input.reversibility ?? null,
        ...(input.delegationChain?.length ? { delegationChain: input.delegationChain } : {}),
        ...(input.mandateId ? { mandateId: input.mandateId } : {}),
        prev: last ? last.hash : ZERO_HASH,
        hash: '',
        signature: null,
        issuer: null
      }
      return this.sealAndAppend(receipt)
    })
  }

  /** Mint a result receipt — AFTER the side effect. Refuses when no intent
   *  for this action is open: a result without an authorization is exactly
   *  the artefact an auditor must never see. */
  async recordResult(
    actionId: string,
    outcome: ReceiptOutcome,
    result: { digest: string; reversibility?: Reversibility | null }
  ): Promise<ActionReceipt | null> {
    return this.serializeMint(async () => {
      await this.load()
      const intent = [...this.entries].reverse().find((entry) => entry.kind === 'intent' && entry.ids.actionId === actionId)
      if (!intent) return null
      const last = this.entries[this.entries.length - 1]
      const receipt: ActionReceipt = {
        format: RECEIPT_FORMAT,
        kind: 'result',
        seq: last ? last.seq + 1 : 0,
        ts: this.now(),
        ids: intent.ids,
        action: intent.action,
        tool: intent.tool,
        inputDigest: intent.inputDigest,
        authorization: intent.authorization,
        outcome,
        resultDigest: result.digest,
        reversibility: result.reversibility ?? intent.reversibility ?? null,
        ...(intent.delegationChain ? { delegationChain: intent.delegationChain } : {}),
        ...(intent.mandateId ? { mandateId: intent.mandateId } : {}),
        prev: last ? last.hash : ZERO_HASH,
        hash: '',
        signature: null,
        issuer: null
      }
      return this.sealAndAppend(receipt)
    })
  }

  private auditedKeys = new Set<string>()
  private anchor?: { prevHash: string; splitActionId?: string }

  addAuditedKey(keyId: string): void {
    this.auditedKeys.add(keyId)
  }

  /**
   * Verify the whole journal, independently of the minting path.
   *
   * In pinned mode (default), the trust set is derived from the injected signer,
   * the profile keychain key, and any explicitly audited additions. The journal's
   * own receipts are NEVER used to populate trusted keys, preventing an attacker
   * from rewriting and re-signing the journal with a foreign key.
   *
   * Offline file mode is available as a separate labelled mode that reports
   * "not pinned" rather than ok.
   */
  async verify(opts?: { offline?: boolean }): Promise<ReceiptVerificationReport> {
    await this.load()
    const entries = await ReceiptService.read(this.deps.file)
    if (opts?.offline) {
      const report = verifyReceiptChain(entries, { allowUnpinned: true })
      return {
        ...report,
        ok: false,
        integrity: report.ok,
        problems: [...report.problems, 'offline file verification: trust is not pinned to keychain ("not pinned")']
      }
    }

    let anchor = this.anchor
    let anchorProblem: string | null = null
    if (!anchor) {
      try {
        const raw = await fs.readFile(`${this.deps.file}.anchor.json`, 'utf8')
        anchor = JSON.parse(raw)
        this.anchor = anchor
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code
        if (code !== 'ENOENT') {
          anchorProblem = `corrupt or unreadable trust anchor: ${error instanceof Error ? error.message : String(error)}`
        }
      }
    }

    const trustedKeyIds = new Set<string>()
    if (this.deps.signer) {
      trustedKeyIds.add(this.deps.signer.keyId)
    }
    try {
      const profileRoot = dirname(dirname(this.deps.file))
      const keychainSigner = loadKeychainSigner(profileRoot)
      if (keychainSigner) {
        trustedKeyIds.add(keychainSigner.keyId)
      }
    } catch (error) {
      console.warn('[sphragis] keychain signer load failed:', error instanceof Error ? error.message : String(error))
    }
    for (const keyId of this.auditedKeys) {
      trustedKeyIds.add(keyId)
    }

    const result = verifyReceiptChain(entries, { trustedKeyIds, anchor })
    if (anchorProblem) {
      return {
        ...result,
        ok: false,
        problems: [...result.problems, anchorProblem]
      }
    }
    return result
  }

  summary(): ReceiptSummary {
    let intents = 0
    let results = 0
    let signed = 0
    let unsigned = 0
    const open = new Set<string>()
    for (const entry of this.entries) {
      if (entry.kind === 'intent') {
        intents += 1
        open.add(entry.ids.actionId)
      } else {
        results += 1
        open.delete(entry.ids.actionId)
      }
      if (entry.signature) signed += 1
      else unsigned += 1
    }
    return {
      intents,
      results,
      signed,
      unsigned,
      openIntents: open.size,
      lastTs: this.entries.length ? this.entries[this.entries.length - 1].ts : null,
      keyId: this.deps.signer?.keyId ?? null
    }
  }

  recent(limit = 20): ActionReceipt[] {
    return this.entries.slice(-limit)
  }

  /**
   * Archive older receipts up to `cutoffSeq` to a separate archive file,
   * keeping the active journal size bounded while preserving audit continuity.
   */
  async archive(
    cutoffSeq: number,
    archivePath = `${this.deps.file}.archive.jsonl`
  ): Promise<{ archivedCount: number; remainingCount: number }> {
    await this.load()
    const toArchive = this.entries.filter((e) => e.seq < cutoffSeq)
    if (toArchive.length === 0) {
      return { archivedCount: 0, remainingCount: this.entries.length }
    }
    const remaining = this.entries.filter((e) => e.seq >= cutoffSeq)
    const lastArchived = toArchive[toArchive.length - 1]
    const splitActionId = remaining[0]?.kind === 'result' ? remaining[0].ids.actionId : undefined
    const anchorData = {
      prevHash: lastArchived.hash,
      lastArchivedSeq: lastArchived.seq,
      splitActionId
    }
    const anchorPath = `${this.deps.file}.anchor.json`
    /* The anchor names the hash of the last archived receipt. A torn anchor
     * would make the split unverifiable, so it goes through the same durable
     * replace as the ledger itself. */
    await atomicWriteFile(anchorPath, JSON.stringify(anchorData, null, 2), { mode: 0o600 })
    this.anchor = anchorData

    const archiveContent = toArchive.map((e) => JSON.stringify(e)).join('\n') + '\n'
    await fs.mkdir(dirname(archivePath), { recursive: true })
    await fs.appendFile(archivePath, archiveContent, 'utf8')

    const activeContent = remaining.map((e) => JSON.stringify(e)).join('\n') + (remaining.length ? '\n' : '')
    await atomicWriteFile(this.deps.file, activeContent, { mode: 0o600 })

    this.entries = remaining
    return { archivedCount: toArchive.length, remainingCount: remaining.length }
  }

  /** Read a journal file without a service (the verify door). */
  static async read(file: string): Promise<ActionReceipt[]> {
    const text = await fs.readFile(file, 'utf8').catch(() => '')
    const out: ActionReceipt[] = []
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        out.push(JSON.parse(line) as ActionReceipt)
      } catch {
        /* torn line */
      }
    }
    return out
  }

  /** Run one mint after the previous one settles (success or failure) so the
   *  seq/prev it reads is the head the previous mint left behind. */
  private serializeMint<T>(mint: () => Promise<T>): Promise<T> {
    const run = this.mintQueue.then(mint)
    this.mintQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async sealAndAppend(receipt: ActionReceipt): Promise<ActionReceipt> {
    const signer = this.deps.signer
    /* The issuer is part of the signed body: it must be set BEFORE the hash
     * is computed, or the verifier's re-hash sees different bytes than the
     * signer signed. */
    if (signer) {
      receipt.issuer = { keyId: signer.keyId, publicKeyHex: signer.publicKeyHex }
    } else {
      receipt.signatureNote = UNSIGNED_NOTE
    }
    receipt.hash = receiptHash(receipt)
    receipt.signature = signer ? signer.signDigest(receipt.hash) : null
    const line = `${JSON.stringify(receipt)}\n`
    // Serialize appends AND await durability: a caller that minted a
    // receipt must be able to read it back from disk the moment the call
    // resolves, or a restart between mint and flush loses evidence.
    // Fail closed: only commit to the in-memory journal after the bytes are
    // on disk. A swallowed append would let a high-impact action run with
    // no durable intent receipt — exactly what the barrier exists to stop.
    this.queue = this.queue.then(async () => {
      await fs.mkdir(dirname(this.deps.file), { recursive: true })
      await fs.appendFile(this.deps.file, line, 'utf8')
    })
    try {
      await this.queue
    } catch (error) {
      // The queue is now poisoned for this line only; reset it so the next
      // mint can proceed once the OS recovers, and surface the failure.
      this.queue = Promise.resolve()
      throw error
    }
    this.entries.push(receipt)
    return receipt
  }
}
