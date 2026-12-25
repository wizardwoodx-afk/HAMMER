/**
 * SelfImpulse — Zod schemas shared by main and renderer.
 *
 * The renderer never trusts structure: every payload crossing the IPC bridge
 * is parsed with these schemas on both sides.
 */
import { z } from 'zod'
import { ERROR_CODES } from './errors'

export const zId = (prefix: string): z.ZodType<string> =>
  z.string().regex(new RegExp(`^${prefix}_[0-9a-z]{10,32}$`), `expected ${prefix}_ id`)

export const zIsoDate = z.string().datetime({ offset: true })

export const zErrorCode = z.enum(ERROR_CODES)

export const zJson: z.ZodType<unknown> = z.lazy(() =>
  z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(zJson), z.record(z.string(), zJson)])
)

export const zSerializedError: z.ZodType<import('./errors').SerializedError> = z.lazy(() =>
  z.object({
    code: zErrorCode,
    message: z.string(),
    details: z.record(z.string(), zJson).optional(),
    retryable: z.boolean(),
    requiresUserAction: z.boolean(),
    cause: zSerializedError.optional()
  })
)


export const zRole = z.enum([
  'principal',
  'lead',
  'engineer',
  'researcher',
  'writer',
  'designer',
  'analyst',
  'operator',
  'reviewer',
  'coordinator',
  'specialist'
])

export const zCoworkerLifecycle = z.enum([
  'draft',
  'pending_approval',
  'provisioning',
  'active',
  'paused',
  'retiring',
  'retired'
])

export const zCoworkerStatus = z.enum(['offline', 'idle', 'busy', 'waiting', 'blocked'])

export const zProviderId = z.enum(['anthropic', 'openai', 'google', 'mistral'])

export const zReasoningEffort = z.enum(['minimal', 'low', 'medium', 'high'])

export const zMoneyMicros = z.number().int().nonnegative()

export const zCoworkerSummary = z.object({
  id: zId('cwk'),
  name: z.string().min(1).max(64),
  role: zRole,
  title: z.string().max(96),
  reportsTo: zId('cwk').nullable(),
  provider: zProviderId,
  model: z.string().min(1),
  backupModels: z.array(z.object({ provider: zProviderId, model: z.string() })).max(4),
  lifecycle: zCoworkerLifecycle,
  status: zCoworkerStatus,
  accentHue: z.number().int().min(0).max(360),
  glyph: z.string().max(4),
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
  budgetMonthlyMicros: zMoneyMicros,
  spentMonthMicros: zMoneyMicros
})

export const zMessageRole = z.enum(['system', 'user', 'coworker', 'tool', 'assistant'])

export const zTranscriptItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), text: z.string() }),
  z.object({ kind: z.literal('thought'), text: z.string(), effort: zReasoningEffort.optional() }),
  z.object({
    kind: z.literal('tool-call'),
    callId: zId('tc'),
    tool: z.string(),
    args: zJson,
    risk: z.enum(['read', 'write', 'destructive'])
  }),
  z.object({
    kind: z.literal('tool-result'),
    callId: zId('tc'),
    ok: z.boolean(),
    summary: z.string(),
    content: z.array(
      z.discriminatedUnion('type', [
        z.object({ type: z.literal('text'), text: z.string() }),
        z.object({ type: z.literal('image'), artifactId: zId('art') }),
        z.object({ type: z.literal('json'), json: zJson })
      ])
    )
  }),
  z.object({ kind: z.literal('image'), artifactId: zId('art') }),
  z.object({ kind: z.literal('file'), artifactId: zId('art'), path: z.string() }),
  z.object({
    kind: z.literal('delegation'),
    taskId: zId('tsk'),
    to: zId('cwk'),
    instruction: z.string()
  }),
  z.object({ kind: z.literal('notice'), code: z.string(), text: z.string() })
])

export const zTurnStatus = z.enum(['pending', 'streaming', 'running_tools', 'finishing', 'completed', 'failed', 'cancelled', 'interrupted'])

