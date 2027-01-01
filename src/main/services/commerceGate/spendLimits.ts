/**
 * Spend limits over the receipt ledger: category caps and velocity counters.
 *
 * Both concerns share one primitive - money that has ALREADY been spent,
 * replayed from the chain-verified receipt prefix on every query. There is
 * deliberately no in-memory counter state to drift: any process reading the
 * same ledger bytes computes identical counters. Only allow-verdict receipts
 * count as spent (an approved hold records an allow receipt; a denial moved
 * no money).
 *
 * Category caps are rolling-window budgets per category ("at most X of
 * groceries per 7 days"), validated to the 1h..30d band and persisted as one
 * durable document. Velocity is the transaction-count view per merchant host
 * (1h / 24h), consumed by the ordered gate's velocity row.
 */
import { join } from 'node:path'
import { CommerceGateError } from './errors'
import { DurableJsonDocument } from './durableJson'
import { assertMinorUnits, isSupportedCurrency } from './money'
import { assertOnlyKeys, casefold, isNonEmptyString, normalizeMerchantHost } from './merchantIdentity'
import type { CommerceGateLogger } from './ports'

/* ── Time + velocity constants ────────────────────────────────────────────── */

/** One minute - the auto-receipt dedupe bucket. */
export const MINUTE_MS = 60_000
/** One hour - the floor of every cap window and the short velocity window. */
export const HOUR_MS = 3_600_000
/** One day - the merchant daily window (rolling 24h, no timezone anywhere). */
export const DAY_MS = 86_400_000
/** Thirty days - the ceiling of every cap window. */
export const WINDOW_MAX_MS = 30 * DAY_MS
/** More than this many spent transactions on one host in 1h denies. */
export const VELOCITY_1H_MAX = 8
/** More than this many spent transactions on one host in 24h denies. */
export const VELOCITY_24H_MAX = 20

/* ── Category caps ───────────────────────────────────────────────────────── */

/** One rolling-window category budget. */
export interface CategoryCap {
  /** Canonical (casefolded) category label. */
  readonly category: string
  /** Rolling window in milliseconds, within [1h, 30d]. */
  readonly windowMs: number
  /** Cap in minor units of whatever currency the receipts carry. */
  readonly limitMinor: number
}

/** Canonical category label: NFKC + trim + lowercase. */
export function normalizeCategory(raw: string): string {
  return casefold(raw)
}

const CAP_FIELDS = ['category', 'windowMs', 'limitMinor'] as const

/**
 * Structural guard for a cap read back from disk: a corrupt cap must never
 * silently widen a limit, so shape, window band and minor units are all
 * re-checked and a failing entry is dropped (uncapped = the state the person
 * had before the write, never a phantom policy).
 */
export function isCategoryCap(value: unknown): value is CategoryCap {
  if (typeof value !== 'object' || value === null) return false
  const cap = value as Record<string, unknown>
  return (
    typeof cap.category === 'string' &&
    cap.category.length > 0 &&
    typeof cap.windowMs === 'number' &&
    Number.isSafeInteger(cap.windowMs) &&
    cap.windowMs >= HOUR_MS &&
    cap.windowMs <= WINDOW_MAX_MS &&
    typeof cap.limitMinor === 'number' &&
    Number.isSafeInteger(cap.limitMinor) &&
    cap.limitMinor >= 0
  )
}

interface CategoryCapState {
  readonly version: 1
  readonly caps: ReadonlyArray<CategoryCap>
}

function emptyCapState(): CategoryCapState {
  return { version: 1, caps: [] }
}

function sanitizeCapState(value: unknown): CategoryCapState {
  if (typeof value !== 'object' || value === null) return emptyCapState()
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.caps)) return emptyCapState()
  return { version: 1, caps: raw.caps.filter(isCategoryCap) }
}

export interface CategoryCapStoreOptions {
  /** Directory holding `category-caps.json`. */
  readonly dir: string
  readonly logger?: CommerceGateLogger
}

