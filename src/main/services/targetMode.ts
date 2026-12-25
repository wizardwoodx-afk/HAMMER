/**
 * Target mode: the owner states an outcome, and the run carries it through
 * research -> build -> verify until it is met or the run can say honestly why
 * it cannot be.
 *
 * This file is pure - no electron, no filesystem, no provider - the same shape
 * as the hands-off controller (`src/main/agent/handsOff.ts`). The record rides
 * inside the task's own transcript as a hidden message, so it survives
 * restarts through the ordinary task save, and the stage ladder is derived
 * from real sub-agent run records and real turn observations, never from the
 * model's prose: a stage is only shown when something actually reached it.
 */
import type { ChatMessage, SubagentRun, SubagentStaffRole } from '@shared/types'

/** Hidden-message marker holding the run state, and the marker of each
 *  auto-continuation the runtime injects in place of a human reply. The
 *  renderer reads the same literal from the task transcript - keep them in
 *  sync (target-card.tsx). */
export const TARGET_STATE = 'target_state'
export const TARGET_CONTINUE = 'target_continue'

/**
 * The composer's one-line prep protocol rides under the `/target` line; it is
 * instructions to the model, never a criterion, so the parser drops any line
 * carrying it - exactly how the hands-off parser drops its own protocol line.
 */
export const TARGET_PREP_MARKER = 'Target prep protocol:'

/** The ladder, in order. `done` and `failed` are terminal. */
export type TargetStage = 'researching' | 'building' | 'verifying' | 'done' | 'failed'

export const TARGET_STAGES: readonly TargetStage[] = [
  'researching',
  'building',
  'verifying',
  'done',
  'failed'
]

/** One sub-agent run attributed to the target, as the registry recorded it. */
export interface TargetRunView {
  id: string
  role: SubagentStaffRole
  instruction: string
  status: SubagentRun['status']
  startedAt: string
  endedAt?: string
  error?: string
}

/** How a target closed, in the run's own words. */
export interface TargetOutcome {
  stage: 'done' | 'failed'
  reason: string
  at: string
}

/** The restart-safe record, persisted as JSON in one hidden user message. */
export interface TargetRecord {
  /** What the owner wants, as they stated it. */
  target: string
  /** The lines after the target line: what counts as done. */
  criteria: string[]
  startedAt: string
  /** Real sub-agent runs attributed to this target, newest last. */
  runs: TargetRunView[]
  /** Main-agent turns observed since the target opened. */
  turns: number
  /** The owner's pause control; resume clears it. */
  paused?: boolean
  outcome?: TargetOutcome
}

export type TargetControl = 'pause' | 'resume' | 'clear'

export interface TargetDirective {
  target: string
  criteria: string[]
  control?: TargetControl
}

const TARGET_DIRECTIVE = /^\/target(?:\s+([\s\S]*))?$/
const CONTROL_WORD = /^(pause|resume|clear)$/i
const MAX_RUNS_IN_RECORD = 24
const MAX_INSTRUCTION_CHARS = 400

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function stripListNumber(line: string): string {
  return line.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').trim()
}

/**
 * `/target <what you want>` plus optional criteria lines, or a lone control
 * word. The prep protocol line is dropped, so it can never become a
 * criterion. A bare `/target` returns an empty target (it re-reads an open
 * record, like bare `/hands-off`).
 */
export function parseTargetDirective(text: string): TargetDirective | null {
  const match = TARGET_DIRECTIVE.exec(text.trim())
  if (!match) return null
  const lines = (match[1] ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.toLowerCase().includes(TARGET_PREP_MARKER.toLowerCase()))
  if (lines.length === 1 && CONTROL_WORD.test(lines[0]!)) {
    return { target: '', criteria: [], control: lines[0]!.toLowerCase() as TargetControl }
  }
  const target = lines.shift() ?? ''
  return { target, criteria: lines.map(stripListNumber).filter(Boolean) }
}

export function createTargetRecord(
  target: string,
  criteria: string[] = [],
  startedAt = new Date().toISOString()
): TargetRecord {
  return {
    target: target.trim(),
    criteria: criteria.map((line) => line.trim()).filter(Boolean),
    startedAt,
    runs: [],
    turns: 0
  }
}

/** One registry record, bounded for the transcript. */
export function targetRunView(run: SubagentRun): TargetRunView {
  return {
    id: run.id,
    role: run.role,
    instruction: oneLine(run.instruction).slice(0, MAX_INSTRUCTION_CHARS),
    status: run.status,
    startedAt: run.startedAt,
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(run.error ? { error: oneLine(run.error).slice(0, MAX_INSTRUCTION_CHARS) } : {})
  }
}

