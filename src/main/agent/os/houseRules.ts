/**
 * House Rules — what each mind owes you before it acts.
 *
 * Round 20 turns the app's existing risk tiers (src/main/nomos/riskTiers.ts:
 * read / reversible / external / destructive / financial-or-legal) into a
 * per-mind rule the person can see and tighten. One law, stated once:
 *
 *   A house rule can only ADD scrutiny. It can turn "runs on its own" into
 *   "stops and asks", and "stops and asks" into "refuses" — never the other
 *   way. No setting in either mind can make a destructive or money call run
 *   without a person, because the tier contract under the rule says so and
 *   the rule is not allowed to talk under it.
 *
 * The tier itself is measured off the action (tool, side effect, risk,
 * approval promise, irreversible class) by riskTierFor — never asserted by
 * the agent that wants to run it. This module adds the per-mind overrides
 * the person saves in their vault (`house_rules_v1`) and the plain-words
 * verdict the mode gate and the Proof Book both read.
 *
 * Enforcement note, mirroring the mode gate's existing philosophy: 'ask'
 * does not block here — the runtime's governance approval owns the human
 * prompt. Only 'deny' refuses at execution. 'ask' is the record that the
 * prompt must happen, and Practice Runs check that it does.
 */
import { RISK_TIERS, riskTierFor, type RiskTier } from '../../nomos/riskTiers'
import type { VaultMode } from '@shared/osContracts'
import type { VaultStore } from './vaultStore'

export const HOUSE_RULES_KV_KEY = 'house_rules_v1'

export type HouseVerdict = 'allow' | 'ask' | 'deny'

export interface HouseDecision {
  tier: RiskTier
  /** The tier's plain label: read, reversible, external, destructive, financial or legal. */
  label: string
  verdict: HouseVerdict
  /** How many people must agree before it runs. */
  approvers: number
  /** One plain sentence the person can read in the result or the Proof Book. */
  reason: string
}

export interface HouseRuleInput {
  vault: VaultMode
  tool: string
  sideEffect?: 'none' | 'read' | 'write' | 'execute' | 'network'
  risk?: 'low' | 'medium' | 'high'
  approval?: 'never' | 'policy' | 'always'
  irreversible?: 'spend' | 'destructive' | 'send' | 'publish' | null
}

const overridesByVault: Record<VaultMode, Map<string, 'ask' | 'deny'>> = {
  personal: new Map(),
  work: new Map()
}

/** Load one vault's saved house-rule overrides. Called by ModeController. */
export function seedHouseRulesFromStore(vault: VaultMode, store: VaultStore | null | undefined): void {
  const map = overridesByVault[vault]
  map.clear()
  if (!store) return
  try {
    const saved = store.getKv<Record<string, string>>(HOUSE_RULES_KV_KEY)
    if (saved && typeof saved === 'object') {
      for (const [tool, verdict] of Object.entries(saved)) {
        if ((verdict === 'ask' || verdict === 'deny') && tool.trim()) map.set(tool, verdict)
      }
    }
  } catch {
    /* defaults still apply; a torn entry never loosens a rule */
  }
}

/** Set or clear one override in memory. Only 'ask'/'deny' exist — 'allow' is not a rule the house can pass. */
export function setHouseRuleMemory(
  vault: VaultMode,
  tool: string,
  verdict: 'ask' | 'deny' | null
): void {
  if (verdict === null) overridesByVault[vault].delete(tool)
  else overridesByVault[vault].set(tool, verdict)
}

export function houseRuleOverridesFor(vault: VaultMode): Record<string, 'ask' | 'deny'> {
  return Object.fromEntries(overridesByVault[vault])
}

/**
 * What this mind owes you for this action, in plain words.
 *
 * The tier decides the floor: T0/T1 run on their own, T2+ involve a person,
 * T4 needs two. A saved override can raise the verdict (allow → ask → deny)
 * but never lower it below that floor.
 */
export function evaluateHouseRule(input: HouseRuleInput): HouseDecision {
  const tier = riskTierFor({
    tool: input.tool,
    sideEffect: input.sideEffect,
    risk: input.risk,
    approval: input.approval,
    irreversible: input.irreversible ?? null
  })
  const contract = RISK_TIERS[tier]
  let verdict: HouseVerdict = contract.autoAllow ? 'allow' : 'ask'

  const override = overridesByVault[input.vault].get(input.tool)
  if (override === 'deny') verdict = 'deny'
  else if (override === 'ask' && verdict === 'allow') verdict = 'ask'

  const detail =
    verdict === 'deny'
      ? `House rule: this mind refuses ${input.tool}. ${contract.description}`
      : verdict === 'ask'
        ? `House rule: ${input.tool} stops and asks first (${contract.label}). ${contract.description}`
        : `House rule: ${input.tool} is ${contract.label.toLowerCase()} work. ${contract.description}`

  return {
    tier,
    label: contract.label,
    verdict,
    approvers: verdict === 'allow' ? 0 : contract.approvers,
    reason: detail
  }
}
