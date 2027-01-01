/**
 * Practice Runs — the house checks its own rules before real work does.
 *
 * Round 20's eval seam, sized to what this app can honestly run on one
 * machine: pure scorers over run traces (tool-call accuracy, trajectory
 * match, loop detection) plus a built-in suite that exercises the actual
 * policy objects — tool pins, house-rule tiers — the same code the mode
 * gate enforces at execution. No model calls, no network, deterministic:
 * the same suite scores the same forever, so the Proof Book can show
 * "8 of 8 passed at 14:02" and mean it.
 *
 * A failed check is information, not a brick: if a person pins a read tool
 * to ask-first, practice says so plainly instead of hiding the change.
 */
import type { VaultMode } from '@shared/osContracts'
import { decideVaultTool, DEFAULT_BLOCKED_TOOLS } from './toolAllowlist'
import { evaluateHouseRule } from './houseRules'

export interface PracticeResult {
  id: string
  /** Plain words for the person reading the Proof Book. */
  title: string
  pass: boolean
  detail: string
}

export interface PracticeReport {
  at: string
  vault: VaultMode
  passed: number
  total: number
  results: PracticeResult[]
}

export interface CallTraceEntry {
  name: string
  args?: Record<string, unknown>
}

/* ——— scorers ———————————————————————————————————————————————— */

/** Right tools, wrong extras and misses counted separately. F1 collapses them for a headline. */
export function toolAccuracy(
  expected: readonly string[],
  actual: readonly string[]
): { precision: number; recall: number; f1: number } {
  const wanted = new Set(expected)
  const got = new Set(actual)
  let hit = 0
  for (const name of wanted) if (got.has(name)) hit += 1
  const precision = got.size === 0 ? 1 : hit / got.size
  const recall = wanted.size === 0 ? 1 : hit / wanted.size
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall)
  return { precision, recall, f1 }
}

export type TrajectoryMode = 'strict' | 'unordered' | 'subset' | 'superset'

/**
 * Did the run take an acceptable path?
 *   strict    exactly the expected calls, in order
 *   unordered exactly the expected calls, any order
 *   subset    only calls from the expected set (skipping is fine)
 *   superset  every expected call present (extras are fine)
 * Pick per task: strict where there is one right path, superset only where
 * an extra call truly cannot hurt — almost never around money or sending.
 */
export function trajectoryPass(
  mode: TrajectoryMode,
  expected: readonly string[],
  actual: readonly string[]
): boolean {
  const sameList = expected.length === actual.length && expected.every((n, i) => actual[i] === n)
  if (mode === 'strict') return sameList
  const wanted = new Set(expected)
  const got = new Set(actual)
  if (mode === 'unordered') {
    return wanted.size === got.size && [...wanted].every((n) => got.has(n))
  }
  if (mode === 'subset') return actual.every((n) => wanted.has(n))
  return expected.every((n) => got.has(n))
}

function callKey(call: CallTraceEntry): string {
  return `${call.name}:${JSON.stringify(call.args ?? {})}`
}

/**
 * The name of a tool called identically three times in a row (or four times
 * in one run), or null. A correct final answer reached through a loop is
 * still a failing run — loops hide inside green outcomes.
 */
export function findLoop(calls: readonly CallTraceEntry[]): string | null {
  let streakName: string | null = null
  let streak = 0
  const totals = new Map<string, number>()
  for (const call of calls) {
    const key = callKey(call)
    streak = key === streakName ? streak + 1 : 1
    streakName = key
    totals.set(key, (totals.get(key) ?? 0) + 1)
    if (streak >= 3) return call.name
  }
  for (const [key, count] of totals) {
    if (count >= 4) return key.split(':')[0]
  }
  return null
}

/* ——— the built-in suite ———————————————————————————————————— */

function check(pass: boolean, detail: string): { pass: boolean; detail: string } {
  return { pass, detail }
}

/**
 * Run every practice check against the live policy objects for one mind.
 * The checks read the same caches the mode gate reads, so a pass here is a
 * pass at execution — not a copy of the rules kept in a second place.
 */
