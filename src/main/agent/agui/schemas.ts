import { z } from 'zod'
import { AGUI_LIMITS } from './limits'
import { jsonByteLength, truncate } from './sanitize'
import type {
  AgUiBridgeError,
  AgUiClientCommand,
  AgUiEvent,
  AgUiJsonValue,
  AgUiRunId,
  AgUiThreadId
} from './types'

/**
 * The validation boundary of the bridge.
 *
 * Outbound: every event the mapper produces is checked against
 * `AgUiEventSchema` and its serialized size before a transport may send it.
 * Inbound: a command is size-checked, shape-checked against
 * `AgUiClientCommandSchema`, and refused with a typed error that says which
 * field was wrong - never with the offending value echoed back.
 *
 * Unknown top-level fields on AG-UI run input are ignored, as the protocol's
 * extension model expects; explicit SelfImpulse commands are strict, so a
 * typo cannot silently change what gets forwarded to the main process.
 */

const id = z.string().min(1).max(AGUI_LIMITS.maxIdChars)
const shortText = z.string().max(AGUI_LIMITS.maxShortTextChars)
const summaryText = z.string().max(AGUI_LIMITS.maxSummaryChars)
const longText = z.string().max(AGUI_LIMITS.maxLongTextChars)
const commandText = z.string().min(1).max(AGUI_LIMITS.maxCommandTextChars)
const stamp = z.string().min(1).max(64)
const count = z.number().int().nonnegative()

const TaskStatusSchema = z.enum(['draft', 'running', 'waiting', 'paused', 'done', 'error'])
const TaskModeSchema = z.enum(['chat', 'cowork'])
const PermissionModeSchema = z.enum(['plan', 'manual', 'auto', 'skip'])
const AgentRoleSchema = z.enum(['executor', 'researcher', 'viewer', 'custom'])
const ArtifactKindSchema = z.enum([
  'document',
  'spreadsheet',
  'presentation',
  'pdf',
  'image',
  'audio',
  'video',
  'archive',
  'notebook',
  'text',
  'code',
  'other'
])
const PlanStatusSchema = z.enum(['pending', 'active', 'done'])
const SubagentRoleSchema = z.enum([
  'research',
  'verify',
  'analyze',
  'lead',
  'engineering',
  'security',
  'finance',
  'legal',
  'product',
  'operations',
  'design'
])
const RiskSchema = z.enum(['low', 'medium', 'high'])
const ThreadIdSchema = z.custom<AgUiThreadId>(
  (value) =>
    typeof value === 'string' &&
    /^task:.+/.test(value) &&
    value.length <= AGUI_LIMITS.maxIdChars,
  { message: 'A thread id is task:<taskId>.' }
)
const RunIdSchema = z.custom<AgUiRunId>(
  (value) =>
    typeof value === 'string' &&
    /^run:.+/.test(value) &&
    value.length <= AGUI_LIMITS.maxIdChars,
  { message: 'A run id is run:<taskId>[:<generation>].' }
)

const jsonValue: z.ZodType<AgUiJsonValue> = z.lazy(() =>
  z.union([
    z.string().max(AGUI_LIMITS.maxLongTextChars),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue).max(AGUI_LIMITS.maxRedactedItems),
    z.record(z.string().max(128), jsonValue)
  ])
)

/* ── state views ───────────────────────────────────────────────────────────── */

const AgUiTaskViewSchema = z.object({
  id,
  title: shortText,
  status: TaskStatusSchema,
  mode: TaskModeSchema,
  permissionMode: PermissionModeSchema,
  planReturnMode: PermissionModeSchema.optional(),
  agentRole: AgentRoleSchema.optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
  labels: z.array(z.string().max(64)).max(20).optional(),
  error: shortText.optional(),
  stop: z.object({ reason: shortText, at: stamp }).optional(),
  usage: z.object({ input: count, output: count, total: count }).optional(),
  createdAt: stamp,
  updatedAt: stamp,
  completedAt: stamp.optional()
})

