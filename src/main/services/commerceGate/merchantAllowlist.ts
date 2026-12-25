/**
 * The merchant allowlist: real-world payments fail closed, so a checkout may
 * only ever target a merchant the person explicitly allowlisted.
 *
 * A rule is merchant identity (host + optional payee pin) plus its money
 * policy (per-transaction cap, rolling daily cap, currency, approval
 * threshold). Hosts and pins are normalized before storage (see
 * merchantIdentity), so one merchant has exactly one spelling. Identity is
 * claimed even while a rule is inactive: deactivation takes the merchant off
 * the allowlist without letting a re-add silently mint a second identity.
 *
 * The store is durable (one JSON document, atomic writes) and the reads the
 * gate performs always re-derive from the stored rules - nothing is cached
 * outside the document.
 */
import { join } from 'node:path'
import { CommerceGateError } from './errors'
import { DurableJsonDocument } from './durableJson'
import {
  assertOnlyKeys,
  casefold,
  isNonEmptyString,
  normalizeMerchantHost,
  normalizePayeeNamePin
} from './merchantIdentity'
import { assertMinorUnits, assertSupportedCurrency, normalizeCurrency } from './money'
import type { CommerceClock, CommerceGateLogger, CommerceIdFactory } from './ports'

/** One allowlist entry: identity + the money policy of that merchant. */
export interface MerchantRule {
  readonly id: string
  /** Canonical host (punycode-lowercase, no `www.`, no root dot). */
  readonly host: string
  /** Canonical payee pin (casefolded) when the merchant is pinned to a payee. */
  readonly payeeNamePin?: string
  /** Categories this merchant may charge in (casefolded, de-duplicated). */
  readonly categories: ReadonlyArray<string>
  /** Hard per-transaction cap in minor units. */
  readonly perTxnLimitMinor: number
  /** Rolling 24h cap for this merchant in minor units. */
  readonly dailyLimitMinor: number
  /** ISO-4217 code (canonical upper case). */
  readonly currency: string
  /** Amounts at or above this require human approval; never above the per-txn cap. */
  readonly approvalThresholdMinor: number
  readonly active: boolean
  readonly createdAt: number
}

/** The caller's add command; id/createdAt/active defaults are assigned here. */
export type AddMerchantCommand = Omit<MerchantRule, 'id' | 'createdAt' | 'active'> & {
  readonly active?: boolean
}

const ADD_MERCHANT_FIELDS = [
  'host',
  'payeeNamePin',
  'categories',
  'perTxnLimitMinor',
  'dailyLimitMinor',
  'currency',
  'approvalThresholdMinor',
  'active'
] as const

interface MerchantState {
  readonly version: 1
  readonly rules: ReadonlyArray<MerchantRule>
}

function emptyMerchantState(): MerchantState {
  return { version: 1, rules: [] }
}

/**
 * Structural guard for a rule read back from disk: every field re-checked.
 * A failing record is dropped with a warning - a corrupt rule disappearing
 * makes its host deny (fail closed), never phantom-allow.
 */
export function isMerchantRule(value: unknown): value is MerchantRule {
  if (typeof value !== 'object' || value === null) return false
  const rule = value as Record<string, unknown>
  return (
    typeof rule.id === 'string' &&
    rule.id.length > 0 &&
    typeof rule.host === 'string' &&
    rule.host.length > 0 &&
    (rule.payeeNamePin === undefined || typeof rule.payeeNamePin === 'string') &&
    Array.isArray(rule.categories) &&
    rule.categories.every((category) => typeof category === 'string') &&
    typeof rule.perTxnLimitMinor === 'number' &&
    Number.isSafeInteger(rule.perTxnLimitMinor) &&
    rule.perTxnLimitMinor >= 0 &&
    typeof rule.dailyLimitMinor === 'number' &&
    Number.isSafeInteger(rule.dailyLimitMinor) &&
    rule.dailyLimitMinor >= 0 &&
    typeof rule.currency === 'string' &&
    typeof rule.approvalThresholdMinor === 'number' &&
    Number.isSafeInteger(rule.approvalThresholdMinor) &&
    rule.approvalThresholdMinor >= 0 &&
    typeof rule.active === 'boolean' &&
    typeof rule.createdAt === 'number'
  )
}

