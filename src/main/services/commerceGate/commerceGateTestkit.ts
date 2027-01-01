/**
 * Test support for the commerce gate suites: deterministic fakes that are
 * real small implementations (fixed clock, sequential ids, collecting logger /
 * event / audit sinks), a tmp-dir harness, and fixture builders.
 *
 * This file carries no tests and is never imported by production code; it is
 * named *.testkit.ts so the runner collects only the suites that use it.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect } from 'vitest'
import { CommerceGate } from './commerceGate'
import {
  MemoryCommerceApprovalPort,
  type CommerceApprovalPort,
  type CommerceAuditEntry,
  type CommerceAuditPort,
  type CommerceBudgetAssessment,
  type CommerceBudgetPort,
  type CommerceClock,
  type CommerceEvent,
  type CommerceEventPort,
  type CommerceGateLogger
} from './ports'
import { CommerceGateError } from './errors'
import { canonicalJson, sha256Hex } from './receiptChain'
import type { CheckoutIntent } from './checkoutIntent'
import type { AddMerchantCommand } from './merchantAllowlist'
import type { GateStep } from './orderedCheckoutGate'

/** 2024-01-01T00:00:00.000Z - a fixed Monday, no wall clock anywhere. */
export const T0 = 1_704_067_200_000
export const SEC = 1_000
export const MIN = 60_000
export const HOUR = 3_600_000
export const DAY = 86_400_000

/* ── Deterministic primitives ────────────────────────────────────────────── */

export class FixedClock implements CommerceClock {
  private current: number

  constructor(at: number = T0) {
    this.current = at
  }

  now(): number {
    return this.current
  }

  set(at: number): void {
    this.current = at
  }

  advance(ms: number): void {
    this.current += ms
  }
}

/** Stable ids: prefix_0001, prefix_0002, ... across one shared counter. */
export class SequentialIds {
  private n = 0

  next = (prefix: string): string => `${prefix}_${String((this.n += 1)).padStart(4, '0')}`
}

export interface LogLine {
  readonly level: 'debug' | 'info' | 'warn' | 'error'
  readonly message: string
  readonly detail?: Readonly<Record<string, unknown>>
}

export class CollectingLogger implements CommerceGateLogger {
  readonly lines: LogLine[] = []

  debug(message: string, detail?: Readonly<Record<string, unknown>>): void {
    this.lines.push({ level: 'debug', message, ...(detail !== undefined ? { detail } : {}) })
  }

  info(message: string, detail?: Readonly<Record<string, unknown>>): void {
    this.lines.push({ level: 'info', message, ...(detail !== undefined ? { detail } : {}) })
  }

  warn(message: string, detail?: Readonly<Record<string, unknown>>): void {
    this.lines.push({ level: 'warn', message, ...(detail !== undefined ? { detail } : {}) })
  }

  error(message: string, detail?: Readonly<Record<string, unknown>>): void {
    this.lines.push({ level: 'error', message, ...(detail !== undefined ? { detail } : {}) })
  }

  warnings(): ReadonlyArray<LogLine> {
    return this.lines.filter((line) => line.level === 'warn')
  }
}

export function collectingEvents(): CommerceEventPort & { readonly events: CommerceEvent[] } {
  const events: CommerceEvent[] = []
  return {
    events,
    publish: (event) => {
      events.push(event)
    }
  }
}

export function collectingAudit(): CommerceAuditPort & { readonly entries: CommerceAuditEntry[] } {
  const entries: CommerceAuditEntry[] = []
  return {
    entries,
    record: (entry) => {
      entries.push(entry)
    }
  }
}

/* ── Budget fakes ────────────────────────────────────────────────────────── */

/** A budget with no limit - only the path under test can refuse. */
export function unlimitedBudget(): CommerceBudgetPort {
  return { assess: () => ({ state: 'unlimited' }) }
}

/** A budget that always answers with one fixed assessment. */
export function fixedBudget(assessment: CommerceBudgetAssessment): CommerceBudgetPort {
  return { assess: () => assessment }
}

/* ── Fixtures ────────────────────────────────────────────────────────────── */

/**
 * A checkout intent with a deterministic cart digest: the digest hashes the
 * intent's own content (minus the digest), so identical fixtures are identical
 * carts and any different content is a different cart.
 */
export function intent(over: Partial<CheckoutIntent> = {}): CheckoutIntent {
  const base: CheckoutIntent = {
    merchantHost: 'shop.example.com',
    amountMinor: 1_000,
    currency: 'USD',
    cartDigest: '',
    at: T0,
    ...over
  }
  if (over.cartDigest !== undefined) return base
  const { cartDigest: _drop, ...rest } = base
  return { ...base, cartDigest: sha256Hex(canonicalJson(rest)) }
}

/** The permissive merchant fixture shape (override per test). */
export function merchantFixture(over: Partial<AddMerchantCommand> = {}): AddMerchantCommand {
  return {
    host: 'shop.example.com',
    categories: ['groceries'],
    perTxnLimitMinor: 500_000,
    dailyLimitMinor: 2_000_000,
    currency: 'USD',
    approvalThresholdMinor: 10_000,
    ...over
  }
}

