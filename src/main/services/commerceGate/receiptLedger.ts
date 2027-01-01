/**
 * The receipt ledger: the commerce gate's append-only, hash-chained memory of
 * every terminal commerce decision.
 *
 * Each line is one receipt - the normalized intent, the verdict, when and by
 * whom it was decided ('auto' for gate decisions, 'approval' for resolved
 * holds), the idempotency key, the ordered step trail that produced the
 * verdict, and the approval id when one was involved. Receipts are chained
 * from a fixed genesis (`hash = chainLink(prev, payload)`), so an
 * after-the-fact edit breaks the chain at the tampered record and every read
 * surfaces a quarantine with the break index: only the verified prefix is
 * ever returned, never a partially trusted tail.
 *
 * Idempotency: `record` first scans the verified prefix for the same
 * idempotency key. A retry returns the existing receipt (`duplicate: true`)
 * and appends nothing - a flapping caller can never double-spend or flood
 * the ledger. The key is the caller's identity for the action; the gate
 * derives a cart+verdict+minute key for auto decisions.
 *
 * Torn tails (a crash mid-append) are repaired on the next append: the file
 * is copied aside and truncated to the last complete line, so the intact
 * prefix is preserved and the evidence bytes are never lost. A chain break
 * is different - `record` refuses (`ledger_quarantined`) until a person
 * investigates; reads keep serving the verified prefix.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { atomicWriteFile } from '../../atomic'
import { CommerceGateError } from './errors'
import { CheckoutIntent, normalizeCheckoutIntent } from './checkoutIntent'
import { safeMerchantHost } from './merchantIdentity'
import { COMMERCE_DENY_CODES, type CommerceDenyCode, type CommerceVerdict, assertCommerceVerdict } from './verdict'
import { MINUTE_MS, normalizeCategory } from './spendLimits'
import {
  RECEIPT_CHAIN_GENESIS,
  canonicalJson,
  receiptChainLink,
  verifyReceiptChain
} from './receiptChain'
import type { CommerceAuditPort, CommerceEventPort, CommerceGateLogger, CommerceIdFactory } from './ports'

/* ── Receipt shapes ───────────────────────────────────────────────────────── */

/** One ordered check's recorded verdict inside a receipt's trail. */
export interface ReceiptStepRecord {
  readonly stepId: string
  readonly outcome: 'pass' | 'deny' | 'hold'
  readonly reason: string
  readonly code?: CommerceDenyCode
  readonly at: number
}

/** The chained content of one receipt (its `hash` covers exactly this). */
export interface ReceiptPayload {
  /** The intent as recorded: host and currency canonical, amount integer. */
  readonly intent: CheckoutIntent
  readonly verdict: CommerceVerdict
  readonly decidedAt: number
  readonly decidedBy: 'auto' | 'approval'
  /** Identity of the action; a repeat with this key appends nothing. */
  readonly idempotencyKey: string
  /** The hold this receipt resolved, when decidedBy is 'approval'. */
  readonly approvalId?: string
  /** Every step the ordered gate ran, in order, with its verdict. */
  readonly steps: ReadonlyArray<ReceiptStepRecord>
}

export interface Receipt {
  readonly id: string
  readonly hash: string
  readonly payload: ReceiptPayload
}

/** The caller's input to `record` (normalization happens inside). */
export interface RecordReceiptInput {
  readonly intent: CheckoutIntent
  readonly verdict: CommerceVerdict
  readonly decidedAt: number
  readonly decidedBy: 'auto' | 'approval'
  readonly idempotencyKey: string
  readonly approvalId?: string
  readonly steps?: ReadonlyArray<ReceiptStepRecord>
}

export interface RecordReceiptResult {
  readonly receipt: Receipt
  /** True when an earlier receipt with the same idempotency key was returned. */
  readonly duplicate: boolean
}

/** One ledger read: the verified tail plus the tamper verdict. */
export interface LedgerRead {
  readonly receipts: ReadonlyArray<Receipt>
  /** Index of the first chain-broken record, null when green. */
  readonly breakAt: number | null
  readonly quarantined: boolean
  readonly verifiedCount: number
  /** Torn or unparseable lines the scan stopped at. */
  readonly tornCount: number
}

/** Chain-verification export for tests and auditors. */
export interface ChainStatus {
  readonly ok: boolean
  readonly breakAt: number | null
  readonly quarantined: boolean
  readonly tornCount: number
  readonly records: number
  /** Head hash of the verified prefix (genesis when empty). */
  readonly head: string
}