function runViewOf(value: unknown): TargetRunView | null {
  if (!value || typeof value !== 'object') return null
  const run = value as Record<string, unknown>
  if (typeof run.id !== 'string' || typeof run.startedAt !== 'string') return null
  if (
    run.status !== 'running' &&
    run.status !== 'completed' &&
    run.status !== 'failed' &&
    run.status !== 'cancelled'
  ) {
    return null
  }
  return {
    id: run.id,
    role: typeof run.role === 'string' ? (run.role as SubagentStaffRole) : 'research',
    instruction: typeof run.instruction === 'string' ? run.instruction : '',
    status: run.status,
    startedAt: run.startedAt,
    ...(typeof run.endedAt === 'string' ? { endedAt: run.endedAt } : {}),
    ...(typeof run.error === 'string' ? { error: run.error } : {})
  }
}

/** Shape check for the record read back from a transcript. */
export function isTargetRecord(value: unknown): value is TargetRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return (
    typeof record.target === 'string' &&
    typeof record.startedAt === 'string' &&
    Array.isArray(record.criteria) &&
    record.criteria.every((line) => typeof line === 'string') &&
    Array.isArray(record.runs) &&
    typeof record.turns === 'number' &&
    Number.isFinite(record.turns)
  )
}

/**
 * The runs that belong to this target: the ones the record already holds,
 * plus registry runs that started after the target opened. Attribution is by
 * the run's own `startedAt` stamp, so a run from an earlier target on the
 * same task never leaks into this one.
 */
export function targetRuns(
  record: TargetRecord,
  runs: readonly SubagentRun[] = []
): TargetRunView[] {
  const byId = new Map<string, TargetRunView>()
  for (const held of record.runs) byId.set(held.id, held)
  const openedAt = Date.parse(record.startedAt)
  for (const run of runs) {
    const known = byId.has(run.id)
    if (!known && !(Date.parse(run.startedAt) >= openedAt)) continue
    byId.set(run.id, targetRunView(run))
  }
  return [...byId.values()].sort(
    (a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)
  )
}

/** Fold the registry's current records into the target. Registry truth wins
 *  over the stored snapshot, so a run that settled while the app was closed
 *  shows settled on the next sync. */
export function syncTargetRuns(
  record: TargetRecord,
  runs: readonly SubagentRun[]
): readonly TargetRunView[] {
  record.runs = targetRuns(record, runs).slice(-MAX_RUNS_IN_RECORD)
  return record.runs
}

/** The phase a run's role speaks for. Read-only staff roles research, verify
 *  or analyze; the domain roles map to the phase their work serves. */
function stageForRole(role: SubagentStaffRole): Exclude<TargetStage, 'done' | 'failed'> {
  switch (role) {
    case 'verify':
    case 'security':
      return 'verifying'
    case 'engineering':
    case 'operations':
      return 'building'
    default:
      // research, analyze, lead, product, design, finance, legal
      return 'researching'
  }
}

/**
 * The ladder, from real evidence only:
 *  - a recorded outcome wins;
 *  - a running run speaks for its phase;
 *  - a failed newest run is a failure;
 *  - a completed verify run means verification ran: done once the turn settled,
 *    still verifying while it runs;
 *  - otherwise a settled research/build turn is followed by verification.
 */
export function deriveTargetStage(
  record: TargetRecord,
  runs: readonly SubagentRun[] = [],
  taskRunning = false
): TargetStage {
  if (record.outcome) return record.outcome.stage
  const views = targetRuns(record, runs)
  const running = views.filter((run) => run.status === 'running')
  if (running.length) return stageForRole(running[running.length - 1]!.role)
  if (views.length === 0) return 'researching'
  const newest = views[views.length - 1]!
  if (newest.status === 'failed') return 'failed'
  const completed = views.filter((run) => run.status === 'completed')
  const verified = completed.some((run) => stageForRole(run.role) === 'verifying')
  if (verified) return taskRunning ? 'verifying' : 'done'
  if (completed.length === 0) return 'researching'
  return taskRunning ? 'building' : 'verifying'
}

/** Set (or replace) the record's outcome, trimmed and never empty. */
export function setTargetOutcome(
  record: TargetRecord,
  stage: 'done' | 'failed',
  reason: string,
  at = new Date().toISOString()
): TargetOutcome {
  const outcome: TargetOutcome = {
    stage,
    reason:
      reason.trim() ||
      (stage === 'done' ? 'The target was met.' : 'The target could not be met.'),
    at
  }
  record.outcome = outcome
  return outcome
}

export function pauseTarget(record: TargetRecord): void {
  record.paused = true
}

/** A pause is the owner's control, not an ending: resume clears it, and a new
 *  message re-opens a target that had closed, on its own terms. */
export function resumeTarget(record: TargetRecord): void {
  record.paused = false
  record.outcome = undefined
}