function sanitizeMerchantState(value: unknown): MerchantState {
  if (typeof value !== 'object' || value === null) return emptyMerchantState()
  const raw = value as Record<string, unknown>
  if (!Array.isArray(raw.rules)) return emptyMerchantState()
  const rules = raw.rules.filter(isMerchantRule)
  return { version: 1, rules }
}

/** Result of matching a host's rules against the presented payee name. */
export type MerchantRuleSelection =
  | { readonly rule: MerchantRule }
  | { readonly payeeMismatch: true }

/**
 * Deterministic pick among one host's active rules: a payee pin that
 * casefold-matches the presented payee wins; otherwise the host's unpinned
 * rule. When only pinned rules exist and none match, identity is NOT proven -
 * `payeeMismatch` (fail closed). Ordering within a host is by rule id, so the
 * pick is a function of allowlist state alone.
 */
export function selectMerchantRule(
  rules: ReadonlyArray<MerchantRule>,
  payeeName: string | undefined
): MerchantRuleSelection | undefined {
  if (rules.length === 0) return undefined
  const ordered = [...rules].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  if (payeeName !== undefined) {
    const folded = casefold(payeeName)
    const pinned = ordered.find((rule) => rule.payeeNamePin !== undefined && rule.payeeNamePin === folded)
    if (pinned !== undefined) return { rule: pinned }
  }
  const unpinned = ordered.find((rule) => rule.payeeNamePin === undefined)
  if (unpinned !== undefined) return { rule: unpinned }
  return { payeeMismatch: true }
}

export interface MerchantAllowlistOptions {
  /** Directory holding `merchants.json` (the commerce gate's own folder). */
  readonly dir: string
  readonly clock: CommerceClock
  readonly idFactory: CommerceIdFactory
  readonly logger?: CommerceGateLogger
}

export class MerchantAllowlist {
  private readonly clock: CommerceClock
  private readonly idFactory: CommerceIdFactory
  private readonly document: DurableJsonDocument<MerchantState>

  constructor(opts: MerchantAllowlistOptions) {
    this.clock = opts.clock
    this.idFactory = opts.idFactory
    this.document = new DurableJsonDocument<MerchantState>({
      file: join(opts.dir, 'merchants.json'),
      fallback: emptyMerchantState,
      sanitize: sanitizeMerchantState,
      label: 'merchant allowlist',
      ...(opts.logger !== undefined ? { logger: opts.logger } : {})
    })
  }

  /** Load the persisted allowlist (idempotent; every path awaits it). */
  async ready(): Promise<void> {
    await this.document.read()
  }

  private async rules(): Promise<ReadonlyArray<MerchantRule>> {
    return (await this.document.read()).rules
  }

