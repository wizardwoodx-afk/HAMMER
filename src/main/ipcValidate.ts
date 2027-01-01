// IPC Security Validation Middleware
// Schemas for renderer-supplied input, and `handleValidated` for registering a
// handler that cannot be wired without one.
//
// Scope, stated accurately: this module parses arguments for the channels
// registered through `handleValidated` / `handleTrustedValidated`. It is NOT the
// whole boundary, and the comment that claimed it was "untrue when written" was
// right. The rest is enforced one level down, by `installIpcBoundary()` in
// `ipcBoundary.ts`, which takes over `ipcMain.handle` before any registration so
// every channel — this file's or a raw one — must be a declared catalog member,
// must come from the app's own main frame, and must either parse its arguments
// here, carry a positional schema in `ipcArgSchemas.ts`, or be listed there as
// self-validated with a reason. `ipcBoundarySurface.test.ts` fails the build when
// a raw registration is none of those, so the claim cannot rot into a lie.
// Treats every IPC argument as untrusted until proven otherwise.
//
// Every schema mirrors a trusted contract in `@shared/types`, and the mirror is
// checked at compile time at the bottom of this file. A schema can therefore
// neither drift into a loose shape that hands `Record<string, unknown>` or an
// illegal `null` to a handler, nor tighten past what the shipped renderer
// legitimately sends.

import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { assertTrustedMainFrame } from './ipcTrust'
export { assertTrustedMainFrame }
import { EngineIdSchema } from '@shared/engines'
import { REACTION_EMOJI_MAX_LENGTH, REACTION_SET_LIMIT } from '@shared/reactionSet'
import { DESK_CLEARABLE, DESK_KINDS } from '@shared/desk'
import { REACTION_QUICK_SLOTS, TEAMMATE_AVATAR_FACE, TEAMMATE_AVATAR_GLYPHS } from '@shared/types'
import type {
  AgentRole,
  ApprovalDecision,
  AttachmentRef,
  BranchTaskInput,
  DurableApproveInput,
  DurableCancelRunInput,
  DurableFreezeScheduleInput,
  DurableHaltMutationsInput,
  DurableListRunsInput,
  DurablePauseRunInput,
  DurableRejectInput,
  EngineDeleteMemoryInput,
  EngineListMemoryInput,
  EngineMemoryStatsInput,
  EngineSearchMemoryInput,
  EngineWriteMemoryInput,
  LibraryPageInput,
  ProactiveSwarmAcceptProposalInput,
  ProactiveSwarmDismissProposalInput,
  ProactiveSwarmListProposalsInput,
  ProactiveSwarmListSpawnsInput,
  ProactiveSwarmSetModeInput,
  LibraryPagePatch,
  AuthConnectInput,
  CothinkCapabilitiesRequest,
  CothinkCapabilitiesSnapshot,
  ChannelInput,
  ConnectorsInput,
  CancelSteerInput,
  CreateScheduleInput,
  CreateTaskInput,
  DeleteMessageInput,
  EditMessageInput,
  EngineEvalRunView,
  EngineEvalRunsInput,
  EngineErrorView,
  EngineKnowledgeHitView,
  EngineKnowledgeSearchInput,
  EngineMissionProgressInput,
  EngineMissionProgressView,
  EngineOpsReportView,
  EngineQueueDepthView,
  EngineReliabilityHealthInput,
  EngineReliabilityHealthView,
  EngineResult,
  EngineWorkflowDefView,
  EngineWorkflowListInput,
  EngineWorkflowListView,
  EngineWorkflowRunView,
  GovernanceSettings,
  KnowledgeDecisionInput,
  KubernisSeverity,
  McpServerConfig,
  MemoryInput,
  MessageFeedbackInput,
  MessageReactionInput,
  PastedImageInput,
  PermissionMode,
  ProviderInput,
  SecureMemoryAddInput,
  SecureMemoryUpdateInput,
  SendMessageInput,
  SettingsPatch,
  SkillDraft,
  TableGoalInput,
  TableProposalInput,
  TaskCompactInput,
  TaskMode,
  TeammateCreateInput,
  TeammateUpdateInput,
  UpdateTaskInput,
  WebSearchOutcome
} from '@shared/types'
import type { HandsOffAmendInput } from '@shared/handsOff'
import type { CothinkInvokeRequest } from '@shared/cothink'
import { CothinkSystemsRequestSchema } from '@shared/cothinkSchemas'
// The systems contract lives in shared/cothinkSchemas.ts: the request and response
// schemas are the trusted definition, so this module references them instead
// of keeping a second copy that could drift.
export { CothinkSystemsResponseSchema } from '@shared/cothinkSchemas'
import type { EngineStatus, BrowserSearchResult } from '@shared/browserChannels'
import type { AnyDocsCrawlOptions, AnyDocsScrapeOptions } from './services/anydocs'

// ── Compile-time mirror helpers ────────────────────────────────────────────

/**
 * Fails the build unless `A` and `B` are mutually assignable. The tuple wrappers
 * keep the conditional non-distributive, so a union like `PermissionMode` is
 * compared as a whole instead of member by member.
 */
type Exactly<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
type Assert<T extends true> = T

/**
 * Ids main hands out are `<prefix>_<uuid>` (`newId` in `util.ts`) and the
 * renderer also uses bare `crypto.randomUUID()` values. A `.uuid()` check would
 * have rejected every task id the app actually creates, so ids that never reach
 * a filesystem path are only bounded here.
 */
const OpaqueIdSchema = z.string().min(1).max(255)

/**
 * Task ids are joined straight into the task workspace path (`paths.ts`
 * `taskWorkspace`), so this one does pin the character set: no separators, no
 * `..`, no absolute path. It still accepts the `task_<uuid>` form `newId` emits.
 */
const TaskIdSchema = z.string().regex(/^[\w-]{1,64}_[0-9a-fA-F-]{36}$/, 'Expected a task id')

const PermissionModeSchema = z.enum(['plan', 'manual', 'auto', 'skip'])
const TaskModeSchema = z.enum(['chat', 'cowork'])
const AgentRoleSchema = z.enum(['executor', 'researcher', 'viewer', 'custom'])
const ProviderKindSchema = z.enum(['anthropic', 'openai', 'compatible'])

const AttachmentRefSchema = z.object({
  id: OpaqueIdSchema,
  name: z.string().min(1).max(255),
  path: z.string().min(1).max(4096),
  relPath: z.string().max(4096).optional(),
  /** Display metadata only; the real per-file gates live in `agent/multimodal.ts`. */
  size: z.number().nonnegative().optional(),
  mimeType: z.string().max(200).optional(),
  previewDataUrl: z.string().max(4_000_000).optional()
})

/**
 * Mirrors `CreateTaskInput`. `objective` may be empty, because a first message
 * that carries only an attachment still opens a task and `store.createTask`
 * falls back to "New task". Optional strings stay optional and never nullable:
 * `store` reads `undefined` as "unchanged" and has no branch for `null`.
 */
const CreateTaskInputSchema = z.object({
  title: z.string().max(500).optional(),
  objective: z.string().max(200_000),
  mode: TaskModeSchema,
  engineId: EngineIdSchema.optional(),
  providerId: OpaqueIdSchema.optional(),
  model: z.string().max(300).optional(),
  permissionMode: PermissionModeSchema,
  folders: z.array(z.string().min(1).max(4096)).max(20).optional(),
  agentRole: AgentRoleSchema.optional(),
  agentId: OpaqueIdSchema.optional()
})

/** An empty `text` is legal when the message carries attachments. */
const SendMessageInputSchema = z.object({
  taskId: TaskIdSchema,
  text: z.string().max(200_000),
  attachments: z.array(AttachmentRefSchema).max(50).optional(),
  agentId: OpaqueIdSchema.optional()
})

const EditMessageInputSchema = z.object({
  taskId: TaskIdSchema,
  messageId: z.string().min(1).max(255),
  content: z.string().min(1).max(200_000)
})

const DeleteMessageInputSchema = z.object({
  taskId: TaskIdSchema,
  messageId: z.string().min(1).max(255)
})

const CancelSteerInputSchema = z.object({
  taskId: TaskIdSchema,
  messageId: z.string().min(1).max(255)
})

const UpdateTaskInputSchema = z.object({
  taskId: TaskIdSchema,
  mode: TaskModeSchema.optional(),
  engineId: EngineIdSchema.optional(),
  permissionMode: PermissionModeSchema.optional(),
  providerId: OpaqueIdSchema.optional(),
  model: z.string().max(300).optional(),
  title: z.string().max(500).optional(),
  agentRole: AgentRoleSchema.optional()
})

const TaskCompactInputSchema = z.object({
  taskId: TaskIdSchema,
  force: z.boolean().optional(),
  keepTailCount: z.number().int().min(1).max(100).optional()
})

const MessageReactionInputSchema = z.object({
  taskId: TaskIdSchema,
  messageId: z.string().min(1).max(255),
  /* one emoji cluster: the grapheme check lives in the store, the bound here
     keeps a lone code unit from being cut out of a real ZWJ sequence */
  emoji: z.string().min(1).max(REACTION_EMOJI_MAX_LENGTH)
})

const ReactionSetSaveSchema = z.object({
  reactions: z
    .array(z.string().min(1).max(REACTION_EMOJI_MAX_LENGTH))
    .max(REACTION_SET_LIMIT),
  quick: z.array(z.string().min(1).max(REACTION_EMOJI_MAX_LENGTH)).max(REACTION_QUICK_SLOTS)
})

const MessageFeedbackInputSchema = z.object({
  taskId: TaskIdSchema,
  messageId: z.string().min(1).max(255),
  vote: z.union([z.literal('up'), z.literal('down'), z.null()]),
  note: z.string().max(1000).optional()
})