/** Run fn, expect a typed CommerceGateError with exactly this code; return it. */
export async function expectGateError(fn: () => Promise<unknown>, code: string): Promise<CommerceGateError> {
  try {
    await fn()
  } catch (error) {
    if (!(error instanceof CommerceGateError)) {
      throw new Error(`expected CommerceGateError ${code}, got non-typed: ${String(error)}`, { cause: error })
    }
    if (error.code !== code) {
      throw new Error(`expected error ${code}, got ${error.code}: ${error.message}`, { cause: error })
    }
    return error
  }
  throw new Error(`expected error ${code}, but the call succeeded`)
}

/* ── Harness ────────────────────────────────────────────────────────────── */

export interface HarnessOptions {
  readonly at?: number
  readonly approvalTtlMs?: number
  /** Budget port; `null` omits it (the gate then fails closed on positive amounts). */
  readonly budget?: CommerceBudgetPort | null
  /** Approval inbox; `null` omits it (a needed hold then denies). */
  readonly approvals?: CommerceApprovalPort | null
  readonly audit?: CommerceAuditPort
  readonly steps?: ReadonlyArray<GateStep>
  readonly maxRuns?: number
  /** Reuse a previous harness's directory and services (restart scenario). */
  readonly reuse?: Harness
}

export interface Harness {
  readonly gate: CommerceGate
  readonly clock: FixedClock
  readonly ids: SequentialIds
  readonly approvals: CommerceApprovalPort | undefined
  readonly logger: CollectingLogger
  readonly events: ReturnType<typeof collectingEvents>
  readonly audit: CommerceAuditPort
  readonly dir: string
  readonly dispose: () => void
  readonly reopen: (opts?: {
    readonly approvalTtlMs?: number
    readonly approvals?: CommerceApprovalPort
  }) => Promise<Harness>
}

/**
 * A fully wired gate over a fresh tmp dir, a fixed clock, sequential ids and
 * an in-memory approval inbox. `ready()` is awaited, so stores are loaded
 * before the harness returns.
 */
export async function mkHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const clock = opts.reuse?.clock ?? new FixedClock(opts.at ?? T0)
  const ids = opts.reuse?.ids ?? new SequentialIds()
  const approvals =
    opts.approvals === null
      ? undefined
      : (opts.approvals ?? opts.reuse?.approvals ?? new MemoryCommerceApprovalPort(clock, ids.next))
  const logger = new CollectingLogger()
  const events = collectingEvents()
  const audit = opts.audit ?? collectingAudit()
  const dir = opts.reuse?.dir ?? mkdtempSync(join(tmpdir(), 'si-commerce-gate-'))
  const gate = new CommerceGate({
    rootDir: dir,
    clock,
    idFactory: ids.next,
    logger,
    events,
    audit,
    ...(approvals !== undefined ? { approvals } : {}),
    ...(opts.budget !== null ? { budget: opts.budget ?? unlimitedBudget() } : {}),
    ...(opts.approvalTtlMs !== undefined ? { approvalTtlMs: opts.approvalTtlMs } : {}),
    ...(opts.steps !== undefined ? { steps: opts.steps } : {}),
    ...(opts.maxRuns !== undefined ? { maxRuns: opts.maxRuns } : {})
  })
  await gate.ready()
  const harness: Harness = {
    gate,
    clock,
    ids,
    approvals,
    logger,
    events,
    audit,
    dir,
    dispose: () => rmSync(dir, { recursive: true, force: true }),
    reopen: async (reopenOpts = {}) =>
      mkHarness({
        reuse: harness,
        ...(reopenOpts.approvalTtlMs !== undefined ? { approvalTtlMs: reopenOpts.approvalTtlMs } : {}),
        ...(reopenOpts.approvals !== undefined ? { approvals: reopenOpts.approvals } : {})
      })
  }
  return harness
}

/** Add the fixture merchant through the gate's allowlist editor. */
export function addShop(h: Harness, over: Partial<AddMerchantCommand> = {}) {
  return h.gate.merchants.addMerchant(merchantFixture(over))
}

/**
 * Seed n spent receipts directly on the ledger (counter tests need exact
 * window arithmetic, not gate luck). Each txn advances the clock, so nothing
 * dedupes and windows are exact.
 */
export async function seedSpent(
  h: Harness,
  n: number,
  over: {
    readonly host?: string
    readonly amountMinor?: number
    readonly category?: string
    readonly currency?: string
    readonly stepMs?: number
    readonly verdictKind?: 'allow' | 'deny'
  } = {}
) {
  const out = []
  const step = over.stepMs ?? SEC
  for (let index = 0; index < n; index += 1) {
    h.clock.advance(step)
    const seeded = intent({
      merchantHost: over.host ?? 'shop.example.com',
      amountMinor: over.amountMinor ?? 1_000,
      currency: over.currency ?? 'USD',
      ...(over.category !== undefined ? { category: over.category } : {}),
      at: h.clock.now()
    })
    const verdict =
      over.verdictKind === 'deny'
        ? { kind: 'deny' as const, code: 'amount_cap' as const, reason: 'per-txn' }
        : { kind: 'allow' as const, reason: 'within-limits' }
    const recorded = await h.gate.receipts.record({
      intent: seeded,
      verdict,
      decidedAt: h.clock.now(),
      decidedBy: 'auto',
      idempotencyKey: `seed-${index}-${h.clock.now()}-${seeded.cartDigest}`
    })
    out.push(recorded.receipt)
  }
  return out
}

/** Expect a thrown error's code through the generic error matcher. */
export function expectCode(error: unknown, code: string): void {
  expect(error).toBeInstanceOf(CommerceGateError)
  expect((error as CommerceGateError).code).toBe(code)
}
