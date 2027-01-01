/**
 * The hands-off controller: the long-horizon brain that decides, after each
 * model turn, whether the run keeps going or ends with an honest reason.
 *
 * This file is pure — no electron, no filesystem, no provider. It works on the
 * `HandsOffGoal` / `HandsOffBudget` / `HandsOffOutcome` contract in shared and
 * on plain `ChatMessage` arrays, so the run state can ride inside the task's
 * own transcript (a hidden message) and survive restarts through the normal
 * task save. Continuation is decided by evidence: a goal stays open until every
 * checkpoint is marked met with `HANDS_OFF_MET:` lines the model may emit only
 * when it has verified them, and the run stops the moment the budget, the
 * stall counter, or a hard provider refusal says so.
 */
import type { ChatMessage } from '@shared/types'
import type {
  HandsOffAmendment,
  HandsOffBudget,
  HandsOffGoal,
  HandsOffLedger,
  HandsOffOutcome,
  HandsOffStop
} from '@shared/handsOff'
import { DEFAULT_HANDS_OFF_BUDGET } from '@shared/handsOff'
import { isTransientProviderMessage } from '../backend/core/loop'

/** Hidden-message marker holding the run state, and the marker of each
 *  auto-continuation the controller injects in place of a human reply. */
export const HANDS_OFF_STATE = 'hands_off_state'
export const HANDS_OFF_CONTINUE = 'hands_off_continue'

export type HandsOffStallKind =
  | ''
  | 'empty'
  | 'repeat'
  | 'no-progress'
  | 'unverified'
  | 'approval'
  | 'failure'

export interface HandsOffRecord extends HandsOffLedger {
  /** Turn-local bookkeeping the console does not draw. */
  lastStallKind: HandsOffStallKind
  /** Trimmed final answer of the previous turn, to spot a run spinning on one reply. */
  lastAnswer: string
  /** Message of the previous failed turn, to spot the identical failure loop. */
  lastError: string
}

export interface TurnObservation {
  /** The assistant text this turn ended with, tool log excluded. */
  text: string
  /** Tool calls the turn executed. */
  toolCalls: number
  /** Step rows the turn added to the task. */
  stepsAdded: number
}
/** Protocol lines the model uses to report evidence. Deliberately literal: the
 *  controller only trusts these, never a prose "I'm done". */
const MET_MARK = /HANDS_OFF_MET:\s*([0-9,\s and]+)/gi
const CRITERIA_MARK = /HANDS_OFF_CRITERIA:([\s\S]*?)(?:\n\s*\n|$)/i

export function createHandsOffRecord(
  objective: string,
  criteria: string[],
  budget: HandsOffBudget = DEFAULT_HANDS_OFF_BUDGET,
  startedAt = new Date().toISOString()
): HandsOffRecord {
  const clean = criteria.map((line) => line.trim()).filter(Boolean)
  return {
    goal: { objective: objective.trim(), criteria: clean, startedAt, met: [] },
    budget: { ...budget },
    turns: 0,
    stalls: 0,
    lastStallKind: '',
    lastAnswer: '',
    lastError: '',
    denials: []
  }
}

/** The composer's one-line autonomous-prep protocol rides as the second
 *  line of a /hands-off send; it is instructions to the model, never a
 *  checkpoint criterion, so the parser drops any line carrying the marker. */
export const HANDS_OFF_PREP_MARKER = 'Hands-off prep protocol:'

/** `/hands-off <objective>\n1. checkpoint\n2. checkpoint` as the owner typed it. */
export function parseHandsOffDirective(
  text: string
): { objective: string; criteria: string[]; control?: 'pause' | 'resume' | 'clear' } | null {
  const match = /^\/hands-off(?:\s+([\s\S]*))?$/.exec(text.trim())
  if (!match) return null
  const body = (match[1] ?? '').trim()
  const lines = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !line.toLowerCase().includes(HANDS_OFF_PREP_MARKER.toLowerCase()))
  if (lines.length === 1 && /^(pause|resume|clear)$/i.test(lines[0])) {
    return { objective: '', criteria: [], control: lines[0].toLowerCase() as 'pause' | 'resume' | 'clear' }
  }
  const objective = lines.shift() ?? ''
  return { objective, criteria: lines.map(stripListNumber).filter(Boolean) }
}

function stripListNumber(line: string): string {
  return line.replace(/^\s*(?:\d+[.)]|[-*•])\s+/, '').trim()
}