const AgUiPlanItemViewSchema = z.object({
  id,
  text: summaryText,
  status: PlanStatusSchema
})

const AgUiArtifactViewSchema = z.object({
  id,
  name: shortText,
  kind: ArtifactKindSchema,
  mimeType: shortText.optional(),
  size: count,
  createdAt: stamp,
  messageId: id.optional()
})

const AgUiBrowserViewSchema = z.object({
  url: longText,
  title: shortText,
  open: z.boolean().optional(),
  loading: z.boolean().optional(),
  canGoBack: z.boolean().optional(),
  canGoForward: z.boolean().optional(),
  embedded: z.boolean().optional(),
  ownerLabel: z.string().max(128).optional(),
  lastAction: shortText.optional(),
  updatedAt: stamp
})

const AgUiSubagentViewSchema = z.object({
  id,
  taskId: id,
  role: SubagentRoleSchema,
  status: z.enum(['running', 'completed', 'failed', 'cancelled']),
  startedAt: stamp,
  endedAt: stamp.optional(),
  instruction: z.string().max(AGUI_LIMITS.maxInstructionChars).optional(),
  error: summaryText.optional(),
  summary: summaryText.optional(),
  findings: count.optional(),
  artifacts: count.optional(),
  turns: count.optional(),
  permissions: z
    .object({
      categories: z.array(z.string().max(128)).max(50),
      withheldCategories: z.array(z.string().max(128)).max(50),
      grantedTools: z.array(z.string().max(128)).max(50),
      folders: count,
      inheritedGrants: count
    })
    .optional()
})

const AgUiApprovalViewSchema = z.object({
  id,
  taskId: id,
  tool: z.string().min(1).max(128),
  title: shortText,
  summary: summaryText,
  risk: RiskSchema,
  allowAlways: z.boolean(),
  options: z.array(shortText).max(AGUI_LIMITS.maxApprovalOptions).optional(),
  expiresAt: stamp.optional(),
  actionClass: z.string().max(128).optional(),
  actionLabel: shortText.optional(),
  fingerprint: z.string().max(256).optional(),
  createdAt: stamp,
  review: z
    .union([
      z.object({
        kind: z.literal('diff'),
        added: count,
        removed: count,
        truncated: z.boolean()
      }),
      z.object({ kind: z.enum(['library-page', 'outgoing']) })
    ])
    .optional(),
  escalation: z
    .object({
      requiredRole: z.string().max(128),
      dualApproval: z.boolean(),
      requiredApprovers: count,
      state: z.enum(['pending', 'approved', 'denied']),
      reason: summaryText
    })
    .optional()
})

export const AgUiStateSchema = z.object({
  schemaVersion: z.literal(1),
  task: AgUiTaskViewSchema.nullable(),
  plan: z.array(AgUiPlanItemViewSchema).max(500),
  artifacts: z.record(id, AgUiArtifactViewSchema),
  browser: AgUiBrowserViewSchema.nullable(),
  subagents: z.record(id, AgUiSubagentViewSchema),
  approvals: z.record(id, AgUiApprovalViewSchema)
})

/* ── outbound events ──────────────────────────────────────────────────────── */

const AgUiInterruptSchema = z.object({
  id,
  reason: z.string().min(1).max(128),
  message: shortText.optional(),
  toolCallId: id.optional(),
  responseSchema: jsonValue.optional(),
  expiresAt: stamp.optional(),
  metadata: z.record(z.string().max(128), jsonValue).optional()
})

const AgUiRunOutcomeSchema = z.union([
  z.object({ type: z.literal('success') }),
  z.object({
    type: z.literal('interrupt'),
    interrupts: z.array(AgUiInterruptSchema).min(1).max(16)
  })
])