const ApprovalDecisionSchema = z.object({
  id: z.string().min(1).max(255),
  approved: z.boolean(),
  always: z.boolean().optional(),
  answer: z.string().max(10_000).optional(),
  approverId: z.string().trim().min(1).max(255).optional(),
  role: z.enum(['admin', 'security_officer', 'lead_engineer']).optional()
})

const MemoryInputSchema = z.object({
  text: z.string().min(1).max(10_000),
  scope: z.enum(['global', 'workspace']).optional(),
  scopeRef: z.string().max(4096).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  retentionDays: z.number().int().min(1).max(3650).optional()
})

/** What `saveSettings` folds into the connectors secret/toolkit list. */
const ConnectorsInputSchema = z.object({
  apiKey: z.string().max(4096).optional(),
  removeKey: z.boolean().optional(),
  enabled: z.boolean().optional(),
  toolkits: z.array(z.string().max(200)).max(500).optional(),
  userId: z.string().max(200).optional()
})

/**
 * What `store.mergeProvider` consumes. `models` may be empty so the user can
 * edit a provider that has not discovered its models yet.
 */
const ProviderInputSchema = z.object({
  id: OpaqueIdSchema.optional(),
  name: z.string().min(1).max(200),
  kind: ProviderKindSchema,
  baseUrl: z.string().max(2048).optional(),
  models: z.array(z.string().min(1).max(300)).max(1000),
  enabled: z.boolean(),
  apiKey: z.string().max(4096).optional(),
  removeKey: z.boolean().optional()
})

/**
 * Mirrors `McpServerConfig`. `command` and `args` are required by that contract
 * and always present in what the renderer sends — a remote (http/sse) server
 * carries `command: ''`, which is why no minimum length is imposed here.
 */
const McpServerConfigSchema = z.object({
  id: OpaqueIdSchema,
  name: z.string().min(1).max(255),
  transport: z.enum(['stdio', 'http', 'sse']).optional(),
  command: z.string().max(4096),
  args: z.array(z.string().max(4096)).max(200),
  url: z.string().url().max(2048).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  enabled: z.boolean(),
  preset: z.enum(['rea', 'composio']).optional(),
  toolAllowlist: z.array(z.string().max(300)).max(500).optional(),
  source: z.enum(['manual', 'lobehub', 'composio']).optional(),
  sourceUrl: z.string().url().max(2048).optional()
})

/** Both governance panes round-trip the whole object, so nothing is optional. */
const GovernanceSettingsSchema = z.object({
  defaultRole: AgentRoleSchema,
  custom: z.object({
    capabilities: z.array(z.enum(['read', 'write', 'execute', 'network', 'delegate'])).max(50),
    maxRisk: z.enum(['low', 'medium', 'high']),
    toolAllowlist: z.array(z.string().max(300)).max(500),
    toolDenylist: z.array(z.string().max(300)).max(500)
  }),
  dlp: z.object({
    mode: z.enum(['off', 'redact', 'block']),
    categories: z
      .array(z.enum(['api-key', 'private-key', 'jwt', 'secret', 'email', 'credit-card', 'phone']))
      .max(20)
  }),
  airGappedSovereign: z.boolean().optional(),
  approvalEscalation: z
    .object({
      enabled: z.boolean(),
      requireDualApprovalForHighRisk: z.boolean(),
      escalationRole: z.enum(['admin', 'security_officer', 'lead_engineer'])
    })
    .optional(),
  /* Advanced permissions. Keys are capability ids; the shared normalizer drops
   * anything that is not one of the known capabilities. */
  capabilityOverrides: z
    .record(z.string().max(60), z.enum(['allow', 'ask', 'block']))
    .optional()
})

/**
 * Every key of `SettingsPatch` is listed, because `z.object` strips unknown keys
 * and a missing entry would silently drop that part of a save. Caps the app does
 * not itself impose are set generously; the store trims or clamps what it writes.
 */
const SettingsPatchSchema = z.object({
  providers: z.array(ProviderInputSchema).max(200).optional(),
  mcpServers: z.array(McpServerConfigSchema).max(200).optional(),
  connectors: ConnectorsInputSchema.optional(),
  defaultProviderId: OpaqueIdSchema.optional(),
  defaultModel: z.string().max(300).optional(),
  defaultPermissionMode: PermissionModeSchema.optional(),
  engineMode: z.enum(['engine', 'internal']).optional(),
  customInstructions: z.string().max(100_000).optional(),
  allowShell: z.boolean().optional(),
  /** `store.saveSettings` floors it and treats 0 as "no cap". */
  dailyTokenCap: z.number().nonnegative().max(1_000_000_000).optional(),
  onboardingComplete: z.boolean().optional(),
  /** The store trims this and slices it to 24 characters. */
  agentName: z.string().max(200).optional(),
  governance: GovernanceSettingsSchema.optional(),
  isolationNoticeSeen: z.boolean().optional()
})

const ChannelInputSchema = z.object({
  id: OpaqueIdSchema.optional(),
  kind: z.enum(['webhook', 'telegram', 'whatsapp', 'email']),
  name: z.string().min(1).max(200),
  enabled: z.boolean(),
  token: z.string().max(4096).optional(),
  removeToken: z.boolean().optional(),
  allowedChatIds: z.array(z.string().max(200)).max(200).optional(),
  whatsappPhoneId: z.string().max(200).optional(),
  whatsappVerifyToken: z.string().max(4096).optional(),
  emailHost: z.string().max(255).optional(),
  emailPort: z.number().int().min(1).max(65535).optional(),
  emailUser: z.string().max(320).optional(),
  emailPass: z.string().max(4096).optional()
})

const CreateScheduleInputSchema = z.object({
  title: z.string().min(1).max(200),
  prompt: z.string().min(1).max(10_000),
  cron: z.string().min(1).max(200),
  enabled: z.boolean().optional(),
  providerId: OpaqueIdSchema.optional(),
  model: z.string().max(300).optional(),
  permissionMode: PermissionModeSchema,
  folders: z.array(z.string().min(1).max(4096)).max(20).optional(),
  oneShot: z.boolean().optional()
})

const SkillDraftSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(1000),
  body: z.string().min(1).max(100_000)
})

const AuthConnectInputSchema = z.object({
  providerId: z.enum(['github', 'google', 'microsoft', 'discord', 'gitlab']),
  clientId: z.string().max(4096).optional(),
  clientSecret: z.string().max(4096).optional(),
  manualToken: z.string().max(8192).optional()
})

const PastedImageInputSchema = z.object({
  taskId: TaskIdSchema.optional(),
  mimeType: z.string().min(1).max(100),
  data: z.string().min(1).max(10 * 1024 * 1024) // 10MB cap for paste
})

const KnowledgeDecisionInputSchema = z.object({
  id: z.string().min(1).max(255),
  decision: z.enum(['approve', 'discard'])
})

const TableGoalInputSchema = z.object({
  title: z.string().min(1).max(200),
  detail: z.string().max(1000).optional(),
  due: z.string().max(100).optional()
})

const TableProposalInputSchema = z.object({
  title: z.string().min(1).max(200),
  summary: z.string().max(2000)
})

const WorkDiscoveryDecideSchema = z.object({
  id: z.string().min(1).max(255),
  decision: z.enum(['approved', 'dismissed'])
})

const PolicySimulateInputSchema = z.object({
  candidateRules: z.array(z.record(z.string(), z.unknown())).optional(),
  candidateMode: z.string().optional(),
  activeMode: z.string().optional()
})

const ProactiveConfigSchema = z.object({
  enabled: z.boolean(),
  folders: z.array(z.string().min(1).max(4096)).max(50),
  includeTaskWorkspaces: z.boolean(),
  cadenceMinutes: z.number().int().min(1).max(10_080),
  minSeverity: z.enum(['info', 'suggestion', 'warning']) satisfies z.ZodType<KubernisSeverity>,
  dailyBrief: z.boolean().optional(),
  briefTimezone: z.string().min(1).max(64).optional()
})

const MemoryBankSchema = z.enum(['personal', 'workspace', 'agent', 'organizational'])
const MemoryEngineRecallSchema = z.object({
  query: z.string().trim().min(1).max(1000),
  bank: MemoryBankSchema.optional(),
  tokenBudget: z.number().int().min(50).max(8000).optional()
})
const MemoryEngineForgetSchema = z.object({ id: z.string().trim().min(4).max(120) })
const MemoryEngineWipeSchema = z.object({ bank: MemoryBankSchema })
const MemoryEngineRememberSchema = z.object({
  text: z.string().trim().min(4).max(2000),
  bank: MemoryBankSchema.optional(),
  type: z.enum(['world', 'experience', 'opinion']).optional()
})
const MemoryEngineReflectSchema = z.object({
  question: z.string().trim().min(4).max(1000),
  bank: MemoryBankSchema.optional()
})
const MemoryEngineBuildModelSchema = z.object({ bank: MemoryBankSchema })
const MemoryEngineAddFactSchema = z.object({
  bank: MemoryBankSchema.optional(),
  vault: z.enum(['personal', 'work']).optional(),
  type: z.enum(['world', 'experience', 'opinion']).optional(),
  text: z.string().trim().min(4).max(2000)
})
const MemoryEngineUpdateFactSchema = z.object({
  id: z.string().trim().min(4).max(120),
  text: z.string().trim().min(4).max(2000)
})

/**
 * Secured Memory doors. The password schemas only bound the value here; the
 * strength policy (≥8 chars, a letter, a digit) is the service's to enforce
 * with its actionable errors, so a weak attempt reaches it and is refused
 * there rather than as a generic schema failure. Entry views carry no
 * secret field, so nothing to mirror on the response side.
 */
const SecureMemoryPasswordSchema = z.object({
  password: z.string().min(1).max(1024)
})
const SecureMemoryAddSchema = z.object({
  label: z.string().trim().min(1).max(200),
  username: z.string().max(320).optional(),
  secret: z.string().min(1).max(4096),
  notes: z.string().max(2000).optional()
})
const SecureMemoryUpdateSchema = z.object({
  id: z.string().trim().min(1).max(255),
  label: z.string().trim().min(1).max(200).optional(),
  username: z.string().max(320).optional(),
  secret: z.string().min(1).max(4096).optional(),
  notes: z.string().max(2000).optional()
})
const SecureMemoryDeleteSchema = z.object({
  id: z.string().trim().min(1).max(255)
})

