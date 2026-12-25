import type {
  ApprovalRequest,
  Artifact,
  BrowserState,
  StepRecord,
  StepStatus,
  SubagentRun,
  Task,
  TaskEvent,
  TaskStatus
} from '@shared/types'
import {
  approvalInterruptIdFor,
  reasoningMessageIdFor,
  runIdForTask,
  threadIdForTask,
  toolCallIdFor,
  toolResultMessageIdFor
} from './ids'
import { AGUI_LIMITS } from './limits'
import {
  applyTaskToState,
  diffAgUiState,
  initialAgUiState,
  projectApproval,
  withApproval,
  withArtifact,
  withBrowser,
  withSubagent,
  withoutApproval
} from './project'
import {
  escapeJsonPointer,
  redactAndTruncate,
  redactJson,
  truncate
} from './sanitize'
import type {
  AgUiEvent,
  AgUiInterrupt,
  AgUiJsonValue,
  AgUiMappingResult,
  AgUiOpenToolCall,
  AgUiRunOutcome,
  AgUiRunState,
  AgUiState,
  AgUiStreamState,
  AgUiTaskView,
  JsonPatchOperation,
  StateSnapshotEvent
} from './types'

/**
 * Outbound AG-UI mapping: one SelfImpulse event in, typed AG-UI envelopes out.
 *
 * The mapper is a pure reducer. `toAgUiEvents(event)` starts from an empty
 * stream; pass the state it returns into the next call and the whole stream is
 * a deterministic function of the event sequence. Nothing here reads the
 * clock, the disk, or a socket.
 *
 * Ordering guarantees, enforced by construction:
 *  - RUN_STARTED precedes every run-scoped event, and RUN_FINISHED/RUN_ERROR is
 *    terminal until the next RUN_STARTED (which bumps the run generation).
 *  - TEXT_MESSAGE_START precedes its CONTENT events and TEXT_MESSAGE_END; the
 *    same holds for the REASONING_* and TOOL_CALL_* families.
 *  - At most one text message and one reasoning message are open at a time in
 *    this subset; opening another closes the previous one first.
 *  - STATE_SNAPSHOT is always legal; STATE_DELTA operations apply in order.
 *  - Terminal events close every open message and tool call before they fire.
 */

type Draft = {
  state: AgUiState
  run: AgUiRunState
  openText: string | null
  openReasoning: string | null
  openTools: Record<string, AgUiOpenToolCall>
  knownSteps: Record<string, StepStatus>
  stepsSeeded: boolean
  events: AgUiEvent[]
}

export function initialAgUiStreamState(): AgUiStreamState {
  return {
    state: initialAgUiState(),
    run: { taskId: null, threadId: null, runId: null, generation: 0, phase: 'idle' },
    openTextMessageId: null,
    openReasoningMessageId: null,
    openToolCalls: {},
    knownSteps: {},
    stepsSeeded: false
  }
}

/**
 * Map one event. The returned `state` must be passed to the next call to keep
 * the stream's ids, open messages and run generation coherent.
 */
export function toAgUiEvents(
  input: TaskEvent | ApprovalRequest,
  state: AgUiStreamState = initialAgUiStreamState()
): AgUiMappingResult {
  const draft: Draft = {
    state: {
      ...state.state,
      plan: [...state.state.plan],
      artifacts: { ...state.state.artifacts },
      subagents: { ...state.state.subagents },
      approvals: { ...state.state.approvals }
    },
    run: { ...state.run },
    openText: state.openTextMessageId,
    openReasoning: state.openReasoningMessageId,
    openTools: { ...state.openToolCalls },
    knownSteps: { ...state.knownSteps },
    stepsSeeded: state.stepsSeeded,
    events: []
  }
  mapOne(draft, input)
  return {
    events: draft.events,
    state: {
      state: draft.state,
      run: draft.run,
      openTextMessageId: draft.openText,
      openReasoningMessageId: draft.openReasoning,
      openToolCalls: draft.openTools,
      knownSteps: draft.knownSteps,
      stepsSeeded: draft.stepsSeeded
    }
  }
}

