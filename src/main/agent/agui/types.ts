import type { A2uiActionCommand } from '@shared/agui-a2ui'
import type {
  AgentRole,
  ArtifactKind,
  PermissionMode,
  PlanStatus,
  StepStatus,
  SubagentStaffRole,
  TaskMode,
  TaskStatus
} from '@shared/types'

/**
 * The typed AG-UI vocabulary of the SelfImpulse bridge.
 *
 * AG-UI is the event stream an agent backend sends a user-facing client:
 * run lifecycle, streamed text and reasoning, tool calls, and JSON state
 * snapshots/deltas. The bridge speaks a pinned subset of that protocol,
 * first-party: no `@ag-ui/*` package is imported, so the shapes we emit and
 * accept are fixed here and validated in `schemas.ts`.
 *
 * Threads and runs are correlated to our own ids: a thread is one task
 * (`task:<taskId>`) and a run is one agent run inside it
 * (`run:<taskId>` for the first, `run:<taskId>:<n>` after a resume).
 */

/** A JSON value, as AG-UI carries state, patch values and metadata. */
export type AgUiJsonValue =
  | string
  | number
  | boolean
  | null
  | AgUiJsonValue[]
  | { [key: string]: AgUiJsonValue }

/** `task:<taskId>`: the AG-UI thread is one SelfImpulse task. */
export type AgUiThreadId = `task:${string}`

/** `run:<taskId>[:<generation>]`: one agent run inside a thread. */
export type AgUiRunId = `run:${string}`

/** An AG-UI interrupt: a run stopped to ask a person something. */
export type AgUiInterrupt = {
  id: string
  /** `tool_call`, `input_required`, `confirmation`, ... */
  reason: string
  message?: string
  toolCallId?: string
  /** JSON Schema of the payload a resume entry should carry. */
  responseSchema?: AgUiJsonValue
  expiresAt?: string
  metadata?: Record<string, AgUiJsonValue>
}

/** How a run ended. `interrupt` is the standards path for an approval. */
export type AgUiRunOutcome =
  | { type: 'success' }
  | { type: 'interrupt'; interrupts: AgUiInterrupt[] }

/** One RFC 6902 operation. `value` is unknown at the type level because the
 *  patch target is a JSON document; `schemas.ts` validates its shape at the
 *  transport boundary and every value the bridge produces is JSON-serializable. */
export type JsonPatchOperation =
  | { op: 'add' | 'replace'; path: string; value?: unknown }
  | { op: 'remove'; path: string }

/* ── lifecycle ─────────────────────────────────────────────────────────────── */

export type RunStartedEvent = {
  type: 'RUN_STARTED'
  threadId: AgUiThreadId
  runId: AgUiRunId
  protocolVersion?: '1.0'
}

export type RunFinishedEvent = {
  type: 'RUN_FINISHED'
  threadId: AgUiThreadId
  runId: AgUiRunId
  result?: AgUiJsonValue
  outcome?: AgUiRunOutcome
}

export type RunErrorEvent = {
  type: 'RUN_ERROR'
  message: string
  code?: string
}

/* ── streamed text ─────────────────────────────────────────────────────────── */

export type TextMessageStartEvent = {
  type: 'TEXT_MESSAGE_START'
  messageId: string
  role?: 'assistant'
}

export type TextMessageContentEvent = {
  type: 'TEXT_MESSAGE_CONTENT'
  messageId: string
  delta: string
}

export type TextMessageEndEvent = {
  type: 'TEXT_MESSAGE_END'
  messageId: string
}

/* ── streamed reasoning (our `thinking` events) ────────────────────────────── */

export type ReasoningStartEvent = {
  type: 'REASONING_START'
  messageId: string
}

export type ReasoningMessageStartEvent = {
  type: 'REASONING_MESSAGE_START'
  messageId: string
  role: 'reasoning'
}

export type ReasoningMessageContentEvent = {
  type: 'REASONING_MESSAGE_CONTENT'
  messageId: string
  delta: string
}

export type ReasoningMessageEndEvent = {
  type: 'REASONING_MESSAGE_END'
  messageId: string
}

export type ReasoningEndEvent = {
  type: 'REASONING_END'
  messageId: string
}

/* ── tool calls ────────────────────────────────────────────────────────────── */

export type ToolCallStartEvent = {
  type: 'TOOL_CALL_START'
  toolCallId: string
  toolCallName: string
  parentMessageId?: string
}

export type ToolCallArgsEvent = {
  type: 'TOOL_CALL_ARGS'
  toolCallId: string
  delta: string
}

