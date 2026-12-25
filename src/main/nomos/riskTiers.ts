/**
 * Risk tiers T0–T4 — one table over the app's existing risk vocabulary.
 *
 * WHY A TABLE AND NOT MORE CONDITIONALS. The app already says three true things
 * about every tool: `sideEffect` (what it touches), `risk` (how likely a
 * mistake) and `approval` (what the tool promised the person), plus nomos'
 * irreversible class (whether a mistake can be put back). The decisions those
 * feed are written as ordered rules in ./policy.ts, which is right for a gate
 * and wrong for a question like "what does this tier owe the person?" — that
 * answer was spread across the gate, the runtime and the approval card, and the
 * cards disagreed with the gate about shell.
 *
 * So this module answers one question, in one place, in order:
 *
 *   T0  read        nothing changes; it is logged and it runs
 *   T1  reversible  something changes and the app can put it back — so the
 *                   original is captured BEFORE the effect runs
 *   T2  external    it reaches outside this machine; a person approves the
 *                   destination once, not every call
 *   T3  destructive it cannot be put back, or it runs code as the person; a
 *                   person sees what changes first (a diff, a command, a message)
 *   T4  financial   money, a filing, a signature: two people agree
 *
 * First rule that speaks wins, and the last rule is a fail-closed fallback: an
 * action this table cannot place is treated as T3, never as T0.
 *
 * This is a description, not a second gate. ./policy.ts still decides whether an
 * action runs; `riskTierFor` decides what the app owes the person around that
 * decision — an undo snapshot at T1, a preview at T3, a second approver at T4.
 */
import { CAPABILITY_BY_TOOL, IRREVERSIBLE_BY_TOOL } from './policy'
import { isIrreversibleEffect, type Capability, type GovernanceRequest, type IrreversibleEffect } from './types'
import { rsiralsEvolution } from '../selfimpulse/rsirals/evolve/evolutionStage'

export type RiskTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4'

export const TIER_ORDER: readonly RiskTier[] = ['T0', 'T1', 'T2', 'T3', 'T4']

export interface TierContract {
  tier: RiskTier
  /** The word a person reads, never the code. */
  label: string
  /** One plain sentence on what the tier means for them. */
  description: string
  /** Runs without asking. T2 and above always involve a person. */
  autoAllow: boolean
  /** Whether the state is captured before the effect runs, so "undo" undoes it. */
  undoSnapshot: boolean
  /** Whether a person is shown what changes before they agree to it. */
  diffPreview: boolean
  /** How many people have to agree. */
  approvers: number
  /** How long an agreement lasts. */
  approvalScope: 'never' | 'once-per-scope' | 'every-call'
  logged: boolean
}

export const RISK_TIERS: Record<RiskTier, TierContract> = {
  T0: {
    tier: 'T0',
    label: 'read',
    description: 'Looks something up and changes nothing. It runs on its own and is written down.',
    autoAllow: true,
    undoSnapshot: false,
    diffPreview: false,
    approvers: 0,
    approvalScope: 'never',
    logged: true
  },
  T1: {
    tier: 'T1',
    label: 'reversible',
    description:
      'A change the app can put back. The original is saved before the change happens, so undo restores the real file rather than only the chat.',
    autoAllow: true,
    undoSnapshot: true,
    diffPreview: false,
    approvers: 0,
    approvalScope: 'never',
    logged: true
  },
  T2: {
    tier: 'T2',
    label: 'external',
    description:
      'Reaches outside this machine — a website, a service, a browser page. You agree to the destination once; it is not asked again for every visit there.',
    autoAllow: false,
    undoSnapshot: false,
    diffPreview: false,
    approvers: 1,
    approvalScope: 'once-per-scope',
    logged: true
  },
  T3: {
    tier: 'T3',
    label: 'destructive',
    description:
      'Cannot be put back, or runs a command on this computer as you. You see exactly what it will do — the change, the command, the message — and agree first.',
    autoAllow: false,
    undoSnapshot: false,
    diffPreview: true,
    approvers: 1,
    approvalScope: 'every-call',
    logged: true
  },
  T4: {
    tier: 'T4',
    label: 'financial or legal',
    description:
      'Spends money or signs something that counts outside this house. Two people have to agree, separately.',
    autoAllow: false,
    undoSnapshot: false,
    diffPreview: true,
    approvers: 2,
    approvalScope: 'every-call',
    logged: true
  }
}

export function tierLabel(tier: RiskTier): string {
  return RISK_TIERS[tier].label
}

/** The shape of the effect, for the table to read. Everything here is measured
 *  off the action, never asserted by the agent that wants it. */
export interface TierInput {
  tool: string
  sideEffect?: GovernanceRequest['sideEffect']
  risk: GovernanceRequest['risk']
  approval?: GovernanceRequest['approval']
  capability?: Capability
  irreversible?: IrreversibleEffect | null
}