/** A fresh snapshot, for a transport that reconnects mid-run. */
export function toAgUiSnapshot(state: AgUiStreamState): StateSnapshotEvent {
  return { type: 'STATE_SNAPSHOT', snapshot: state.state }
}

/** The task one event belongs to, or null for a global toast. A transport
 *  keeps one stream state per task and routes by this. */
export function taskIdOf(input: TaskEvent | ApprovalRequest): string | null {
  if (isApprovalRequest(input)) return input.taskId
  switch (input.type) {
    case 'task':
      return input.task.id
    case 'subagent':
      return input.run.taskId
    case 'toast':
      return input.taskId ?? null
    default:
      return input.taskId
  }
}

/** Drop one answered approval from the client state. The caller runs this
 *  after `respondApproval` succeeded; the next run event resumes the stream. */
export function resolveAgUiApproval(
  state: AgUiStreamState,
  approvalId: string
): AgUiMappingResult {
  const next = withoutApproval(state.state, approvalId)
  if (next === state.state) return { events: [], state }
  return {
    events: [
      {
        type: 'STATE_DELTA',
        delta: [{ op: 'remove', path: `/approvals/${escapeJsonPointer(approvalId)}` }]
      }
    ],
    state: { ...state, state: next }
  }
}

/* ── dispatch ──────────────────────────────────────────────────────────────── */

function isApprovalRequest(value: TaskEvent | ApprovalRequest): value is ApprovalRequest {
  return !('type' in value) && 'tool' in value && 'risk' in value
}

function mapOne(draft: Draft, input: TaskEvent | ApprovalRequest): void {
  if (isApprovalRequest(input)) {
    mapApproval(draft, input)
    return
  }
  switch (input.type) {
    case 'task':
      mapTask(draft, input.task)
      return
    case 'delta':
      mapText(draft, input.taskId, input.messageId, input.delta)
      return
    case 'thinking':
      mapReasoning(draft, input.taskId, input.messageId, input.delta)
      return
    case 'status':
      mapStatus(draft, input.taskId, input.status, input.error)
      return
    case 'artifact':
      mapArtifact(draft, input.taskId, input.artifact)
      return
    case 'browser':
      mapBrowser(draft, input.browser)
      return
    case 'toast':
      mapToast(draft, input.level, input.message, input.taskId)
      return
    case 'subagent':
      mapSubagent(draft, input.run)
      return
  }
}

/* ── lifecycle ─────────────────────────────────────────────────────────────── */

function ensureRun(draft: Draft, taskId: string): void {
  if (draft.run.phase === 'active' && draft.run.taskId === taskId) return
  if (draft.run.phase === 'active') {
    /* A different task on one stream: end the old run rather than
     * interleaving two runs the client cannot tell apart. */
    closeStreams(draft)
    if (draft.run.threadId && draft.run.runId) {
      draft.events.push({
        type: 'RUN_FINISHED',
        threadId: draft.run.threadId,
        runId: draft.run.runId,
        result: { reason: 'task-switched' }
      })
    }
  }
  const generation = draft.run.taskId === taskId ? draft.run.generation + 1 : 1
  const threadId = threadIdForTask(taskId)
  const runId = runIdForTask(taskId, generation)
  draft.run = { taskId, threadId, runId, generation, phase: 'active' }
  draft.events.push({ type: 'RUN_STARTED', threadId, runId, protocolVersion: '1.0' })
}

function finishRun(
  draft: Draft,
  taskId: string,
  result?: AgUiJsonValue,
  outcome?: AgUiRunOutcome
): void {
  if (draft.run.phase !== 'active') ensureRun(draft, taskId)
  closeStreams(draft)
  const { threadId, runId } = draft.run
  if (!threadId || !runId) return
  draft.events.push({
    type: 'RUN_FINISHED',
    threadId,
    runId,
    ...(result !== undefined ? { result } : {}),
    ...(outcome ? { outcome } : {})
  })
  draft.run = { ...draft.run, phase: 'finished' }
}