const PermissionRuleAddSchema = z.object({
  tool: z.string().min(1).max(80),
  pattern: z.string().min(1).max(300),
  action: z.enum(['allow', 'ask', 'deny'])
})

const HorizonMissionCreateSchema = z.object({
  goal: z.string().min(1).max(2000),
  folder: z.string().min(1).max(4096).optional(),
  permissionMode: z.enum(['manual', 'auto', 'plan', 'skip']).optional(),
  title: z.string().min(1).max(200).optional()
})

const ProactiveActSchema = z.string().min(1).max(255)

/**
 * The common sub-agent layer's two doors: a taskId to list runs for, and a run
 * id to cancel. Both are opaque app-generated ids, bounded so a renderer cannot
 * forward an unbounded blob through the boundary.
 */
const SubagentsListSchema = z.string().min(0).max(255).optional()
const SubagentCancelSchema = z.string().min(1).max(255)

const EphemeralTriggerKindSchema = z.enum(['schedule', 'file', 'webhook', 'delegation'])
const EphemeralLifecycleStageSchema = z.enum([
  'spawned',
  'running',
  'completed',
  'failed',
  'timed_out',
  'cancelled',
  'disposed'
])
const EphemeralStaffRoleSchema = z.enum([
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
const EphemeralEngineIdSchema = z.enum(['personal', 'work'])

const EphemeralSubagentsListSchema = z
  .object({
    engineId: EphemeralEngineIdSchema.optional(),
    status: EphemeralLifecycleStageSchema.optional(),
    triggerKind: EphemeralTriggerKindSchema.optional(),
    limit: z.number().int().min(1).max(200).optional()
  })
  .strict()
  .optional()

const EphemeralSubagentTriggerSchema = z
  .object({
    triggerKind: EphemeralTriggerKindSchema,
    triggerSource: z.string().trim().min(1).max(255),
    instruction: z.string().trim().min(1).max(4000),
    role: EphemeralStaffRoleSchema.optional(),
    engineId: EphemeralEngineIdSchema.optional(),
    parentTaskId: z.string().min(1).max(255).optional(),
    parentCoworkerId: z.string().min(1).max(255).optional(),
    requestedTools: z.array(z.string().trim().min(1).max(120)).max(32).optional(),
    ttlMs: z.number().int().min(250).max(300000).optional()
  })
  .strict()

const EphemeralSubagentCancelSchema = z.string().min(1).max(255)

const BranchTaskInputSchema = z.object({
  taskId: z.string().min(1).max(255),
  fromMessageId: z.string().min(1).max(255).optional(),
  title: z.string().max(500).optional()
})

const HandsOffAmendInputSchema = z.discriminatedUnion('op', [
  z.object({
    taskId: z.string().min(1).max(255),
    op: z.literal('add'),
    text: z.string().min(1).max(10_000)
  }),
  z.object({
    taskId: z.string().min(1).max(255),
    op: z.literal('edit'),
    index: z.number().int().nonnegative().max(1000),
    text: z.string().min(1).max(10_000)
  }),
  z.object({
    taskId: z.string().min(1).max(255),
    op: z.literal('remove'),
    index: z.number().int().nonnegative().max(1000)
  })
])

const LibraryPageInputSchema = z.object({
  collectionId: z.string().min(1).max(255).optional(),
  parentId: z.string().min(1).max(255).nullable().optional(),
  title: z.string().min(1).max(500),
  content: z.string().max(1_000_000).optional()
})

const LibraryPagePatchSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  content: z.string().max(1_000_000).optional(),
  parentId: z.string().min(1).max(255).nullable().optional(),
  expectedRevision: z.number().int().nonnegative()
})

const AnyDocsScrapeOptionsSchema = z.object({
  url: z.string().max(4096),
  formats: z.array(z.enum(['markdown', 'html'])).max(5).optional(),
  onlyMainContent: z.boolean().optional(),
  timeoutMs: z.number().int().positive().max(300_000).optional(),
  apiKey: z.string().max(4096).optional(),
  apiUrl: z.string().max(4096).optional()
})

const AnyDocsCrawlOptionsSchema = z.object({
  url: z.string().max(4096),
  limit: z.number().int().positive().max(1000).optional(),
  maxDepth: z.number().int().nonnegative().max(20).optional(),
  pathPrefix: z.string().max(1024).optional(),
  saveToWorkspacePath: z.string().max(4096).optional(),
  apiKey: z.string().max(4096).optional(),
  apiUrl: z.string().max(4096).optional()
})

/**
 * Hidden search browser doors. Every string is bounded before it reaches the
 * engine: the query is forwarded to a search URL, the URL is navigated to, and
 * the API key is written to the OS vault. No renderer value reaches any of them
 * raw. `searchBrowserStatus` takes no argument at all.
 */
const SearchBrowserSearchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(50).optional()
})

const SearchBrowserReadSchema = z.object({
  url: z.string().trim().min(1).max(2048).url()
})

/**
 * The robust web-search door. This is the ONLY renderer entry to search: the
 * always-on router consumes these bounds and runs the carrier chain (search
 * browser when installed, plain guarded HTTP otherwise). The query is forwarded
 * to a search URL and the limit bounds result parsing, so both stay bounded
 * here — no renderer value reaches the router raw.
 */
const WebSearchSchema = z.object({
  query: z.string().trim().min(1).max(500),
  limit: z.number().int().min(1).max(20).optional()
})

const AnyDocsSetApiKeySchema = z.object({
  /** Omitted means "clear the in-memory override"; a present key is write-only. */
  key: z.string().min(1).max(4096).optional()
})

/**
 * Response shapes for the hidden web tools. The general IPC boundary validates
 * requests, not replies, but these mirrors keep the honest status/text-only
 * contract testable: a future change that leaks a key or renders a DOM payload
 * has to change a schema the tests read first.
 */
export const WebToolsResponseSchemas = {
  searchBrowserStatus: z.object({
    engine: z.enum(['search-browser', 'ego-lite', 'in-app']),
    channel: z.enum(['search', 'credentials']),
    label: z.string(),
    installed: z.boolean(),
    detail: z.string(),
    location: z.string().nullable(),
    install: z.string(),
    manualStep: z.string().optional(),
    profileDir: z.string(),
    port: z.number().nullable(),
    checkedAt: z.string()
  }),
  searchBrowserSearch: z.array(z.object({
    title: z.string(),
    url: z.string(),
    snippet: z.string(),
    engine: z.string()
  })),
  searchBrowserRead: z.object({ url: z.string(), title: z.string(), text: z.string() }),
  /** The honest carrier + note travel with the results; no fake results, no DOM. */
  webSearch: z.object({
    query: z.string(),
    results: z.array(z.object({
      title: z.string(),
      url: z.string(),
      snippet: z.string(),
      engine: z.string(),
      verifiedSource: z.boolean().optional()
    })),
    sourceEngine: z.string(),
    carrier: z.enum(['search-browser', 'plain-request', 'none']),
    note: z.string(),
    durationMs: z.number(),
    stealthEvaded: z.boolean()
  }),
  anydocsSetApiKey: z.object({ hasApiKey: z.boolean() })
} as const

const CreateMarketspaceInputSchema = z.object({
  id: z.string().min(1).max(255),
  name: z.string().min(1).max(200),
  description: z.string().max(2000),
  accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/).optional()
})

/**
 * The Home door: one channel name plus an opaque payload. The per-channel
 * zod contract is re-parsed inside `cothinkService/service.ts`; this outer
 * schema only guarantees the envelope itself is bounded and well-formed.
 */
const CothinkInvokeSchema = z.object({
  channel: z.string().trim().min(1).max(64),
  payload: z.unknown()
})

/**
 * The capability door accepts only an explicit version marker from the bridge:
 * no filter, path or identifier supplied by a renderer reaches an engine.
 */
const CothinkCapabilitiesRequestSchema = z.object({ version: z.literal(1) }).strict()

/**
 * A bounded, non-negative integer count. Every new capability section carries
 * only derived counts and an `observed` flag — never a title, statement,
 * payload, handle, path or identifier.
 */
const CapabilityCount = () => z.number().int().min(0).max(1_000_000)

/**
 * Reply mirror for the capability door. Every field is bounded and extra keys
 * are refused, so a snapshot cannot carry a goal title, a transcript, a signal
 * value, a path or an identifier into the UI. The main handler parses through
 * this before returning; tests read the same schema.
 */