/** The folded state of the verified ledger - what replay means here. */
export interface ReceiptReplay {
  readonly receipts: ReadonlyArray<Receipt>
  readonly byIdempotencyKey: ReadonlyMap<string, Receipt>
  /** Keys that appeared more than once (only possible in a hand-edited file). */
  readonly duplicateKeys: ReadonlyArray<string>
  /** Spent minor units per canonical host (allow verdicts only). */
  readonly spentByHost: ReadonlyMap<string, number>
  /** Spent minor units per casefolded category (allow verdicts only). */
  readonly spentByCategory: ReadonlyMap<string, number>
  /** Spent minor units per ISO currency - never summed across currencies. */
  readonly spentByCurrency: ReadonlyMap<string, number>
  readonly spentCount: number
  readonly quarantined: boolean
  readonly breakAt: number | null
  readonly tornCount: number
}

/* ── Guards ──────────────────────────────────────────────────────────────── */

const DENY_CODE_SET: ReadonlySet<string> = new Set(COMMERCE_DENY_CODES)
const MAX_IDEMPOTENCY_KEY_LENGTH = 512
const LEDGER_FILE = 'receipt-ledger.ndjson'

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isReceiptStepRecord(value: unknown): value is ReceiptStepRecord {
  if (!isRecordObject(value)) return false
  return (
    typeof value.stepId === 'string' &&
    value.stepId.trim() !== '' &&
    (value.outcome === 'pass' || value.outcome === 'deny' || value.outcome === 'hold') &&
    typeof value.reason === 'string' &&
    value.reason.trim() !== '' &&
    (value.code === undefined || (typeof value.code === 'string' && DENY_CODE_SET.has(value.code))) &&
    typeof value.at === 'number' &&
    Number.isSafeInteger(value.at) &&
    value.at >= 0
  )
}

/** Structural guard for a receipt read back from disk: nothing is trusted. */
export function isReceiptRecord(value: unknown): value is Receipt {
  if (!isRecordObject(value)) return false
  if (typeof value.id !== 'string' || value.id.trim() === '') return false
  if (typeof value.hash !== 'string' || value.hash.trim() === '') return false
  const payload = value.payload
  if (!isRecordObject(payload)) return false
  if (!isRecordObject(payload.intent)) return false
  if (typeof payload.intent.merchantHost !== 'string') return false
  if (typeof payload.intent.amountMinor !== 'number') return false
  if (typeof payload.intent.currency !== 'string') return false
  if (typeof payload.intent.cartDigest !== 'string') return false
  if (typeof payload.idempotencyKey !== 'string' || payload.idempotencyKey.trim() === '') return false
  if (payload.decidedBy !== 'auto' && payload.decidedBy !== 'approval') return false
  if (typeof payload.decidedAt !== 'number') return false
  if (!isRecordObject(payload.verdict) || typeof payload.verdict.kind !== 'string') return false
  if (!Array.isArray(payload.steps) || !payload.steps.every(isReceiptStepRecord)) return false
  return true
}

function assertSteps(steps: ReadonlyArray<ReceiptStepRecord>): void {
  if (!Array.isArray(steps)) {
    throw new CommerceGateError('commerceGate.receipt_invalid', 'receipt steps must be an array', {
      steps: typeof steps
    })
  }
  for (const step of steps) {
    if (!isReceiptStepRecord(step)) {
      throw new CommerceGateError('commerceGate.receipt_invalid', 'receipt step is malformed', {
        stepId: isRecordObject(step) ? step.stepId : undefined
      })
    }
  }
}