  /**
   * Add one allowlist entry. Validation order is host -> currency -> pin ->
   * categories -> minor units -> approval bound -> duplicate; every failure is
   * typed with the offending field in `details`. The rule is durable before it
   * is returned.
   */
  async addMerchant(cmd: AddMerchantCommand): Promise<MerchantRule> {
    assertOnlyKeys('addMerchant', 'commerceGate.merchant_invalid', cmd, ADD_MERCHANT_FIELDS)
    if (!isNonEmptyString(cmd.host)) {
      throw new CommerceGateError('commerceGate.host_invalid', 'merchant host must be a non-empty string', {
        host: cmd.host
      })
    }
    const host = normalizeMerchantHost(cmd.host)
    const currency = assertSupportedCurrency('currency', cmd.currency)
    const payeeNamePin =
      cmd.payeeNamePin === undefined ? undefined : normalizePayeeNamePin(cmd.payeeNamePin)
    if (!Array.isArray(cmd.categories) || cmd.categories.some((category) => !isNonEmptyString(category))) {
      throw new CommerceGateError(
        'commerceGate.categories_invalid',
        'categories must be an array of non-empty strings',
        { categories: cmd.categories }
      )
    }
    const categories = [...new Set(cmd.categories.map((category) => casefold(category)))]
    assertMinorUnits('perTxnLimitMinor', cmd.perTxnLimitMinor)
    assertMinorUnits('dailyLimitMinor', cmd.dailyLimitMinor)
    assertMinorUnits('approvalThresholdMinor', cmd.approvalThresholdMinor)
    if (cmd.approvalThresholdMinor > cmd.perTxnLimitMinor) {
      throw new CommerceGateError(
        'commerceGate.threshold_above_limit',
        'approvalThresholdMinor must be <= perTxnLimitMinor (the approval gate may never sit above the hard per-transaction cap)',
        {
          approvalThresholdMinor: cmd.approvalThresholdMinor,
          perTxnLimitMinor: cmd.perTxnLimitMinor
        }
      )
    }
    if (cmd.active !== undefined && typeof cmd.active !== 'boolean') {
      throw new CommerceGateError('commerceGate.merchant_invalid', 'active must be a boolean when present', {
        active: cmd.active
      })
    }
    const rule: MerchantRule = {
      id: this.idFactory('merchant'),
      host,
      ...(payeeNamePin !== undefined ? { payeeNamePin } : {}),
      categories,
      perTxnLimitMinor: cmd.perTxnLimitMinor,
      dailyLimitMinor: cmd.dailyLimitMinor,
      currency,
      approvalThresholdMinor: cmd.approvalThresholdMinor,
      active: cmd.active ?? true,
      createdAt: this.clock.now()
    }
    await this.document.update((state) => {
      const duplicate = state.rules.find(
        (existing) => existing.host === host && existing.payeeNamePin === payeeNamePin
      )
      if (duplicate !== undefined) {
        throw new CommerceGateError(
          'commerceGate.merchant_duplicate',
          `merchant '${host}'${payeeNamePin === undefined ? '' : ` (pin '${payeeNamePin}')`} is already on the allowlist`,
          { host, payeeNamePin: payeeNamePin ?? null, existingId: duplicate.id, active: duplicate.active }
        )
      }
      return { version: 1, rules: [...state.rules, rule] }
    })
    return rule
  }

  /** All rules, active and inactive, in creation order (createdAt, then id). */
  async listMerchants(): Promise<ReadonlyArray<MerchantRule>> {
    const rules = await this.rules()
    return [...rules].sort((a, b) => (a.createdAt !== b.createdAt ? a.createdAt - b.createdAt : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /** One rule by id, or undefined (callers decide the typed refusal). */
  async getMerchant(id: string): Promise<MerchantRule | undefined> {
    return (await this.rules()).find((rule) => rule.id === id)
  }

  /**
   * Activate/deactivate a rule. Deactivation is the soft way off the
   * allowlist: identity stays claimed (a re-add is still the typed
   * duplicate) but the gate treats the rule as absent. Unknown id refuses
   * typed, never a no-op.
   */
  async setMerchantActive(id: string, active: boolean): Promise<MerchantRule> {
    if (typeof active !== 'boolean') {
      throw new CommerceGateError('commerceGate.merchant_invalid', 'active must be a boolean', { active })
    }
    let next: MerchantRule | undefined
    await this.document.update((state) => {
      const rule = state.rules.find((candidate) => candidate.id === id)
      if (rule === undefined) {
        throw new CommerceGateError('commerceGate.merchant_unknown', `merchant '${id}' does not exist`, {
          merchantId: id
        })
      }
      next = { ...rule, active }
      return { version: 1, rules: state.rules.map((candidate) => (candidate.id === id ? next! : candidate)) }
    })
    return next!
  }

  /** Active rules whose canonical host equals the canonical form of `host`. */
  async activeRulesForHost(host: string): Promise<ReadonlyArray<MerchantRule>> {
    const normalized = normalizeMerchantHost(host)
    const rules = await this.rules()
    return rules.filter((rule) => rule.active && rule.host === normalized)
  }

  /** Canonical currency of the first active rule for a host (display helper). */
  async currencyForHost(host: string): Promise<string | undefined> {
    const rules = await this.activeRulesForHost(host)
    return rules.length === 0 ? undefined : normalizeCurrency(rules[0]!.currency)
  }
}