/** 1-based criterion numbers from every `HANDS_OFF_MET:` line, as 0-based indices. */
export function parseMetMarks(text: string, criteriaCount: number): number[] {
  const found = new Set<number>()
  for (const match of text.matchAll(MET_MARK)) {
    for (const token of (match[1] ?? '').split(/[^0-9]+/)) {
      const n = Number.parseInt(token, 10)
      if (Number.isFinite(n) && n >= 1 && n <= criteriaCount) found.add(n - 1)
    }
  }
  return [...found].sort((a, b) => a - b)
}

/** The checkpoint list the model proposes on the first turn when none was given. */
export function parseCriteriaProposal(text: string): string[] {
  const match = CRITERIA_MARK.exec(text)
  if (!match) return []
  return match[1]
    .split(/\r?\n/)
    .map((line) => stripListNumber(line).replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0 && !line.startsWith('HANDS_OFF'))
    .slice(0, 8)
}

export interface HandsOffClock {
  now(): number
}

/**
 * One open hands-off goal, as a small state machine. `observe*` records a turn
 * and answers with an outcome only when the run must end; `null` means the
 * controller wants another turn.
 */
export class HandsOffRun {
  readonly record: HandsOffRecord
  private readonly clock: HandsOffClock

  constructor(record: HandsOffRecord, clock: HandsOffClock = { now: () => Date.now() }) {
    this.record = record
    this.clock = clock
  }

  get goal(): HandsOffGoal {
    return this.record.goal
  }

  get budget(): HandsOffBudget {
    return this.record.budget
  }

  get turns(): number {
    return this.record.turns
  }

  get criteriaMet(): number {
    return this.record.goal.met.length
  }

  elapsedSeconds(now: number = this.clock.now()): number {
    return (now - Date.parse(this.record.goal.startedAt)) / 1000
  }

  allMet(): boolean {
    const { criteria, met } = this.record.goal
    return criteria.length > 0 && met.length >= criteria.length
  }

  openCriteria(): string {
    const { criteria, met } = this.record.goal
    const open = criteria
      .map((text, index) => ({ text, index }))
      .filter((item) => !met.includes(item.index))
      .map((item) => `${item.index + 1}. ${item.text}`)
    return open.join('\n') || '(none proposed yet — propose them first)'
  }

  observeTurn(obs: TurnObservation): HandsOffOutcome | null {
    const record = this.record
    record.turns += 1
    const text = (obs.text ?? '').trim()
    /* A mark is evidence only if the turn reached the world. Typing
     * "HANDS_OFF_MET: 1, 2" with no tool behind it is the model declaring
     * victory, which is the one thing this controller must never accept. */
    const worked = obs.toolCalls > 0 || obs.stepsAdded > 0

    let progress = worked
    let unverifiedClaim = false
    if (record.goal.criteria.length) {
      const fresh = parseMetMarks(text, record.goal.criteria.length).filter(
        (index) => !record.goal.met.includes(index)
      )
      if (fresh.length) {
        if (worked) {
          record.goal.met = [...record.goal.met, ...fresh].sort((a, b) => a - b)
          progress = true
        } else {
          unverifiedClaim = true
        }
      }
    } else {
      const proposed = parseCriteriaProposal(text)
      if (proposed.length) {
        record.goal.criteria = proposed
        progress = true
      }
    }

    let kind: HandsOffStallKind = ''
    if (!progress) {
      kind = unverifiedClaim
        ? 'unverified'
        : !text
          ? 'empty'
          : text === record.lastAnswer
            ? 'repeat'
            : 'no-progress'
    }
    record.lastStallKind = kind
    record.lastAnswer = text
    record.stalls = kind ? record.stalls + 1 : 0
    return this.decide()
  }

  observeFailure(error: unknown): HandsOffOutcome | null {
    const record = this.record
    record.turns += 1
    const message = error instanceof Error ? error.message : String(error)
    /* A provider that refuses on grounds (bad key, no permission) will not
     * change between turns: that is a block, not a stall, and it ends the run
     * now instead of burning the budget on it. */
    if (!isTransientProviderMessage(message)) {
      return this.finish('blocked', `The provider refused the request and it will not pass on retry: ${trim(message)}`)
    }
    const same = message === record.lastError
    record.lastError = message
    record.stalls = same ? record.stalls + 1 : 1
    record.lastStallKind = 'failure'
    return this.decide()
  }