/** One real turn of the target task, as the runtime observed it. */
export interface TargetTurnObservation {
  /** The assistant text the turn ended with, tool log excluded. */
  text: string
  /** Tool calls the turn executed. */
  toolCalls: number
  /** The task's sub-agent runs at the turn's end, when the caller has them. */
  runs?: readonly SubagentRun[]
}

const DONE_MARK = /TARGET_DONE:\s*(.*)/i
const FAILED_MARK = /TARGET_FAILED:\s*(.*)/i

/**
 * Record one finished turn. A done mark is evidence only when the turn did
 * real work and a verify run actually completed - typing "TARGET_DONE" with
 * nothing behind it is the model declaring victory, which is exactly what this
 * record must never accept. A failed mark is the run saying it cannot meet the
 * target, and is taken at its word.
 */
export function observeTargetTurn(
  record: TargetRecord,
  obs: TargetTurnObservation
): TargetOutcome | null {
  record.turns += 1
  if (obs.runs) syncTargetRuns(record, obs.runs)
  if (record.outcome) return record.outcome
  const text = obs.text ?? ''
  const failed = FAILED_MARK.exec(text)
  if (failed) {
    return setTargetOutcome(record, 'failed', failed[1] ?? '')
  }
  const done = DONE_MARK.exec(text)
  if (!done) return null
  const verified = record.runs.some(
    (run) => run.status === 'completed' && stageForRole(run.role) === 'verifying'
  )
  if (obs.toolCalls <= 0 || !verified) return null
  return setTargetOutcome(record, 'done', done[1] ?? '')
}

/** The brief that opens (and continues) a target run: the target, what counts
 *  as done, the real runs so far, and the protocol lines. */
export function renderTargetBrief(record: TargetRecord, opening = false): string {
  const runs = record.runs
  const lines = [
    opening
      ? `This task runs in target mode: research first, build it fully, verify it, and keep working until the target is met or you can say honestly why it cannot be. Do not stop to ask the user anything; a question only ends the run as a stall.`
      : `The target run is still open: keep working it until it is met or you can say honestly why it cannot be.`,
    `Target: ${record.target}`,
    record.criteria.length
      ? `What counts as done:\n${record.criteria.map((text, index) => `${index + 1}. ${text}`).join('\n')}`
      : `No criteria were written. Read the target itself as the definition of done, and say what you verified.`,
    runs.length
      ? `Sub-agent runs so far (real registry records):\n${runs
          .map(
            (run) =>
              `- ${run.status} - ${run.role}: ${run.instruction}${run.error ? ` (error: ${run.error})` : ''}`
          )
          .join('\n')}`
      : `No sub-agent runs yet. Research with web_search and read the code before building anything.`,
    `Protocol: 1) Research - web_search the current facts and read the existing code. 2) Delegate research and code reading to sub-agents (delegate_to_subagent); they are read-only leaves, so you do the writes yourself. 3) Build it fully, in small verified steps. 4) Verify with a verify sub-agent plus real checks, and fix what fails. 5) Close it honestly: a line "TARGET_DONE: <evidence>" only after a verify run completed in a turn that did real work, or "TARGET_FAILED: <reason>".`,
    `Target mode never lowers a guard: approvals, the governance gate and the egress guard keep working exactly as configured. An action that needs an approval you do not have stops the run rather than waiting on it.`
  ]
  if (record.paused) {
    lines.splice(1, 0, `The owner paused this target. Do not start new work until "/target resume".`)
  }
  return lines.join('\n\n')
}

export function renderTargetContinuation(record: TargetRecord): string {
  return [
    renderTargetBrief(record),
    `Continue the target now with your tools. The previous turn's work is in this transcript.`
  ].join('\n\n')
}

/** The one-line protocol the composer attaches under a `/target` send. Keep
 *  in sync with the composer's copy (session-composer.tsx) - the renderer
 *  cannot import main-process code. */
export function renderTargetProtocol(): string {
  return `${TARGET_PREP_MARKER} 1) Research first - web_search current docs and patterns, and read the existing code (list_files, search_files, read_file) before deciding anything. 2) Dispatch sub-agents (delegate_to_subagent) for research (role research) and code reading (role analyze); they are read-only leaves, so you do the writes yourself. 3) Build it fully, in small verified steps. 4) Verify - delegate_to_subagent (role verify) plus run_command checks/tests - and fix what fails. 5) Keep going until the target is met, then answer with TARGET_DONE: <evidence>; if it cannot be met, say TARGET_FAILED: <reason>. Never claim a stage you did not reach.`
}

/* ------------------------------------------------------------------ */
/* Transcript persistence: the record rides inside the task itself.    */
/* ------------------------------------------------------------------ */