export const zUsage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  costMicros: zMoneyMicros
})

export const zMessage = z.object({
  id: zId('msg'),
  sessionId: zId('ses'),
  turnId: zId('trn').nullable(),
  role: zMessageRole,
  authorCoworkerId: zId('cwk').nullable(),
  createdAt: zIsoDate,
  items: z.array(zTranscriptItem)
})

export const zSession = z.object({
  id: zId('ses'),
  coworkerId: zId('cwk'),
  title: z.string(),
  lane: z.enum(['main', 'task', 'channel', 'routine']),
  parentSessionId: zId('ses').nullable(),
  createdAt: zIsoDate,
  updatedAt: zIsoDate,
  contextUsedTokens: z.number().int().nonnegative(),
  contextWindowTokens: z.number().int().positive(),
  messageCount: z.number().int().nonnegative()
})

export const zDelivery = z.object({
  id: zId('dlv'),
  sessionId: zId('ses'),
  lane: z.string(),
  senderKind: z.enum(['human', 'coworker', 'channel', 'trigger', 'routine']),
  senderId: z.string().nullable(),
  status: z.enum(['queued', 'starting', 'running', 'completed', 'failed', 'interrupted', 'cancelled']),
  attempts: z.number().int().nonnegative(),
  queuedAt: zIsoDate,
  startedAt: zIsoDate.nullable(),
  finishedAt: zIsoDate.nullable(),
  promptPreview: z.string().max(280)
})

export const zWakeRequest = z.object({
  id: zId('wak'),
  coworkerId: zId('cwk'),
  source: z.enum(['channel', 'trigger', 'delegation', 'routine', 'human', 'system']),
  reason: z.string().max(280),
  idempotencyKey: z.string().min(8).max(128),
  coalescedCount: z.number().int().nonnegative(),
  createdAt: zIsoDate
})

export const zConnectorKind = z.enum([
  'slack',
  'discord',
  'telegram',
  'whatsapp',
  'matrix',
  'google',
  'microsoft'
])

export const zChannelEnvelope = z.object({
  id: zId('env'),
  connector: zConnectorKind,
  externalRoomId: z.string(),
  externalMessageId: z.string(),
  authorExternalId: z.string(),
  authorHandle: z.string(),
  body: z.string(),
  attachments: z.array(z.object({ name: z.string(), artifactId: zId('art') })),
  receivedAt: zIsoDate
})

export const zOutboundReceipt = z.object({
  envelopeId: zId('env'),
  connector: zConnectorKind,
  externalMessageId: z.string().nullable(),
  deliveredAt: zIsoDate.nullable(),
  error: zSerializedError.nullable()
})

export const zBudgetScope = z.object({
  kind: z.enum(['company', 'coworker', 'session', 'project']),
  id: z.string().nullable()
})

export const zBudgetPolicy = z.object({
  id: z.string(),
  scope: zBudgetScope,
  amountMicros: zMoneyMicros,
  window: z.enum(['per_run', 'daily', 'weekly', 'monthly']),
  hardStop: z.boolean(),
  warnAtPercent: z.number().int().min(1).max(100),
  enforcementVersion: z.number().int().nonnegative(),
  enforcementDeliveredVersion: z.number().int().nonnegative()
})

export const zReservation = z.object({
  id: zId('res'),
  scope: zBudgetScope,
  amountMicros: zMoneyMicros,
  state: z.enum(['held', 'committed', 'released', 'stolen']),
  runId: zId('run'),
  heldAt: zIsoDate,
  releasedAt: zIsoDate.nullable()
})

export const zPermissionRule = z.object({
  pattern: z.string().min(1).max(256),
  effect: z.enum(['allow', 'ask', 'deny'])
})

export const zToolPolicy = z.object({
  tool: z.string(),
  effect: z.enum(['allow', 'ask', 'deny']),
  argumentFilters: z.array(z.object({ argument: z.string(), pattern: z.string() })),
  riskCeiling: z.enum(['read', 'write', 'destructive'])
})