  noteDenial(tool: string): void {
    if (!this.record.denials.includes(tool)) this.record.denials.push(tool)
    /* The reason the run is not moving is now an approval, not an empty turn,
     * and the ending must say so rather than blame the model for idling. */
    this.record.lastStallKind = 'approval'
  }

  /** The single decision point: complete only on met criteria, then a wall the
   *  run cannot get around, then budget, then stalls; otherwise null means
   *  "keep going, do not hand control back". */
  decide(now: number = this.clock.now()): HandsOffOutcome | null {
    const record = this.record
    if (record.outcome) return record.outcome
    const met = `${record.goal.met.length}/${record.goal.criteria.length}`

    if (this.allMet()) {
      return this.finish('complete', `Every checkpoint is marked met with reported evidence (${met}).`, now)
    }
    /* An unattended run has nobody at the keyboard, so an action it must ask
     * permission for is a wall rather than a delay. It ends the run as soon as
     * the turn stops making verified progress, or on the second refusal: the
     * permission system stays a boundary instead of becoming a timeout the run
     * loops on until the budget lands. */
    if (record.denials.length && (record.stalls >= 1 || record.denials.length >= 2)) {
      return this.finish(
        'blocked',
        `An approval stands in the way: ${record.denials
          .map((tool) => `“${tool}”`)
          .join(', ')} was refused or went unanswered, and a hands-off run may not act as if it had been granted (${met} checkpoints met). Grant the access and send a message to pick the goal back up.`,
        now
      )
    }
    if (record.turns >= record.budget.maxTurns) {
      return this.finish(
        'budget',
        `Used all ${record.budget.maxTurns} hands-off turns with ${met} checkpoints met. Last state: ${this.lastState()}`,
        now
      )
    }
    if (this.elapsedSeconds(now) >= record.budget.maxSeconds) {
      return this.finish(
        'budget',
        `Hit the ${record.budget.maxSeconds}-second wall-clock limit with ${met} checkpoints met. Last state: ${this.lastState()}`,
        now
      )
    }
    if (record.stalls >= record.budget.maxStalls) {
      return this.finish('stalled', this.stallReason(met), now)
    }
    return null
  }

  finish(
    stop: HandsOffStop,
    reason: string,
    now: number = this.clock.now()
  ): HandsOffOutcome {
    const outcome: HandsOffOutcome = {
      stop,
      reason,
      at: new Date(now).toISOString(),
      turns: this.record.turns,
      criteriaMet: this.record.goal.met.length,
      criteriaTotal: this.record.goal.criteria.length
    }
    this.record.outcome = outcome
    return outcome
  }

  private stallReason(met: string): string {
    const record = this.record
    switch (record.lastStallKind) {
      case 'failure':
        return `The same provider failure repeated ${record.stalls} turns running (${met} checkpoints met): ${trim(record.lastError)}`
      case 'repeat':
        return `The agent kept answering “${trim(record.lastAnswer)}” without producing any new step — ${record.stalls} turns in a row (${met} checkpoints met).`
      case 'unverified':
        return `${record.stalls} turns in a row claimed checkpoints with a HANDS_OFF_MET line but ran no tool, so nothing proved them (${met} checkpoints met).`
      case 'empty':
        return `${record.stalls} turns in a row produced no text and no tool calls (${met} checkpoints met).`
      default:
        return `${record.stalls} turns in a row produced no new steps and no verified checkpoint (${met} checkpoints met).`
    }
  }

  private lastState(): string {
    const record = this.record
    if (record.lastError) return `last failure: ${trim(record.lastError)}`
    if (record.lastAnswer) return `last answer: ${trim(record.lastAnswer)}`
    return 'no answer recorded'
  }
}

function trim(value: string): string {
  const single = value.replace(/\s+/g, ' ').trim()
  return single.length > 200 ? `${single.slice(0, 200)}…` : single
}

/** A person-readable one-liner for `Task.stop.reason`, carrying the real
 *  outcome so the UI never has to guess why a run ended. */
export function renderHandsOffStopText(outcome: HandsOffOutcome): string {
  return `hands-off ${outcome.stop}: ${outcome.reason} (${outcome.criteriaMet}/${outcome.criteriaTotal} checkpoints, ${outcome.turns} turns)`
}