export const CothinkCapabilitiesResponseSchema = z.object({
  focus: z.object({
    observed: z.boolean(),
    verdict: z.enum(['aligned', 'drifting', 'storm']).nullable(),
    driftScore: z.number().min(0).max(1).nullable(),
    contextSwitchesLastHour: z.number().int().min(0).max(1_000_000),
    distractionMinutesLastHour: z.number().min(0).max(1_000_000),
    starvingGoalCount: z.number().int().min(0).max(1_000_000),
    overfedGoalCount: z.number().int().min(0).max(1_000_000)
  }).strict(),
  energy: z.object({
    observed: z.boolean(),
    band: z.enum(['low', 'moderate', 'high']).nullable(),
    availableSpoons: z.number().min(0).max(1_000).nullable(),
    confidence: z.number().min(0).max(1).nullable(),
    trend: z.number().min(-1_000).max(1_000).nullable(),
    contributorCount: z.number().int().min(0).max(100)
  }).strict(),
  evolve: z.object({
    observed: z.boolean(),
    reviewQueueDepth: z.number().int().min(0).max(1_000_000),
    proposalsDrafted: z.number().int().min(0).max(1_000_000),
    proposalsVerified: z.number().int().min(0).max(1_000_000),
    clustersTracked: z.number().int().min(0).max(1_000_000)
  }).strict(),
  capture: z.object({
    observed: z.boolean(),
    dayCount: z.number().int().min(0).max(1_000_000),
    summaryCount: z.number().int().min(0).max(1_000_000),
    factCount: z.number().int().min(0).max(1_000_000)
  }).strict(),
  pursuit: z.object({
    observed: z.boolean(),
    campaigns: CapabilityCount(),
    active: CapabilityCount(),
    paused: CapabilityCount(),
    stalled: CapabilityCount(),
    totalStepsLanded: CapabilityCount()
  }).strict(),
  surfaces: z.object({
    observed: z.boolean(),
    records: CapabilityCount(),
    quarantined: CapabilityCount(),
    contradictions: CapabilityCount()
  }).strict(),
  teach: z.object({
    observed: z.boolean(),
    sessions: CapabilityCount(),
    demonstrations: CapabilityCount(),
    compiled: CapabilityCount()
  }).strict(),
  devices: z.object({
    observed: z.boolean(),
    machines: CapabilityCount(),
    online: CapabilityCount(),
    offline: CapabilityCount(),
    journalEntries: CapabilityCount(),
    activeLeases: CapabilityCount(),
    zones: CapabilityCount()
  }).strict(),
  selfevolve: z.object({
    observed: z.boolean(),
    dimensions: CapabilityCount(),
    proposals: CapabilityCount(),
    enacted: CapabilityCount(),
    reverted: CapabilityCount()
  }).strict(),
  ambient: z.object({
    observed: z.boolean(),
    events: CapabilityCount(),
    signals: CapabilityCount(),
    deduped: CapabilityCount(),
    days: CapabilityCount()
  }).strict(),
  radar: z.object({
    observed: z.boolean(),
    sources: CapabilityCount(),
    sweeps: CapabilityCount(),
    finds: CapabilityCount(),
    deduped: CapabilityCount(),
    surfaced: CapabilityCount(),
    held: CapabilityCount()
  }).strict(),
  assay: z.object({
    observed: z.boolean(),
    experiments: CapabilityCount(),
    running: CapabilityCount(),
    decided: CapabilityCount(),
    rolledBack: CapabilityCount(),
    kept: CapabilityCount()
  }).strict(),
  narrative: z.object({
    observed: z.boolean(),
    briefings: CapabilityCount(),
    threads: CapabilityCount()
  }).strict(),
  portable: z.object({
    observed: z.boolean(),
    providers: CapabilityCount(),
    local: CapabilityCount(),
    cloud: CapabilityCount(),
    rules: CapabilityCount(),
    packs: CapabilityCount()
  }).strict(),
  engine: z.object({
    observed: z.boolean(),
    modules: CapabilityCount(),
    exports: CapabilityCount(),
    families: CapabilityCount()
  }).strict(),
  hasData: z.boolean()
}).strict()

// ── Work engine analytics doors ──────────────────────────────────────────
// Read-only channels. Every renderer-supplied string is bounded and must match
// an opaque-id or plain-text shape; nothing reaches an engine module raw.

/** Workspace ids are opaque app identifiers, not paths. */
const EngineWorkspaceIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[\w-]{1,64}$/)
const EngineMissionIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[\w-]{1,100}$/)
const EngineLimitSchema = z.number().int().min(1).max(50)
const EngineModeSchema = z.enum(['hybrid', 'lexical', 'vector', 'graph'])

const EngineKnowledgeSearchSchema = z
  .object({
    workspaceId: EngineWorkspaceIdSchema,
    query: z.string().trim().min(1).max(500),
    limit: EngineLimitSchema.optional(),
    mode: EngineModeSchema.optional()
  })
  .strict()
const EngineEvalRunsSchema = z.object({ limit: EngineLimitSchema.optional() }).strict()
/** No input; preload still passes an explicit object so the door stays schemaed. */
const EngineOpsReportSchema = z.object({}).strict()
const EngineWorkflowListSchema = z.object({ limit: EngineLimitSchema.optional() }).strict()
const EngineReliabilityHealthSchema = z
  .object({ limit: EngineLimitSchema.optional() })
  .strict()
const EngineMissionProgressSchema = z.object({ missionId: EngineMissionIdSchema }).strict()

/** The shared `{ ok }` envelope used by every Result-returning analytics door. */
function engineResultSchema<T extends z.ZodTypeAny>(value: T) {
  return z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), value }).strict(),
    z
      .object({
        ok: z.literal(false),
        error: z.object({ code: z.string(), message: z.string() }).strict()
      })
      .strict()
  ])
}

const EngineKnowledgeHitViewSchema = z
  .object({
    chunkId: z.string(),
    documentId: z.string(),
    documentTitle: z.string(),
    seq: z.number(),
    score: z.number(),
    lexicalScore: z.number(),
    vectorScore: z.number(),
    matchedTerms: z.array(z.string())
  })
  .strict()
const EngineEvalRunViewSchema = z
  .object({
    runId: z.string(),
    name: z.string(),
    avgScore: z.number(),
    passCount: z.number(),
    total: z.number(),
    createdAt: z.string()
  })
  .strict()
const EngineWorkflowDefViewSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    version: z.number(),
    name: z.string(),
    description: z.string(),
    isActive: z.boolean(),
    entry: z.string(),
    stepCount: z.number(),
    createdAt: z.number()
  })
  .strict()
const EngineWorkflowRunViewSchema = z
  .object({
    id: z.string(),
    defSlug: z.string(),
    defVersion: z.number(),
    status: z.string(),
    currentStepId: z.string(),
    startedAt: z.number(),
    finishedAt: z.number().nullable()
  })
  .strict()
const EngineQueueDepthViewSchema = z
  .object({ depth: z.number(), maxDepth: z.number(), utilization: z.number() })
  .strict()

/** Response shapes are mirrored too: a future leak of a raw body or host path
 *  has to change a schema the contract tests read first. */
export const CoworkAnalyticsResponseSchemas = {
  engineKnowledgeSearch: engineResultSchema(z.array(EngineKnowledgeHitViewSchema)),
  engineEvaluationRuns: engineResultSchema(z.array(EngineEvalRunViewSchema)),
  engineOpsReport: z
    .object({
      generatedAt: z.string(),
      overall: z.enum(['pass', 'warn', 'fail', 'unavailable']),
      summary: z.object({ pass: z.number(), warn: z.number(), fail: z.number() }).strict(),
      sections: z.array(z.object({ name: z.string(), status: z.enum(['ok', 'unavailable']) }).strict())
    })
    .strict(),
  engineWorkflowList: engineResultSchema(
    z
      .object({
        definitions: z.array(EngineWorkflowDefViewSchema),
        runs: z.array(EngineWorkflowRunViewSchema)
      })
      .strict()
  ),
  engineReliabilityHealth: z
    .object({
      queues: z.record(z.string(), EngineQueueDepthViewSchema),
      deadLetters: z
        .object({
          pending: z.number(),
          resolved: z.number(),
          discarded: z.number(),
          oldestPendingAgeMs: z.number()
        })
        .strict()
        .nullable(),
      recentWatchdogCount: z.number().nullable()
    })
    .strict(),
  engineMissionProgress: engineResultSchema(
    z
      .object({
        missionId: z.string(),
        status: z.string(),
        progress: z.number(),
        taskCounts: z.record(z.string(), z.number()),
        blockedCount: z.number(),
        overdueCount: z.number(),
        riskFlags: z.array(z.string()),
        etaDays: z.number().nullable(),
        generatedAt: z.string()
      })
      .strict()
  )
} as const

// ── Additional schemas for previously unvalidated handlers ───────────────────

const SettingsSaveSchema = z.object({
  providers: z.array(ProviderInputSchema).max(200).optional(),
  mcpServers: z.array(McpServerConfigSchema).max(200).optional(),
  connectors: ConnectorsInputSchema.optional(),
  defaultProviderId: OpaqueIdSchema.optional(),
  defaultModel: z.string().max(300).optional(),
  defaultPermissionMode: PermissionModeSchema.optional(),
  engineMode: z.enum(['engine', 'internal']).optional(),
  customInstructions: z.string().max(100_000).optional(),
  allowShell: z.boolean().optional(),
  dailyTokenCap: z.number().nonnegative().max(1_000_000_000).optional(),
  progressiveTools: z.boolean().optional(),
  onboardingComplete: z.boolean().optional(),
  agentName: z.string().max(200).optional(),
  governance: GovernanceSettingsSchema.optional(),
  isolationNoticeSeen: z.boolean().optional(),
  memoryBehavior: z.object({
    autoGenerate: z.boolean().optional(),
    global: z.boolean().optional(),
    project: z.boolean().optional()
  }).optional()
})


const TaskSetPinnedSchema = z.object({
  id: TaskIdSchema,
  pinned: z.boolean()
})

const TaskSetArchivedSchema = z.object({
  id: TaskIdSchema,
  archived: z.boolean()
})

/* SelfImpulse's label contract: at most 20 labels, 64 characters each. */
const TaskSetLabelsSchema = z.object({
  id: TaskIdSchema,
  labels: z.array(z.string().trim().min(1).max(64)).max(20)
})

const TaskRevertSchema = z.object({
  id: TaskIdSchema,
  toStep: z.string().min(1).max(255).optional()
})

const TaskRedoSchema = z.object({
  id: TaskIdSchema,
  toStep: z.string().min(1).max(255).optional()
})

/* A certificate may be written to a file only inside a task workspace, so the
 * task id travels with the path and main resolves it before anything is
 * written (see the handler in ipc.ts). The service itself still takes an
 * already-confined path for internal callers. */
const ProofOfWorkExportSchema = z.object({
  teamSessionId: z.string().min(1).max(200).optional(),
  taskId: TaskIdSchema.optional(),
  outputPath: z.string().min(1).max(1000).optional(),
  playbookTitle: z.string().max(300).optional()
})

