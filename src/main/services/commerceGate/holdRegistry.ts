/**
 * The hold registry: durable, intent-bound approval holds.
 *
 * When the ordered gate stops at the approval step, the exact intent that
 * tripped it is stashed here (one JSON document, atomic writes) keyed by the
 * approval id the inbox minted. Resolution later reads the hold, not the
 * caller's memory of it:
 *
 *  - the decision must have been recorded (by the inbox adapter or
 *    `noteDecision`), and
 *  - the intent presented for resolution must be the held intent, with only
 *    the sanctioned edit surface (`amountMinor`, `merchantHost`) allowed to
 *    differ - plus their consequence fields (`cartDigest`, `at`) on the edit
 *    path.
 *
 * A hold that is already resolved stays resolved; a hold past its expiry
 * without a decision is refused (the garage), never silently decided.
 */
import { join } from 'node:path'
import { CommerceGateError } from './errors'
import { DurableJsonDocument } from './durableJson'
import type { CheckoutIntent } from './checkoutIntent'
import { casefold, safeMerchantHost } from './merchantIdentity'
import { normalizeCurrency } from './money'
import type { CommerceApprovalDecisionKind, CommerceGateLogger } from './ports'

/** One stashed hold: the held intent, its approval, and its lifecycle. */
export interface HoldRecord {
  readonly approvalId: string
  /** The gate run that produced the hold (absent on records written by an older build). */
  readonly runId?: string
  /** The intent snapshot the approval is bound to (cloned on the way in). */
  readonly intent: CheckoutIntent
  /** SHA-256 of the canonical held intent - what the inbox displayed. */
  readonly payloadHash: string
  /** The plan step that held the run (`approval_required` in the default plan). */
  readonly stepId: string
  readonly createdAt: number
  readonly expiresAt: number
  /** Recorded by the inbox adapter (push) or `noteDecision` (pull). */
  readonly decision?: CommerceApprovalDecisionKind
  /** Edited fields carried by an 'edit' (or edited approve) decision. */
  readonly edited?: Readonly<Record<string, string | number>>
  readonly decidedAt?: number
  /** Set once the terminal receipt was recorded; a second resolve refuses. */
  readonly resolvedAt?: number
}

interface HoldState {
  readonly version: 1
  readonly holds: ReadonlyArray<HoldRecord>
}

function emptyHoldState(): HoldState {
  return { version: 1, holds: [] }
}

/** Structural guard for a hold read back from disk. */
export function isHoldRecord(value: unknown): value is HoldRecord {
  if (typeof value !== 'object' || value === null) return false
  const hold = value as Record<string, unknown>
  if (typeof hold.approvalId !== 'string' || hold.approvalId.length === 0) return false
  if (typeof hold.payloadHash !== 'string') return false
  if (typeof hold.stepId !== 'string') return false
  if (typeof hold.createdAt !== 'number' || typeof hold.expiresAt !== 'number') return false
  if (typeof hold.intent !== 'object' || hold.intent === null) return false
  const intent = hold.intent as Record<string, unknown>
  return (
    typeof intent.merchantHost === 'string' &&
    typeof intent.amountMinor === 'number' &&
    typeof intent.currency === 'string' &&
    typeof intent.cartDigest === 'string'
  )
}

function sanitizeHoldState(value: unknown): HoldState {
  if (typeof value !== 'object' || value === null) return emptyHoldState()
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.holds)) return emptyHoldState()
  return { version: 1, holds: raw.holds.filter(isHoldRecord) }
}

/**
 * Fields that differ between the held intent and the presented one. Hosts and
 * currencies compare in canonical form, payee/category casefolded, so spelling
 * never reads as an edit; the set of NAMES is what the resolver policy checks.
 */
export function heldIntentChanges(held: CheckoutIntent, presented: CheckoutIntent): Set<string> {
  const changed = new Set<string>()
  if (safeMerchantHost(held.merchantHost) !== safeMerchantHost(presented.merchantHost)) {
    changed.add('merchantHost')
  }
  if (held.amountMinor !== presented.amountMinor) changed.add('amountMinor')
  if (casefold(held.payeeName ?? '') !== casefold(presented.payeeName ?? '')) changed.add('payeeName')
  if (casefold(held.category ?? '') !== casefold(presented.category ?? '')) changed.add('category')
  if ((held.cartDigest ?? '').trim() !== (presented.cartDigest ?? '').trim()) changed.add('cartDigest')
  if ((held.at ?? 0) !== (presented.at ?? 0)) changed.add('at')
  if (normalizeCurrency(held.currency ?? '') !== normalizeCurrency(presented.currency ?? '')) {
    changed.add('currency')
  }
  return changed
}