export interface TierRule {
  id: string
  tier: RiskTier
  /** Why this rule sits where it does, because the order is the meaning. */
  why: string
  matches: (input: TierInput) => boolean
}

function declaredOrKnownClass(input: TierInput): IrreversibleEffect | null {
  if (isIrreversibleEffect(input.irreversible)) return input.irreversible
  return IRREVERSIBLE_BY_TOOL[input.tool] ?? null
}

/** Ordered most-specific first. A spend is T4 whatever else is true of it; a
 *  delete is T3 whether or not the tool bothered to label its risk; a command
 *  is T3 because the app's own header calls its pattern list "defence in depth,
 *  not a security boundary". A plain reach outside is T2. A write the app can
 *  restore is T1. A read is T0. */
export const RISK_TIER_RULES: readonly TierRule[] = [
  {
    id: 'tier-spend-or-legal',
    tier: 'T4',
    why: 'money, a filing or a signature does not come back',
    matches: (input) => declaredOrKnownClass(input) === 'spend'
  },
  {
    id: 'tier-destructive',
    tier: 'T3',
    why: 'the previous state is gone: a delete, an overwritten secret, a sent or published thing',
    matches: (input) => {
      const klass = declaredOrKnownClass(input)
      if (klass === 'destructive' || klass === 'send' || klass === 'publish') return true
      const capability = input.capability ?? CAPABILITY_BY_TOOL[input.tool]
      return capability === 'fs.delete'
    }
  },
  {
    id: 'tier-shell',
    tier: 'T3',
    why: 'a command runs with the person’s own permissions, and no pattern list makes it provably safe',
    matches: (input) => input.sideEffect === 'execute'
  },
  {
    id: 'tier-unlabelled-heavy-write',
    tier: 'T3',
    why: 'a high-risk change the app has no recorded way to restore is treated as permanent',
    matches: (input) => input.risk === 'high' && (input.sideEffect === 'write' || input.sideEffect === 'network')
  },
  {
    id: 'tier-external',
    tier: 'T2',
    why: 'it leaves this machine, or drives a browser, and nothing here is destroyed by it',
    matches: (input) => input.sideEffect === 'network' || input.capability === 'browser.control'
  },
  {
    id: 'tier-reversible-write',
    tier: 'T1',
    why: 'the original is already captured by content, so the change can be put back',
    matches: (input) => input.sideEffect === 'write'
  },
  {
    id: 'tier-read',
    tier: 'T0',
    why: 'nothing changes that the person could notice as a difference',
    matches: (input) => input.sideEffect === 'read' || input.sideEffect === 'none'
  },
  {
    id: 'tier-fallback',
    tier: 'T3',
    why: 'an effect this table cannot place is treated as something that cannot be put back',
    matches: () => true
  }
]

/** The rule set is a pure function of the action, so it can be replayed (see
 *  ./simulator.ts) and reasoned about before anything runs. */
export function riskTierRuleFor(input: TierInput): TierRule {
  for (const rule of RISK_TIER_RULES) {
    if (rule.matches(input)) return rule
  }
  return RISK_TIER_RULES[RISK_TIER_RULES.length - 1]
}

export function riskTierFor(input: TierInput): RiskTier {
  const baseTier = riskTierRuleFor(input).tier
  if (baseTier === 'T1' || baseTier === 'T2') {
    if (rsiralsEvolution.tuningSync().safetyEscalation && input.risk === 'high') {
      return 'T3'
    }
  }
  return baseTier
}

export function riskTierForRequest(request: GovernanceRequest): RiskTier {
  return riskTierFor({
    tool: request.tool,
    sideEffect: request.sideEffect,
    risk: request.risk,
    approval: request.approval,
    capability: request.capability,
    irreversible: request.irreversible ?? null
  })
}

export function tierContractFor(input: TierInput): TierContract {
  return RISK_TIERS[riskTierFor(input)]
}

/**
 * The path-shaped arguments a T1 snapshot has to capture before the effect runs.
 *
 * Deliberately its own list, not the gate's: `sensitiveLocationRule` in
 * ./policy.ts asks "is this destination forbidden", which is a different
 * question from "what files is this about to change". A missed key here means a
 * change that cannot be undone, so the keys lean wide. Argument values are
 * never guessed: only strings under a key that names a location count.
 */
export const SNAPSHOT_PATH_KEYS: readonly string[] = [
  'path',
  'paths',
  'target',
  'targets',
  'destination',
  'destinations',
  'file',
  'files',
  'filePath',
  'source',
  'sources',
  'from',
  'to',
  'folder',
  'folders',
  'cwd',
  'notebookPath',
  'notebook_path'
]

export function snapshotPathsFor(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of SNAPSHOT_PATH_KEYS) {
    const value = args[key]
    if (typeof value === 'string') {
      if (value.trim()) out.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string' && item.trim()) out.push(item)
    }
  }
  return [...new Set(out)]
}