const FilesFromDropSchema = z.union([
  z.object({
    paths: z.array(z.string().min(1).max(4096)).max(100)
  }),
  z.array(z.string().min(1).max(4096)).max(100)
]).transform((val) => (Array.isArray(val) ? { paths: val } : val))

const ScreenCaptureSchema = z.object({
  taskId: TaskIdSchema.optional()
})

const TaskRemoveFolderSchema = z.object({
  id: TaskIdSchema,
  folder: z.string().min(1).max(4096)
})

const TaskSetFolderExpirySchema = z.object({
  id: TaskIdSchema,
  folder: z.string().min(1).max(4096),
  hours: z.number().int().positive().max(8760).nullable() // null clears expiry; 1 year max
})

const FsListDirectorySchema = z.object({
  taskId: TaskIdSchema,
  relPath: z.string().max(4096).optional()
})

const FsReadFileSchema = z.object({
  taskId: TaskIdSchema,
  relPath: z.string().min(1).max(4096)
})

const ArtifactOpenSchema = z.object({
  taskId: TaskIdSchema,
  relPath: z.string().min(1).max(4096)
})

const ArtifactRevealSchema = z.object({
  taskId: TaskIdSchema,
  relPath: z.string().min(1).max(4096)
})

/**
 * Strict on purpose: the scheduler honors exactly these fields, so anything
 * else is refused here instead of being silently stripped and ignored.
 */
const ScheduleUpdateSchema = z.object({
  id: z.string().min(1).max(255),
  title: z.string().min(1).max(200).optional(),
  prompt: z.string().min(1).max(10_000).optional(),
  cron: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  providerId: OpaqueIdSchema.optional(),
  model: z.string().max(300).optional(),
  permissionMode: PermissionModeSchema.optional(),
  folders: z.array(z.string().min(1).max(4096)).max(20).optional(),
  oneShot: z.boolean().optional(),
  lastRunAt: z.string().optional(),
  lastTaskId: z.string().optional()
}).strict()

// ── Coworkers (the teammate registry bridge) ──────────────────────────────

/** Model ids only: a provider/model pair, never a credential or endpoint. */
const TeammateModelChoiceSchema = z
  .object({
    providerId: z.string().trim().min(1).max(64),
    modelId: z.string().trim().min(1).max(128)
  })
  .strict()

/**
 * Creation resolves an Engine, so `engineId` is required here. Strict: the
 * Engine's toolbelt and approval posture are derived in main, never sent by
 * the renderer. The avatar fields are the bounded choices the page offers.
 */
export const TeammateCreateInputSchema = z
  .object({
    name: z.string().trim().min(1).max(64),
    job: z.string().trim().min(1).max(240),
    description: z.string().trim().max(2000).optional(),
    instructions: z.string().trim().max(12000).optional(),
    engineId: EngineIdSchema,
    model: TeammateModelChoiceSchema.optional(),
    avatarHue: z.number().int().min(0).max(359).optional(),
    avatarGlyph: z.enum(TEAMMATE_AVATAR_GLYPHS).optional(),
    avatarFace: z.string().max(96).regex(TEAMMATE_AVATAR_FACE).optional()
  })
  .strict()

/**
 * Strict, and with no `engineId` field at all: the Engine is fixed when a
 * coworker is created (the registry's typed EngineImmutableError is the
 * backstop behind this schema).
 */
export const TeammateUpdateInputSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    name: z.string().trim().min(1).max(64).optional(),
    job: z.string().trim().min(1).max(240).optional(),
    description: z.string().trim().max(2000).optional(),
    instructions: z.string().trim().max(12000).optional(),
    model: TeammateModelChoiceSchema.optional(),
    avatarHue: z.number().int().min(0).max(359).optional(),
    avatarGlyph: z.enum(TEAMMATE_AVATAR_GLYPHS).optional(),
    avatarFace: z.string().max(96).regex(TEAMMATE_AVATAR_FACE).optional()
  })
  .strict()

export const TeammateDeleteInputSchema = z
  .object({
    id: z.string().trim().min(1).max(200)
  })
  .strict()

// ── Validation wrapper ─────────────────────────────────────────────────────

/**
 * Carried by a registrant that parsed its own arguments. `ipcMain.handle` sees
 * only a function, so without this mark the boundary could not tell a
 * `handleValidated` registration from one that forwards renderer input raw.
 */
export const IPC_ARGS_VALIDATED: unique symbol = Symbol('selfimpulse.ipcArgsValidated')

export function validateIpc<T extends z.ZodTypeAny>(
  schema: T,
  input: unknown,
  context: string
): z.infer<T> {
  const result = schema.safeParse(input)
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')
    throw new Error(`Invalid ${context} input: ${issues}`)
  }
  return result.data
}

/**
 * Registers an IPC handler whose single renderer argument is validated before
 * the body runs.
 *
 * This exists because the header claim that this module "validates all
 * renderer-supplied input at the main-process boundary" was only true for the
 * four handlers that called `validateIpc` by hand. Validation written into each
 * body is a convention a new handler can silently skip; validation in the
 * registration call means a handler that wants a schema cannot be registered
 * without one, and the argument the body receives is already the parsed value.
 *
 * Deliberately NOT `async`. A handler that rejects a sender throws
 * synchronously today, and that is asserted; wrapping it in an async function
 * would turn a synchronous throw into a rejected promise and quietly weaken the
 * behaviour the test pins. Sender trust also stays where it is — in the body,
 * first — because it is a separate concern from validation.
 */
export function handleValidated<T extends z.ZodTypeAny, R>(
  channel: string,
  schema: T,
  handler: (event: IpcMainInvokeEvent, input: z.infer<T>) => R
): void {
  ipcMain.handle(channel, markArgsValidated((event, raw: unknown) =>
    handler(event, validateIpc(schema, raw, channel))
  ))
}

/**
 * Marks a registrant that already parsed its own arguments, so the boundary does
 * not demand a second schema for work that is done. The boundary owns sender
 * trust; argument parsing belongs here, where the expected shape is known.
 */
export function markArgsValidated<T extends (...args: never[]) => unknown>(listener: T): T {
  Object.defineProperty(listener, IPC_ARGS_VALIDATED, { value: true })
  return listener
}

/** True when a listener declares that it validated its own arguments. */
export function isArgsValidated(listener: unknown): boolean {
  return (
    typeof listener === 'function' &&
    (listener as unknown as Record<symbol, unknown>)[IPC_ARGS_VALIDATED] === true
  )
}

/**
 * Registers an IPC handler with both trusted main-frame origin assertion
 * and strict schema validation middleware.
 */
export function handleTrustedValidated<T extends z.ZodTypeAny, R>(
  channel: string,
  schema: T,
  handler: (event: IpcMainInvokeEvent, input: z.infer<T>) => R
): void {
  ipcMain.handle(channel, markArgsValidated((event, raw: unknown) => {
    assertTrustedMainFrame(event)
    return handler(event, validateIpc(schema, raw, channel))
  }))
}

/**
 * Validates untrusted IPC input after asserting the caller originated from the trusted main frame.
 */
export function validateTrusted<T extends z.ZodTypeAny>(
  schema: T,
  event: IpcMainInvokeEvent,
  raw: unknown,
  context: string
): z.infer<T> {
  assertTrustedMainFrame(event)
  return validateIpc(schema, raw, context)
}

/**
 * Middleware that validates IPC handler arguments before the handler body runs.
 * Usage:
 *
 *   ipcMain.handle(IPC.taskSend, (event, input) => {
 *     const validated = validateIpc(SendMessageInputSchema, input, 'sendMessage')
 *     return agentRuntime.sendMessage(validated)
 *   })
 *
 * For handlers with multiple arguments, validate each positionally.
 */
export function validateHandlerArgs<T extends Record<string, z.ZodTypeAny>>(
  schemas: T,
  args: unknown[],
  context: string
): { [K in keyof T]: z.infer<T[K]> } {
  const byName: Record<string, z.ZodTypeAny> = schemas
  const result: Record<string, unknown> = {}
  const keys = Object.keys(byName)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    result[key] = validateIpc(byName[key], args[i], `${context}.${key}`)
  }
  return result as { [K in keyof T]: z.infer<T[K]> }
}

// ── Export schemas for reuse in handlers ────────────────────────────────────

/* the owner's desk: bounded text, real numbers, days without a clock */
const DeskId = z.string().trim().min(1).max(120)
const DeskDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const DeskNumber = z.number().finite().min(-1e13).max(1e13)
const DeskRowSchema = z
  .object({
    id: DeskId.optional(),
    kind: z.enum(DESK_KINDS),
    name: z.string().trim().min(1).max(200),
    ref: z.string().trim().max(80).optional(),
    amount: DeskNumber.optional(),
    day: DeskDay.optional(),
    qty: DeskNumber.optional(),
    min: DeskNumber.optional(),
    hours: z.number().finite().min(0).max(100_000).optional(),
    contact: z.string().trim().max(200).optional(),
    note: z.string().trim().max(500).optional(),
    clear: z.array(z.enum(DESK_CLEARABLE)).max(8).optional()
  })
  .strict()

const EngineGetSpecSchema = z.object({ engineId: EngineIdSchema })

const EngineListMemorySchema = z.object({
  engineId: EngineIdSchema,
  agentId: OpaqueIdSchema.optional(),
  tenantId: OpaqueIdSchema.optional(),
  workspaceId: z.string().min(1).max(4096).optional(),
  projectId: OpaqueIdSchema.optional(),
  categories: z.array(z.string().min(1).max(40)).max(20).optional(),
  tags: z.array(z.string().min(1).max(120)).max(32).optional(),
  includeExpired: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).optional(),
  offset: z.number().int().min(0).max(100_000).optional()
})