function failRun(draft: Draft, taskId: string, message: string, code?: string): void {
  if (draft.run.phase !== 'active') ensureRun(draft, taskId)
  closeStreams(draft)
  draft.events.push({
    type: 'RUN_ERROR',
    message: redactAndTruncate(message, AGUI_LIMITS.maxLongTextChars),
    ...(code ? { code } : {})
  })
  draft.run = { ...draft.run, phase: 'finished' }
}

function closeText(draft: Draft): void {
  if (draft.openText === null) return
  draft.events.push({ type: 'TEXT_MESSAGE_END', messageId: draft.openText })
  draft.openText = null
}

function closeReasoning(draft: Draft): void {
  if (draft.openReasoning === null) return
  draft.events.push({ type: 'REASONING_MESSAGE_END', messageId: draft.openReasoning })
  draft.events.push({ type: 'REASONING_END', messageId: draft.openReasoning })
  draft.openReasoning = null
}

function closeTools(draft: Draft): void {
  for (const toolCallId of Object.keys(draft.openTools).sort()) {
    draft.events.push({ type: 'TOOL_CALL_END', toolCallId })
    delete draft.openTools[toolCallId]
  }
}

function closeStreams(draft: Draft): void {
  closeText(draft)
  closeReasoning(draft)
  closeTools(draft)
}

/* ── text and reasoning ────────────────────────────────────────────────────── */