/** The brief that opens a hands-off run: state plus the protocol lines.
 *  `opening` is the first turn, where nothing has been said yet — without a
 *  brief in front of the model it never learns the marks exist and can only
 *  answer in prose, which the controller cannot read as evidence. */
export function renderHandsOffBrief(record: HandsOffRecord, opening = false): string {
  const { goal, budget } = record
  return [
    opening
      ? `This task runs hands-off: keep working with tools until every checkpoint is met. Do not stop to ask the user anything; questions only end the run as a stall.`
      : `The run is hands-off and still open: keep working with tools until every checkpoint is met. Do not stop to ask the user anything; questions only end the run as a stall.`,
    `Objective: ${goal.objective}`,
    goal.criteria.length
      ? `Checkpoints (met ones are ticked):\n${goal.criteria
          .map((text, index) => `${goal.met.includes(index) ? '[x]' : '[ ]'} ${index + 1}. ${text}`)
          .join('\n')}`
      : `No checkpoints are defined yet. Before anything else, propose at most 5 verifiable checkpoints on a block starting with a line "HANDS_OFF_CRITERIA:" and one numbered checkpoint per line.`,
    `Budget: ${budget.maxTurns} turns, ${budget.maxSeconds}s wall clock, stop after ${budget.maxStalls} stalled turns. Turns used: ${record.turns}.`,
    `Protocol: when you have verified — with tool output you actually saw, never by assumption — that checkpoint n is met, answer with a line "HANDS_OFF_MET: n" (comma-separate several). Never claim one you did not check. A mark in a turn that ran no tool proves nothing and is not counted. When all checkpoints are met, give the final summary.`,
    `Hands-off never lowers a guard: approvals, the governance gate and the egress guard keep working exactly as configured. An action that needs an approval you do not have stops the run rather than waiting on it.`
  ].join('\n\n')
}

export function renderHandsOffContinuation(record: HandsOffRecord): string {
  const lines = [
    renderHandsOffBrief(record),
    `Continue the objective now with your tools. The previous turn's work is in this transcript.`
  ]
  if (record.lastStallKind === 'failure') {
    lines.push(`The last turn failed with: ${trim(record.lastError || record.lastAnswer)}. Try a different approach if the same one keeps failing.`)
  }
  return lines.join('\n\n')
}

/* ------------------------------------------------------------------ */
/* Transcript persistence: the record rides inside the task itself.    */
/* ------------------------------------------------------------------ */

/**
 * The live controller holds the record object it was built with and rewrites the
 * transcript from it every turn, so one object per state message is what lets a
 * console edit reach a run that is already going.
 */
const recordByStateMessage = new WeakMap<ChatMessage, HandsOffRecord>()

function safeParseRecord(content: string): HandsOffRecord | null {
  try {
    const value = JSON.parse(content) as HandsOffRecord
    if (
      !value ||
      typeof value !== 'object' ||
      !value.goal ||
      typeof value.goal.objective !== 'string' ||
      !Array.isArray(value.goal.criteria) ||
      !Array.isArray(value.goal.met) ||
      !value.budget
    ) {
      return null
    }
    return value
  } catch {
    return null
  }
}

export function loadHandsOffRecord(messages: ChatMessage[]): HandsOffRecord | null {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user' && message.hidden && message.name === HANDS_OFF_STATE) {
      const held = recordByStateMessage.get(message)
      if (held) return held
      const parsed = safeParseRecord(message.content)
      if (parsed) recordByStateMessage.set(message, parsed)
      return parsed
    }
  }
  return null
}

/** Rewrite the state message in place, or — on the first save — insert it just
 *  before the last visible user message so the turn's history carries it, the
 *  same way the attachment manifest does. */
/** Remove the run state from the transcript entirely (the /hands-off clear
 *  control): afterwards the task has no open long-horizon run. */
export function removeHandsOffState(messages: ChatMessage[]): boolean {
  let removed = false
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user' && message.hidden && message.name === HANDS_OFF_STATE) {
      messages.splice(index, 1)
      recordByStateMessage.delete(message)
      removed = true
    }
  }
  return removed
}