const EngineMemoryProvenanceSchema = z.object({
  sourceType: z.enum(['user', 'tool', 'document', 'web', 'agent', 'code', 'ticket', 'meeting', 'api']),
  sourceRef: z.string().min(1).max(1000),
  inheritedPermission: z.enum(['public', 'internal', 'confidential', 'restricted', 'workspace-member', 'owner-only']),
  verifiedAt: z.string().max(100).nullable().optional()
})

const EngineWriteMemorySchema = z.object({
  engineId: EngineIdSchema,
  agentId: OpaqueIdSchema.optional(),
  tenantId: OpaqueIdSchema.optional(),
  workspaceId: z.string().min(1).max(4096).optional(),
  projectId: OpaqueIdSchema.nullable().optional(),
  id: OpaqueIdSchema.optional(),
  category: z.string().min(1).max(40),
  title: z.string().max(200).optional(),
  content: z.string().min(1).max(50_000),
  tags: z.array(z.string().min(1).max(120)).max(32).optional(),
  emotionalTone: z.string().max(80).nullable().optional(),
  contextTags: z.array(z.string().min(1).max(120)).max(32).optional(),
  userEditable: z.boolean().optional(),
  sourcePermission: z.string().max(80).optional(),
  provenance: EngineMemoryProvenanceSchema.optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
  ttlMs: z.number().nonnegative().max(10 * 365 * 24 * 60 * 60 * 1000).nullable().optional(),
  expiresAt: z.string().max(100).nullable().optional()
})

const EngineDeleteMemorySchema = z.object({
  engineId: EngineIdSchema,
  id: OpaqueIdSchema,
  agentId: OpaqueIdSchema.optional(),
  tenantId: OpaqueIdSchema.optional(),
  workspaceId: z.string().min(1).max(4096).optional(),
  actorId: OpaqueIdSchema.optional()
})

const EngineSearchMemorySchema = z.object({
  engineId: EngineIdSchema,
  query: z.string().min(1).max(1000),
  agentId: OpaqueIdSchema.optional(),
  tenantId: OpaqueIdSchema.optional(),
  workspaceId: z.string().min(1).max(4096).optional(),
  projectId: OpaqueIdSchema.optional(),
  categories: z.array(z.string().min(1).max(40)).max(20).optional(),
  tags: z.array(z.string().min(1).max(120)).max(32).optional(),
  verifiedOnly: z.boolean().optional(),
  limit: z.number().int().min(1).max(200).optional()
})

const EngineMemoryStatsSchema = z.object({
  engineId: EngineIdSchema,
  agentId: OpaqueIdSchema.optional(),
  tenantId: OpaqueIdSchema.optional(),
  workspaceId: z.string().min(1).max(4096).optional()
})

const DurableRunStateSchema = z.enum([
  'SCHEDULED',
  'RUNNING',
  'WAITING_HUMAN',
  'WAITING_TIMER',
  'COMPENSATING',
  'NEEDS_HUMAN',
  'EXPIRED',
  'CANCELLED',
  'COMPLETED',
  'FAILED'
])