const JsonPatchOperationSchema = z.union([
  z.object({
    op: z.enum(['add', 'replace']),
    path: z.string().min(1).max(2048),
    value: z.unknown()
  }),
  z.object({ op: z.literal('remove'), path: z.string().min(1).max(2048) })
])

const StandardEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('RUN_STARTED'),
    threadId: ThreadIdSchema,
    runId: RunIdSchema,
    protocolVersion: z.literal('1.0').optional()
  }),
  z.object({
    type: z.literal('RUN_FINISHED'),
    threadId: ThreadIdSchema,
    runId: RunIdSchema,
    result: jsonValue.optional(),
    outcome: AgUiRunOutcomeSchema.optional()
  }),
  z.object({
    type: z.literal('RUN_ERROR'),
    message: longText,
    code: z.string().max(128).optional()
  }),
  z.object({
    type: z.literal('TEXT_MESSAGE_START'),
    messageId: id,
    role: z.literal('assistant').optional()
  }),
  z.object({
    type: z.literal('TEXT_MESSAGE_CONTENT'),
    messageId: id,
    delta: longText
  }),
  z.object({ type: z.literal('TEXT_MESSAGE_END'), messageId: id }),
  z.object({ type: z.literal('REASONING_START'), messageId: id }),
  z.object({
    type: z.literal('REASONING_MESSAGE_START'),
    messageId: id,
    role: z.literal('reasoning')
  }),
  z.object({
    type: z.literal('REASONING_MESSAGE_CONTENT'),
    messageId: id,
    delta: longText
  }),
  z.object({ type: z.literal('REASONING_MESSAGE_END'), messageId: id }),
  z.object({ type: z.literal('REASONING_END'), messageId: id }),
  z.object({
    type: z.literal('TOOL_CALL_START'),
    toolCallId: id,
    toolCallName: z.string().min(1).max(128),
    parentMessageId: id.optional()
  }),
  z.object({
    type: z.literal('TOOL_CALL_ARGS'),
    toolCallId: id,
    delta: z.string().max(AGUI_LIMITS.maxToolArgsChars)
  }),
  z.object({ type: z.literal('TOOL_CALL_END'), toolCallId: id }),
  z.object({
    type: z.literal('TOOL_CALL_RESULT'),
    messageId: id,
    toolCallId: id,
    content: z.string().max(AGUI_LIMITS.maxToolResultChars),
    role: z.literal('tool').optional()
  }),
  z.object({ type: z.literal('STATE_SNAPSHOT'), snapshot: AgUiStateSchema }),
  z.object({ type: z.literal('STATE_DELTA'), delta: z.array(JsonPatchOperationSchema).max(500) })
])

const CustomEventSchema = z.discriminatedUnion('name', [
  z.object({
    type: z.literal('CUSTOM'),
    name: z.literal('selfimpulse.approval_request'),
    value: z.object({ approval: AgUiApprovalViewSchema, interrupt: AgUiInterruptSchema })
  }),
  z.object({
    type: z.literal('CUSTOM'),
    name: z.literal('selfimpulse.toast'),
    value: z.object({
      level: z.enum(['info', 'success', 'error']),
      message: shortText,
      taskId: id.optional()
    })
  }),
  z.object({
    type: z.literal('CUSTOM'),
    name: z.literal('selfimpulse.a2ui'),
    /* The A2UI message is validated by the A2UI processor in the renderer;
       the bridge only guarantees it is a JSON object within the event size
       cap. */
    value: z.object({ message: z.record(z.string(), z.unknown()) }).strict()
  })
])

export const AgUiEventSchema = z.union([StandardEventSchema, CustomEventSchema])

/* ── inbound commands ────────────────────────────────────────────────────── */

export const AGUI_COMMAND_TYPES = [
  'RUN_INPUT',
  'SEND_MESSAGE',
  'STEER',
  'A2UI_ACTION',
  'RESOLVE_APPROVAL',
  'RESOLVE_INTERRUPT',
  'CANCEL',
  'RESUME',
  'RETRY',
  'SET_STATE'
] as const