/** Per-category rolling-window budgets, upserted by canonical category. */
export class CategoryCapStore {
  private readonly document: DurableJsonDocument<CategoryCapState>

  constructor(opts: CategoryCapStoreOptions) {
    this.document = new DurableJsonDocument<CategoryCapState>({
      file: join(opts.dir, 'category-caps.json'),
      fallback: emptyCapState,
      sanitize: sanitizeCapState,
      label: 'category caps',
      ...(opts.logger !== undefined ? { logger: opts.logger } : {})
    })
  }

  async ready(): Promise<void> {
    await this.document.read()
  }

  /** Upsert one cap. Window band [1h, 30d], limit a non-negative integer. */
  async setCategoryCap(cap: CategoryCap): Promise<{ done: true }> {
    assertOnlyKeys('setCategoryCap', 'commerceGate.cap_invalid', cap, CAP_FIELDS)
    if (!isNonEmptyString(cap.category)) {
      throw new CommerceGateError('commerceGate.category_invalid', 'category must be a non-empty string', {
        category: cap.category
      })
    }
    if (
      typeof cap.windowMs !== 'number' ||
      !Number.isSafeInteger(cap.windowMs) ||
      cap.windowMs < HOUR_MS ||
      cap.windowMs > WINDOW_MAX_MS
    ) {
      throw new CommerceGateError(
        'commerceGate.window_out_of_bounds',
        `windowMs must be an integer between 1h (${HOUR_MS}) and 30d (${WINDOW_MAX_MS}), got ${String(cap.windowMs)}`,
        { windowMs: cap.windowMs, min: HOUR_MS, max: WINDOW_MAX_MS }
      )
    }
    assertMinorUnits('limitMinor', cap.limitMinor)
    const stored: CategoryCap = {
      category: normalizeCategory(cap.category),
      windowMs: cap.windowMs,
      limitMinor: cap.limitMinor
    }
    await this.document.update((state) => ({
      version: 1,
      caps: [...state.caps.filter((existing) => existing.category !== stored.category), stored]
    }))
    return { done: true }
  }

  /** All caps sorted by category. */
  async categoryCaps(): Promise<ReadonlyArray<CategoryCap>> {
    const state = await this.document.read()
    return [...state.caps].sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0))
  }

  /** The cap for one category (casefold match), or undefined when uncapped. */
  async capFor(category: string): Promise<CategoryCap | undefined> {
    const state = await this.document.read()
    const key = normalizeCategory(category)
    return state.caps.find((cap) => cap.category === key)
  }
}

/* ── Spend folds over the receipt ledger ─────────────────────────────────── */

/**
 * The narrow read seam counters consume: the receipt ledger's chain-verified
 * prefix. Structural, so this module never imports the ledger class (the
 * ledger imports the time constants from here - one direction only).
 */
export interface ReceiptSource {
  readVerified(): Promise<ReadonlyArray<SpentReceiptLike>>
}

/** The receipt fields a spend fold needs (a Receipt satisfies this). */
export interface SpentReceiptLike {
  readonly payload: {
    readonly verdict: { readonly kind: 'allow' | 'hold-for-approval' | 'deny' }
    readonly intent: {
      readonly merchantHost: string
      readonly amountMinor: number
      readonly currency: string
      readonly category?: string
    }
    readonly decidedAt: number
  }
}

/** Aggregated spend over one window: totals plus per-category and per-host cuts. */
export interface SpendTotals {
  /** Sum of spent minor units in the window (all hosts, all categories). */
  readonly totalMinor: number
  /** casefolded category -> sum (only receipts that carried a category). */
  readonly byCategory: ReadonlyMap<string, number>
  /** normalized host -> sum. */
  readonly byHost: ReadonlyMap<string, number>
  /** normalized host -> spent transaction count. */
  readonly hostCounts: ReadonlyMap<string, number>
  /** Number of spent receipts in the window. */
  readonly spentCount: number
}