const DurableListRunsSchema = z
  .object({
    tenantId: OpaqueIdSchema.optional(),
    state: DurableRunStateSchema.optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

const DurableApproveSchema = z.object({
  approvalId: OpaqueIdSchema,
  approver: z.string().trim().min(1).max(200).optional(),
  decisionNote: z.string().max(2000).optional(),
  tenantId: OpaqueIdSchema.optional(),
  runId: OpaqueIdSchema.optional(),
  stepId: OpaqueIdSchema.optional(),
  argsHash: z.string().min(1).max(200).optional(),
  policyVersion: z.string().min(1).max(100).optional(),
  configRevision: z.string().min(1).max(200).optional()
})

const DurableRejectSchema = z.object({
  approvalId: OpaqueIdSchema,
  approver: z.string().trim().min(1).max(200).optional(),
  reason: z.string().trim().min(1).max(2000),
  transitionToState: z.enum(['CANCELLED', 'FAILED', 'COMPENSATING']).optional()
})

const DurablePauseRunSchema = z.object({
  runId: OpaqueIdSchema,
  reason: z.string().trim().min(1).max(2000),
  activatedBy: z.string().trim().min(1).max(200).optional()
})

const DurableCancelRunSchema = z.object({
  runId: OpaqueIdSchema,
  reason: z.string().trim().min(1).max(2000),
  actor: z.string().trim().min(1).max(200).optional()
})

const DurableFreezeScheduleSchema = z.object({
  scheduleId: OpaqueIdSchema,
  reason: z.string().trim().min(1).max(2000),
  activatedBy: z.string().trim().min(1).max(200).optional()
})

const DurableHaltMutationsSchema = z.object({
  reason: z.string().trim().min(1).max(2000),
  activatedBy: z.string().trim().min(1).max(200).optional()
})

const ProactiveSwarmModeSchema = z.enum(['off', 'suggest', 'auto'])

const ProactiveSwarmSetModeSchema = z.object({
  mode: ProactiveSwarmModeSchema
})

const ProactiveSwarmListProposalsSchema = z
  .object({
    engine: EngineIdSchema.optional(),
    status: z.enum(['pending', 'accepted', 'dismissed', 'expired', 'deferred']).optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

const ProactiveSwarmAcceptProposalSchema = z.object({
  proposalId: OpaqueIdSchema,
  engine: EngineIdSchema.optional(),
  note: z.string().max(2000).optional()
})

const ProactiveSwarmDismissProposalSchema = z.object({
  proposalId: OpaqueIdSchema,
  engine: EngineIdSchema.optional(),
  note: z.string().max(2000).optional()
})

const ProactiveSwarmListSpawnsSchema = z
  .object({
    engine: EngineIdSchema.optional(),
    status: z.enum(['pending', 'running', 'completed', 'failed', 'cancelled', 'rejected']).optional(),
    ruleId: OpaqueIdSchema.optional(),
    limit: z.number().int().min(1).max(500).optional()
  })
  .optional()

export const Schemas = {
  /**
   * A door the preload invokes with no argument at all. `handleValidated`
   * always parses argument 0, so a no-argument channel needs an explicit
   * schema that accepts `undefined`; pointing one at `ipcId` (a non-empty
   * string) rejects every legitimate call before the handler body runs.
   * `ipcContract.test.ts` pins this against the shipped preload surface.
   */
  noArg: z.undefined(),
  /**
   * One app-generated identifier handed over by the renderer. Never empty,
   * never long enough to be something other than an id: 200 characters is far
   * above the longest uuid this app mint, so a bound here can only reject a
   * value that was never a real id.
   */
  ipcId: z.string().trim().min(1).max(200),
  /** A search term: bounded, and allowed to be empty on purpose. */
  ipcQuery: z.string().max(500),
  /** A documentation URL: real URLs (query strings, anchors, long paths) need
      far more than the 200-char id bound. */
  docsUrl: z.string().trim().min(1).max(4096),

  /** The connector service API key: long enough to be real, strictly bounded. */
  composioApiKey: z.object({ apiKey: z.string().trim().min(8).max(300) }),
  taskId: TaskIdSchema,
  createTask: CreateTaskInputSchema,
  sendMessage: SendMessageInputSchema,
  editMessage: EditMessageInputSchema,
  deleteMessage: DeleteMessageInputSchema,
  cancelSteer: CancelSteerInputSchema,
  updateTask: UpdateTaskInputSchema,
  taskCompact: TaskCompactInputSchema,
  messageReaction: MessageReactionInputSchema,
  messageFeedback: MessageFeedbackInputSchema,
  deskSave: DeskRowSchema,
  deskClose: z.object({ id: DeskId, closed: z.boolean() }).strict(),
  deskRemove: z.object({ id: DeskId }).strict(),
  deskChased: z.object({ ids: z.array(DeskId).min(1).max(500), nextOn: DeskDay, taskId: DeskId.optional() }).strict(),
  deskSettings: z
    .object({ currency: z.string().regex(/^[A-Z]{3}$/).optional(), quietDays: z.number().int().min(1).max(120).optional() })
    .strict(),
  deskImportFile: z
    .object({
      token: DeskId,
      kind: z.enum(DESK_KINDS),
      mapping: z
        .object(
          Object.fromEntries(
            ['name', 'ref', 'amount', 'day', 'qty', 'min', 'hours', 'contact', 'note', 'closed'].map((field) => [
              field,
              z.number().int().min(0).max(200).optional()
            ])
          )
        )
        .strict(),
      dayOrder: z.enum(['dmy', 'mdy'])
    })
    .strict(),
  deskFinishLine: z
    .object({
      taskId: DeskId,
      what: z.string().trim().min(1).max(200),
      checks: z
        .array(
          z
            .object({
              what: z.string().trim().min(1).max(300),
              kind: z.enum(['file', 'person']),
              file: z.string().trim().min(1).max(300).optional()
            })
            .strict()
        )
        .min(1)
        .max(10)
    })
    .strict(),
  deskSignoff: z
    .object({ taskId: DeskId, verdict: z.enum(['accepted', 'returned']).nullable(), note: z.string().max(1000).optional() })
    .strict(),
  reactionSetSave: ReactionSetSaveSchema,
  approvalDecision: ApprovalDecisionSchema,
  memory: MemoryInputSchema,
  settingsPatch: SettingsPatchSchema,
  mcpServerConfig: McpServerConfigSchema,
  providerInput: ProviderInputSchema,
  governance: GovernanceSettingsSchema,
  channel: ChannelInputSchema,
  connectors: ConnectorsInputSchema,
  createSchedule: CreateScheduleInputSchema,
  skillDraft: SkillDraftSchema,
  authConnect: AuthConnectInputSchema,
  pastedImage: PastedImageInputSchema,
  knowledgeDecide: KnowledgeDecisionInputSchema,
  tableGoal: TableGoalInputSchema,
  tablePropose: TableProposalInputSchema,
  workDiscoveryDecide: WorkDiscoveryDecideSchema,
  policySimulate: PolicySimulateInputSchema,
  proactiveConfig: ProactiveConfigSchema,
  permissionRuleAdd: PermissionRuleAddSchema,
  memoryEngineRecall: MemoryEngineRecallSchema,
  memoryEngineForget: MemoryEngineForgetSchema,
  memoryEngineWipe: MemoryEngineWipeSchema,
  memoryEngineRemember: MemoryEngineRememberSchema,
  memoryEngineReflect: MemoryEngineReflectSchema,
  memoryEngineBuildModel: MemoryEngineBuildModelSchema,
  memoryEngineAddFact: MemoryEngineAddFactSchema,
  memoryEngineUpdateFact: MemoryEngineUpdateFactSchema,
  secureMemoryPassword: SecureMemoryPasswordSchema,
  secureMemoryAdd: SecureMemoryAddSchema,
  secureMemoryUpdate: SecureMemoryUpdateSchema,
  secureMemoryDelete: SecureMemoryDeleteSchema,
  horizonMissionCreate: HorizonMissionCreateSchema,
  proactiveAct: ProactiveActSchema,
  createMarketspace: CreateMarketspaceInputSchema,
  branchTask: BranchTaskInputSchema,
  handsOffAmend: HandsOffAmendInputSchema,
  libraryPage: LibraryPageInputSchema,
  libraryPagePatch: LibraryPagePatchSchema,
  anydocsScrape: AnyDocsScrapeOptionsSchema,
  anydocsCrawl: AnyDocsCrawlOptionsSchema,
  anydocsSetApiKey: AnyDocsSetApiKeySchema,
  /** No renderer argument; the status caller invokes the bare channel. */
  searchBrowserStatus: z.undefined(),
  searchBrowserSearch: SearchBrowserSearchSchema,
  searchBrowserRead: SearchBrowserReadSchema,
  webSearch: WebSearchSchema,
  settingsSave: SettingsSaveSchema,
  taskSetPinned: TaskSetPinnedSchema,
  taskSetArchived: TaskSetArchivedSchema,
  taskSetLabels: TaskSetLabelsSchema,
  taskRevert: TaskRevertSchema,
  taskRedo: TaskRedoSchema,
  proofOfWorkExport: ProofOfWorkExportSchema,
  filesFromDrop: FilesFromDropSchema,
  screenCapture: ScreenCaptureSchema,
  taskRemoveFolder: TaskRemoveFolderSchema,
  taskSetFolderExpiry: TaskSetFolderExpirySchema,
  fsListDirectory: FsListDirectorySchema,
  fsReadFile: FsReadFileSchema,
  artifactOpen: ArtifactOpenSchema,
  artifactReveal: ArtifactRevealSchema,
  scheduleUpdate: ScheduleUpdateSchema,
  teammateCreate: TeammateCreateInputSchema,
  teammateUpdate: TeammateUpdateInputSchema,
  teammateDelete: TeammateDeleteInputSchema,
  cothinkInvoke: CothinkInvokeSchema,
  cothinkCapabilities: CothinkCapabilitiesRequestSchema,
  cothinkSystems: CothinkSystemsRequestSchema,
  subagentsList: SubagentsListSchema,
  subagentCancel: SubagentCancelSchema,
  ephemeralSubagentsList: EphemeralSubagentsListSchema,
  ephemeralSubagentTrigger: EphemeralSubagentTriggerSchema,
  ephemeralSubagentCancel: EphemeralSubagentCancelSchema,
  engineKnowledgeSearch: EngineKnowledgeSearchSchema,
  engineEvaluationRuns: EngineEvalRunsSchema,
  engineOpsReport: EngineOpsReportSchema,
  engineWorkflowList: EngineWorkflowListSchema,
  engineReliabilityHealth: EngineReliabilityHealthSchema,
  engineMissionProgress: EngineMissionProgressSchema,
  engineGetSpec: EngineGetSpecSchema,
  engineListMemory: EngineListMemorySchema,
  engineWriteMemory: EngineWriteMemorySchema,
  engineDeleteMemory: EngineDeleteMemorySchema,
  engineSearchMemory: EngineSearchMemorySchema,
  engineMemoryStats: EngineMemoryStatsSchema,
  durableListRuns: DurableListRunsSchema,
  durableApprove: DurableApproveSchema,
  durableReject: DurableRejectSchema,
  durablePauseRun: DurablePauseRunSchema,
  durableCancelRun: DurableCancelRunSchema,
  durableFreezeSchedule: DurableFreezeScheduleSchema,
  durableHaltMutations: DurableHaltMutationsSchema,
  proactiveSwarmSetMode: ProactiveSwarmSetModeSchema,
  proactiveSwarmListProposals: ProactiveSwarmListProposalsSchema,
  proactiveSwarmAcceptProposal: ProactiveSwarmAcceptProposalSchema,
  proactiveSwarmDismissProposal: ProactiveSwarmDismissProposalSchema,
  proactiveSwarmListSpawns: ProactiveSwarmListSpawnsSchema
} as const

export type Validated<T> = T extends z.ZodTypeAny ? z.infer<T> : never

// ── The mirror is the contract ──────────────────────────────────────────────
// Each alias below fails the build when a schema stops matching the type its
// handler consumes: no `Record<string, unknown>` reaching a typed call, no
// `null` a handler cannot store, and no field a renderer may legitimately leave
// out turning required.

type _SettingsPatchFits = Assert<Exactly<z.infer<typeof SettingsPatchSchema>, SettingsPatch>>
type _CreateTaskFits = Assert<Exactly<z.infer<typeof CreateTaskInputSchema>, CreateTaskInput>>
type _SendMessageFits = Assert<Exactly<z.infer<typeof SendMessageInputSchema>, SendMessageInput>>
type _EditMessageFits = Assert<Exactly<z.infer<typeof EditMessageInputSchema>, EditMessageInput>>
type _DeleteMessageFits = Assert<
  Exactly<z.infer<typeof DeleteMessageInputSchema>, DeleteMessageInput>
>
type _CancelSteerFits = Assert<
  Exactly<z.infer<typeof CancelSteerInputSchema>, CancelSteerInput>
>
type _UpdateTaskFits = Assert<Exactly<z.infer<typeof UpdateTaskInputSchema>, UpdateTaskInput>>
type _TaskCompactFits = Assert<Exactly<z.infer<typeof TaskCompactInputSchema>, TaskCompactInput>>
type _AttachmentFits = Assert<Exactly<z.infer<typeof AttachmentRefSchema>, AttachmentRef>>
type _McpServerFits = Assert<Exactly<z.infer<typeof McpServerConfigSchema>, McpServerConfig>>
type _ProviderFits = Assert<Exactly<z.infer<typeof ProviderInputSchema>, ProviderInput>>
type _ConnectorsFits = Assert<Exactly<z.infer<typeof ConnectorsInputSchema>, ConnectorsInput>>
type _GovernanceFits = Assert<
  Exactly<z.infer<typeof GovernanceSettingsSchema>, GovernanceSettings>
>
type _MemoryFits = Assert<Exactly<z.infer<typeof MemoryInputSchema>, MemoryInput>>
type _ChannelFits = Assert<Exactly<z.infer<typeof ChannelInputSchema>, ChannelInput>>
type _ScheduleFits = Assert<
  Exactly<z.infer<typeof CreateScheduleInputSchema>, CreateScheduleInput>
>
type _SkillDraftFits = Assert<Exactly<z.infer<typeof SkillDraftSchema>, SkillDraft>>
type _AuthConnectFits = Assert<Exactly<z.infer<typeof AuthConnectInputSchema>, AuthConnectInput>>
type _PastedImageFits = Assert<Exactly<z.infer<typeof PastedImageInputSchema>, PastedImageInput>>
type _KnowledgeFits = Assert<
  Exactly<z.infer<typeof KnowledgeDecisionInputSchema>, KnowledgeDecisionInput>
>
type _TableGoalFits = Assert<Exactly<z.infer<typeof TableGoalInputSchema>, TableGoalInput>>
type _TableProposalFits = Assert<
  Exactly<z.infer<typeof TableProposalInputSchema>, TableProposalInput>
>
type _ReactionFits = Assert<
  Exactly<z.infer<typeof MessageReactionInputSchema>, MessageReactionInput>
>
type _FeedbackFits = Assert<
  Exactly<z.infer<typeof MessageFeedbackInputSchema>, MessageFeedbackInput>
>
type _ApprovalFits = Assert<Exactly<z.infer<typeof ApprovalDecisionSchema>, ApprovalDecision>>
type _PermissionModeFits = Assert<Exactly<PermissionMode, z.infer<typeof PermissionModeSchema>>>
type _AgentRoleFits = Assert<Exactly<AgentRole, z.infer<typeof AgentRoleSchema>>>
type _TaskModeFits = Assert<Exactly<TaskMode, z.infer<typeof TaskModeSchema>>>
type _BranchTaskFits = Assert<Exactly<z.infer<typeof BranchTaskInputSchema>, BranchTaskInput>>
type _HandsOffAmendFits = Assert<
  Exactly<z.infer<typeof HandsOffAmendInputSchema>, HandsOffAmendInput>
>
type _LibraryPageFits = Assert<Exactly<z.infer<typeof LibraryPageInputSchema>, LibraryPageInput>>
type _LibraryPagePatchFits = Assert<
  Exactly<z.infer<typeof LibraryPagePatchSchema>, LibraryPagePatch>
>
type _AnyDocsScrapeFits = Assert<
  Exactly<z.infer<typeof AnyDocsScrapeOptionsSchema>, AnyDocsScrapeOptions>
>
type _AnyDocsCrawlFits = Assert<
  Exactly<z.infer<typeof AnyDocsCrawlOptionsSchema>, AnyDocsCrawlOptions>
>
type _SettingsSaveFits = Assert<Exactly<z.infer<typeof SettingsSaveSchema>, SettingsPatch>>
type _TaskSetPinnedFits = Assert<Exactly<z.infer<typeof TaskSetPinnedSchema>, { id: string; pinned: boolean }>>
type _TaskSetArchivedFits = Assert<Exactly<z.infer<typeof TaskSetArchivedSchema>, { id: string; archived: boolean }>>
type _TaskSetLabelsFits = Assert<Exactly<z.infer<typeof TaskSetLabelsSchema>, { id: string; labels: string[] }>>
type _TaskRevertFits = Assert<Exactly<z.infer<typeof TaskRevertSchema>, { id: string; toStep?: string }>>
type _TaskRedoFits = Assert<Exactly<z.infer<typeof TaskRedoSchema>, { id: string; toStep?: string }>>
type _FilesFromDropFits = Assert<Exactly<z.infer<typeof FilesFromDropSchema>, { paths: string[] }>>
type _ScreenCaptureFits = Assert<Exactly<z.infer<typeof ScreenCaptureSchema>, { taskId?: string }>>
type _TaskRemoveFolderFits = Assert<Exactly<z.infer<typeof TaskRemoveFolderSchema>, { id: string; folder: string }>>
type _TaskSetFolderExpiryFits = Assert<Exactly<z.infer<typeof TaskSetFolderExpirySchema>, { id: string; folder: string; hours: number | null }>>
type _FsListDirectoryFits = Assert<Exactly<z.infer<typeof FsListDirectorySchema>, { taskId: string; relPath?: string }>>
type _ArtifactOpenFits = Assert<Exactly<z.infer<typeof ArtifactOpenSchema>, { taskId: string; relPath: string }>>
type _ArtifactRevealFits = Assert<Exactly<z.infer<typeof ArtifactRevealSchema>, { taskId: string; relPath: string }>>
type _ScheduleUpdateFits = Assert<
  Exactly<
    z.infer<typeof ScheduleUpdateSchema>,
    { id: string } & Partial<CreateScheduleInput> & { lastRunAt?: string; lastTaskId?: string }
  >
>
type _TeammateCreateFits = Assert<
  Exactly<z.infer<typeof TeammateCreateInputSchema>, TeammateCreateInput>
>
type _TeammateUpdateFits = Assert<
  Exactly<z.infer<typeof TeammateUpdateInputSchema>, TeammateUpdateInput>
>
type _CothinkInvokeFits = Assert<Exactly<z.infer<typeof CothinkInvokeSchema>, CothinkInvokeRequest>>
type _CothinkCapabilitiesRequestFits = Assert<
  Exactly<z.infer<typeof CothinkCapabilitiesRequestSchema>, CothinkCapabilitiesRequest>
>
type _CothinkCapabilitiesResponseFits = Assert<
  Exactly<z.infer<typeof CothinkCapabilitiesResponseSchema>, CothinkCapabilitiesSnapshot>
>
type _EngineStatusFits = Assert<
  Exactly<z.infer<typeof WebToolsResponseSchemas.searchBrowserStatus>, EngineStatus>
>
type _BrowserSearchResultFits = Assert<
  Exactly<z.infer<typeof WebToolsResponseSchemas.searchBrowserSearch>[number], BrowserSearchResult>
>
type _WebSearchInputFits = Assert<
  Exactly<z.infer<typeof WebSearchSchema>, { query: string; limit?: number }>
>
type _WebSearchOutcomeFits = Assert<
  Exactly<z.infer<typeof WebToolsResponseSchemas.webSearch>, WebSearchOutcome>
>

type _EngineKnowledgeSearchInputFits = Assert<
  Exactly<z.infer<typeof EngineKnowledgeSearchSchema>, EngineKnowledgeSearchInput>
>
type _EngineEvalRunsInputFits = Assert<
  Exactly<z.infer<typeof EngineEvalRunsSchema>, EngineEvalRunsInput>
>
type _EngineWorkflowListInputFits = Assert<
  Exactly<z.infer<typeof EngineWorkflowListSchema>, EngineWorkflowListInput>
>
type _EngineReliabilityHealthInputFits = Assert<
  Exactly<z.infer<typeof EngineReliabilityHealthSchema>, EngineReliabilityHealthInput>
>
type _EngineMissionProgressInputFits = Assert<
  Exactly<z.infer<typeof EngineMissionProgressSchema>, EngineMissionProgressInput>
>
type _EngineErrorViewFits = Assert<
  Exactly<{ code: string; message: string }, EngineErrorView>
>
type _EngineKnowledgeHitFits = Assert<
  Exactly<z.infer<typeof EngineKnowledgeHitViewSchema>, EngineKnowledgeHitView>
>
type _EngineEvalRunFits = Assert<
  Exactly<z.infer<typeof EngineEvalRunViewSchema>, EngineEvalRunView>
>
type _EngineWorkflowDefFits = Assert<
  Exactly<z.infer<typeof EngineWorkflowDefViewSchema>, EngineWorkflowDefView>
>
type _EngineWorkflowRunFits = Assert<
  Exactly<z.infer<typeof EngineWorkflowRunViewSchema>, EngineWorkflowRunView>
>
type _EngineQueueDepthFits = Assert<
  Exactly<z.infer<typeof EngineQueueDepthViewSchema>, EngineQueueDepthView>
>
type _EngineOpsReportFits = Assert<
  Exactly<z.infer<typeof CoworkAnalyticsResponseSchemas.engineOpsReport>, EngineOpsReportView>
>
type _EngineMissionProgressFits = Assert<
  Exactly<
    z.infer<typeof CoworkAnalyticsResponseSchemas.engineMissionProgress>,
    EngineResult<EngineMissionProgressView>
  >
>
type _EngineReliabilityHealthFits = Assert<
  Exactly<
    z.infer<typeof CoworkAnalyticsResponseSchemas.engineReliabilityHealth>,
    EngineReliabilityHealthView
  >
>
type _EngineWorkflowListFits = Assert<
  Exactly<
    z.infer<typeof CoworkAnalyticsResponseSchemas.engineWorkflowList>,
    EngineResult<EngineWorkflowListView>
  >
>
type _EngineKnowledgeSearchResultFits = Assert<
  Exactly<
    z.infer<typeof CoworkAnalyticsResponseSchemas.engineKnowledgeSearch>,
    EngineResult<EngineKnowledgeHitView[]>
  >
>
type _EngineEvaluationRunsResultFits = Assert<
  Exactly<
    z.infer<typeof CoworkAnalyticsResponseSchemas.engineEvaluationRuns>,
    EngineResult<EngineEvalRunView[]>
  >
>
type _SecureMemoryPasswordFits = Assert<
  Exactly<z.infer<typeof SecureMemoryPasswordSchema>, { password: string }>
>
type _SecureMemoryAddFits = Assert<
  Exactly<z.infer<typeof SecureMemoryAddSchema>, SecureMemoryAddInput>
>
type _SecureMemoryUpdateFits = Assert<
  Exactly<z.infer<typeof SecureMemoryUpdateSchema>, SecureMemoryUpdateInput>
>
type _SecureMemoryDeleteFits = Assert<
  Exactly<z.infer<typeof SecureMemoryDeleteSchema>, { id: string }>
>
type _EngineListMemoryFits = Assert<
  Exactly<z.infer<typeof EngineListMemorySchema>, EngineListMemoryInput>
>
type _EngineWriteMemoryFits = Assert<
  Exactly<z.infer<typeof EngineWriteMemorySchema>, EngineWriteMemoryInput>
>
type _EngineDeleteMemoryFits = Assert<
  Exactly<z.infer<typeof EngineDeleteMemorySchema>, EngineDeleteMemoryInput>
>
type _EngineSearchMemoryFits = Assert<
  Exactly<z.infer<typeof EngineSearchMemorySchema>, EngineSearchMemoryInput>
>
type _EngineMemoryStatsFits = Assert<
  Exactly<z.infer<typeof EngineMemoryStatsSchema>, EngineMemoryStatsInput>
>
type _DurableListRunsFits = Assert<
  Exactly<z.infer<typeof DurableListRunsSchema>, DurableListRunsInput | undefined>
>
type _DurableApproveFits = Assert<
  Exactly<z.infer<typeof DurableApproveSchema>, DurableApproveInput>
>
type _DurableRejectFits = Assert<
  Exactly<z.infer<typeof DurableRejectSchema>, DurableRejectInput>
>
type _DurablePauseRunFits = Assert<
  Exactly<z.infer<typeof DurablePauseRunSchema>, DurablePauseRunInput>
>
type _DurableCancelRunFits = Assert<
  Exactly<z.infer<typeof DurableCancelRunSchema>, DurableCancelRunInput>
>
type _DurableFreezeScheduleFits = Assert<
  Exactly<z.infer<typeof DurableFreezeScheduleSchema>, DurableFreezeScheduleInput>
>
type _DurableHaltMutationsFits = Assert<
  Exactly<z.infer<typeof DurableHaltMutationsSchema>, DurableHaltMutationsInput>
>
type _ProactiveSwarmSetModeFits = Assert<
  Exactly<z.infer<typeof ProactiveSwarmSetModeSchema>, ProactiveSwarmSetModeInput>
>
type _ProactiveSwarmListProposalsFits = Assert<
  Exactly<
    z.infer<typeof ProactiveSwarmListProposalsSchema>,
    ProactiveSwarmListProposalsInput | undefined
  >
>
type _ProactiveSwarmAcceptProposalFits = Assert<
  Exactly<z.infer<typeof ProactiveSwarmAcceptProposalSchema>, ProactiveSwarmAcceptProposalInput>
>
type _ProactiveSwarmDismissProposalFits = Assert<
  Exactly<z.infer<typeof ProactiveSwarmDismissProposalSchema>, ProactiveSwarmDismissProposalInput>
>
type _ProactiveSwarmListSpawnsFits = Assert<
  Exactly<z.infer<typeof ProactiveSwarmListSpawnsSchema>, ProactiveSwarmListSpawnsInput | undefined>
>