function assertIdempotencyKey(key: string): string {
  if (typeof key !== 'string' || key.trim() === '') {
    throw new CommerceGateError(
      'commerceGate.idempotency_key_invalid',
      'idempotencyKey must be a non-empty string',
      { idempotencyKey: key }
    )
  }
  const trimmed = key.trim()
  if (trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    throw new CommerceGateError(
      'commerceGate.idempotency_key_invalid',
      `idempotencyKey exceeds ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      { length: trimmed.length }
    )
  }
  return trimmed
}

/**
 * The auto-receipt dedupe identity: cart + decision minute + verdict. An
 * identical re-evaluation inside the same minute is a retry and records once;
 * a different verdict or a new minute records again. Approval resolutions
 * use their approval id instead - a hold resolves exactly once.
 */
export function autoReceiptKey(
  intent: CheckoutIntent,
  verdict: CommerceVerdict,
  decidedAt: number
): string {
  const minuteBucket = Math.floor(decidedAt / MINUTE_MS)
  const code = verdict.kind === 'deny' ? verdict.code : ''
  return `${intent.cartDigest}|${minuteBucket}|${verdict.kind}|${code}|${verdict.reason}`
}

/* ── The ledger ──────────────────────────────────────────────────────────── */

interface LedgerScan {
  readonly records: ReadonlyArray<Receipt>
  readonly verified: ReadonlyArray<Receipt>
  readonly breakAt: number | null
  readonly tornTail: boolean
  readonly malformedLine: boolean
  readonly tornCount: number
}

export interface ReceiptLedgerOptions {
  /** Directory holding `receipt-ledger.ndjson`. */
  readonly dir: string
  readonly idFactory: CommerceIdFactory
  readonly events?: CommerceEventPort
  readonly audit?: CommerceAuditPort
  readonly logger?: CommerceGateLogger
}

/**
 * The append-only, hash-chained receipt ledger. Appends are serialized through
 * a promise tail, so the on-disk line order is exactly the order in which
 * records were accepted (chain order = append order).
 */
export class ReceiptLedger {
  private readonly dir: string
  private readonly idFactory: CommerceIdFactory
  private readonly events?: CommerceEventPort
  private readonly audit?: CommerceAuditPort
  private readonly logger?: CommerceGateLogger
  private tail: Promise<unknown> = Promise.resolve()

  constructor(opts: ReceiptLedgerOptions) {
    this.dir = opts.dir
    this.idFactory = opts.idFactory
    if (opts.events !== undefined) this.events = opts.events
    if (opts.audit !== undefined) this.audit = opts.audit
    if (opts.logger !== undefined) this.logger = opts.logger
  }

  /** The single NDJSON file (test seam for tamper scenarios). */
  get ledgerPath(): string {
    return join(this.dir, LEDGER_FILE)
  }

  /** Validate the ledger is readable and warn when it opens quarantined. */
  async ready(): Promise<void> {
    const scan = await this.scan()
    if (scan.breakAt !== null || scan.malformedLine) {
      this.logger?.warn('receipt ledger is quarantined; only the verified prefix is served', {
        ledger: this.ledgerPath,
        breakAt: scan.breakAt,
        tornCount: scan.tornCount
      })
    }
  }

  private async scan(): Promise<LedgerScan> {
    let text: string
    try {
      text = await fs.readFile(this.ledgerPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { records: [], verified: [], breakAt: null, tornTail: false, malformedLine: false, tornCount: 0 }
      }
      throw new CommerceGateError('commerceGate.ledger_read_failed', 'could not read the receipt ledger', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
    const records: Receipt[] = []
    let tornTail = false
    let malformedLine = false
    let tornCount = 0
    if (text !== '') {
      const lines = text.split('\n')
      if (lines[lines.length - 1] === '') {
        lines.pop()
      } else {
        // the final line never completed its terminating newline: a torn tail
        lines.pop()
        tornTail = true
        tornCount += 1
      }
      for (const line of lines) {
        if (line.trim() === '') continue
        let parsed: unknown
        try {
          parsed = JSON.parse(line)
        } catch {
          malformedLine = true
          tornCount += 1
          break
        }
        if (!isReceiptRecord(parsed)) {
          malformedLine = true
          tornCount += 1
          break
        }
        records.push(parsed)
      }
    }
    const breakAt = verifyReceiptChain(records)
    const verified = breakAt === null ? records : records.slice(0, breakAt)
    return { records, verified, breakAt, tornTail, malformedLine, tornCount }
  }

  /**
   * Copy the ledger aside and truncate it to the last complete line. Only
   * called for a torn final line, so the verified prefix is untouched and the
   * evidence bytes stay in the copy.
   */
  private async repairTornTail(): Promise<void> {
    let text: string
    try {
      text = await fs.readFile(this.ledgerPath, 'utf8')
    } catch {
      return
    }
    const lastNewline = text.lastIndexOf('\n')
    const intact = lastNewline === -1 ? '' : text.slice(0, lastNewline + 1)
    const preservedAs = `${this.ledgerPath}.torn-${Date.now()}`
    try {
      await fs.copyFile(this.ledgerPath, preservedAs)
      await atomicWriteFile(this.ledgerPath, intact)
    } catch (error) {
      throw new CommerceGateError('commerceGate.ledger_append_failed', 'could not repair the torn ledger tail', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
    this.logger?.warn('repaired a torn receipt ledger tail', { ledger: this.ledgerPath, preservedAs })
  }

  private async appendRecord(receipt: Receipt): Promise<void> {
    try {
      await fs.mkdir(this.dir, { recursive: true })
      const handle = await fs.open(this.ledgerPath, 'a')
      try {
        await handle.writeFile(`${canonicalJson(receipt)}\n`, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
    } catch (error) {
      throw new CommerceGateError('commerceGate.ledger_append_failed', 'receipt ledger append failed', {
        cause: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /**
   * Record one terminal decision. The intent is normalized, the verdict and
   * trail are shape-checked, and the idempotency key decides: an existing
   * receipt with the same key is returned (`duplicate: true`) with nothing
   * appended. Refuses while the chain is broken.
   */
  async record(input: RecordReceiptInput): Promise<RecordReceiptResult> {
    const intent = normalizeCheckoutIntent(input.intent)
    assertCommerceVerdict(input.verdict)
    const idempotencyKey = assertIdempotencyKey(input.idempotencyKey)
    if (input.decidedBy !== 'auto' && input.decidedBy !== 'approval') {
      throw new CommerceGateError('commerceGate.receipt_invalid', 'decidedBy must be auto or approval', {
        decidedBy: input.decidedBy
      })
    }
    if (typeof input.decidedAt !== 'number' || !Number.isSafeInteger(input.decidedAt) || input.decidedAt < 0) {
      throw new CommerceGateError('commerceGate.receipt_invalid', 'decidedAt must be a non-negative integer', {
        decidedAt: input.decidedAt
      })
    }
    const approvalId = input.approvalId
    if (approvalId !== undefined && (typeof approvalId !== 'string' || approvalId.trim() === '')) {
      throw new CommerceGateError('commerceGate.receipt_invalid', 'approvalId must be a non-empty string when present', {
        approvalId
      })
    }
    const steps = input.steps ?? []
    assertSteps(steps)

    const job = async (): Promise<RecordReceiptResult> => {
      const scan = await this.scan()
      if (scan.breakAt !== null || scan.malformedLine) {
        throw new CommerceGateError(
          'commerceGate.ledger_quarantined',
          'the receipt ledger chain is broken; no receipt may extend it until it is investigated',
          { breakAt: scan.breakAt, tornCount: scan.tornCount }
        )
      }
      const existing = scan.verified.find((receipt) => receipt.payload.idempotencyKey === idempotencyKey)
      if (existing !== undefined) return { receipt: existing, duplicate: true }
      if (scan.tornTail) await this.repairTornTail()
      const prev =
        scan.verified.length === 0
          ? RECEIPT_CHAIN_GENESIS
          : scan.verified[scan.verified.length - 1]!.hash
      const payload: ReceiptPayload = {
        intent,
        verdict: input.verdict,
        decidedAt: input.decidedAt,
        decidedBy: input.decidedBy,
        idempotencyKey,
        ...(approvalId !== undefined ? { approvalId: approvalId.trim() } : {}),
        steps: steps.map((step) => ({ ...step }))
      }
      const receipt: Receipt = {
        id: this.idFactory('receipt'),
        hash: receiptChainLink(prev, payload),
        payload
      }
      await this.appendRecord(receipt)
      this.publishReceipt(receipt)
      await this.recordAudit(receipt)
      return { receipt, duplicate: false }
    }
    const run = this.tail.then(job, job)
    this.tail = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  /** The most recent `limit` receipts of the verified prefix, oldest to newest. */
  async read(limit: number): Promise<LedgerRead> {
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0) {
      throw new CommerceGateError(
        'commerceGate.limit_invalid',
        `receipts limit must be a non-negative integer, got ${String(limit)}`,
        { limit }
      )
    }
    const scan = await this.scan()
    const start = Math.max(0, scan.verified.length - limit)
    return {
      receipts: scan.verified.slice(start),
      breakAt: scan.breakAt,
      quarantined: scan.breakAt !== null || scan.tornCount > 0,
      verifiedCount: scan.verified.length,
      tornCount: scan.tornCount
    }
  }

  /** The chain-verified prefix - the only receipts counters may consume. */
  async readVerified(): Promise<ReadonlyArray<Receipt>> {
    return (await this.scan()).verified
  }

  /** Full-chain verification export. */
  async verify(): Promise<ChainStatus> {
    const scan = await this.scan()
    const last = scan.verified.length === 0 ? undefined : scan.verified[scan.verified.length - 1]
    return {
      ok: scan.breakAt === null && !scan.malformedLine && !scan.tornTail,
      breakAt: scan.breakAt,
      quarantined: scan.breakAt !== null || scan.malformedLine || scan.tornTail,
      tornCount: scan.tornCount,
      records: scan.records.length,
      head: last?.hash ?? RECEIPT_CHAIN_GENESIS
    }
  }

  /** Fold the verified prefix into the replay state counters and audits read. */
  async replay(): Promise<ReceiptReplay> {
    const scan = await this.scan()
    const byIdempotencyKey = new Map<string, Receipt>()
    const duplicateKeys: string[] = []
    const spentByHost = new Map<string, number>()
    const spentByCategory = new Map<string, number>()
    const spentByCurrency = new Map<string, number>()
    let spentCount = 0
    for (const receipt of scan.verified) {
      const { payload } = receipt
      if (byIdempotencyKey.has(payload.idempotencyKey)) {
        duplicateKeys.push(payload.idempotencyKey)
      } else {
        byIdempotencyKey.set(payload.idempotencyKey, receipt)
      }
      if (payload.verdict.kind !== 'allow') continue
      const host = safeMerchantHost(payload.intent.merchantHost)
      spentByHost.set(host, (spentByHost.get(host) ?? 0) + payload.intent.amountMinor)
      if (payload.intent.category !== undefined) {
        const category = normalizeCategory(payload.intent.category)
        spentByCategory.set(category, (spentByCategory.get(category) ?? 0) + payload.intent.amountMinor)
      }
      const currency = payload.intent.currency.trim().toUpperCase()
      spentByCurrency.set(currency, (spentByCurrency.get(currency) ?? 0) + payload.intent.amountMinor)
      spentCount += 1
    }
    return {
      receipts: scan.verified,
      byIdempotencyKey,
      duplicateKeys,
      spentByHost,
      spentByCategory,
      spentByCurrency,
      spentCount,
      quarantined: scan.breakAt !== null || scan.malformedLine || scan.tornTail,
      breakAt: scan.breakAt,
      tornCount: scan.tornCount
    }
  }

  /** The verified receipt carrying this idempotency key, or undefined. */
  async findByIdempotencyKey(idempotencyKey: string): Promise<Receipt | undefined> {
    const key = assertIdempotencyKey(idempotencyKey)
    const scan = await this.scan()
    return scan.verified.find((receipt) => receipt.payload.idempotencyKey === key)
  }

  private publishReceipt(receipt: Receipt): void {
    if (this.events === undefined) return
    const { intent, verdict, decidedBy } = receipt.payload
    try {
      this.events.publish({
        kind: 'commerce.receipt',
        at: receipt.payload.decidedAt,
        severity: verdict.kind === 'deny' ? 'warn' : 'info',
        payload: {
          receiptId: receipt.id,
          verdictKind: verdict.kind,
          reason: verdict.reason,
          ...(verdict.kind === 'deny' ? { code: verdict.code } : {}),
          decidedBy,
          merchantHost: intent.merchantHost,
          amountMinor: intent.amountMinor,
          currency: intent.currency,
          idempotencyKey: receipt.payload.idempotencyKey
        }
      })
    } catch (error) {
      this.logger?.warn('receipt event listener failed', {
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }

  /** Audit is observational: a failing chain write never changes the ledger. */
  private async recordAudit(receipt: Receipt): Promise<void> {
    if (this.audit === undefined) return
    const { intent, verdict, decidedBy, idempotencyKey, approvalId } = receipt.payload
    try {
      await this.audit.record({
        action: 'commerce.receipt',
        outcome: verdict.kind === 'allow' ? 'allowed' : verdict.kind === 'deny' ? 'denied' : 'info',
        at: receipt.payload.decidedAt,
        target: intent.merchantHost,
        detail: verdict.reason,
        metadata: {
          receiptId: receipt.id,
          verdictKind: verdict.kind,
          ...(verdict.kind === 'deny' ? { code: verdict.code } : {}),
          decidedBy,
          idempotencyKey,
          ...(approvalId !== undefined ? { approvalId } : {}),
          amountMinor: intent.amountMinor,
          currency: intent.currency
        }
      })
    } catch (error) {
      this.logger?.warn('receipt audit write failed (observational)', {
        receiptId: receipt.id,
        error: error instanceof Error ? error.message : String(error)
      })
    }
  }
}