function mapText(draft: Draft, taskId: string, messageId: string, delta: string): void {
  if (delta.length === 0) return
  ensureRun(draft, taskId)
  if (draft.openText !== messageId) {
    closeText(draft)
    draft.events.push({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' })
    draft.openText = messageId
  }
  for (const chunk of chunks(delta, AGUI_LIMITS.maxTextDeltaChars)) {
    draft.events.push({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: chunk })
  }
}

function mapReasoning(draft: Draft, taskId: string, messageId: string, delta: string): void {
  if (delta.length === 0) return
  ensureRun(draft, taskId)
  const reasoningId = reasoningMessageIdFor(messageId)
  if (draft.openReasoning !== reasoningId) {
    closeReasoning(draft)
    draft.events.push({ type: 'REASONING_START', messageId: reasoningId })
    draft.events.push({ type: 'REASONING_MESSAGE_START', messageId: reasoningId, role: 'reasoning' })
    draft.openReasoning = reasoningId
  }
  for (const chunk of chunks(delta, AGUI_LIMITS.maxTextDeltaChars)) {
    draft.events.push({ type: 'REASONING_MESSAGE_CONTENT', messageId: reasoningId, delta: chunk })
  }
}

/* ── task snapshot ─────────────────────────────────────────────────────────── */

function mapTask(draft: Draft, task: Task): void {
  const first = draft.state.task === null
  if (task.status === 'running') ensureRun(draft, task.id)
  const next = applyTaskToState(draft.state, task)
  const ops = first ? [] : diffAgUiState(draft.state, next)
  draft.state = next
  if (first) draft.events.push({ type: 'STATE_SNAPSHOT', snapshot: next })
  else if (ops.length > 0) draft.events.push({ type: 'STATE_DELTA', delta: ops })
  mapSteps(draft, task)
  if (task.status === 'done' || task.status === 'paused') {
    finishRun(draft, task.id, { status: task.status })
  } else if (task.status === 'error') {
    failRun(draft, task.id, task.error ?? 'The run failed.', 'selfimpulse/task-error')
  }
}

/**
 * Step rows become AG-UI tool calls. The first snapshot of a task seeds the
 * steps that already finished (a full history replay is the transport's job,
 * not this delta stream); after that every transition is reported once:
 * running/waiting -> TOOL_CALL_START + TOOL_CALL_ARGS, then ok/error ->
 * TOOL_CALL_END + TOOL_CALL_RESULT.
 */
function mapSteps(draft: Draft, task: Task): void {
  const seen = new Set<string>()
  for (const step of task.steps) {
    const callId = toolCallIdFor(step)
    seen.add(callId)
    const open = draft.openTools[callId]
    const prior = draft.knownSteps[callId]
    const active = step.status === 'running' || step.status === 'waiting'
    if (!draft.stepsSeeded && !active) {
      draft.knownSteps[callId] = step.status
      continue
    }
    if (active && !open) {
      draft.events.push({
        type: 'TOOL_CALL_START',
        toolCallId: callId,
        toolCallName: step.tool,
        ...(step.messageId ? { parentMessageId: step.messageId } : {})
      })
      draft.events.push({
        type: 'TOOL_CALL_ARGS',
        toolCallId: callId,
        delta: boundedToolArgs(step)
      })
      draft.openTools[callId] = {
        name: step.tool,
        ...(step.messageId ? { parentMessageId: step.messageId } : {})
      }
    } else if (!active && (step.status === 'ok' || step.status === 'error')) {
      if (open) {
        draft.events.push({ type: 'TOOL_CALL_END', toolCallId: callId })
        delete draft.openTools[callId]
      }
      if (open || prior === 'running' || prior === 'waiting') {
        draft.events.push({
          type: 'TOOL_CALL_RESULT',
          messageId: toolResultMessageIdFor(callId),
          toolCallId: callId,
          content: boundedToolResult(step),
          role: 'tool'
        })
      }
    }
    draft.knownSteps[callId] = step.status
  }
  /* A rewind can cut a running step out of the task: end its call without
   * inventing a result the tool never produced. */
  for (const callId of Object.keys(draft.openTools).sort()) {
    if (seen.has(callId)) continue
    draft.events.push({ type: 'TOOL_CALL_END', toolCallId: callId })
    delete draft.openTools[callId]
  }
  draft.stepsSeeded = true
}

/* ── status ───────────────────────────────────────────────────────────────── */

function mapStatus(
  draft: Draft,
  taskId: string,
  status: TaskStatus,
  error: string | undefined
): void {
  if (status === 'running') ensureRun(draft, taskId)
  const cleanError = error
    ? redactAndTruncate(error, AGUI_LIMITS.maxShortTextChars)
    : undefined
  const task = draft.state.task
  if (task && task.id === taskId) {
    const { error: previousError, ...rest } = task
    const next: AgUiTaskView = {
      ...rest,
      status,
      ...(cleanError ? { error: cleanError } : {})
    }
    const ops: JsonPatchOperation[] = [{ op: 'replace', path: '/task/status', value: status }]
    if (cleanError) ops.push({ op: 'add', path: '/task/error', value: cleanError })
    else if (previousError) ops.push({ op: 'remove', path: '/task/error' })
    draft.state = { ...draft.state, task: next }
    draft.events.push({ type: 'STATE_DELTA', delta: ops })
  }
  if (status === 'done' || status === 'paused') finishRun(draft, taskId, { status })
  else if (status === 'error') {
    failRun(draft, taskId, cleanError ?? 'The run failed.', 'selfimpulse/task-error')
  }
}

/* ── state-only events ────────────────────────────────────────────────────── */

function mapArtifact(draft: Draft, taskId: string, artifact: Artifact): void {
  ensureRun(draft, taskId)
  const existed = artifact.id in draft.state.artifacts
  draft.state = withArtifact(draft.state, artifact)
  const view = draft.state.artifacts[artifact.id]
  draft.events.push({
    type: 'STATE_DELTA',
    delta: [
      {
        op: existed ? 'replace' : 'add',
        path: `/artifacts/${escapeJsonPointer(artifact.id)}`,
        value: view
      }
    ]
  })
}

function mapBrowser(draft: Draft, browser: BrowserState | undefined): void {
  if (!browser) return
  draft.state = withBrowser(draft.state, browser)
  draft.events.push({
    type: 'STATE_DELTA',
    delta: [{ op: 'replace', path: '/browser', value: draft.state.browser }]
  })
}

function mapSubagent(draft: Draft, run: SubagentRun): void {
  ensureRun(draft, run.taskId)
  const existed = run.id in draft.state.subagents
  draft.state = withSubagent(draft.state, run)
  draft.events.push({
    type: 'STATE_DELTA',
    delta: [
      {
        op: existed ? 'replace' : 'add',
        path: `/subagents/${escapeJsonPointer(run.id)}`,
        value: draft.state.subagents[run.id]
      }
    ]
  })
}

function mapToast(
  draft: Draft,
  level: 'info' | 'success' | 'error',
  message: string,
  taskId: string | undefined
): void {
  draft.events.push({
    type: 'CUSTOM',
    name: 'selfimpulse.toast',
    value: {
      level,
      message: redactAndTruncate(message, AGUI_LIMITS.maxShortTextChars),
      ...(taskId ? { taskId } : {})
    }
  })
}

/* ── approvals ───────────────────────────────────────────────────────────── */

function mapApproval(draft: Draft, request: ApprovalRequest): void {
  const existed = request.id in draft.state.approvals
  const runWasFinished = draft.run.phase === 'finished' && draft.run.taskId === request.taskId
  if (!existed) ensureRun(draft, request.taskId)
  const view = projectApproval(request)
  draft.state = withApproval(draft.state, request)
  draft.events.push({
    type: 'STATE_DELTA',
    delta: [
      {
        op: existed ? 'replace' : 'add',
        path: `/approvals/${escapeJsonPointer(view.id)}`,
        value: view
      }
    ]
  })
  const interrupt = interruptForApproval(request)
  draft.events.push({
    type: 'CUSTOM',
    name: 'selfimpulse.approval_request',
    value: { approval: view, interrupt }
  })
  /* A republished escalation is an update to the same interrupt, not a new
   * run: only finish when this run is the one that raised it. */
  if (!existed || !runWasFinished) {
    finishRun(draft, request.taskId, { status: 'waiting' }, { type: 'interrupt', interrupts: [interrupt] })
  }
}

function interruptForApproval(request: ApprovalRequest): AgUiInterrupt {
  const question = (request.options?.length ?? 0) > 0 || request.tool === 'clarify'
  const responseSchema: AgUiJsonValue = question
    ? {
        type: 'object',
        properties: { answer: { type: 'string' } },
        required: ['answer'],
        additionalProperties: false
      }
    : {
        type: 'object',
        properties: { approved: { type: 'boolean' }, always: { type: 'boolean' } },
        required: ['approved'],
        additionalProperties: false
      }
  const metadata: Record<string, AgUiJsonValue> = {
    taskId: request.taskId,
    approvalId: request.id,
    risk: request.risk
  }
  if (request.fingerprint) metadata.fingerprint = request.fingerprint
  if (request.actionClass) metadata.actionClass = request.actionClass
  return {
    id: approvalInterruptIdFor(request.id),
    reason: question ? 'input_required' : 'tool_call',
    message: redactAndTruncate(request.title, AGUI_LIMITS.maxShortTextChars),
    ...(request.expiresAt ? { expiresAt: request.expiresAt } : {}),
    responseSchema,
    metadata
  }
}

/* ── bounding helpers ────────────────────────────────────────────────────── */

/** Split a delta without cutting a surrogate pair in half. */
function chunks(text: string, max: number): string[] {
  if (text.length <= max) return [text]
  const out: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + max)
    if (
      end < text.length &&
      /[\uD800-\uDBFF]/.test(text[end - 1] ?? '') &&
      /[\uDC00-\uDFFF]/.test(text[end] ?? '')
    ) {
      end += 1
    }
    out.push(text.slice(start, end))
    start = end
  }
  return out
}

function boundedToolArgs(step: StepRecord): string {
  const redacted = redactJson(step.args ?? {})
  const text = JSON.stringify(redacted) ?? '{}'
  if (text.length <= AGUI_LIMITS.maxToolArgsChars) return text
  const keys = Object.keys((step.args ?? {}) as Record<string, unknown>)
    .slice(0, 50)
    .map((key) => truncate(key, 64))
  return JSON.stringify({ truncated: true, originalChars: text.length, keys })
}

function boundedToolResult(step: StepRecord): string {
  return redactAndTruncate(step.error ?? step.output ?? '', AGUI_LIMITS.maxToolResultChars)
}