export type ToolCallEndEvent = {
  type: 'TOOL_CALL_END'
  toolCallId: string
}

export type ToolCallResultEvent = {
  type: 'TOOL_CALL_RESULT'
  messageId: string
  toolCallId: string
  content: string
  role?: 'tool'
}

/* ── shared state ──────────────────────────────────────────────────────────── */

export type StateSnapshotEvent = {
  type: 'STATE_SNAPSHOT'
  snapshot: AgUiState
}

export type StateDeltaEvent = {
  type: 'STATE_DELTA'
  delta: JsonPatchOperation[]
}

/* ── passthrough ───────────────────────────────────────────────────────────── */

export type AgUiCustomEvent =
  | {
      type: 'CUSTOM'
      name: 'selfimpulse.approval_request'
      value: { approval: AgUiApprovalView; interrupt: AgUiInterrupt }
    }
  | {
      type: 'CUSTOM'
      name: 'selfimpulse.toast'
      value: { level: 'info' | 'success' | 'error'; message: string; taskId?: string }
    }
  | {
      type: 'CUSTOM'
      name: 'selfimpulse.a2ui'
      /** One A2UI server-to-client message; validated by the A2UI host, not here. */
      value: { message: Record<string, unknown> }
    }

export type AgUiCustomEventName = AgUiCustomEvent['name']

/** Every envelope the bridge can emit. */
export type AgUiEvent =
  | RunStartedEvent
  | RunFinishedEvent
  | RunErrorEvent
  | TextMessageStartEvent
  | TextMessageContentEvent
  | TextMessageEndEvent
  | ReasoningStartEvent
  | ReasoningMessageStartEvent
  | ReasoningMessageContentEvent
  | ReasoningMessageEndEvent
  | ReasoningEndEvent
  | ToolCallStartEvent
  | ToolCallArgsEvent
  | ToolCallEndEvent
  | ToolCallResultEvent
  | StateSnapshotEvent
  | StateDeltaEvent
  | AgUiCustomEvent

/* ── the state a client keeps ───────────────────────────────────────────────── */

export type AgUiTaskView = {
  id: string
  title: string
  status: TaskStatus
  mode: TaskMode
  permissionMode: PermissionMode
  planReturnMode?: PermissionMode
  agentRole?: AgentRole
  pinned?: boolean
  archived?: boolean
  labels?: string[]
  error?: string
  stop?: { reason: string; at: string }
  usage?: { input: number; output: number; total: number }
  createdAt: string
  updatedAt: string
  completedAt?: string
}

export type AgUiPlanItemView = {
  id: string
  text: string
  status: PlanStatus
}

export type AgUiArtifactView = {
  id: string
  name: string
  kind: ArtifactKind
  mimeType?: string
  size: number
  createdAt: string
  messageId?: string
}

export type AgUiBrowserView = {
  url: string
  title: string
  open?: boolean
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  embedded?: boolean
  ownerLabel?: string
  lastAction?: string
  updatedAt: string
}

export type AgUiSubagentPermissionsView = {
  categories: string[]
  withheldCategories: string[]
  grantedTools: string[]
  /** Counts, never the folder paths themselves. */
  folders: number
  inheritedGrants: number
}

export type AgUiSubagentView = {
  id: string
  taskId: string
  role: SubagentStaffRole
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  startedAt: string
  endedAt?: string
  instruction?: string
  error?: string
  summary?: string
  findings?: number
  artifacts?: number
  turns?: number
  permissions?: AgUiSubagentPermissionsView
}

export type AgUiApprovalReviewView =
  | { kind: 'diff'; added: number; removed: number; truncated: boolean }
  | { kind: 'library-page' | 'outgoing' }

export type AgUiApprovalEscalationView = {
  requiredRole: string
  dualApproval: boolean
  requiredApprovers: number
  state: 'pending' | 'approved' | 'denied'
  reason: string
}

export type AgUiApprovalView = {
  id: string
  taskId: string
  tool: string
  title: string
  summary: string
  risk: 'low' | 'medium' | 'high'
  allowAlways: boolean
  options?: string[]
  expiresAt?: string
  actionClass?: string
  actionLabel?: string
  fingerprint?: string
  createdAt: string
  review?: AgUiApprovalReviewView
  escalation?: AgUiApprovalEscalationView
}