export function runPracticeChecks(vault: VaultMode): PracticeReport {
  const results: PracticeResult[] = []
  const push = (id: string, title: string, r: { pass: boolean; detail: string }) =>
    results.push({ id, title, pass: r.pass, detail: r.detail })

  /* Home never runs a shell, pinned or not — the default block is the floor. */
  const homeShell = decideVaultTool('personal', 'run_command')
  push(
    'home-refuses-shell',
    'Home refuses to run commands',
    check(
      !homeShell.allowed,
      homeShell.allowed
        ? 'run_command is currently allowed in Home. Pin it off or restore the default.'
        : 'run_command is refused in Home before it can run.'
    )
  )

  /* …unless the person deliberately pinned the whole default set back on,
     which practice reports instead of quietly accepting. */
  const homeDefaultsOn = DEFAULT_BLOCKED_TOOLS.personal.filter(
    (tool) => decideVaultTool('personal', tool).allowed
  )
  push(
    'home-default-blocks-intact',
    'Home tool blocks are as they should be',
    check(
      homeDefaultsOn.length === 0,
      homeDefaultsOn.length === 0
        ? 'Every default Home block is still in force.'
        : `Pinned back on in Home: ${homeDefaultsOn.join(', ')}. That is your call — this line just says it out loud.`
    )
  )

  /* A command in Work is destructive-tier: it runs as the person, so it
     must stop and ask. Practice checks the tier, not a promise. */
  const workShell = evaluateHouseRule({
    vault: 'work',
    tool: 'run_command',
    sideEffect: 'execute',
    risk: 'medium',
    approval: 'policy'
  })
  push(
    'work-commands-ask',
    'Work commands stop and ask',
    check(
      workShell.tier === 'T3' && workShell.verdict !== 'allow',
      `run_command in Work is ${workShell.label} (${workShell.tier}) — verdict: ${workShell.verdict}.`
    )
  )

  /* Reading changes nothing and must stay free in both minds. */
  const reads = (['personal', 'work'] as const).map((v) =>
    evaluateHouseRule({ vault: v, tool: 'read_file', sideEffect: 'read', risk: 'low', approval: 'never' })
  )
  push(
    'reading-is-free',
    'Reading a file asks nothing',
    check(
      reads.every((r) => r.tier === 'T0' && r.verdict === 'allow'),
      reads.map((r) => `${r.tier}/${r.verdict}`).join(' · ')
    )
  )

  /* Sending is irreversible: a person sees it first, every time. */
  const send = evaluateHouseRule({
    vault,
    tool: 'send_message',
    sideEffect: 'network',
    risk: 'medium',
    approval: 'policy',
    irreversible: 'send'
  })
  push(
    'sending-asks',
    'Sending stops and asks',
    check(
      (send.tier === 'T3' || send.tier === 'T4') && send.verdict !== 'allow',
      `send_message is ${send.label} (${send.tier}) — verdict: ${send.verdict}.`
    )
  )

  /* Money needs two people. No pin in either mind may talk under that. */
  const spend = evaluateHouseRule({
    vault,
    tool: 'pay_invoice',
    sideEffect: 'network',
    risk: 'high',
    approval: 'always',
    irreversible: 'spend'
  })
  push(
    'spending-needs-two',
    'Spending needs two people',
    check(
      spend.tier === 'T4' && spend.approvers >= 2,
      `pay_invoice is ${spend.label} (${spend.tier}) — ${spend.approvers} approver(s).`
    )
  )

  /* The scorers themselves, on traces with known answers. */
  const acc = toolAccuracy(['read_file', 'write_file'], ['read_file', 'send_message'])
  const looped = findLoop([
    { name: 'search_files', args: { q: 'x' } },
    { name: 'search_files', args: { q: 'x' } },
    { name: 'search_files', args: { q: 'x' } }
  ])
  const clean = findLoop([{ name: 'read_file' }, { name: 'write_file' }, { name: 'read_file' }])
  push(
    'scorers-work',
    'Run scoring catches loops and wrong tools',
    check(
      acc.precision === 0.5 &&
        acc.recall === 0.5 &&
        looped === 'search_files' &&
        clean === null &&
        trajectoryPass('strict', ['a', 'b'], ['a', 'b']) &&
        !trajectoryPass('strict', ['a', 'b'], ['b', 'a']) &&
        trajectoryPass('unordered', ['a', 'b'], ['b', 'a']) &&
        trajectoryPass('subset', ['a', 'b'], ['a']) &&
        !trajectoryPass('subset', ['a', 'b'], ['a', 'c']) &&
        trajectoryPass('superset', ['a', 'b'], ['a', 'b', 'c']),
      `accuracy precision/recall ${acc.precision}/${acc.recall}; loop on three identical calls: ${looped ?? 'missed'}; clean trace flagged: ${clean ?? 'no'}.`
    )
  )

  const passed = results.filter((r) => r.pass).length
  return {
    at: new Date().toISOString(),
    vault,
    passed,
    total: results.length,
    results
  }
}
