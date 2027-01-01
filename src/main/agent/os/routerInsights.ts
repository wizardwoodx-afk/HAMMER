import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/* ============================================================================
   ROUTER INSIGHTS (round twenty-one) — task classification, cost ceilings,
   and a plan ledger for the model router.
   ----------------------------------------------------------------------------
   The 2026 router pattern (OpenRouter Auto & peers): classify the task,
   pick a cost tier, clamp by a per-mind ceiling, and judge by cost per
   *solved* task — never token price alone. This app already owns the
   privacy-tier routing (modelRouter.ts: local → redacted cloud →
   confidential enclave, with cooldowns) and the per-engine provider
   settings. What was missing is the visible planning layer: nothing said
   what a turn *should* cost, or recorded what it planned to cost.

   This module is that layer, deliberately honest about its reach:
     · classifyTask() is deterministic keyword heuristics, named as such;
     · planRoute() clamps the classified tier to the mind's ceiling and
       picks a privacy tier (Home plans local-first, always);
     · every plan is appended to a ledger (router-ledger.json) so the
       Engines page can show plans, estimated cost, and cost per turn —
       estimates, labelled estimates, from rough blended rates.

   The plan does not silently override a model the person picked in
   Settings; it informs the router UI and records intent. Ceilings clamp
   the plan. That is the whole claim, and the UI copy says exactly this.
   ============================================================================ */

export type MindId = 'personal' | 'work'
export type TaskKind = 'chat' | 'quick_lookup' | 'code' | 'document' | 'research' | 'data' | 'creative'
export type CostTier = 'low' | 'medium' | 'high' | 'xhigh'

export const COST_TIERS: readonly CostTier[] = ['low', 'medium', 'high', 'xhigh']

const TIER_RANK: Record<CostTier, number> = { low: 0, medium: 1, high: 2, xhigh: 3 }

/** Rough blended dollars per 1k tokens by tier. Estimates for planning,
    never a bill — the UI labels them so. */
const RATE_PER_1K: Record<CostTier, number> = {
  low: 0.0003,
  medium: 0.0015,
  high: 0.006,
  xhigh: 0.02,
}

export interface Classification {
  kind: TaskKind
  tier: CostTier
  reasons: string[]
}

export interface RouterPrefs {
  ceiling: CostTier
  sticky: boolean
}

export interface RoutePlan {
  kind: TaskKind
  /** the tier the task wants, before any ceiling */
  tierWanted: CostTier
  /** the tier after the mind's ceiling clamp — what the plan uses */
  tier: CostTier
  ceiling: CostTier
  clamped: boolean
  providerTier: 'tier1_local' | 'tier2_redacted_cloud' | 'tier3_confidential_tee'
  estTokens: number
  estCostUsd: number
  sticky: boolean
  reasons: string[]
}

export interface RouterLedgerEntry {
  at: string
  mind: MindId
  kind: TaskKind
  tier: CostTier
  estCostUsd: number
}

export interface RouterSummary {
  totalPlans: number
  estCostUsdTotal: number
  estCostPerPlanUsd: number
  byTier: Record<CostTier, number>
  byMind: Record<MindId, number>
  last: RouterLedgerEntry[]
  prefs: Record<MindId, RouterPrefs>
}

const MAX_ENTRIES = 500

const CODE_RE = /\b(code|function|bug|debug|error|stack trace|refactor|typescript|javascript|python|sql|regex|compile|endpoint|api\b|script|repository|repo\b|framework)\b/i
const BIG_CODE_RE = /\b(architecture|redesign|migrate|system design|whole app|production outage|rewrite the)\b/i
const DATA_RE = /\b(csv|spreadsheet|excel|chart|pivot|dataset|database|numbers|budget|invoice|analyse|analyze|statistics|forecast)\b/i
const DOC_RE = /\b(write|draft|edit|rewrite|email|letter|report|essay|summary|summarise|summarize|translate|proposal|cover letter)\b/i
const LONG_DOC_RE = /\b(report|proposal|essay|strategy|business plan)\b/i
const RESEARCH_RE = /\b(research|compare|find out|look (?:it |this |that )?up|latest|news|sources|investigate|alternatives)\b/i
const QUICK_RE = /\b(how (?:many|old|far|long)|what time|who won|price of|how much is|when (?:is|did|was))\b/i
const CREATIVE_RE = /\b(story|poem|idea|brainstorm|names? for|joke|song|script for)\b/i
const SENSITIVE_RE = /\b(salary|password|contract|confidential|legal|medical|bank|social security|passport)\b/i