/** A receipt counts as spent iff its verdict is allow. */
export function isSpentReceipt(receipt: SpentReceiptLike): boolean {
  return receipt.payload.verdict.kind === 'allow'
}

/** Host key that never throws: full normalization, lowercase fallback. */
function hostKeyOf(rawHost: string): string {
  try {
    return normalizeMerchantHost(rawHost)
  } catch {
    return String(rawHost ?? '').trim().toLowerCase()
  }
}

/**
 * Recompute spend totals over [sinceMs, nowMs] from receipts. Pure: same
 * receipts + same window => same totals in every process. The boundary is
 * inclusive on both ends.
 */
export function computeSpendIn(
  receipts: ReadonlyArray<SpentReceiptLike>,
  sinceMs: number,
  nowMs: number
): SpendTotals {
  const byCategory = new Map<string, number>()
  const byHost = new Map<string, number>()
  const hostCounts = new Map<string, number>()
  let totalMinor = 0
  let spentCount = 0
  for (const receipt of receipts) {
    if (!isSpentReceipt(receipt)) continue
    const { decidedAt, intent } = receipt.payload
    if (decidedAt < sinceMs || decidedAt > nowMs) continue
    totalMinor += intent.amountMinor
    spentCount += 1
    const host = hostKeyOf(intent.merchantHost)
    byHost.set(host, (byHost.get(host) ?? 0) + intent.amountMinor)
    hostCounts.set(host, (hostCounts.get(host) ?? 0) + 1)
    if (intent.category !== undefined) {
      const category = normalizeCategory(intent.category)
      byCategory.set(category, (byCategory.get(category) ?? 0) + intent.amountMinor)
    }
  }
  return { totalMinor, byCategory, byHost, hostCounts, spentCount }
}

/** The sliding-window counter block for one host. */
export interface HostVelocity {
  readonly count1h: number
  readonly count24h: number
  readonly spend1hMinor: number
  readonly spend24hMinor: number
  readonly spend7dMinor: number
}

/**
 * How much and how often one host was paid in the 1h / 24h / 7d windows
 * ending at `nowMs`. One receipts pass per window, zero cached state.
 */
export function hostVelocity(
  receipts: ReadonlyArray<SpentReceiptLike>,
  host: string,
  nowMs: number
): HostVelocity {
  const key = hostKeyOf(host)
  const oneHour = computeSpendIn(receipts, nowMs - HOUR_MS, nowMs)
  const oneDay = computeSpendIn(receipts, nowMs - DAY_MS, nowMs)
  const sevenDays = computeSpendIn(receipts, nowMs - 7 * DAY_MS, nowMs)
  return {
    count1h: oneHour.hostCounts.get(key) ?? 0,
    count24h: oneDay.hostCounts.get(key) ?? 0,
    spend1hMinor: oneHour.byHost.get(key) ?? 0,
    spend24hMinor: oneDay.byHost.get(key) ?? 0,
    spend7dMinor: sevenDays.byHost.get(key) ?? 0
  }
}

/** Currency-aware view for status surfaces: spent per ISO code, never summed across codes. */
export function spentByCurrency(
  receipts: ReadonlyArray<SpentReceiptLike & { readonly payload: { readonly intent: { readonly currency: string } } }>,
  sinceMs: number,
  nowMs: number
): ReadonlyMap<string, number> {
  const totals = new Map<string, number>()
  for (const receipt of receipts) {
    if (!isSpentReceipt(receipt)) continue
    if (receipt.payload.decidedAt < sinceMs || receipt.payload.decidedAt > nowMs) continue
    const currency = receipt.payload.intent.currency.trim().toUpperCase()
    if (!isSupportedCurrency(currency)) continue
    totals.set(currency, (totals.get(currency) ?? 0) + receipt.payload.intent.amountMinor)
  }
  return totals
}