export interface HoldRegistryOptions {
  /** Directory holding `holds.json`. */
  readonly dir: string
  readonly logger?: CommerceGateLogger
}

/** Durable hold storage with write-through lifecycle updates. */
export class HoldRegistry {
  private readonly document: DurableJsonDocument<HoldState>

  constructor(opts: HoldRegistryOptions) {
    this.document = new DurableJsonDocument<HoldState>({
      file: join(opts.dir, 'holds.json'),
      fallback: emptyHoldState,
      sanitize: sanitizeHoldState,
      label: 'commerce holds',
      ...(opts.logger !== undefined ? { logger: opts.logger } : {})
    })
  }

  async ready(): Promise<void> {
    await this.document.read()
  }

  /** Durably stash one hold (the approval already exists at this point). */
  async put(hold: HoldRecord): Promise<HoldRecord> {
    const raw: unknown = hold
    if (!isHoldRecord(raw)) {
      throw new CommerceGateError('commerceGate.hold_invalid', 'hold record is malformed')
    }
    const stored: HoldRecord = { ...raw, intent: { ...raw.intent } }
    await this.document.update((state) => ({
      version: 1,
      holds: [...state.holds.filter((existing) => existing.approvalId !== stored.approvalId), stored]
    }))
    return stored
  }

  async get(approvalId: string): Promise<HoldRecord | undefined> {
    const state = await this.document.read()
    const hold = state.holds.find((candidate) => candidate.approvalId === approvalId)
    return hold === undefined ? undefined : { ...hold, intent: { ...hold.intent } }
  }

  async list(): Promise<ReadonlyArray<HoldRecord>> {
    const state = await this.document.read()
    return [...state.holds].sort((a, b) => a.createdAt - b.createdAt)
  }

  /** Record the human's decision on a hold (one decision, never overwritten). */
  async setDecision(
    approvalId: string,
    decision: CommerceApprovalDecisionKind,
    opts: { readonly edited?: Readonly<Record<string, string | number>>; readonly decidedAt: number }
  ): Promise<HoldRecord> {
    let updated: HoldRecord | undefined
    await this.document.update((state) => {
      const hold = state.holds.find((candidate) => candidate.approvalId === approvalId)
      if (hold === undefined) {
        throw new CommerceGateError('commerceGate.approval_unknown', `hold '${approvalId}' does not exist`, {
          approvalId
        })
      }
      if (hold.resolvedAt !== undefined) {
        throw new CommerceGateError('commerceGate.approval_resolved', `hold '${approvalId}' already resolved`, {
          approvalId
        })
      }
      updated = {
        ...hold,
        decision,
        ...(opts.edited !== undefined ? { edited: { ...opts.edited } } : {}),
        decidedAt: opts.decidedAt
      }
      return {
        version: 1,
        holds: state.holds.map((candidate) => (candidate.approvalId === approvalId ? updated! : candidate))
      }
    })
    return updated!
  }

  /** Stamp the terminal resolution; a second resolve refuses typed. */
  async markResolved(approvalId: string, at: number): Promise<HoldRecord> {
    let updated: HoldRecord | undefined
    await this.document.update((state) => {
      const hold = state.holds.find((candidate) => candidate.approvalId === approvalId)
      if (hold === undefined) {
        throw new CommerceGateError('commerceGate.approval_unknown', `hold '${approvalId}' does not exist`, {
          approvalId
        })
      }
      if (hold.resolvedAt !== undefined) {
        throw new CommerceGateError('commerceGate.approval_resolved', `hold '${approvalId}' already resolved`, {
          approvalId,
          resolvedAt: hold.resolvedAt
        })
      }
      updated = { ...hold, resolvedAt: at }
      return {
        version: 1,
        holds: state.holds.map((candidate) => (candidate.approvalId === approvalId ? updated! : candidate))
      }
    })
    return updated!
  }
}