export function classifyTask(text: string): Classification {
  const t = text ?? ''
  const reasons: string[] = []
  let kind: TaskKind = 'chat'
  let tier: CostTier = 'low'

  if (BIG_CODE_RE.test(t)) {
    kind = 'code'
    tier = 'xhigh'
    reasons.push('large code/design change')
  } else if (CODE_RE.test(t)) {
    kind = 'code'
    tier = 'high'
    reasons.push('code work')
  } else if (DATA_RE.test(t)) {
    kind = 'data'
    tier = 'high'
    reasons.push('data work')
  } else if (DOC_RE.test(t)) {
    kind = 'document'
    tier = LONG_DOC_RE.test(t) ? 'high' : 'medium'
    reasons.push(LONG_DOC_RE.test(t) ? 'long-form writing' : 'writing/editing')
  } else if (CREATIVE_RE.test(t)) {
    kind = 'creative'
    tier = 'medium'
    reasons.push('creative work')
  } else if (RESEARCH_RE.test(t)) {
    kind = 'research'
    tier = 'medium'
    reasons.push('research/comparison')
  } else if (QUICK_RE.test(t) || /\?\s*$/.test(t.trim())) {
    kind = 'quick_lookup'
    tier = 'low'
    reasons.push('short factual question')
  } else {
    reasons.push('conversation')
  }

  /* Long prompts cost more thought whatever they are — one tier up past
     ~2,400 characters, never past xhigh. */
  if (t.length > 2400 && TIER_RANK[tier] < 3) {
    tier = COST_TIERS[Math.min(3, TIER_RANK[tier] + 1)]!
    reasons.push('long prompt')
  }
  return { kind, tier, reasons }
}

export function estimateTokens(text: string, tier: CostTier): number {
  const promptTokens = Math.ceil((text?.length ?? 0) / 4)
  const base = { low: 300, medium: 900, high: 2400, xhigh: 5200 }[tier]
  return promptTokens + base
}

function isMindId(v: unknown): v is MindId {
  return v === 'personal' || v === 'work'
}

function isCostTier(v: unknown): v is CostTier {
  return v === 'low' || v === 'medium' || v === 'high' || v === 'xhigh'
}

const DEFAULT_PREFS: Record<MindId, RouterPrefs> = {
  personal: { ceiling: 'medium', sticky: true },
  work: { ceiling: 'high', sticky: true },
}

export class RouterInsights {
  constructor(private readonly rootDir: string) {}

  private path(): string {
    return join(this.rootDir, 'router-ledger.json')
  }

  private read(): { prefs: Record<MindId, RouterPrefs>; entries: RouterLedgerEntry[] } {
    const prefs: Record<MindId, RouterPrefs> = {
      personal: { ...DEFAULT_PREFS.personal },
      work: { ...DEFAULT_PREFS.work },
    }
    let entries: RouterLedgerEntry[] = []
    try {
      const raw = readFileSync(this.path(), 'utf8')
      const parsed = JSON.parse(raw) as {
        prefs?: Record<string, { ceiling?: unknown; sticky?: unknown }>
        entries?: unknown[]
      }
      for (const mind of ['personal', 'work'] as MindId[]) {
        const p = parsed.prefs?.[mind]
        if (p && isCostTier(p.ceiling)) prefs[mind].ceiling = p.ceiling
        if (p && typeof p.sticky === 'boolean') prefs[mind].sticky = p.sticky
      }
      if (Array.isArray(parsed.entries)) {
        entries = parsed.entries.filter(
          (e): e is RouterLedgerEntry =>
            !!e && typeof e === 'object' && isMindId((e as RouterLedgerEntry).mind),
        )
      }
    } catch {
      /* first run (or a torn write): empty ledger, default prefs */
    }
    return { prefs, entries }
  }

