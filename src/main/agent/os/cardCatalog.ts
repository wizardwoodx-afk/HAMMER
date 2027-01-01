import { randomUUID } from 'node:crypto'
import type { HandsRunSnapshot } from './handsGuard'
import type { MindRoutine } from './mindRoutines'
import type { RouterSummary } from './routerInsights'

/* ============================================================================
   GENERATIVE CARDS (round twenty-six) — our own A2UI-style catalog.

   Google's A2UI (Nov 2026) proved the pattern: the agent describes UI as
   data, the app renders it from its own catalog — "safe like data,
   expressive like code". We adopt the pattern, not the protocol: cards
   are plain data built by trusted main-process code, rendered by the
   renderer from this fixed catalog. No card ever carries HTML, scripts,
   or values the person has not already been shown elsewhere. Every
   action verb is from a small allowlist the renderer maps to real IPC.
   ============================================================================ */

export type CardKind = 'housekeeper' | 'postcard' | 'spend' | 'memory' | 'bridge' | 'proof'
export type CardTone = 'calm' | 'warn' | 'ok'

export interface CardAction {
  label: string
  /** Renderer-side verb; mapped to an existing IPC call, never arbitrary code. */
  verb: 'open-trust' | 'open-routines' | 'open-settings' | 'open-memory' | 'dismiss'
}

export interface GenerativeCard {
  id: string
  kind: CardKind
  title: string
  lines: string[]
  actions: CardAction[]
  tone: CardTone
  createdAt: string
}

export const CARD_KINDS: readonly CardKind[] = ['housekeeper', 'postcard', 'spend', 'memory', 'bridge', 'proof']
const ACTION_VERBS: readonly CardAction['verb'][] = ['open-trust', 'open-routines', 'open-settings', 'open-memory', 'dismiss']

/** Catalog validation: kinds, verbs and sizes are bounded before render. */
export function validateCard(card: GenerativeCard): { ok: boolean; problems: string[] } {
  const problems: string[] = []
  if (!CARD_KINDS.includes(card.kind)) problems.push(`unknown card kind: ${String(card.kind)}`)
  if (!card.title?.trim()) problems.push('card needs a title')
  if (card.lines.length > 6) problems.push('card has more than 6 lines')
  if (card.lines.some((l) => l.length > 240)) problems.push('a card line is too long')
  if (card.actions.length > 3) problems.push('a card may offer at most 3 actions')
  if (card.actions.some((a) => !ACTION_VERBS.includes(a.verb))) problems.push('a card action verb is not in the catalog')
  if (/<\/?[a-z][^>]*>/i.test(card.title) || card.lines.some((l) => /<\/?[a-z][^>]*>/i.test(l))) {
    problems.push('card text must be plain words, never markup')
  }
  return { ok: problems.length === 0, problems }
}

function base(kind: CardKind, title: string, tone: CardTone): GenerativeCard {
  return { id: randomUUID(), kind, title, lines: [], actions: [], tone, createdAt: new Date().toISOString() }
}

/** The Housekeeper's card: live runs the guard is watching, in plain words. */
export function housekeeperCard(snapshots: HandsRunSnapshot[]): GenerativeCard {
  const stuck = snapshots.filter((s) => s.repeatStreak >= 2)
  const card = base('housekeeper', 'The Housekeeper’s rounds', stuck.length > 0 ? 'warn' : 'calm')
  if (snapshots.length === 0) {
    card.lines = ['No runs under watch right now. Hands are resting.']
  } else {
    card.lines = [
      `${snapshots.length} run${snapshots.length === 1 ? '' : 's'} under watch.`,
      stuck.length > 0
        ? `${stuck.length} repeating the same step — the guard will stop the third.`
        : 'Every step is leading somewhere new.',
    ]
    const worst = snapshots.reduce((a, b) => (b.repeatStreak > a.repeatStreak ? b : a))
    if (worst.repeatStreak >= 2) card.lines.push(`Same step again: ${worst.lastTool ?? '—'}.`)
  }
  card.actions = [{ label: 'See the guard’s rules', verb: 'open-trust' }, { label: 'Dismiss', verb: 'dismiss' }]
  return card
}

/** A routine's postcard: proof it ran, stamped with its last outcome. */
export function routinePostcard(routine: MindRoutine): GenerativeCard {
  const failed = routine.lastStatus === 'failed'
  const card = base('postcard', `Postcard: ${routine.name}`, failed ? 'warn' : 'ok')
  card.lines = [
    routine.lastRunAt
      ? `Last ran ${new Date(routine.lastRunAt).toLocaleString('en-GB')} — ${failed ? 'it stumbled' : 'it finished starting cleanly'}.`
      : 'It has not run yet.',
    `${routine.enabled ? 'On schedule' : 'Paused'} · ${routine.mind === 'personal' ? 'Home' : 'Work'}`,
  ]
  card.actions = [{ label: 'Open routines', verb: 'open-routines' }, { label: 'Dismiss', verb: 'dismiss' }]
  return card
}

/** The Dial's card: where money went, per mind, so far. */
export function spendCard(summary: RouterSummary): GenerativeCard {
  const card = base('spend', 'Where the money went', 'calm')
  const money = (n: number): string => `$${n.toFixed(2)}`
  card.lines = [
    `${summary.totalPlans} routed plan(s) · est. ${money(summary.estCostUsdTotal)} total.`,
    `Home est. ${money(summary.byMind.personal)} · Work est. ${money(summary.byMind.work)}.`,
    `Ceiling: Home ${summary.prefs.personal.ceiling} · Work ${summary.prefs.work.ceiling}.`,
  ]
  card.actions = [{ label: 'Open the Dial', verb: 'open-settings' }, { label: 'Dismiss', verb: 'dismiss' }]
  return card
}