function safeParseRecord(content: string): TargetRecord | null {
  try {
    const value = JSON.parse(content) as unknown
    if (!isTargetRecord(value)) return null
    return {
      ...value,
      runs: value.runs
        .map(runViewOf)
        .filter((run): run is TargetRunView => run !== null)
        .slice(-MAX_RUNS_IN_RECORD)
    }
  } catch {
    return null
  }
}

export function loadTargetRecord(messages: ChatMessage[]): TargetRecord | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user' && message.hidden && message.name === TARGET_STATE) {
      return safeParseRecord(message.content)
    }
  }
  return null
}

/** Rewrite the state message in place, or insert it just before the last
 *  visible user message on the first save (the hands-off anchor). */
export function upsertTargetState(messages: ChatMessage[], record: TargetRecord): void {
  const content = JSON.stringify(record)
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user' && message.hidden && message.name === TARGET_STATE) {
      message.content = content
      message.createdAt = new Date().toISOString()
      return
    }
  }
  const stateMessage: ChatMessage = {
    id: `msg-target-${Math.random().toString(36).slice(2, 10)}`,
    role: 'user',
    content,
    createdAt: new Date().toISOString(),
    hidden: true,
    name: TARGET_STATE
  }
  const anchor = findLastVisibleUserIndex(messages)
  messages.splice(anchor >= 0 ? anchor : messages.length, 0, stateMessage)
}

/** Remove the run state entirely (the `/target clear` control). */
export function removeTargetState(messages: ChatMessage[]): boolean {
  let removed = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user' && message.hidden && message.name === TARGET_STATE) {
      messages.splice(index, 1)
      removed = true
    }
  }
  return removed
}

/** Push the runtime's stand-in for the user's "continue": hidden from the
 *  thread, a real user turn in history so the model may be called again. */
export function appendTargetContinuation(
  messages: ChatMessage[],
  record: TargetRecord,
  opening = false
): void {
  messages.push({
    id: `msg-target-cont-${Math.random().toString(36).slice(2, 10)}`,
    role: 'user',
    content: opening ? renderTargetBrief(record, true) : renderTargetContinuation(record),
    createdAt: new Date().toISOString(),
    hidden: true,
    name: TARGET_CONTINUE
  })
}

/** The transcript the model is sent: the state row is bookkeeping and the
 *  brief already restates it every turn. */
export function targetModelHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((message) => message.name !== TARGET_STATE)
}

/** The anchor for the next model call: newest human message, or the newest
 *  target continuation. Other hidden messages never take the wheel. */
export function findTargetUserIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role !== 'user') continue
    if (!message.hidden || message.name === TARGET_CONTINUE) return index
  }
  return -1
}

function findLastVisibleUserIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user' && !message.hidden) return index
  }
  return -1
}

/* ------------------------------------------------------------------ */
/* The directive, applied: open, pause, resume, clear.                  */
/* ------------------------------------------------------------------ */

/**
 * Open (or re-open) the target on this task and queue its opening brief. A
 * new target text replaces the old record; a bare `/target` re-reads the open
 * one, exactly like bare `/hands-off`.
 */
export function openTarget(
  messages: ChatMessage[],
  directive: TargetDirective,
  fallbackTarget = ''
): TargetRecord | null {
  const existing = loadTargetRecord(messages)
  const record = directive.target
    ? createTargetRecord(directive.target, directive.criteria)
    : (existing ?? (fallbackTarget.trim() ? createTargetRecord(fallbackTarget, []) : null))
  if (!record) return null
  resumeTarget(record)
  upsertTargetState(messages, record)
  appendTargetContinuation(messages, record, true)
  return record
}

export type TargetControlResult =
  | { ok: true; reply: string; record?: TargetRecord }
  | { ok: false; reply: string }

/**
 * Apply a lone control word. The runtime replies in-thread with the returned
 * text, exactly like the hands-off controls - no model turn runs for them.
 */
export function applyTargetControl(
  messages: ChatMessage[],
  control: TargetControl
): TargetControlResult {
  const record = loadTargetRecord(messages)
  if (!record) {
    return {
      ok: false,
      reply: 'No target run is open on this task. Start one with /target <what you want> in WORK mode.'
    }
  }
  if (control === 'pause') {
    pauseTarget(record)
    upsertTargetState(messages, record)
    return { ok: true, record, reply: `Target paused: "${record.target}". Send /target resume to continue.` }
  }
  if (control === 'resume') {
    resumeTarget(record)
    upsertTargetState(messages, record)
    return {
      ok: true,
      record,
      reply: `Target resumed: "${record.target}". Send any message to continue it.`
    }
  }
  removeTargetState(messages)
  return {
    ok: true,
    reply: `Target cleared for "${record.target}" - no target run is open on this task.`
  }
}