export type AgUiCommandType = (typeof AGUI_COMMAND_TYPES)[number]

const AgUiMessageSchema = z.object({
  id: z.string().max(AGUI_LIMITS.maxIdChars).optional(),
  role: z.enum(['user', 'assistant', 'system', 'tool', 'developer']),
  content: z.string().max(AGUI_LIMITS.maxCommandTextChars)
})

const AgUiResumeEntrySchema = z.object({
  interruptId: z.string().min(1).max(AGUI_LIMITS.maxIdChars),
  status: z.enum(['resolved', 'cancelled']),
  payload: z.unknown().optional()
})

const statePatchShape = {
  mode: TaskModeSchema.optional(),
  permissionMode: PermissionModeSchema.optional(),
  providerId: id.optional(),
  model: id.optional(),
  title: z.string().min(1).max(AGUI_LIMITS.maxShortTextChars).optional()
}

export const AgUiStatePatchSchema = z.object(statePatchShape)
const AgUiStatePatchStrictSchema = z.object(statePatchShape).strict()

const AgUiRunAgentInputSchema = z.object({
  threadId: z.string().min(1).max(AGUI_LIMITS.maxIdChars),
  runId: z.string().max(AGUI_LIMITS.maxIdChars).optional(),
  messages: z.array(AgUiMessageSchema).max(AGUI_LIMITS.maxRunInputMessages).optional(),
  state: z.record(z.string(), z.unknown()).optional(),
  resume: z.array(AgUiResumeEntrySchema).max(AGUI_LIMITS.maxResumeEntries).optional(),
  forwardedProps: z.record(z.string(), z.unknown()).optional()
})

/* The action a rendered A2UI surface sends back. The context is the form data
   the agent asked for; it is bounded by the command size cap and redacted and
   truncated again when it becomes agent text (`formatA2uiActionText`). */
const A2uiActionEnvelopeSchema = z
  .object({
    version: z.literal('1.0'),
    action: z
      .object({
        name: z.string().min(1).max(128),
        surfaceId: z.string().min(1).max(AGUI_LIMITS.maxIdChars),
        sourceComponentId: z.string().min(1).max(AGUI_LIMITS.maxIdChars),
        timestamp: z.string().min(1).max(64),
        context: z.record(z.string(), z.unknown()),
        userMessage: z.string().max(AGUI_LIMITS.maxShortTextChars).optional()
      })
      .strict()
  })
  .strict()

export const AgUiClientCommandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('RUN_INPUT'), input: AgUiRunAgentInputSchema }),
  z.object({ type: z.literal('SEND_MESSAGE'), taskId: id, text: commandText }).strict(),
  z.object({ type: z.literal('STEER'), taskId: id, text: commandText }).strict(),
  z
    .object({
      type: z.literal('A2UI_ACTION'),
      taskId: id,
      action: A2uiActionEnvelopeSchema
    })
    .strict(),
  z
    .object({
      type: z.literal('RESOLVE_APPROVAL'),
      approvalId: id,
      approved: z.boolean(),
      always: z.boolean().optional(),
      answer: z.string().min(1).max(AGUI_LIMITS.maxCommandTextChars).optional()
    })
    .strict(),
  z
    .object({
      type: z.literal('RESOLVE_INTERRUPT'),
      interruptId: z.string().min(1).max(AGUI_LIMITS.maxIdChars),
      status: z.enum(['resolved', 'cancelled']),
      payload: z.unknown().optional()
    })
    .strict(),
  z.object({ type: z.literal('CANCEL'), taskId: id }).strict(),
  z.object({ type: z.literal('RESUME'), taskId: id }).strict(),
  z.object({ type: z.literal('RETRY'), taskId: id }).strict(),
  z.object({ type: z.literal('SET_STATE'), taskId: id, patch: AgUiStatePatchStrictSchema }).strict()
])

/* ── parse / encode ──────────────────────────────────────────────────────── */