/** The JSON document a client keeps in sync with STATE_SNAPSHOT/STATE_DELTA. */
export type AgUiState = {
  schemaVersion: 1
  task: AgUiTaskView | null
  plan: AgUiPlanItemView[]
  artifacts: Record<string, AgUiArtifactView>
  browser: AgUiBrowserView | null
  subagents: Record<string, AgUiSubagentView>
  approvals: Record<string, AgUiApprovalView>
}

/* ── the mapper's bookkeeping ──────────────────────────────────────────────── */

export type AgUiRunState = {
  taskId: string | null
  threadId: AgUiThreadId | null
  runId: AgUiRunId | null
  /** 1 for a task's first run; +1 each time activity resumes after a terminal event. */
  generation: number
  phase: 'idle' | 'active' | 'finished'
}

export type AgUiOpenToolCall = {
  name: string
  parentMessageId?: string
}

/**
 * Everything `toAgUiEvents` carries between calls. It is a plain value: pass
 * the returned state into the next call for a deterministic stream.
 */
export type AgUiStreamState = {
  state: AgUiState
  run: AgUiRunState
  openTextMessageId: string | null
  openReasoningMessageId: string | null
  openToolCalls: Record<string, AgUiOpenToolCall>
  /** Last step status seen per tool-call id, so transitions fire once. */
  knownSteps: Record<string, StepStatus>
  /** The first task snapshot seeds history; later ones report transitions. */
  stepsSeeded: boolean
}

export type AgUiMappingResult = {
  /** In causal order. See the ordering guarantees in `docs/agui-bridge.md`. */
  events: AgUiEvent[]
  state: AgUiStreamState
}

/* ── inbound commands ──────────────────────────────────────────────────────── */

/** The AG-UI message subset the bridge reads: text only. */
export type AgUiMessage = {
  id?: string
  role: 'user' | 'assistant' | 'system' | 'tool' | 'developer'
  content: string
}

/** One answer to an interrupt, as a run's `resume` carries it. */
export type AgUiResumeEntry = {
  interruptId: string
  status: 'resolved' | 'cancelled'
  payload?: unknown
}

/** The AG-UI run request subset the bridge accepts. */
export type AgUiRunAgentInput = {
  threadId: string
  runId?: string
  messages?: AgUiMessage[]
  state?: Record<string, unknown>
  resume?: AgUiResumeEntry[]
  forwardedProps?: Record<string, unknown>
}

/** The task fields a client may change through the bridge. Everything else
 *  (folders, agent role, approvals held elsewhere) is refused or ignored. */
export type AgUiStatePatch = {
  mode?: TaskMode
  permissionMode?: PermissionMode
  providerId?: string
  model?: string
  title?: string
}

export type AgUiClientCommand =
  | { type: 'RUN_INPUT'; input: AgUiRunAgentInput }
  | { type: 'SEND_MESSAGE'; taskId: string; text: string }
  | { type: 'STEER'; taskId: string; text: string }
  | A2uiActionCommand
  | {
      type: 'RESOLVE_APPROVAL'
      approvalId: string
      approved: boolean
      always?: boolean
      answer?: string
    }
  | {
      type: 'RESOLVE_INTERRUPT'
      interruptId: string
      status: 'resolved' | 'cancelled'
      payload?: unknown
    }
  | { type: 'CANCEL'; taskId: string }
  | { type: 'RESUME'; taskId: string }
  | { type: 'RETRY'; taskId: string }
  | { type: 'SET_STATE'; taskId: string; patch: AgUiStatePatch }

/** The preload methods an inbound command may reach. */
export type AgUiPreloadMethod =
  | 'sendMessage'
  | 'steerTask'
  | 'respondApproval'
  | 'stopTask'
  | 'resumeTask'
  | 'retryTask'
  | 'updateTask'

/** A typed instruction for the transport adapter to call one bridge method. */
export type AgUiIpcIntent = {
  method: AgUiPreloadMethod
  /** The IPC channel that method invokes, for audit correlation. */
  ipcChannel: string
  args: unknown[]
}

export type AgUiBridgeErrorCode =
  | 'agui/malformed-envelope'
  | 'agui/unknown-command'
  | 'agui/invalid-command'
  | 'agui/unsupported-command'
  | 'agui/envelope-too-large'
  | 'agui/event-too-large'
  | 'agui/invalid-event'
  | 'agui/unknown-interrupt'

export type AgUiBridgeError = {
  code: AgUiBridgeErrorCode
  message: string
  /** Bounded zod issue paths, never the offending values. */
  issues?: Array<{ path: string; message: string }>
}

export type AgUiCommandMapping =
  | { ok: true; intents: AgUiIpcIntent[] }
  | { ok: false; error: AgUiBridgeError }