export function upsertHandsOffState(messages: ChatMessage[], record: HandsOffRecord): void {
  const content = JSON.stringify(record)
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user' && message.hidden && message.name === HANDS_OFF_STATE) {
      message.content = content
      message.createdAt = new Date().toISOString()
      recordByStateMessage.set(message, record)
      return
    }
  }
  const stateMessage: ChatMessage = {
    id: `msg-handsoff-${Math.random().toString(36).slice(2, 10)}`,
    role: 'user',
    content,
    createdAt: new Date().toISOString(),
    hidden: true,
    name: HANDS_OFF_STATE
  }
  const anchor = findLastVisibleUserIndex(messages)
  messages.splice(anchor >= 0 ? anchor : messages.length, 0, stateMessage)
  recordByStateMessage.set(stateMessage, record)
}

/** Push the controller's stand-in for the user's "continue" — hidden, so the
 *  chat stays the owner's, but a real user turn in history so the model may be
 *  called again without ending on an assistant row. On the opening turn this is
 *  the only place the protocol reaches the model. */
export function appendHandsOffContinuation(
  messages: ChatMessage[],
  record: HandsOffRecord,
  opening = false
): void {
  messages.push({
    id: `msg-handsoff-cont-${Math.random().toString(36).slice(2, 10)}`,
    role: 'user',
    content: opening ? renderHandsOffBrief(record, true) : renderHandsOffContinuation(record),
    createdAt: new Date().toISOString(),
    hidden: true,
    name: HANDS_OFF_CONTINUE
  })
}

/** The transcript the model is sent. The state row is the controller's own
 *  bookkeeping — the brief restates the goal every turn, so feeding the raw
 *  ledger JSON along with it is duplicated context on every one of 60 turns. */
export function handsOffModelHistory(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((message) => message.name !== HANDS_OFF_STATE)
}

/** The anchor for the next model call: the newest human message, or the newest
 *  controller continuation. Other hidden messages (manifests, state) never take
 *  the wheel. */
export function findHandsOffUserIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role !== 'user') continue
    if (!message.hidden || message.name === HANDS_OFF_CONTINUE) return index
  }
  return -1
}

function findLastVisibleUserIndex(messages: ChatMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user' && !message.hidden) return index
  }
  return -1
}

/** A user's new message re-opens a stopped hands-off run on its own terms: the
 *  stall counter and the wall clock restart, the spent-turn ledger does not. */
export function reopenHandsOffRecord(record: HandsOffRecord, now = new Date().toISOString()): void {
  if (!record.outcome) return
  record.outcome = undefined
  record.stalls = 0
  record.lastStallKind = ''
  record.lastError = ''
  record.denials = []
  record.goal.startedAt = now
}

/* ------------------------------------------------------------------ */
/* The person's hand on the plan: amend the list, never close it.      */
/* ------------------------------------------------------------------ */

export type HandsOffAmendRefusal = 'no-goal' | 'bad-edit'

export type HandsOffAmendResult =
  | { ok: true; record: HandsOffRecord }
  | { ok: false; refusal: HandsOffAmendRefusal }

/**
 * Apply one console edit of the checkpoint list and write it into the same hidden
 * state message, so it survives a restart with the task. Only `criteria` is
 * reachable: a checkpoint still closes solely on the model's own verified mark.
 */
export function amendHandsOffCheckpoints(
  messages: ChatMessage[],
  amendment: HandsOffAmendment
): HandsOffAmendResult {
  const record = loadHandsOffRecord(messages)
  if (!record || record.outcome) return { ok: false, refusal: 'no-goal' }
  const { criteria, met } = record.goal

  if (amendment.op === 'add') {
    const text = amendment.text.trim()
    if (!text) return { ok: false, refusal: 'bad-edit' }
    record.goal.criteria = [...criteria, text]
  } else if (amendment.op === 'edit') {
    const text = amendment.text.trim()
    const index = amendment.index
    if (!text || !isListIndex(index, criteria.length)) return { ok: false, refusal: 'bad-edit' }
    record.goal.criteria = criteria.map((line, at) => (at === index ? text : line))
  } else {
    const index = amendment.index
    if (!isListIndex(index, criteria.length)) return { ok: false, refusal: 'bad-edit' }
    record.goal.criteria = criteria.filter((_line, at) => at !== index)
    /* The met marks index into this list, so they travel with the rows: a proved
     * checkpoint stays proved, and a removed one takes its tick along with it. */
    record.goal.met = met
      .filter((at) => at !== index)
      .map((at) => (at > index ? at - 1 : at))
      .sort((a, b) => a - b)
  }

  upsertHandsOffState(messages, record)
  return { ok: true, record }
}

function isListIndex(value: number, length: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < length
}