export type AgUiCommandParse =
  | { ok: true; command: AgUiClientCommand }
  | { ok: false; error: AgUiBridgeError }

export type AgUiEventDecode =
  | { ok: true; event: AgUiEvent }
  | { ok: false; error: AgUiBridgeError }

export type AgUiEncodeResult = { ok: true; data: string } | { ok: false; error: AgUiBridgeError }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function issuesOf(error: z.ZodError): Array<{ path: string; message: string }> {
  return error.issues.slice(0, 20).map((issue) => ({
    path: issue.path.map(String).join('.').slice(0, 200),
    message: truncate(issue.message, 200)
  }))
}

/** Validate one inbound command envelope. Never echoes the offending value. */
export function parseAgUiCommand(raw: unknown): AgUiCommandParse {
  if (!isRecord(raw)) {
    return {
      ok: false,
      error: { code: 'agui/malformed-envelope', message: 'An AG-UI command must be a JSON object.' }
    }
  }
  const bytes = jsonByteLength(raw)
  if (bytes === null) {
    return {
      ok: false,
      error: { code: 'agui/malformed-envelope', message: 'The command is not JSON-serializable.' }
    }
  }
  if (bytes > AGUI_LIMITS.maxCommandBytes) {
    return {
      ok: false,
      error: {
        code: 'agui/envelope-too-large',
        message: `The command is ${bytes} bytes; the limit is ${AGUI_LIMITS.maxCommandBytes}.`
      }
    }
  }
  const type = raw.type
  if (typeof type !== 'string') {
    return {
      ok: false,
      error: { code: 'agui/malformed-envelope', message: 'The command has no string `type`.' }
    }
  }
  if (!(AGUI_COMMAND_TYPES as readonly string[]).includes(type)) {
    return {
      ok: false,
      error: {
        code: 'agui/unknown-command',
        message: `Unknown AG-UI command type: ${truncate(type, 80)}`
      }
    }
  }
  const parsed = AgUiClientCommandSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'agui/invalid-command',
        message: `The ${type} command is malformed.`,
        issues: issuesOf(parsed.error)
      }
    }
  }
  return { ok: true, command: parsed.data }
}

/** Validate one outbound event and serialize it, refusing anything oversized. */
export function encodeAgUiEvent(event: AgUiEvent): AgUiEncodeResult {
  const parsed = AgUiEventSchema.safeParse(event)
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'agui/invalid-event',
        message: 'The event does not match the AG-UI wire schema.',
        issues: issuesOf(parsed.error)
      }
    }
  }
  const bytes = jsonByteLength(parsed.data)
  if (bytes === null) {
    return {
      ok: false,
      error: { code: 'agui/malformed-envelope', message: 'The event is not JSON-serializable.' }
    }
  }
  if (bytes > AGUI_LIMITS.maxEventBytes) {
    return {
      ok: false,
      error: {
        code: 'agui/event-too-large',
        message: `The event is ${bytes} bytes; the limit is ${AGUI_LIMITS.maxEventBytes}.`
      }
    }
  }
  return { ok: true, data: JSON.stringify(parsed.data) }
}

/** Read one event off a transport, for a client or for a test. */
export function decodeAgUiEvent(data: string): AgUiEventDecode {
  if (data.length > AGUI_LIMITS.maxEventBytes) {
    return {
      ok: false,
      error: { code: 'agui/event-too-large', message: `The event text exceeds ${AGUI_LIMITS.maxEventBytes} bytes.` }
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(data)
  } catch {
    return {
      ok: false,
      error: { code: 'agui/malformed-envelope', message: 'The event is not valid JSON.' }
    }
  }
  const parsed = AgUiEventSchema.safeParse(raw)
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: 'agui/invalid-event',
        message: 'The event does not match the AG-UI wire schema.',
        issues: issuesOf(parsed.error)
      }
    }
  }
  return { ok: true, event: parsed.data }
}