export const zApprovalType = z.enum([
  'hire_coworker',
  'tool_action',
  'budget_override',
  'policy_change',
  'retire_coworker',
  'external_access'
])

export const zApproval = z.object({
  id: zId('apv'),
  type: zApprovalType,
  payload: zJson,
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled', 'revision_requested']),
  requestedBy: zId('cwk').nullable(),
  requestedAt: zIsoDate,
  resolvedAt: zIsoDate.nullable(),
  resolvedBy: z.string().nullable(),
  summary: z.string().max(280)
})

export const zReceiptKind = z.enum([
  'turn_completed',
  'tool_executed',
  'message_sent',
  'delegation_created',
  'budget_charged',
  'artifact_written',
  'policy_decision',
  'coworker_hired',
  'coworker_retired',
  'channel_delivered',
  'approval_resolved'
])

export const zReceipt = z.object({
  id: zId('rct'),
  chainId: zId('chn'),
  seq: z.number().int().nonnegative(),
  kind: zReceiptKind,
  actor: z.object({ kind: z.enum(['human', 'coworker', 'system']), id: z.string().nullable() }),
  subject: z.string(),
  payload: zJson,
  policyVersion: z.number().int().nonnegative(),
  previousHash: z.string().length(64),
  bodyHash: z.string().length(64),
  signature: z.string().min(64),
  signedByKeyId: zId('key'),
  signedAt: zIsoDate
})

export const zArtifact = z.object({
  id: zId('art'),
  sha256: z.string().length(64),
  bytes: z.number().int().nonnegative(),
  mediaType: z.string(),
  path: z.string(),
  createdAt: zIsoDate,
  createdByRun: zId('run').nullable()
})

export const zRoutineSpec = z.object({
  id: zId('rt'),
  coworkerId: zId('cwk'),
  name: z.string().min(1).max(96),
  cron: z.string().min(9).max(64),
  timezone: z.string().min(2).max(64),
  instruction: z.string().min(1),
  enabled: z.boolean(),
  lastRunAt: zIsoDate.nullable(),
  nextRunAt: zIsoDate.nullable()
})

export const zConnectorStatus = z.object({
  kind: zConnectorKind,
  state: z.enum(['disconnected', 'connecting', 'connected', 'error', 'disabled']),
  identityHandle: z.string().nullable(),
  error: zSerializedError.nullable(),
  lastEventAt: zIsoDate.nullable()
})

export type SerializedErrorShape = z.infer<typeof zSerializedError>
export type ApprovalType = z.infer<typeof zApprovalType>
export type Role = z.infer<typeof zRole>
export type CoworkerLifecycle = z.infer<typeof zCoworkerLifecycle>
export type CoworkerStatus = z.infer<typeof zCoworkerStatus>
export type ProviderId = z.infer<typeof zProviderId>
export type CoworkerSummary = z.infer<typeof zCoworkerSummary>
export type MessageRole = z.infer<typeof zMessageRole>
export type TranscriptItem = z.infer<typeof zTranscriptItem>
export type Message = z.infer<typeof zMessage>
export type Session = z.infer<typeof zSession>
export type Delivery = z.infer<typeof zDelivery>
export type WakeRequest = z.infer<typeof zWakeRequest>
export type ConnectorKind = z.infer<typeof zConnectorKind>
export type ChannelEnvelope = z.infer<typeof zChannelEnvelope>
export type OutboundReceipt = z.infer<typeof zOutboundReceipt>
export type BudgetPolicy = z.infer<typeof zBudgetPolicy>
export type Reservation = z.infer<typeof zReservation>
export type PermissionRule = z.infer<typeof zPermissionRule>
export type ToolPolicy = z.infer<typeof zToolPolicy>
export type Approval = z.infer<typeof zApproval>
export type Receipt = z.infer<typeof zReceipt>
export type Artifact = z.infer<typeof zArtifact>
export type RoutineSpec = z.infer<typeof zRoutineSpec>
export type ConnectorStatus = z.infer<typeof zConnectorStatus>
export type SerializedErrorZ = z.infer<typeof zSerializedError>