  private write(prefs: Record<MindId, RouterPrefs>, entries: RouterLedgerEntry[]): void {
    try {
      mkdirSync(this.rootDir, { recursive: true })
      writeFileSync(this.path(), JSON.stringify({ prefs, entries: entries.slice(-MAX_ENTRIES) }, null, 2), 'utf8')
    } catch {
      /* the ledger is advisory; a failed write never blocks a turn */
    }
  }

  getPrefs(mind: MindId): RouterPrefs {
    return { ...this.read().prefs[mind] }
  }

  setCeiling(mind: MindId, ceiling: CostTier): RouterPrefs {
    const { prefs, entries } = this.read()
    prefs[mind] = { ...prefs[mind], ceiling }
    this.write(prefs, entries)
    return { ...prefs[mind] }
  }

  setSticky(mind: MindId, sticky: boolean): RouterPrefs {
    const { prefs, entries } = this.read()
    prefs[mind] = { ...prefs[mind], sticky }
    this.write(prefs, entries)
    return { ...prefs[mind] }
  }

  /**
   * Plan a turn: classify, clamp to the mind's ceiling, choose a privacy
   * tier, estimate cost — and append the plan to the ledger. Home plans
   * local-first without exception (its larger tiers still plan local;
   * the estimate simply says the local model will work harder).
   */
  plan(mind: MindId, text: string): RoutePlan {
    const { prefs, entries } = this.read()
    const p = prefs[mind]
    const cls = classifyTask(text)
    const clamped = TIER_RANK[cls.tier] > TIER_RANK[p.ceiling]
    const tier = clamped ? p.ceiling : cls.tier
    const reasons = [...cls.reasons]
    if (clamped) reasons.push(`ceiling: ${p.ceiling}`)

    let providerTier: RoutePlan['providerTier']
    if (mind === 'personal') {
      providerTier = 'tier1_local'
      reasons.push('home plans local-first')
    } else if (SENSITIVE_RE.test(text ?? '')) {
      providerTier = 'tier3_confidential_tee'
      reasons.push('sensitive content → confidential tier')
    } else if (tier === 'low' || tier === 'medium') {
      providerTier = 'tier2_redacted_cloud'
    } else {
      providerTier = 'tier3_confidential_tee'
      reasons.push('heavy work → strongest tier')
    }

    const estTokens = estimateTokens(text, tier)
    const estCostUsd = Math.round((estTokens / 1000) * RATE_PER_1K[tier] * 1_000_000) / 1_000_000
    const plan: RoutePlan = {
      kind: cls.kind,
      tierWanted: cls.tier,
      tier,
      ceiling: p.ceiling,
      clamped,
      providerTier,
      estTokens,
      estCostUsd,
      sticky: p.sticky,
      reasons,
    }
    entries.push({ at: new Date().toISOString(), mind, kind: cls.kind, tier, estCostUsd })
    this.write(prefs, entries)
    return plan
  }

  summarize(): RouterSummary {
    const { prefs, entries } = this.read()
    const byTier: Record<CostTier, number> = { low: 0, medium: 0, high: 0, xhigh: 0 }
    const byMind: Record<MindId, number> = { personal: 0, work: 0 }
    let total = 0
    for (const e of entries) {
      if (isCostTier(e.tier)) byTier[e.tier] += 1
      if (isMindId(e.mind)) byMind[e.mind] += 1
      total += e.estCostUsd || 0
    }
    return {
      totalPlans: entries.length,
      estCostUsdTotal: Math.round(total * 1_000_000) / 1_000_000,
      estCostPerPlanUsd: entries.length ? Math.round((total / entries.length) * 1_000_000) / 1_000_000 : 0,
      byTier,
      byMind,
      last: entries.slice(-5).reverse(),
      prefs,
    }
  }
}
