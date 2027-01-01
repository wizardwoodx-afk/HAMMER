export type PermissionMode = 'plan' | 'manual' | 'auto' | 'skip'
export type TaskMode = 'chat' | 'cowork'
export type TaskStatus = 'draft' | 'running' | 'waiting' | 'paused' | 'done' | 'error'
export type ProviderKind = 'anthropic' | 'openai' | 'compatible'

import type { DeskApi } from './desk'
import type {
  AuditExportResult,
  AuditSummary,
  AuditVerifyResult
} from './audit'
import type {
  AuditEventQuery,
  AuditEventView
} from './audit'
import type {
  AgentRole,
  DlpInspection,
  GovernanceSettings,
  SensitiveDataCategory
} from './governance'
import type {
  EnterpriseAuthorization,
  EnterpriseControlMutation,
  EnterpriseControlSnapshot,
  EnterpriseControlState,
  EnterpriseDecision,
  EnterpriseRevisionInfo
} from './coworkControl'
import type { RsiralsSnapshot } from './rsirals'
import type {
  BrowserProfileSource,
  BrowserSignInImportRequest,
  BrowserSignInImportResult
} from './ipc'
import type {
  CothinkPreloadApi,
  CothinkSystemsRequest,
  CothinkSystemsResponse
} from './cothink'
import type {
  EngineEffectiveToolsView,
  EngineId,
  EnginePolicyCheckView,
  EngineSpec,
  EngineSummaryView
} from './engines'
import type { AttendantCategory, AttendantCorrectOutcome, AttendantProfile } from './attendant'
import type { HandsOffAmendInput, HandsOffGoal } from './handsOff'
import type {
  LibraryCollection,
  LibraryPage,
  LibraryPageInput,
  LibraryPagePatch,
  LibrarySnapshot
} from './library'
import type {
  MarketspaceApplyResult,
  MarketspaceCreateInput,
  MarketspaceDetail,
  MarketspaceEntry
} from './marketspace'
import type { PolicySimulateInput, PolicySimulateView } from './enterprise'
import type { EngineStatus, BrowserSearchResult } from './browserChannels'

export type {
  AuditExportResult,
  AuditSummary,
  AuditVerifyResult
} from './audit'
import type {
  CoworkCase,
  CoworkCaseDetail,
  CoworkCreateCaseInput,
  CoworkEvidence,
  CoworkEvidenceInput,
  CoworkOutcome,
  CoworkPassport,
  CoworkQueueEntry,
  CoworkRehearseInput,
  CoworkRehearsalReport,
  CoworkWorkflow
} from './cowork'
import type {
  CoWorkAgentHealth,
  CoWorkEnterprisePack,
  CoWorkEnterpriseSnapshot,
  CoWorkEvidenceExport,
  CoWorkPlanEdit,
  CoWorkRunView,
  CoWorkTraceEvent,
  CoworkRunLiveEvent
} from './coworkEngine'
import type {
  AdapterDraftState,
  AdapterHistoryFilter,
  AdapterOperationRecord,
  AdapterResourceCommitResult,
  AdapterResourceDraft,
  AppAdapterExecuteInput,
  AppAdapterExecuteResult,
  AppAdapterInfo,
  AppAdapterResourceOpenResult,
  AppInstance,
  AppInstanceCommitResult,
  AppInstanceCreateResult,
  ContextBundle,
  ContextBundleCheck,
  McpHostCallResult,
  McpHostView
} from './appAdapters'
export type { AgentRole, DlpInspection, GovernanceSettings } from './governance'
export type {
  EnterpriseAuthorization,
  EnterpriseControlMutation,
  EnterpriseControlSnapshot,
  EnterpriseControlState,
  EnterpriseDecision,
  EnterpriseRevisionInfo
} from './coworkControl'
export type { RsiralsSnapshot, RsiralsOctaStatus } from './rsirals'
export type {
  LibraryCollection,
  LibraryPage,
  LibraryPageInput,
  LibraryPagePatch,
  LibrarySnapshot
} from './library'
export type {
  MarketspaceApplyResult,
  MarketspaceCreateInput,
  MarketspaceDetail,
  MarketspaceEntry
} from './marketspace'

import type {
  GovernanceRecordView,
  GovernanceSummaryView,
  KillSwitchState,
  MissionSummaryView,
  ReceiptSummaryView,
  ReceiptVerifyView,
  ReceiptView
} from './enterprise'

export type {
  GovernanceRecordView,
  GovernanceSummaryView,
  KillSwitchState,
  MissionStatusView,
  MissionStepView,
  MissionSummaryView,
  ReceiptSummaryView,
  ReceiptVerifyView,
  ReceiptView
} from './enterprise'

export type McpTransport = 'stdio' | 'http' | 'sse'

export interface McpServerConfig {
  id: string
  name: string
  transport?: McpTransport
  command: string
  args: string[]
  url?: string
  headers?: Record<string, string>
  env?: Record<string, string>
  enabled: boolean
  preset?: 'rea' | 'composio'
  toolAllowlist?: string[]
  /** Where this server was installed from, when it came from a marketplace. */
  source?: 'manual' | 'lobehub' | 'composio'
  sourceUrl?: string
}

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface McpServerStatus {
  id: string
  name: string
  status: 'stopped' | 'starting' | 'ready' | 'error'
  error?: string
  tools: McpToolInfo[]
}

/** Secret-free status of the Composio connector service. */
export interface ComposioStatus {
  connected: boolean
  hasApiKey: boolean
  entityId: string | null
  accounts: number
  sessionMode: 'session' | 'static' | null
}

/** One connected app account in the local connector catalog (no credentials). */
export interface ComposioAccountView {
  id: string
  app: string
  name: string
  description: string
  authConfigId: string
  connectedAt: number
  enabled: boolean
  toolsCount: number
}

/**
 * A toolkit/action/auth-config record exactly as the connector service
 * returned it. The service owns the shape; readers narrow defensively.
 */
export type ComposioJsonRecord = Record<string, unknown>

/** Where a started sign-in has to send the person, and the account it watches. */
export interface ComposioConnectionStart {
  redirectUrl: string
  connectedAccountId: string
}

export interface McpMarketSearchResult {
  id: string
  name: string
  description: string
  author: string
  version: string
  icon?: string
  category?: string
  installs: number
  connectionType: 'stdio' | 'http' | 'sse' | 'other'
  validated: boolean
  manifestUrl: string
  siteUrl: string
  tools: string[]
}

export interface McpMarketDetail extends McpMarketSearchResult {
  homepage?: string
  deployment: {
    transport: McpTransport
    command?: string
    args?: string[]
    url?: string
  } | null
  deploymentDescription?: string
  systemDependencies: string[]
}

export interface McpMarketInstallResult {
  config: McpServerConfig
  statuses: McpServerStatus[]
  installed: boolean
  updated: boolean
}

export interface ProviderPublic {
  id: string
  name: string
  kind: ProviderKind
  baseUrl?: string
  models: string[]
  enabled: boolean
  hasKey: boolean
}

export interface ProviderInput {
  id?: string
  name: string
  kind: ProviderKind
  baseUrl?: string
  models: string[]
  enabled: boolean
  apiKey?: string
  removeKey?: boolean
}


/* â”€â”€ Desktop cockpit posture â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */

export type SecurityPostureState = 'good' | 'attention' | 'off'

export interface SecurityPostureItem {
  id: string
  label: string
  detail: string
  state: SecurityPostureState
  /** Settings pane that can act on this item. */
  pane?: string
}

export interface SecurityPosture {
  items: SecurityPostureItem[]
  sealedSecrets: number
  plaintextSecrets: number
  providerCount: number
  serverCount: number
  channelCount: number
  keychainAvailable: boolean
}

/* ── Agent isolation (src/main/services/agentVmProbe.ts) ─────────────────── */

/** What the machine can offer the agent isolation sandbox right now. */
export type AgentVmPlatform = 'vm-ready' | 'can-enable' | 'unavailable'

/**
 * A non-elevated read. `reason` is plain user-facing English and is only set
 * when the platform is `unavailable`; the card never shows a technical error.
 */
export interface AgentVmProbeResult {
  platform: AgentVmPlatform
  hypervisorPresent: boolean
  virtualizationFirmware: boolean | null
  osSupportsWhp: boolean
  reason?: string
}

/** Outcome of the fixed elevated setup. False covers a cancelled UAC prompt. */
export interface AgentVmEnableResult {
  ok: boolean
  restartRequired: boolean
}


export interface ConnectorsPublic {
  hasKey: boolean
  enabled: boolean
  toolkits: string[]
  userId: string
}

export interface ChannelRecord {
  id: string
  kind: 'webhook' | 'telegram' | 'whatsapp' | 'email'
  name: string
  enabled: boolean
  hasToken: boolean
  webhookPath?: string
  port?: number
  whatsappPhoneId?: string
  whatsappVerifyToken?: string
  emailHost?: string
  emailUser?: string
  lastMessageAt?: string
  messagesIn: number
  messagesOut: number
  /** Telegram is deny-by-default; an empty list authorizes no inbound chat. */
  allowedChatIds: string[]
  error?: string
}

export interface ChannelInput {
  id?: string
  kind: 'webhook' | 'telegram' | 'whatsapp' | 'email'
  name: string
  enabled: boolean
  token?: string
  removeToken?: boolean
  allowedChatIds?: string[]
  whatsappPhoneId?: string
  whatsappVerifyToken?: string
  emailHost?: string
  emailPort?: number
  emailUser?: string
  emailPass?: string
}

export interface ChannelState {
  channels: ChannelRecord[]
  running: boolean
  port: number | null
  /** Pending sender-pairing requests (never the code itself). */
  pairingRequests?: ChannelPairingRequestView[]
}

/** Outcome of redeeming (or dismissing) one pending pairing request. */
export interface ChannelPairingApproval {
  ok: boolean
  /** Why the code was refused: invalid-code, unknown-code, expired, locked-out. */
  reason?: string
  /** The sender the approval admitted (never a code). */
  senderKey?: string
}

/** Outcome of an operator-initiated test send on one channel. */
export interface ChannelTestSendResult {
  ok: boolean
  /** The chat id / recipient the message went to, when it was sent. */
  to?: string
  /** Plain-language reason it was not sent. */
  reason?: string
}

export interface ConnectorsToolkitInfo {
  slug: string
  name: string
  description: string
  categories: string[]
  logo?: string
  connected: boolean
  tools: number
  enabled: boolean
  authScheme?: string
  connectionStatus: 'connected' | 'pending' | 'not_connected' | 'no_auth' | 'error'
  connectedAccountId?: string
  authConfigId?: string
  connectable: boolean
}

export interface AuthProviderInfo {
  id: 'github' | 'google' | 'microsoft' | 'discord' | 'gitlab'
  name: string
  description: string
  icon: string
  connected: boolean
  clientIdConfigured?: boolean
  username?: string
  email?: string
  avatarUrl?: string
  lastAuthenticated?: string
}

export interface AuthState {
  enabled: boolean
  encryptionAvailable: boolean
  providers: AuthProviderInfo[]
  activeUser?: {
    name: string
    email: string
    avatarUrl?: string
    provider: string
  }
}

export interface AuthConnectInput {
  providerId: 'github' | 'google' | 'microsoft' | 'discord' | 'gitlab'
  clientId?: string
  clientSecret?: string
  manualToken?: string
}

export interface ConnectorsToolInfo {
  slug: string
  name: string
  description: string
  toolkit: string
  enabled: boolean
}

export interface ConnectorsState {
  configured: boolean
  enabled: boolean
  userId: string
  toolkits: ConnectorsToolkitInfo[]
  tools: ConnectorsToolInfo[]
  error?: string
}

export interface ConnectorsInput {
  apiKey?: string
  removeKey?: boolean
  enabled?: boolean
  toolkits?: string[]
  userId?: string
}

export interface ConnectorsConnectResult {
  redirectUrl: string
  connectedAccountId?: string
  status: string
  message?: string
}

export type SkillSource = 'registry' | 'marketplace'

/** A tool the agent ships with, described for the capability panel. */
export interface BuiltinToolSummary {
  name: string
  title: string
  description: string
}

export interface SkillSummary {
  id: string
  name: string
  description: string
  source: 'local' | 'installed' | 'bundled'
  registry?: SkillSource
  files: number
  updatedAt?: string
}

export interface SkillDetail extends SkillSummary {
  content: string
}

export interface SkillDraft {
  name: string
  description: string
  body: string
}

export interface SkillMarketResult {
  ref: string
  name: string
  summary: string
  author: string
  version: string
  downloads: number
  url: string
  registry: SkillSource
}

/* â”€â”€ learned-skill proposals awaiting a human decision â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * The renderer sees these views, never the service's own rows: the stored
 * procedure text and the distiller note are kept in the main process, so a
 * decision list cannot carry a tool name or a document body into the UI. The
 * decision input is a proposal id â€” the store key is never renderer-supplied. */

export interface KnowledgeProposalView {
  id: string
  title: string
  summary: string
  /** Where the document content actually went: never left the machine, or was
   *  sent to the configured model provider. */
  dataHandling: 'local' | 'provider'
  /** Present only when dataHandling is 'provider'. */
  endpointClass: 'cloud-default' | 'local-configured' | 'unknown' | null
  sourceName: string | null
  sourceSha256: string
  byteLength: number
  distilledAt: string
  /** Whether the structure came from the mechanical extractor alone. */
  distiller: 'mechanical' | 'llm'
  status: 'proposed' | 'approved' | 'discarded'
  decidedBy: string | null
  decidedAt: string | null
}

export interface KnowledgeDecisionInput {
  id: string
  decision: 'approve' | 'discard'
}

export interface KnowledgeDecideResult {
  ok: boolean
  error: string | null
  proposals: KnowledgeProposalView[]
}

export type MemoryScope = 'global' | 'workspace'

export interface MemoryNote {
  id: string
  text: string
  scope: MemoryScope
  /** Folder the note belongs to when scope is â€œworkspaceâ€. */
  scopeRef?: string
  tags: string[]
  source: 'user' | 'captain' | 'import'
  createdAt: string
  updatedAt: string
  /** Optional expiry instant; omitted notes remain until explicitly removed. */
  expiresAt?: string
}

export interface MemoryInput {
  text: string
  scope?: MemoryScope
  scopeRef?: string
  tags?: string[]
  /** Optional retention in whole days, from 1 through 3650. */
  retentionDays?: number
}

/** A device-managed policy: values the OS-level admin file pins, and the keys it locks. */
export interface ManagedPolicy {
  source: string
  lockedKeys: ('allowShell' | 'dailyTokenCap' | 'defaultPermissionMode' | 'mcpAllowlist')[]
  allowShell?: boolean
  dailyTokenCap?: number
  defaultPermissionMode?: PermissionMode
  mcpAllowlist?: string[]
}

/**
 * User-controllable memory behavior. Absent (or a field absent) reads as on:
 * every flag defaults to true. `autoGenerate` gates automatic learning from
 * conversations (manual adds still work); `global` gates the personal vault;
 * `project` gates workspace-bank facts.
 */
export interface MemoryBehaviorSettings {
  autoGenerate?: boolean
  global?: boolean
  project?: boolean
}

export interface PublicSettings {  providers: ProviderPublic[]
  mcpServers: McpServerConfig[]
  connectors: ConnectorsPublic
  channels: ChannelRecord[]
  defaultProviderId?: string
  defaultModel?: string
  defaultPermissionMode: PermissionMode
  /** Who owns the model/tool loop: the bundled execution engine or this process. */
  engineMode: 'engine' | 'internal'
  customInstructions: string
  allowShell: boolean
  /** Opt-in progressive tool discovery: each turn exposes only the tools it needs. Off when absent. */
  progressiveTools?: boolean
  /** Daily token ceiling enforced before a turn starts. 0 or unset means no cap. */
  dailyTokenCap?: number
  /** Present when a device-managed policy file overrides parts of these settings. */
  managed?: ManagedPolicy
  onboardingComplete: boolean
  /** The name the user gave their agent. Empty until they choose one. */
  agentName: string
  governance: GovernanceSettings
  /** Memory behavior toggles; normalized in the main-process store. */
  memoryBehavior?: MemoryBehaviorSettings
  /** True once the one-time agent isolation notice was dismissed. */
  isolationNoticeSeen?: boolean
  /** The local backend settings: provider registry, tiers, memory, gateway. */
  backend?: BackendSettingsPublic
}

export interface EngineStatusPublic {
  state: 'stopped' | 'starting' | 'running' | 'error'
  version?: string
  port?: number
  providers?: number
  error?: string
  lastLine?: string
}

export interface SettingsPatch {
  providers?: ProviderInput[]
  mcpServers?: McpServerConfig[]
  connectors?: ConnectorsInput
  defaultProviderId?: string
  defaultModel?: string
  defaultPermissionMode?: PermissionMode
  engineMode?: 'engine' | 'internal'
  customInstructions?: string
  allowShell?: boolean
  progressiveTools?: boolean
  dailyTokenCap?: number
  onboardingComplete?: boolean
  agentName?: string
  governance?: GovernanceSettings
  memoryBehavior?: MemoryBehaviorSettings
  isolationNoticeSeen?: boolean
}

export interface TestProviderResult {
  ok: boolean
  message: string
  models?: string[]
}

export interface AttachmentRef {
  id: string
  name: string
  path: string
  relPath?: string
  size?: number
  mimeType?: string
  /**
   * A small `data:` URL for the composer's chip, present only for an image the
   * app is willing to inline. It is a thumbnail source, never the attachment
   * itself: the bytes handed to the model still come from `path`.
   */
  previewDataUrl?: string
}

/**
 * One clipboard image, base64-encoded, handed to the main process.
 *
 * `AttachmentRef` can only ever point at a file on disk, so a pasted Print
 * Screen image has to be written to a file before the attachment pipeline can
 * carry it. `taskId` is optional because a paste made from the welcome composer
 * happens before any task exists; main stages it until the message is sent.
 */
export interface PastedImageInput {
  taskId?: string
  mimeType: string
  data: string
}

export interface ToolCallInfo {
  id: string
  name: string
  arguments: unknown
  /** See `ProviderToolCall.thoughtSignature`. Persisted with the message so a
   *  resumed task can still complete a Google tool loop. */
  thoughtSignature?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  createdAt: string
  /** Model reasoning streamed before the visible answer, when the provider sends it. */
  thinking?: string
  toolCalls?: ToolCallInfo[]
  toolCallId?: string
  name?: string
  error?: boolean
  attachments?: AttachmentRef[]
  /** Reactions selected by the local profile, persisted with this message. */
  reactions?: string[]
  /** Who set each reaction (emoji → author). A missing entry is the local
   *  profile, the only author reactions had before agents could react. */
  reactionAuthors?: Record<string, ReactionAuthor>
  /** The local like/dislike on an assistant turn, with the reason when given. */
  feedback?: MessageFeedbackRecord
  hidden?: boolean
  /**
   * A steer waiting in the running turn's queue: the engine folds it into
   * the context at the next iteration boundary, clearing this flag. While
   * set, the thread shows it as a queued card (cancellable), not a turn.
   */
  steerPending?: boolean
  /** Context compaction markers */
  isCompacted?: boolean
  compactedSummary?: string
  savedTokens?: number
  foldedCount?: number
  foldedMessages?: ChatMessage[]
}

/** Who a reaction came from: the person at the keyboard, or the agent. */
export type ReactionAuthor = 'user' | 'agent'

/** The one reaction allow-list, shared by the renderer picker and the backend. */
export const MESSAGE_REACTIONS = [
  '👍',
  '👎',
  '❤️',
  '😂',
  '🎉',
  '😮',
  '🔥',
  '🙌',
  '🤔',
  '👀',
  '✅',
  '🚀',
  '💯'
] as const

/** How many reactions the main quick row holds. */
export const REACTION_QUICK_SLOTS = 5

/**
 * The profile's reaction library and the quick-row picks over it.
 * `reactions` is everything the picker and the agent may use; `quick` is the
 * ordered handful the main row shows (always a subset of the library).
 */
export interface ReactionSetView {
  reactions: string[]
  quick: string[]
}

export interface MessageReactionInput {
  taskId: string
  messageId: string
  emoji: string
}

export type MessageVote = 'up' | 'down'

export interface MessageFeedbackRecord {
  vote: MessageVote
  /** Only a downvote carries a reason, and only when the user chose to type one. */
  note?: string
  at: string
}

export interface MessageFeedbackInput {
  taskId: string
  messageId: string
  vote: MessageVote | null
  note?: string
}

export type PlanStatus = 'pending' | 'active' | 'done'

export interface PlanItem {
  id: string
  text: string
  status: PlanStatus
}

export type StepStatus = 'running' | 'waiting' | 'ok' | 'error'

export interface StepRecord {
  id: string
  tool: string
  title: string
  detail?: string
  status: StepStatus
  args?: unknown
  output?: string
  error?: string
  messageId?: string
  /** The tool call this step answers, so a cut turn can drop it and a retry can find it. */
  callId?: string
  startedAt: string
  endedAt?: string
  artifactIds?: string[]
}

/**
 * The one taxonomy a file can belong to. `main/services/fileKinds.ts` maps
 * extensions onto these; the renderer's icon/label maps are keyed exhaustively
 * by it, so adding a member here forces both sides to stay in step.
 */
export type ArtifactKind =
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'pdf'
  | 'image'
  | 'audio'
  | 'video'
  | 'archive'
  | 'notebook'
  | 'text'
  | 'code'
  | 'other'

export interface Artifact {
  id: string
  name: string
  relPath: string
  previewRelPath?: string
  kind: ArtifactKind
  mimeType?: string
  size: number
  createdAt: string
  /** The assistant turn that produced this file, so it can be shown there. */
  messageId?: string
}

/** One row in the in-app file explorer: a directory entry the task is allowed to see. */
export interface ExplorerEntry {
  name: string
  /** The path to hand back to listDirectory to expand or open this entry. */
  relPath: string
  kind: 'directory' | 'file'
  /** What kind of file this is, from the app's one classifier. Absent on directories. */
  fileKind?: ArtifactKind
  size: number
  modifiedAt: string
}

/** A single directory listing for the explorer. `path` is the resolved directory;
 *  `truncated` is set when the entry cap cut the rest off. */
export interface ExplorerListing {
  path: string
  entries: ExplorerEntry[]
  truncated: boolean
}

/** One contained workspace file read: text when valid UTF-8, base64 otherwise. */
export interface WorkspaceFileContent {
  content: string
  encoding: 'utf8' | 'base64'
}

export interface BrowserState {
  url: string
  title: string
  open?: boolean
  loading?: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  /** true when the page is a native view inside the app window */
  embedded?: boolean
  /** Opaque per-run session scope; never a shared browser profile. */
  scope?: string
  ownerLabel?: string
  screenshotRelPath?: string
  lastAction?: string
  updatedAt: string
}

/** Rectangle, in DIP, of the in-app browser view inside the main window. */
export interface BrowserViewBounds {
  x: number
  y: number
  width: number
  height: number
}

/** What the in-app browser pane reads and drives. Same scope as the agent's browser. */
export interface BrowserViewState {
  open: boolean
  url: string
  title: string
  loading: boolean
  canGoBack?: boolean
  canGoForward?: boolean
  /** false when the session's browser is a separate window, not this pane */
  embedded?: boolean
  screenshotRelPath?: string
  updatedAt: string
  /**
   * Which browser channel this page is on. Optional because the engine fills it
   * from `src/main/ipc.ts`: until that lands, the pane reads the same truth from
   * the task workspace's own `browser/channel.json` and never invents a badge.
   */
  channel?: import('./browserChannels').BrowserChannel
}

export interface BrowserTabState {
  tabId: string
  title: string
  url: string
  faviconUrl: string | null
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  isActive: boolean
  /** Zoom level (0 = 100%); Electron `setZoomLevel` scale. */
  zoomLevel?: number
  /** Find-in-page match count for the tab's current search text, 0 when idle. */
  findMatches?: number
  /** 1-based ordinal of the currently highlighted find match, 0 when idle. */
  findActiveOrdinal?: number
}

export interface BrowserHistoryEntry {
  url: string
  title: string
  visitedAt: string
}

export interface BrowserDownloadEntry {
  id: string
  filename: string
  url: string
  host: string
  state: 'progressing' | 'completed' | 'cancelled' | 'failed'
  receivedBytes: number
  totalBytes: number
  savePath: string
  startedAt: string
}

export interface BrowserTabsState {
  tabs: BrowserTabState[]
  activeTabId: string | null
}

export interface TerminalSessionInfo {
  id: string
  taskId: string
  title: string
  cwd: string
  shell: string
  status: 'running' | 'exited'
  exitCode?: number | null
  cols: number
  rows: number
  startedAt: string
}

export interface TerminalDataEvent {
  sessionId: string
  taskId: string
  data: string
  stream: 'stdout' | 'stderr' | 'system'
}

export interface TerminalApi {
  create: (input: { taskId: string; cols?: number; rows?: number; title?: string }) => Promise<TerminalSessionInfo>
  list: (taskId: string) => Promise<TerminalSessionInfo[]>
  /** Replay of everything the session has printed, for a freshly mounted view. */
  buffer: (sessionId: string) => Promise<string>
  write: (sessionId: string, data: string) => Promise<void>
  resize: (sessionId: string, cols: number, rows: number) => Promise<void>
  stop: (sessionId: string) => Promise<void>
  remove: (sessionId: string) => Promise<void>
  onData: (cb: (event: TerminalDataEvent) => void) => () => void
}

/** One profile of another Chromium browser found on this computer. */
export interface DetectedBrowserProfile {
  dir: string
  label: string
  bookmarks: boolean
  history: boolean
}

export interface DetectedBrowser {
  id: 'edge' | 'chrome'
  label: string
  profiles: DetectedBrowserProfile[]
}

export interface ImportedBookmark {
  name: string
  url: string
  folder: string
}

export interface BrowserViewApi {
  state: (taskId: string) => Promise<BrowserViewState>
  /** Create (or adapt) the embedded view for this task scope. */
  create: (taskId: string) => Promise<BrowserViewState>
  navigate: (taskId: string, url: string) => Promise<BrowserViewState>
  back: (taskId: string) => Promise<BrowserViewState>
  forward: (taskId: string) => Promise<BrowserViewState>
  reload: (taskId: string) => Promise<BrowserViewState>
  close: (taskId: string) => Promise<BrowserViewState>
  /** Place the native view over the renderer frame; null detaches it. */
  setBounds: (taskId: string, bounds: BrowserViewBounds | null) => Promise<void>
  show: (taskId: string) => Promise<void>
  tabsList: (scope: string) => Promise<BrowserTabsState>
  tabCreate: (scope: string, url?: string) => Promise<BrowserTabsState>
  tabClose: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabActivate: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabSetBounds: (scope: string, tabId: string, bounds: BrowserViewBounds | null) => Promise<void>
  tabNavigate: (scope: string, tabId: string, url: string) => Promise<BrowserTabsState>
  tabBack: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabForward: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabReload: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabStop: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabFind: (scope: string, tabId: string, text: string, forward?: boolean) => Promise<BrowserTabsState>
  tabZoom: (scope: string, tabId: string, level: number) => Promise<BrowserTabsState>
  tabDuplicate: (scope: string, tabId: string) => Promise<BrowserTabsState>
  tabReopen: (scope: string) => Promise<BrowserTabsState>
  tabPrint: (scope: string, tabId: string) => Promise<{ path: string; filename: string }>
  browsingClear: (scope?: string) => Promise<void>
  historyList: () => Promise<BrowserHistoryEntry[]>
  historyClear: () => Promise<void>
  signIns: (input: { keep?: boolean; forget?: 'personal' | 'work' }) => Promise<{ keep: boolean }>
  importDetect: () => Promise<DetectedBrowser[]>
  importBookmarks: (input: { browserId: 'edge' | 'chrome'; profileDir: string }) => Promise<ImportedBookmark[]>
  importHistory: (input: { browserId: 'edge' | 'chrome'; profileDir: string; limit?: number; sites?: string[] }) => Promise<number>
  /** Decrypt saved sign-ins in main and write them to a scope's logins profile. */
  importSignIns: (input: BrowserSignInImportRequest) => Promise<BrowserSignInImportResult>
  /** Hosts a source profile knows about, for the "Only sites I choose" list. */
  importSites: (input: BrowserProfileSource) => Promise<string[]>
  downloadsList: () => Promise<BrowserDownloadEntry[]>
  downloadReveal: (id: string) => Promise<boolean>
}

export interface TokenUsage {
  input: number
  output: number
  total: number
}

export interface UsageDay {
  date: string
  total: number
  level: number
}

export interface UsageTotals {
  input: number
  output: number
  total: number
  calls: number
}

export interface AgentUsage extends UsageTotals {
  agentId: string
  lastUsedAt: string
}

export interface UsageSummary {
  days: UsageDay[]
  totals: UsageTotals
  byAgent: AgentUsage[]
}

/** One checked criterion from an independent outcome verification. */
export interface TaskProofCriterion {
  criterionId: string
  description: string
  result: 'pass' | 'fail' | 'inconclusive'
  note?: string
  evidenceKind: 'file' | 'command-output' | 'test-output' | 'reviewer-note' | 'none'
  evidenceSummary: string
  command?: string
  path?: string
  hash?: string
  exitCode?: number
}

/** A finished answer held against what the tools returned in that turn. */
export interface AnswerCheck {
  /** sentences saying something was done that no tool result shows */
  unbacked: string[]
  /** asked for, never tried, and not explained: 'sent', 'paid', 'booked'… */
  undone?: string
  /** amounts in the answer found in no source (Work only) */
  untraced?: string[]
  /** calls reaching other people that ended without an answer */
  unanswered?: number
  /** how many calls looked, changed something here, reached someone else */
  looked: number
  changed: number
  sent: number
}

/**
 * Proof of work for a finished turn: the durable step log's hash-chain verdict
 * and, when the task's goal carries a definition of done, the independent
 * outcome verification the runtime ran on its own.
 */
export interface TaskProof {
  at: string
  said?: AnswerCheck
  journal: {
    ok: boolean
    records: number
    brokenAt?: number
  }
  verification?: {
    id: string
    goalId: string
    goalTitle: string
    overall: 'pass' | 'fail' | 'inconclusive' | 'blocked'
    attempt: number
    verifiedAt: string
    results: TaskProofCriterion[]
  }
}

export interface Task {
  id: string
  title: string
  /** Where the title came from: the app's own derivation ('auto'), or the
   *  person's rename ('user', which never gets replaced). Absent on records
   *  written before the field existed and reads as 'auto'. */
  titleSource?: 'auto' | 'user'
  objective: string
  /** Compatibility spelling of the engine; always derived from `engineId` on write. */
  mode: TaskMode
  /** The engine this task runs under. Absent on tasks written before engines existed. */
  engineId?: EngineId
  status: TaskStatus
  permissionMode: PermissionMode
  /** The mode Plan mode hands back to once the user approves the plan. Set
   *  when a task switches into plan; absent means the task began in plan, so
   *  approval returns to `manual`. Never `plan` itself. */
  planReturnMode?: PermissionMode
  /** The RBAC role this task's agent runs under. Legacy tasks default to executor. */
  agentRole?: AgentRole
  /** The teammate/agent the person picked for this session. Resolved against
   *  the teammate registry when the run's prompt is assembled; absent (or
   *  unresolvable) means the app's own default identity. */
  agentId?: string
  /** Kept at the head of the rail list whatever the clock says. */
  pinned?: boolean
  /** Out of the rail list, still on disk and reachable by id. */
  archived?: boolean
  /** Free-form organisational tags shown in the rail; max 20, 64 chars each. */
  labels?: string[]
  providerId?: string
  model?: string
  folders: string[]
  /** Just-in-time elevation: folder path -> ISO instant when the grant lapses. */
  folderExpiries?: Record<string, string>
  messages: ChatMessage[]
  steps: StepRecord[]
  plan: PlanItem[]
  artifacts: Artifact[]
  browser?: BrowserState
  error?: string
  /** Session in the execution engine that continues this task's conversation. */
  engineSessionId?: string
  /** Why the last run ended, when it ended for any reason other than answering. */
  stop?: { reason: string; at: string }
  usage?: TokenUsage
  /** Proof of work attached when the last turn finished (step chain + verification). */
  proof?: TaskProof
  /** Every place the conversation was rewound, newest last. */
  rewinds?: ConversationRewind[]
  /** Cut counter. A run that started under an older number must not write back. */
  branch?: number
  createdAt: string
  updatedAt: string
  completedAt?: string
}

/**
 * A rewind: the user edited a message, so everything the turn produced after it
 * was cut from the conversation. The cut is recorded rather than silently
 * dropped, so the UI can say what was removed and files can be rolled back as a
 * separate, explicit act.
 */
export interface ConversationRewind {
  /** Last message kept. */
  keptThrough: string
  /** The message the user edited. */
  messageId: string
  /** Branch number this cut produced. */
  branch: number
  /** Messages this cut removed, so the user is told what it cost. */
  removedMessages: number
  /** Step records dropped with them. */
  removedSteps: number
  /** Artifacts detached from the conversation (files themselves stay on disk). */
  removedArtifacts: number
  /** Tool call ids the cut turn had made, so file undo can target them. */
  droppedCalls: string[]
  at: string
  /** Saved chat messages removed during the cut, so they can be re-applied on Redo. */
  savedMessages?: ChatMessage[]
  /** Saved step records removed during the cut, so they can be re-applied on Redo. */
  savedSteps?: StepRecord[]
}

export interface TaskSummary {
    id: string
    title: string
    objective: string
    status: TaskStatus
    mode: TaskMode
    /** The engine the summary resolves to, so lists can group without re-reading each task. */
    engineId?: EngineId
    createdAt: string
    updatedAt: string
    artifactsCount: number
    /** The agent the person picked (see Task.agentId), so lists can name it. */
    agentId?: string
    folders?: string[]
    pinned?: boolean
    archived?: boolean
    labels?: string[]
  }

/** Which field of a session a backend search hit matched: its title, or a
 *  transcript message body. */
export type SessionSearchMatchedField = 'title' | 'body'

/** One ranked session-search hit from the trigram index (main process). */
export interface SessionSearchHit {
  sessionId: string
  title: string
  snippet: string
  score: number
  matchedField: SessionSearchMatchedField
}

/** Input for the `search:query` door; limit defaults to 20 in main. */
export interface SessionSearchInput {
  query: string
  limit?: number
}

  /** Work engine session summary. */
  export interface CoworkSession {
    key: string
    teamSize: number
    objective: string
    tasksTotal: number
    tasksCompleted: number
    status: 'running' | 'completed' | 'failed' | 'parked' | 'cancelled'
    createdAt: string
    updatedAt: string
  }

  /** A new task seeded with the conversation of another, up to one message. */
export interface BranchTaskInput {
  taskId: string
  /** The copy ends with this message. Omitted means the whole conversation. */
  fromMessageId?: string
  title?: string
}

export interface TaskExportResult {
  path: string
  /** Turns the file actually holds, so the user is told what they got. */
  messages: number
}

export interface CreateTaskInput {
  title?: string
  objective: string
  /** Compatibility field. When `engineId` is present, the engine wins and mode is derived. */
  mode: TaskMode
  /** New callers name the engine directly; old ones may keep sending only the mode. */
  engineId?: EngineId
  providerId?: string
  model?: string
  permissionMode: PermissionMode
  folders?: string[]
  agentRole?: AgentRole
  /** The teammate/agent the person picked for this session (see Task.agentId). */
  agentId?: string
}

export interface SendMessageInput {
  taskId: string
  text: string
  attachments?: AttachmentRef[]
  /** The teammate/agent answering this turn, when the surface knows it: a
   *  session reopened from history can carry the pick back to its task. */
  agentId?: string
}

export interface EditMessageInput {
  taskId: string
  messageId: string
  content: string
}

/** Pull a queued steer back out of a running turn before it is consumed. */
export interface CancelSteerInput {
  taskId: string
  messageId: string
}

export interface DeleteMessageInput {
  taskId: string
  messageId: string
}

export interface UpdateTaskInput {
  taskId: string
  /** Compatibility field. It can never move a task to another engine. */
  mode?: TaskMode
  /** Same engine only: the engine is fixed when the task is created. */
  engineId?: EngineId
  permissionMode?: PermissionMode
  providerId?: string
  model?: string
  title?: string
  agentRole?: AgentRole
}

export interface TaskCompactInput {
  taskId: string
  force?: boolean
  keepTailCount?: number
}

export interface TaskCompactResult {
  success: boolean
  taskId: string
  foldedCount: number
  savedTokens: number
  summary: string
  message?: string
}

/* ── Context breakdown ─────────────────────────────────────────────────────
 * What fills the running session's context window, one row per real source.
 * Every number is an estimate from the app's own char/4 token estimator
 * unless a provider-reported measurement was available; the view says which
 * by its own fields (percent is against the configured budget, and
 * cacheHitPercent is null whenever no real cache figure exists).
 */

/** One source of context. Session ids come from the transcript, setup ids
 *  from what the next request carries beside it. */
export type ContextBreakdownCategoryId =
  | 'messages'
  | 'subagents'
  | 'files'
  | 'toolResults'
  | 'thinking'
  | 'checkpoint'
  | 'system'
  | 'tools'
  | 'skills'
  | 'mcp'
  | 'rules'
  | 'unattributed'

/** The chart tone a category paints with (the renderer maps it to a token). */
export type ContextBreakdownTone =
  | 'chart-1'
  | 'chart-2'
  | 'chart-3'
  | 'chart-4'
  | 'chart-5'
  | 'chart-6'
  | 'muted'

export interface ContextBreakdownCategory {
  id: ContextBreakdownCategoryId
  label: string
  tokens: number
  /** Share of the view's total, percent with one decimal. */
  percent: number
  /** A short honest detail (counts, server count, file count) when known. */
  meta?: string
  tone: ContextBreakdownTone
  /** The largest single things inside the category, biggest first. */
  items?: ContextBreakdownItem[]
  /** How many things the category holds, including the ones not in `items`. */
  itemCount?: number
}

/** One thing that takes room inside a category: a command, a file, a message. */
export interface ContextBreakdownItem {
  label: string
  tokens: number
}

/** One point of the per-message series: the estimated context size after
 *  that transcript position, and whether it is the series' peak. */
export interface ContextBreakdownPoint {
  index: number
  tokens: number
  peak: boolean
  /** What this message added on its own. */
  added?: number
  /** The category most of that addition belongs to. */
  category?: ContextBreakdownCategoryId
}

/** Read-only context composition for one task, as the Context pane shows it. */
export interface ContextBreakdownView {
  taskId: string
  /** Estimated tokens in context (never below the sum of the categories). */
  total: number
  /** The context budget the engine compacts against. */
  budget: number
  /** total / budget as a whole percent; may exceed 100 when over budget. */
  percent: number
  /** Provider-reported cache hit share, or null when no real source has one. */
  cacheHitPercent: number | null
  categories: ContextBreakdownCategory[]
  /** Estimated context size after each transcript message; empty when the
   *  task has no messages. */
  series: ContextBreakdownPoint[]
}

export interface DiffLine {
  /** ' ' unchanged, '-' removed by this action, '+' added by it. */
  sign: ' ' | '-' | '+'
  text: string
}

export type ApprovalReview =
  | { kind: 'library-page'; title: string; content: string; destination: string }
  | {
      kind: 'diff'
      path: string
      added: number
      removed: number
      truncated: boolean
      lines: DiffLine[]
      /** Shown when the change cannot be read as a diff at all. */
      note?: string
    }
  /** Something about to leave for another place: where, what, and every value. */
  | {
      kind: 'outgoing'
      place: string
      action: string
      fields: Array<{ label: string; value: string }>
    }

export interface ApprovalRequest {
  id: string
  taskId: string
  tool: string
  title: string
  summary: string
  details?: string
  risk: 'low' | 'medium' | 'high'
  allowAlways: boolean
  /** Set when "always" means "this folder", and which one. */
  grantFolder?: string
  /** The choices offered when this is a question rather than a permission. */
  options?: string[]
  /** When the question lapses; the tool then runs as if denied. */
  expiresAt?: string
  review?: ApprovalReview
  /** The kind of action being approved, so the card can say what it is. */
  actionClass?: string
  /** The same thing in plain words: "deletes a file", "spends money". */
  actionLabel?: string
  /** The fingerprint of this exact call. A standing permission is bound to
   *  it, so changing any argument asks again. */
  fingerprint?: string
  createdAt: string
  /** Enterprise escalation policy metadata when high risk actions require multi-party or role approval. */
  escalation?: {
    requiredRole: string
    dualApproval: boolean
    requiredApprovers: number
    state: 'pending' | 'approved' | 'denied'
    decisions: ApprovalDecisionRecord[]
    reason: string
  }
}

export type ApprovalRole = 'admin' | 'security_officer' | 'lead_engineer'

/** An approver identity established by trusted main-process authentication. */
export interface ApprovalIdentity {
  id: string
  role: ApprovalRole
}

export interface ApprovalDecisionRecord extends ApprovalIdentity {
  approved: boolean
  decidedAt: string
}

export interface ApprovalDecision {
  id: string
  approved: boolean
  always?: boolean
  /** For a question rather than a permission: the option the person chose. */
  answer?: string
  /** Renderer claims are ignored for escalated requests. Main must establish and
   * pass a verified ApprovalIdentity to the broker through its identity provider. */
  approverId?: string
  role?: ApprovalRole
}

/** What the undo trail recorded about one path a task touched. */
export interface SnapshotEntry {
  path: string
  state: 'file' | 'directory' | 'missing' | 'moved'
  /** Tool call this capture belongs to; the unit undo and redo move by. */
  stepId?: string
  /** Hash of the bytes the path held before the step. */
  before?: string
  /** Hash after the step, `null` for a folder, absent before it is applied. */
  after?: string | null
  bytes?: number
  movedTo?: string
  /** Set when the change cannot be undone, and why. */
  skipped?: string
  at: string
}

export interface RevertOutcome {
  restored: string[]
  removed: string[]
  left: Array<{ path: string; reason: string }>
}

export interface ScheduleRecord {
  id: string
  title: string
  prompt: string
  cron: string
  enabled: boolean
  providerId?: string
  model?: string
  permissionMode: PermissionMode
  folders: string[]
  createdAt: string
  lastRunAt?: string
  lastTaskId?: string
  /** One-time schedule: auto-disables after its single firing. */
  oneShot?: boolean
}

export interface CreateScheduleInput {
  title: string
  prompt: string
  cron: string
  enabled?: boolean
  providerId?: string
  model?: string
  permissionMode: PermissionMode
  folders?: string[]
  oneShot?: boolean
}

/* ── Common sub-agent layer ────────────────────────────────────────────────────
 * One registry, one runner, one tool — shared by both engines. A
 * sub-agent is a bounded worker the main agent calls as a tool: it never
 * addresses the user and never delegates further. These contracts are the
 * slice-1 surface; the runner and governed execution land in later slices.
 */
export type SubagentRole = 'research' | 'verify' | 'analyze'

/**
 * The full staff roster of the common sub-agent layer: the three baseline
 * workers, one chief-of-staff lead, and seven domain experts. Every value is
 * still a bounded leaf run. The lead is a persona of the main agent that only
 * plans; it is not a second orchestrator and cannot start another run.
 */
export type SubagentStaffRole =
  | SubagentRole
  | 'lead'
  | 'engineering'
  | 'security'
  | 'finance'
  | 'legal'
  | 'product'
  | 'operations'
  | 'design'

/** The compact report a sub-agent returns to the main agent's context. */
export interface SubagentResult {
  summary: string
  findings: string[]
  artifacts?: string[]
}

/**
 * One turn of a sub-agent run's own transcript: an instruction it was given or
 * a report it returned. It never holds the parent conversation, so a resumed
 * run continues from its own bounded history and nothing else.
 */
export interface SubagentTurn {
  role: 'user' | 'assistant'
  content: string
  at: string
}

/**
 * The permission ceiling a run inherited from its parent. It is a ceiling, not
 * a grant of its own: every field is a subset of what the parent already held.
 */
export interface SubagentPermissionSnapshot {
  permissionMode: PermissionMode
  /** Categories that survived inheritance. */
  categories: string[]
  /** Tool names the parent could already use and this run asked for. */
  grantedTools: string[]
  /** Standing approvals the parent already held for those tools. */
  inheritedGrants: { tool: string; folder?: string }[]
  /** Folders reachable for this run; a subset of the parent's. */
  folders: string[]
  /** Capabilities the role asked for that the parent could not grant. */
  withheldCategories: string[]
}

/** One observed sub-agent run, as shown in the task rail. */
export interface SubagentRun {
  id: string
  taskId: string
  role: SubagentStaffRole
  /**
   * When the run was dispatched to a markdown-defined enterprise role, that
   * spec id. `role` stays the app-staff fallback used by the handoff contract
   * so old records, guards, and the rail keep working.
   */
  markdownRole?: string
  instruction: string
  status: 'running' | 'completed' | 'failed' | 'cancelled'
  startedAt: string
  endedAt?: string
  result?: SubagentResult
  error?: string
  /**
   * The run's own bounded transcript, kept so a resumed run sees only its own
   * history. Absent on legacy runs; the runner bounds it on every write.
   */
  turns?: SubagentTurn[]
  /** The inherited permission ceiling at the run's last start or resume. */
  permissions?: SubagentPermissionSnapshot
}

/* ── Sub-agent switchboard (read-only IPC view) ─────────────────────────────
 * The switchboard's records carry mandates, briefs, answers and result text.
 * The renderer only gets lifecycle metadata: these types are the contract that
 * keeps content out of the view, not a rendering choice.
 */

/** The switchboard's role vocabulary (distinct from the staff roles above). */
export type SubagentSwitchboardRole =
  | 'researcher'
  | 'analyst'
  | 'engineer'
  | 'writer'
  | 'reviewer'
  | 'operator'

export type SubagentSwitchboardRunStatus =
  | 'spawning'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'reaped'

export type SubagentSwitchboardCallState =
  | 'ringing'
  | 'answered'
  | 'completed'
  | 'timeout'
  | 'busy'
  | 'declined'

/** One switchboard run: id, slot, role hint and lifecycle timestamps only. */
export interface SubagentSwitchboardRunView {
  id: string
  slot: string
  /** The role it was hired under, while this process still remembers it. */
  role: SubagentSwitchboardRole | null
  status: SubagentSwitchboardRunStatus
  started: string | null
  ended: string | null
}

/** One correlated call: its id and terminal/live state, never its brief. */
export interface SubagentSwitchboardCallView {
  id: string
  state: SubagentSwitchboardCallState
}

/** Secret-free snapshot of the switchboard for the read-only IPC surface. */
export interface SubagentSwitchboardView {
  runs: SubagentSwitchboardRunView[]
  calls: SubagentSwitchboardCallView[]
}

/* ── Event-triggered ephemeral sub-agents ───────────────────────────────────
 * Short-lived, isolated leaf runs triggered by schedule, file/workspace,
 * webhook/channel message, or parent coworker delegation. Each run is bound
 * to its parent's immutable engine ('personal' | 'work') with least-privilege
 * read-only tool scoping, bounded concurrency/TTL, audit logging, and disposal.
 */

export type EphemeralTriggerKind = 'schedule' | 'file' | 'webhook' | 'delegation'

export type EphemeralLifecycleStage =
  | 'spawned'
  | 'running'
  | 'completed'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'disposed'

export interface EphemeralSubagentLifecycleEvent {
  stage: EphemeralLifecycleStage
  at: string
  detail?: string
}

export interface EphemeralSubagentRun {
  id: string
  parentTaskId?: string
  parentCoworkerId?: string
  engineId: 'personal' | 'work'
  triggerKind: EphemeralTriggerKind
  triggerSource: string
  role: SubagentStaffRole
  instruction: string
  status: EphemeralLifecycleStage
  lifecycle: EphemeralSubagentLifecycleEvent[]
  allowedTools: string[]
  deniedTools: string[]
  ttlMs: number
  spawnedAt: string
  startedAt?: string
  endedAt?: string
  disposedAt?: string
  durationMs?: number
  summary?: string
  findings?: string[]
  error?: string
  errorCode?: string
  disposed: boolean
  audited: boolean
}

export interface EphemeralSubagentSnapshot {
  activeCount: number
  maxConcurrency: number
  runs: EphemeralSubagentRun[]
}

export interface EphemeralSubagentTriggerInput {
  triggerKind: EphemeralTriggerKind
  triggerSource: string
  instruction: string
  role?: SubagentStaffRole
  engineId?: 'personal' | 'work'
  parentTaskId?: string
  parentCoworkerId?: string
  requestedTools?: string[]
  ttlMs?: number
}

export interface EphemeralSubagentListFilter {
  engineId?: 'personal' | 'work'
  status?: EphemeralLifecycleStage
  triggerKind?: EphemeralTriggerKind
  limit?: number
}

export type TaskEvent =
  | { type: 'task'; task: Task }
  | { type: 'delta'; taskId: string; messageId: string; delta: string }
  | { type: 'thinking'; taskId: string; messageId: string; delta: string }
  | { type: 'status'; taskId: string; status: TaskStatus; error?: string }
  | { type: 'artifact'; taskId: string; artifact: Artifact }
  | { type: 'browser'; taskId: string; browser: BrowserState }
  | { type: 'toast'; level: 'info' | 'success' | 'error'; message: string; taskId?: string }
  | { type: 'subagent'; run: SubagentRun }

export type TableSeat = 'a' | 'b' | 'c' | 'd'
export type TableRole = 'idle' | 'host' | 'guest'
export type TableProposalStatus = 'pending' | 'approved' | 'withdrawn' | 'published'

export interface TablePeer {
  seat: TableSeat
  name: string
  device: string
  online: boolean
  joinedAt: string
}

export interface TableGoal {
  title: string
  detail: string
  due: string
  setBy: TableSeat
  updatedAt: string
}

export interface TableProposal {
  id: string
  title: string
  summary: string
  proposedBy: TableSeat
  keys: Partial<Record<TableSeat, boolean>>
  status: TableProposalStatus
  createdAt: string
  approvedAt?: string
  publishedAt?: string
  /** The seats that were at the table when this was proposed; all must turn a key. */
  seats?: TableSeat[]
  /** Set once published. Each desk marks its own side finished. */
  done?: Partial<Record<TableSeat, boolean>>
  /** Local task id per desk. Only meaningful on the machine that started it. */
  taskIds?: Partial<Record<TableSeat, string>>
}

export type TableLedgerStatus = 'shared' | 'pending' | 'approved' | 'withdrawn'

export interface TableLedgerEntry {
  id: string
  actor: TableSeat | 'joint'
  text: string
  status: TableLedgerStatus
  at: string
}

export interface TableState {
  role: TableRole
  /** This machine's seat at the table. */
  seat?: TableSeat
  code: string | null
  address: string | null
  port: number | null
  peers: TablePeer[]
  goal: TableGoal | null
  proposals: TableProposal[]
  ledger: TableLedgerEntry[]
  connected: boolean
  startedAt: string | null
  error?: string
}

export interface TableHostInput {
  name: string
}

export interface TableJoinInput {
  code: string
  address?: string
  name: string
}

export interface TableGoalInput {
  title: string
  detail?: string
  due?: string
}

export interface TableProposalInput {
  title: string
  summary: string
}

export interface TeamRole {
  id: string
  name: string
  title: string
  isAgent: boolean
  agentType?: string
  skills?: string[]
}

export interface PlaybookStep {
  id: string
  title: string
  roleId: string
  prompt: string
  toolSet?: string[]
  verificationCriteria?: string
  dependencies?: string[]
}

export interface TeamPlaybook {
  id: string
  title: string
  description: string
  createdAt: string
  updatedAt: string
  roles: TeamRole[]
  steps: PlaybookStep[]
  tags?: string[]
}

export interface ProofOfWorkRecord {
  proofId: string
  teamSessionId: string
  stepOrTaskId: string
  authorName: string
  roleId: string
  isAgent: boolean
  timestamp: string
  summary: string
  inputDigest: string
  outputDigest: string
  verificationPassed: boolean
  verificationDetails?: string
  prevHash: string
  recordHash: string
  signature: string
  keyId: string
}

export interface ProofOfWorkCertificate {
  certificateId: string
  teamSessionId: string
  playbookTitle?: string
  issuedAt: string
  totalProofs: number
  verifiedCount: number
  merkleRoot: string
  proofs: ProofOfWorkRecord[]
  signature: string
  signerKeyId: string
}

export type AgentCapability =
  | 'fs.read'
  | 'fs.write'
  | 'fs.delete'
  | 'shell.exec'
  | 'net.fetch'
  | 'browser.control'
  | 'document.create'
  | 'studio.run'
  | 'mission.dispatch'
  | 'memory.read'
  | 'memory.write'
  | 'tool.other'

export interface AgentPassport {
  passportId: string
  agentId: string
  agentRole: string
  principalName: string
  principalKeyId: string
  capabilities: AgentCapability[]
  allowedRoots: string[]
  maxToolCallsPerRun?: number
  validFrom: string
  validUntil: string
  revoked: boolean
  revocationReason?: string
  passportHash: string
  signature: string
  signerKeyId: string
  issuedAt: string
}

export interface IssuePassportInput {
  agentId: string
  agentRole: string
  principalName?: string
  capabilities: AgentCapability[]
  allowedRoots?: string[]
  validityHours?: number
  maxToolCallsPerRun?: number
}

export interface MnemeNode {
  id: string
  title: string
  path: string
  tags: string[]
  links: string[]
  summary: string
  updatedAt: string
}

export interface MnemeGraphSummary {
  nodeCount: number
  linkCount: number
  nodes: MnemeNode[]
  lastIndexedAt: string
}

export interface KubernisInsight {
  id: string
  title: string
  description: string
  severity: 'info' | 'suggestion' | 'warning'
  suggestedAction?: string
  sourceFile?: string
  timestamp: string
}

export type KubernisSeverity = KubernisInsight['severity']

/** What a person has done with an insight. `acted` means a task was started
 *  from it; `dismissed` means they said "not now" and it stays said. */
export type ProactiveInsightStatus = 'open' | 'dismissed' | 'acted'

/**
 * One proactive finding as the app keeps it. The engine's shape alone was never
 * enough to act on: it had no folder, no fingerprint to stop the next heartbeat
 * re-raising the same thing, and no record of what the person already decided.
 */
export interface ProactiveInsight extends KubernisInsight {
  /** The folder the finding is about. Needed to hand the work to a task. */
  workspacePath: string
  /** The folder's display name, worked out in the main process, where the
   *  path separators actually mean something. */
  workspaceLabel: string
  /** Stable across runs: what the dedupe keys on. */
  fingerprint: string
  status: ProactiveInsightStatus
  firstSeenAt: string
  lastSeenAt: string
  dismissedAt?: string
  actedAt?: string
  /** The task `Act now` started, so the second click cannot start a second one. */
  taskId?: string
  /** Why an action failed, in plain English, when it did. */
  actionError?: string
}

/** The watcher's own settings. Kept beside the watcher, not in the general
 *  settings blob, because the watcher owns its state and its cadence. */
export interface ProactiveConfig {
  enabled: boolean
  /** Folders chosen through the app's folder picker. */
  folders: string[]
  /** Also look in the folders the app's own tasks work in. */
  includeTaskWorkspaces: boolean
  /** How often a heartbeat is allowed to kick off a real look. */
  cadenceMinutes: number
  /** Findings quieter than this are not raised. */
  minSeverity: KubernisSeverity
  /** One short brief at 09:00 in `briefTimezone`, on days something happened. */
  dailyBrief?: boolean
  /** IANA zone for the daily brief (e.g. "Europe/Berlin"); UTC when unset. */
  briefTimezone?: string
}

/** Memory engine banks (Retain · Recall · Reflect), vault-isolated. */
export type MemoryBankName = 'personal' | 'workspace' | 'agent' | 'organizational'
export type MemoryFactTypeName = 'world' | 'experience' | 'opinion' | 'observation'

export interface MemoryEngineBankView {
  bank: MemoryBankName
  vault: string
  facts: number
  observations: number
  mentalModels: number
  version: number
  updatedAt: string | null
}

export interface MemoryEngineFactView {
  id: string
  bank: MemoryBankName
  type: Exclude<MemoryFactTypeName, 'observation'>
  text: string
  quote: string
  entities: string[]
  tags: string[]
  confidence?: number
  sourceKind: string
  sourceRef?: string
  mentionedAt: string
  accessCount: number
}

export interface MemoryEngineObservationView {
  id: string
  bank: MemoryBankName
  text: string
  subjects: string[]
  evidenceIds: string[]
  proofCount: number
  updatedAt: string
}

export interface MemoryEngineMentalModelView {
  id: string
  bank: MemoryBankName
  question: string
  answer: string
  evidenceIds: string[]
  builtAt: string
  bankVersion: number
}

export interface MemoryEngineSnapshotView {
  vault: string
  banks: MemoryEngineBankView[]
  recentFacts: MemoryEngineFactView[]
  observations: MemoryEngineObservationView[]
  mentalModels: MemoryEngineMentalModelView[]
  directives: MemoryEngineDirectiveView[]
  improvements: MemoryEngineImprovementView[]
}

export interface MemoryEngineDirectiveView {
  id: string
  bank: MemoryBankName
  text: string
  proofCount: number
  promotedAt: string
}

export interface MemoryEngineImprovementView {
  id: string
  kind: 'retained' | 'reinforced' | 'corrected' | 'directive-promoted' | 'model-refreshed' | 'forgotten'
  bank: MemoryBankName
  detail: string
  at: string
}

export interface MemoryEngineRecallHitView {
  kind: 'fact' | 'observation'
  id: string
  bank: MemoryBankName
  type: MemoryFactTypeName
  text: string
  score: number
  proofCount?: number
}

export interface MemoryEngineReflectView {
  answer: string
  citations: string[]
  layer: 'mental-model' | 'observation' | 'fact' | 'none'
  usedIds: string[]
}

/**
 * Secured Memory: the password-locked credential vault beside plain memory.
 * The view deliberately has NO secret field — entries cross IPC (and return
 * from the agent tool) as labels only, so a stored secret can never be read
 * back into the renderer or the model through this contract.
 */
export interface SecureMemoryEntryView {
  id: string
  label: string
  username?: string
  notes?: string
  createdAt: string
  updatedAt: string
  hasSecret: true
}

export interface SecureMemoryStatus {
  initialized: boolean
  locked: boolean
}

export interface SecureMemoryAddInput {
  label: string
  username?: string
  secret: string
  notes?: string
}

export interface SecureMemoryUpdateInput {
  id: string
  label?: string
  username?: string
  secret?: string
  notes?: string
}

export interface SecureMemoryDeleteResult {
  deleted: boolean
}

/** One credential reference as the Agent Systems status surface may show
 * it: metadata only — the value itself never crosses the bridge. */
export interface AgentSystemCredentialRef {
  ref: string
  label: string
  headerName: string
  scheme: string
  scopes: string[]
  createdAt: string
  hasValue: boolean
}

/** Secret-free snapshot of the native agent-mechanism services for the
 * Settings → Policies → Agent Systems card. */
export interface AgentSystemsStatus {
  teammates: { id: string; name: string; job: string; isPrimary: boolean; status: string }[]
  credentialRefs: AgentSystemCredentialRef[]
  toolTrust: { name: string; score: number; tier: string }[]
  openSandboxDenials: number
  pendingApprovals: number
  pendingHandoffsToPrimary: number
  routines: number
  rewind: { trackedActions: number; irreversible: number }
  agentAuthority: {
    agents: number
    revokedAgents: number
    killSwitchActive: boolean
    pendingApprovals: number
  }
  sensitivity: {
    total: number
    byRoute: Record<'local' | 'cloud' | 'redacted-cloud' | 'block', number>
  }
  flightRecorder: { events: number; verified: boolean }
  coworkPlans: number
  wakeBudgets: {
    scopeKind: string
    scopeId: string
    spentUsd: number
    limitUsd: number | null
    pct: number | null
    state: string
  }[]
  activeRuns: {
    total: number
    running: number
    paused: number
    recent: { runId: string; taskId: string; status: string; attempts: number; updatedAt: string }[]
  }
  budgetIncidents: { open: number; hardStops: number }
  outcomeVerifications: number
  externalAdapters: number
  openIncidents: {
    id: string
    scopeKind: string
    scopeId: string
    threshold: string
    observedUsd: number
    limitUsd: number
    pct: number
    window: string
    createdAt: string
  }[]
  sandboxGrants: {
    id: string
    namespaceId: string
    kind: string
    detail: string
    approvedBy: string
    createdAt: string
  }[]
  computeDrivers: {
    id: string
    label: string
    kind: string
    enabled: boolean
    endpoint: string | null
    probeState: string
    lastProbeAt: string | null
    lastProbeDetail: string | null
  }[]
  /** Proceeder loop status (metadata/counts only; null until first use). */
  proceeder: {
    state: string
    mode: string
    plannerRef: string
    framesSent: number
    framesSkipped: number
    stepsRun: number
    journalEntries: number
    lastError?: string
  } | null
}

/* ── Proactive loop: the standing-watch engine ───────────────────────────── */

/** The signal sources a watch can listen to. */
export type ProactiveLoopSignalKind =
  | 'task_aging'
  | 'goal_at_risk'
  | 'kpi_gap'
  | 'channel_mention'
  | 'file_changed'
  | 'cadence_event'
  | 'inbox_idle'
  | 'handoff_stalled'
  | 'budget_pressure'

/** What happens when a watch fires. */
export type ProactiveLoopWatchDisposition = 'draft_initiative' | 'message_owner' | 'surface_only'

/** The governed lifecycle of self-initiated work. */
export type ProactiveLoopInitiativeStatus =
  | 'candidate'
  | 'triaged'
  | 'drafted'
  | 'dispatched'
  | 'observed'
  | 'settled'
  | 'parked'
  | 'dismissed'

/** The operating-rhythm events the cadence engine runs. */
export type ProactiveLoopCadenceKind =
  | 'daily_standup'
  | 'weekly_business_review'
  | 'weekly_pipeline_review'
  | 'monthly_board_pack'
  | 'monthly_finance_close'
  | 'quarterly_planning'
  | 'quarterly_security_review'
  | 'annual_charter_review'

export interface ProactiveLoopOverviewView {
  paused: boolean
  watchedCoworkers: number
  openInitiatives: number
  openNudges: number
  spendTodayMicros: number
  dailyCapMicros: number
}

export interface ProactiveLoopWatchView {
  id: string
  coworkerId: string
  label: string
  signalKinds: ProactiveLoopSignalKind[]
  disposition: ProactiveLoopWatchDisposition
  cooldownMinutes: number
  maxPerDay: number
  severityFloor: number
  enabled: boolean
  createdVia: string
  createdAt: string
  firedAt: string[]
}

/** What the watch editor sends (selector stays out: it is source-specific). */
export interface ProactiveLoopWatchCreateInput {
  coworkerId: string
  label: string
  signalKinds: ProactiveLoopSignalKind[]
  disposition: ProactiveLoopWatchDisposition
  cooldownMinutes: number
  maxPerDay: number
  severityFloor: number
}

export interface ProactiveLoopInitiativeView {
  id: string
  coworkerId: string
  watchId: string | null
  signalKinds: ProactiveLoopSignalKind[]
  title: string
  brief: string
  status: ProactiveLoopInitiativeStatus
  requiresApproval: boolean
  approvalId: string | null
  budgetCapMicros: number
  runId: string | null
  createdAt: string
  updatedAt: string
  settledAt: string | null
  outcome: string | null
  revisitAt: string | null
}

export interface ProactiveLoopNudgeView {
  id: string
  ownerId: string
  owedTo: string | null
  what: string
  subjectId: string | null
  /** Ladder rung: 0 = not yet due, 1 = owner, 2 = manager, 3 = human. */
  rung: number
  createdAt: string
  dueAt: string
  escalatedAt: string | null
  resolvedAt: string | null
  resolution: 'delivered' | 'cancelled' | 'superseded' | null
}

/** One heartbeat cycle's record (the brief, not the whole signal list). */
export interface ProactiveLoopHeartbeatView {
  coworkerId: string
  cycle: number
  startedAt: string
  scored: Array<{ kind: string; score: number }>
  decision: string
  initiativeId: string | null
  quiet: boolean
}

export interface ProactiveLoopCadenceView {
  kind: ProactiveLoopCadenceKind
  on: 'daily' | 'weekly' | 'monthly' | 'quarterly'
  hourUtc: number
  chairId: string
  attendeeIds: string[]
  agenda: string[]
  skipAfterHours: number
}

/* ── Company template ────────────────────────────────────────────────────── */

export interface CompanyDecisionRightView {
  decision: string
  driver: string
  approvers: string[]
  contributors: string[]
  escalatesTo: string
  rule: string
}

export interface CompanyEscalationRuleView {
  situation: string
  ladder: string[]
  humanAfterRungs: number
}

export interface CompanyMeetingView {
  cadence: ProactiveLoopCadenceKind
  chair: string
  attendees: string[]
  timeboxMinutes: number
  agenda: string[]
  output: string
}

export interface CompanyCharterView {
  mission: string
  principles: string[]
  decisionRights: CompanyDecisionRightView[]
  escalation: CompanyEscalationRuleView[]
  meetings: CompanyMeetingView[]
  prohibitions: string[]
  /** The template drift fingerprint (not a security hash). */
  digest: string
}

export interface CompanyDepartmentView {
  id: string
  name: string
  mandate: string
  ledBy: string
  kpis: Array<{ name: string; cadence: string; target: string }>
  sharedDrives: string[]
  accentHue: number
}

export interface CompanyOperatingSystemView {
  reviews: Array<{
    cadence: string
    departmentId: string
    chairSlug: string
    attendeeSlugs: string[]
    agenda: string[]
  }>
  standup: {
    chairSlug: string
    attendeeSlugs: string[]
    secondsPerSpeaker: number
    questions: string[]
  }
  boardPack: {
    chairSlug: string
    sections: Array<{ title: string; ownerSlug: string }>
  }
}

export interface CompanyPositionView {
  slug: string
  title: string
  role: string
  departmentId: string
  reportsTo: string | null
  mandate: string
  responsibilities: Array<{
    area: string
    goodIs: string
    metric: string
    target: number
  }>
  watches: Array<{
    label: string
    signalKinds: ProactiveLoopSignalKind[]
    disposition: ProactiveLoopWatchDisposition
    cooldownMinutes: number
    maxPerDay: number
    severityFloor: number
  }>
  accentHue: number
  monthlyBudgetMicros: number
}

export interface CompanyBootstrapStatusView {
  templateId: string
  bootstrappedAt: string | null
  bootstrapped: boolean
  seatCount: number
  assignments: Record<string, string>
  departmentGoalIds: Record<string, string>
  charterDigest: string
  /** Digest of the charter in this build, for drift detection. */
  currentCharterDigest: string
}

/* ── Harness kernel ──────────────────────────────────────────────────────── */

export interface HarnessReceiptView {
  id: string
  seq: number
  tool: string
  risk: string
  wall: string
  outcome: string
  findings: number
  at: string
  reason?: string
}

export interface HarnessStatusView {
  receipts: {
    total: number
    lastSeq: number
    verified: boolean
    brokenAt?: number
  }
  /** Newest receipts, bounded (metadata only). */
  recent: HarnessReceiptView[]
  hazardReports: number
  checkpoints: { total: number; unrestored: number }
}

export interface HarnessReceiptVerifyView {
  ok: boolean
  brokenAt?: number
  count: number
}

/** The takeover state machine's snapshot, as the renderer banner reads it. */
export interface ComputerHandoffView {
  scope: string
  state: 'idle' | 'requested' | 'taken' | 'released' | 'expired'
  blocked: boolean
  blockReason: string | null
  active: {
    id: string
    scope: string
    state: 'requested' | 'taken' | 'released' | 'expired'
    reason: string
    requestedBy?: string
    takenBy?: string
    ttlMs: number
    createdAt: string
    expiresAt: string
    takenAt?: string
    finishedAt?: string
    events: { event: 'requested' | 'taken' | 'released' | 'expired'; at: string; reason?: string }[]
  } | null
}

export interface TeammateHandoffView {
  id: string
  fromTeammateId: string
  toTeammateId: string
  task: string
  status: 'pending' | 'accepted' | 'completed' | 'rejected'
  createdAt: string
  resolvedAt?: string
  /** The completing teammate's reply text, when the handoff was resolved
   *  with one; absent on older records resolved without a reply. */
  result?: string
  /** Teammate that resolved this handoff, when recorded. */
  resolvedBy?: string
  /** Task this handoff belongs to, when known. */
  taskId?: string
}

/** A coworker's model assignment: provider and model ids only, never a
 *  credential or an endpoint. */
export interface TeammateModelChoice {
  providerId: string
  modelId: string
}

/**
 * The hue palette a coworker avatar can wear, in degrees on the colour wheel.
 * Stored per coworker, so the choice survives restarts and names changes.
 */
export const TEAMMATE_AVATAR_HUES = [18, 43, 92, 152, 186, 210, 258, 330] as const

/**
 * The face/shape vocabulary of a coworker avatar. Bounded on purpose: the
 * renderer maps each id onto one silhouette of the avatar renderer,
 * and the stored value is always one of these.
 */
export const TEAMMATE_AVATAR_GLYPHS = [
  'round',
  'organic',
  'boxy',
  'nub',
  'hexagon',
  'sun'
] as const
export type TeammateAvatarGlyph = (typeof TEAMMATE_AVATAR_GLYPHS)[number]

/**
 * A coworker's whole face as seven short words, `body.coat.eyes.mouth.ears.wear.dye`.
 * A leading `~` means it follows the name. The renderer owns the vocabulary;
 * this only bounds what may be stored.
 */
export const TEAMMATE_AVATAR_FACE = /^~?[a-z]{2,12}(\.[a-z]{2,12}){6}((\.[a-z]{2,12}){3})?$/

/**
 * The avatar a teammate record without stored choices falls back to: a
 * deterministic pick from the id, so a migrated record keeps a stable face
 * instead of every old coworker collapsing onto one default.
 */
export function defaultTeammateAvatar(id: string): {
  hue: number
  glyph: TeammateAvatarGlyph
} {
  let hash = 0
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0
  }
  return {
    hue: TEAMMATE_AVATAR_HUES[hash % TEAMMATE_AVATAR_HUES.length]!,
    glyph:
      TEAMMATE_AVATAR_GLYPHS[
        Math.floor(hash / TEAMMATE_AVATAR_HUES.length) % TEAMMATE_AVATAR_GLYPHS.length
      ]!
  }
}

/**
 * The create input for the coworker bridge. The Engine is required here:
 * it decides the toolbelt, the approval posture and the data boundary, and
 * it is fixed for the coworker's whole life.
 */
export interface TeammateCreateInput {
  name: string
  job: string
  description?: string
  /** Standing instructions (the brief every session starts with): the role
   *  brief and the knowledge the owner attached. Bounded by the IPC schema. */
  instructions?: string
  engineId: EngineId
  model?: TeammateModelChoice
  /** The avatar's colour in degrees (0-359); seeded from the id when omitted. */
  avatarHue?: number
  /** The avatar's face/shape; seeded from the id when omitted. */
  avatarGlyph?: TeammateAvatarGlyph
  /** The whole face (see TEAMMATE_AVATAR_FACE); wins over hue and glyph. */
  avatarFace?: string
}

/**
 * The update input. There is deliberately no `engineId`: the strict IPC
 * schema refuses one, and the registry's typed engine error is the backstop.
 */
export interface TeammateUpdateInput {
  id: string
  name?: string
  job?: string
  description?: string
  /** Replacement standing instructions; empty clears them. */
  instructions?: string
  model?: TeammateModelChoice
  avatarHue?: number
  avatarGlyph?: TeammateAvatarGlyph
  avatarFace?: string
}

/**
 * The secret-free coworker projection the create/update bridge returns.
 * Identity, the fixed Engine, lifecycle status, model ids and a tool count
 * only: no instructions, no reporting links, no storage paths, no secrets.
 */
export interface TeammateCoworkerView {
  id: string
  name: string
  job: string
  description: string
  engineId: EngineId
  /** The teammate lifecycle status (`ready`, `paused`, …). */
  status: string
  model: TeammateModelChoice | null
  /** How many tools the Engine recorded on this coworker. */
  toolCount: number
  /** The coworker avatar's colour in degrees (0-359) and face/shape. */
  avatarHue: number
  avatarGlyph: TeammateAvatarGlyph
  avatarFace?: string
  createdAt: string
}

/** How a goal's outcome criterion is checked, as the renderer reads it. */
export type OutcomeCriterionKindView = 'test' | 'file-exists' | 'command' | 'manual'

/** One outcome criterion of a goal graph record, as the renderer reads it. */
export interface OutcomeCriterionView {
  id: string
  description: string
  kind: OutcomeCriterionKindView
  /** File path (file-exists) or command line (command/test); unused for manual. */
  target?: string
  /** Output the command/test must contain to pass; optional expected substring. */
  expected?: string
}

/** A goal graph record, exactly as the GoalGraph service persists it. */
export interface GoalRecordView {
  id: string
  title: string
  parentGoalId?: string
  outcomeCriteria?: OutcomeCriterionView[]
  definitionOfDone?: string
  /** Continuations allowed after failed verification. */
  maxContinuations?: number
  status: 'active' | 'achieved' | 'abandoned'
  createdAt: string
  updatedAt: string
}

/** A lifecycle point a hook can run at, as the renderer reads it. */
export type HookEventView =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PostToolUse'
  | 'SubagentStart'
  | 'QueryEnd'

/** The safety verdict of one hook command's deterministic scan. */
export type HookSafetyView = 'trusted' | 'needs-attention'

/** One lifecycle hook record, exactly as the hooks service persists it. */
export interface HookRecordView {
  id: string
  event: HookEventView
  /** Tool-name glob for Pre/PostToolUse hooks; absent matches every tool. */
  matcher?: string
  command: string
  enabled: boolean
  safety: HookSafetyView
  safetyReason?: string
  createdAt: string
  updatedAt: string
}

/** Create input for a hook; ids and the safety verdict are minted by main. */
export interface HookCreateInput {
  event: HookEventView
  matcher?: string
  command: string
}

/** A safety-scan preview for a draft command (the hooks:check reply). */
export interface HookCheckView {
  safety: HookSafetyView
  reason?: string
}

/** Create input for a goal; criterion ids are minted by the main process. */
export interface GoalCreateInput {
  title: string
  parentGoalId?: string
  outcomeCriteria?: Array<Omit<OutcomeCriterionView, 'id'>>
  definitionOfDone?: string
  maxContinuations?: number
}

/** One of the person's own permission rules: pattern-matched, most specific
 *  wins. `deny` blocks outright, `ask` forces a human turn, `allow` is inert
 *  (the governance gate's own verdicts always stand). */
export interface PermissionRule {
  id: string
  tool: string
  pattern: string
  action: 'allow' | 'ask' | 'deny'
  createdAt: string
}

/** One step of a long-horizon mission, as the renderer reads it. */
export interface HorizonStep {
  id: string
  title: string
  description: string
  kind: 'run' | 'reason' | 'human' | 'reflection'
  dependsOn: string[]
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  attempts: number
  taskId?: string
  lastError?: string
  startedAt?: number
  finishedAt?: number
}

/** A durable long-horizon goal and its checkpointed step graph. */
export interface HorizonMission {
  id: string
  goal: string
  title: string
  status: 'running' | 'awaiting_human' | 'blocked' | 'done' | 'failed' | 'cancelled'
  steps: HorizonStep[]
  folder?: string
  permissionMode?: PermissionMode
  note?: string
  createdAt: number
  updatedAt: number
}

/** One watched folder as the last look actually saw it. A folder that could not
 *  be read reports why rather than vanishing from the list. */
export interface ProactiveWatchState {
  path: string
  label: string
  readable: boolean
  note?: string
  raisedCount: number
}

export type ProactiveRunOutcome = 'ok' | 'partial' | 'failed'

/** The watcher's own account of itself, so the screen can be honest about
 *  whether it is running, when it last looked, and what it could not read. */
export interface ProactiveStatus {
  config: ProactiveConfig
  /** Whether the watcher is listening to the background heartbeat at all. */
  attached: boolean
  /** A look is in progress right now. */
  running: boolean
  lastRunAt: string | null
  lastOutcome: ProactiveRunOutcome | null
  lastError: string | null
  /** The gap the app waits before it will look again, whether or not a beat lands in it. */
  dueInMinutes: number | null
  watching: ProactiveWatchState[]
}

export interface ProactiveSnapshot {
  insights: ProactiveInsight[]
  status: ProactiveStatus
}

export type HarmoniaDecisionKind = 'patch' | 'action' | 'insight' | 'review'
export type HarmoniaDecisionStatus = 'pending' | 'accepted' | 'rejected' | 'applied'

export interface HarmoniaDecisionCard {
  cardId: string
  agentId: string
  agentName: string
  title: string
  summary: string
  kind: HarmoniaDecisionKind
  diff?: string
  suggestedAction: string
  status: HarmoniaDecisionStatus
  timestamp: string
  metadata?: Record<string, unknown>
}

export interface HarmoniaDecisionInput {
  agentId: string
  agentName: string
  title: string
  summary: string
  kind: HarmoniaDecisionKind
  diff?: string
  suggestedAction: string
  metadata?: Record<string, unknown>
}

export interface AppInfo {
  version: string
  platform: string
  userDataPath: string
  isDev: boolean
  /** The operating-system account name, used only to seed the local profile. */
  userName?: string
}

export type BackendPermissionRule = 'allow' | 'deny' | 'ask'

export interface BackendProviderInfo {
  id: string
  name: string
  defaultModel: string
  available: boolean
  keyEnv: string | null
}

export interface BackendTierInfo {
  id: string
  name: string
  desc: string
  env: string[]
  model: string
  thinking: boolean
  effort: string | null
  multiplier: string
  context: number
}

export interface BackendAccountPublic {
  name: string
  email: string
  role: string
  planName: string
  planCredits: number
  addOnCredits: number
  creditBudget: number
}

export interface BackendGroundedActionsPublic {
  enabled: boolean
  baseUrl: string
  apiKey: string
  model: string
  language: string
  temperature: number
  maxTokens: number
  maxSteps: number
}

export interface BackendSettingsPublic {
  providerId: string
  baseUrl: string
  apiKey: string
  hasApiKey: boolean
  model: string
  resolvedModel: string
  systemPrompt: string
  temperature: number
  maxOutputTokens: number
  maxIterations: number
  sandbox: boolean
  memoryEnabled: boolean
  permissions: Record<string, BackendPermissionRule>
  workspace: string | null
  tier: string
  tierConfig: Record<string, unknown>
  permissionMode: string
  computerUse: boolean
  avatar: string
  appIcon: string
  groundedActions: BackendGroundedActionsPublic
  mode: string
  account: BackendAccountPublic
  providers: BackendProviderInfo[]
  [key: string]: unknown
}

export interface BackendThemeStyle {
  id: string
  label: string
  builtin: boolean
  note: string
  accent: string
  swatches: Array<{ name: string; hex: string }>
  modes: string[]
}

export interface BackendModeInfo {
  id: string
  label: string
  greeting: string
  accent: string
  accentSoft: string
  accentText: string
  extras: string[]
}

export interface BackendCredits {
  plan: { used: number; total: number; remaining: number }
  addon: { used: number; total: number; remaining: number }
  tokens: number
  planName: string
}

export interface BackendMemoryNote {
  id: string
  text: string
  scope: string
  tags: string[]
  source: string
  createdAt: number
}

export interface BackendUsageSummary {
  days: Array<{ date: string; total: number; level: number }>
  totals: { prompt: number; completion: number; total: number; calls: number }
  byAgent: Record<string, number>
  monthLabels: Array<{ key: string; label: string }>
}

export interface BackendGatewayState {
  running: boolean
  url: string | null
  port: number | null
  agents: unknown[]
  bindings: unknown[]
  automations: unknown[]
  channels: unknown[]
}

export interface BackendWorkState {
  connected: boolean
  account: { email?: string; name?: string } | null
}

export interface BackendWorkFile {
  id: string
  name: string
  size?: number
  modified?: string
}

export interface BackendWorkMail {
  id: string
  subject: string
  from?: string
  received?: string
}

export type BackendEvent =
  | { type: 'permission'; id: string; tool: string; description?: string }
  | { type: 'provider'; providerId: string; model: string }
  | { type: 'gateway'; message: string }
  | { type: 'notice'; level: 'info' | 'success' | 'error'; message: string }

/* â”€â”€ Briefs: the proactive surface â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
 * These mirror the engine's shapes one for one. The panel used to read a
 * brief that had a `summary` and `topPriorities` â€” fields the engine has
 * never produced â€” so the surface showed blanks and threw when a brief
 * existed. The contract lives here now, where both sides can read it.
 *
 * A brief is what the app says out loud on a schedule. The watcher above
 * (`ProactiveInsight`) is the other half of the same surface: what it says
 * when it found something itself. Two shapes, two jobs â€” do not merge them.
 */
export type ConsequenceLevel = 'low' | 'medium' | 'high' | 'critical'

/** The brief's own answer to a pending gate. Named apart from the permission
 *  system's `ApprovalDecision`, which is the { id, approved } record the tool
 *  gate posts â€” two different decisions that shared one name until now. */
export type BriefDecision = 'allow_once' | 'always_allowed' | 'refused'

export interface BriefApprovalItem {
  id: string
  actionType: string
  title: string
  description: string
  targetResource: string
  parameters: Record<string, unknown>
  consequenceLevel: ConsequenceLevel
  status: 'pending' | BriefDecision
  requestedAt: string
  decidedAt?: string
  decisionNote?: string
}

export interface BriefTriageItem {
  id: string
  source: 'workspace' | 'git' | 'communications' | 'calendar' | 'system' | 'custom'
  title: string
  content: string
  urgency: 'critical' | 'high' | 'normal' | 'low'
  category: 'action_required' | 'review_needed' | 'informational' | 'background_work'
  suggestedAction?: string
  status: 'unread' | 'action_required' | 'resolved' | 'dismissed'
  receivedAt: string
}

export interface BriefReport {
  briefId: string
  date: string
  headline: string
  summaryMarkdown: string
  highPriorityItems: BriefTriageItem[]
  pendingApprovals: BriefApprovalItem[]
  generatedAt: string
}

export interface BriefStatus {
  ready: boolean
  triage: {
    totalItemsCount: number
    pendingActionCount: number
    criticalCount: number
    resolvedCount: number
  }
  approvals: {
    totalRequestsCount: number
    pendingCount: number
    allowedOnceCount: number
    alwaysAllowedCount: number
    refusedCount: number
  }
  privacy: { vaultStoredTokens: number; totalLeaksPrevented: number }
  protocol: { activeSessionsCount: number; totalDeltasEmitted: number; activeWidgetsCount: number }
  latestBrief: BriefReport | null
}

/** What a caller may push into the triage stream. */
export interface BriefTriageInput {
  source: BriefTriageItem['source']
  title: string
  content: string
  urgency?: BriefTriageItem['urgency']
  category?: BriefTriageItem['category']
}

export interface BackendApi {
  settings: () => Promise<BackendSettingsPublic>
  saveSettings: (patch: Partial<BackendSettingsPublic>) => Promise<BackendSettingsPublic>
  credits: () => Promise<BackendCredits>
  themes: () => Promise<BackendThemeStyle[]>
  modes: () => Promise<BackendModeInfo[]>
  providers: () => Promise<BackendProviderInfo[]>
  tiers: () => Promise<BackendTierInfo[]>
  listMemories: () => Promise<BackendMemoryNote[]>
  addMemory: (input: {
    text: string
    scope?: string
    tags?: string[]
  }) => Promise<BackendMemoryNote[]>
  removeMemory: (id: string) => Promise<BackendMemoryNote[]>
  importMemories: (text: string) => Promise<BackendMemoryNote[]>
  usage: () => Promise<BackendUsageSummary>
  startGateway: () => Promise<BackendGatewayState>
  stopGateway: () => Promise<BackendGatewayState>
  gatewayStatus: () => Promise<BackendGatewayState>
  gatewayToken: () => Promise<string>
  subscriptionStatus: () => Promise<{ connected: boolean }>
  subscriptionModels: () => Promise<string[]>
  workStatus: () => Promise<BackendWorkState>
  workBeginSignIn: (clientId?: string) => Promise<{ prompt: string }>
  workCompleteSignIn: () => Promise<{ ok: boolean; email?: string; error?: string }>
  workDisconnect: () => Promise<{ ok: boolean }>
  workFiles: () => Promise<BackendWorkFile[]>
  workMail: () => Promise<BackendWorkMail[]>
  computerStatus: () => Promise<{ enabled: boolean }>
  groundedActionsStatus: () => Promise<{ enabled: boolean; model: string; baseUrl: string }>
  marketplaceSearch: (query: string) => Promise<unknown[]>
  marketplaceInstall: (id: string) => Promise<{ ok: boolean }>
  registrySearch: (query: string) => Promise<unknown[]>
  externalAgentStatus: () => Promise<{ installed: boolean; version?: string }>
  answerPermission: (id: string, allowed: boolean) => Promise<{ ok: boolean }>
  onEvent: (cb: (event: BackendEvent) => void) => () => void
}

export interface EnterpriseControlApi {
  snapshot: () => Promise<EnterpriseControlSnapshot>
  mutate: (mutation: EnterpriseControlMutation) => Promise<EnterpriseControlSnapshot>
  authorize: (request: EnterpriseAuthorization) => Promise<EnterpriseDecision>
  revision: (revision: number) => Promise<{ info: EnterpriseRevisionInfo; state: EnterpriseControlState }>
}


export interface CoworkState {
  wired: boolean
  reason?: string
  sessions: CoworkSession[]
}

export interface CoworkRunInput {
  objective: string
  sessionKey?: string
  mode?: 'cowork'
  teamSize?: number
  approvalPolicy?: 'strict' | 'lenient'
  checkpointInterval?: number
}

export interface CoworkRunResult {
  sessionKey: string
  result: string
}
export interface CoworkChannelManifestField {
  key: string
  label: string
  type: 'string' | 'password' | 'number' | 'boolean' | 'select' | 'textarea' | 'file'
  required: boolean
  placeholder?: string
  help?: string
  options?: { value: string; label: string }[]
  pattern?: string
  default?: unknown
}

export interface CoworkChannelManifest {
  id: string
  name: string
  description: string
  icon: string
  category: string
  requiresAuth: boolean
  fields: CoworkChannelManifestField[]
  capabilities: {
    inbound?: boolean
    outbound?: boolean
    media?: boolean
    threads?: boolean
    reactions?: boolean
    editing?: boolean
    deletion?: boolean
    typing?: boolean
    readReceipts?: boolean
  }
}

/** One work messaging channel, as the settings UI needs to see it. */
export interface CoworkChannelStatus {
  id: string
  name: string
  connected: boolean
  linkState: 'linked' | 'not-linked' | 'unknown'
  detail?: string
  accounts: { id: string; linked: boolean; label?: string }[]
}

export interface CoThinkHandoff {
  readonly id: string
  readonly createdAt: string
  readonly title: string
  readonly summary: string
  readonly surface: 'home' | 'conversation' | 'plan' | 'activity' | 'controls'
  readonly selfimpulseMode: 'chat' | 'cowork'
  readonly positions: readonly string[]
  readonly openQuestions: readonly string[]
  readonly runId: string | null
  readonly artifactIds: readonly string[]
}

/** What actually carried a web search, in the person's terms. */
export type WebSearchCarrier = 'search-browser' | 'plain-request' | 'none'

/** One text-only web result. No remote page or DOM ever crosses this boundary. */
export interface WebSearchResult {
  title: string
  url: string
  snippet: string
  engine: string
  verifiedSource?: boolean
}

/**
 * The honest result of one web search: which carrier ran, why, and the text-only
 * results. A machine with nothing installed is never disabled — the plain
 * request carries the query and the outcome says so. An empty result set with
 * `carrier: 'none'` means no carrier could answer, never a fake result.
 */
export interface WebSearchOutcome {
  query: string
  results: WebSearchResult[]
  sourceEngine: string
  carrier: WebSearchCarrier
  note: string
  durationMs: number
  stealthEvaded: boolean
}

// ── Work engine analytics IPC contracts ─────────────────────────────────────
// Read-only views over the engine's analytic modules. Every string is bounded at
// the IPC boundary and every view omits document bodies, payloads, host paths
// and other content that could carry secrets or personal data.

export interface EngineErrorView {
  code: string
  message: string
}

export type EngineResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: EngineErrorView }

export interface EngineKnowledgeSearchInput {
  workspaceId: string
  query: string
  limit?: number
  mode?: 'hybrid' | 'lexical' | 'vector' | 'graph'
}

/** Search hits carry identity and score, never the ingested chunk body. */
export interface EngineKnowledgeHitView {
  chunkId: string
  documentId: string
  documentTitle: string
  seq: number
  score: number
  lexicalScore: number
  vectorScore: number
  matchedTerms: string[]
}

export interface EngineEvalRunsInput {
  limit?: number
}

export interface EngineEvalRunView {
  runId: string
  name: string
  avgScore: number
  passCount: number
  total: number
  createdAt: string
}

export interface EngineOpsSectionStatus {
  name: string
  status: 'ok' | 'unavailable'
}

/** Section status and health counts only — no pid, paths or security detail. */
export interface EngineOpsReportView {
  generatedAt: string
  overall: 'pass' | 'warn' | 'fail' | 'unavailable'
  summary: { pass: number; warn: number; fail: number }
  sections: EngineOpsSectionStatus[]
}

export interface EngineWorkflowListInput {
  limit?: number
}

export interface EngineWorkflowDefView {
  id: string
  slug: string
  version: number
  name: string
  description: string
  isActive: boolean
  entry: string
  stepCount: number
  createdAt: number
}

export interface EngineWorkflowRunView {
  id: string
  defSlug: string
  defVersion: number
  status: string
  currentStepId: string
  startedAt: number
  finishedAt: number | null
}

export interface EngineWorkflowListView {
  definitions: EngineWorkflowDefView[]
  runs: EngineWorkflowRunView[]
}

export interface EngineReliabilityHealthInput {
  limit?: number
}

export interface EngineQueueDepthView {
  depth: number
  maxDepth: number
  utilization: number
}

/** Counts and process-local queue depth; no payloads, error text or subject refs. */
export interface EngineReliabilityHealthView {
  queues: { [queue: string]: EngineQueueDepthView }
  deadLetters: {
    pending: number
    resolved: number
    discarded: number
    oldestPendingAgeMs: number
  } | null
  recentWatchdogCount: number | null
}

export interface EngineMissionProgressInput {
  missionId: string
}

/** Derived counts only — task titles and depend descriptions stay in main. */
export interface EngineMissionProgressView {
  missionId: string
  status: string
  progress: number
  taskCounts: { [status: string]: number }
  blockedCount: number
  overdueCount: number
  riskFlags: string[]
  etaDays: number | null
  generatedAt: string
}

// ── Personal engine capability snapshot ─────────────────────────────────────
// Read-only counts and bands from the four in-process capability engines. Only
// derived numbers cross IPC: no goal titles, signal values, transcripts, paths
// or identifiers. An engine that has observed nothing reports null numbers and
// zero counts instead of a guessed value.

export interface CothinkCapabilitiesRequest {
  readonly version: 1
}

export interface CothinkFocusSummary {
  readonly observed: boolean
  readonly verdict: 'aligned' | 'drifting' | 'storm' | null
  readonly driftScore: number | null
  readonly contextSwitchesLastHour: number
  readonly distractionMinutesLastHour: number
  readonly starvingGoalCount: number
  readonly overfedGoalCount: number
}

export interface CothinkEnergySummary {
  readonly observed: boolean
  readonly band: 'low' | 'moderate' | 'high' | null
  readonly availableSpoons: number | null
  readonly confidence: number | null
  readonly trend: number | null
  readonly contributorCount: number
}

export interface CothinkEvolveSummary {
  readonly observed: boolean
  readonly reviewQueueDepth: number
  readonly proposalsDrafted: number
  readonly proposalsVerified: number
  readonly clustersTracked: number
}

export interface CothinkCaptureSummary {
  readonly observed: boolean
  readonly dayCount: number
  readonly summaryCount: number
  readonly factCount: number
}

export interface CothinkPursuitSummary {
  readonly observed: boolean
  readonly campaigns: number
  readonly active: number
  readonly paused: number
  readonly stalled: number
  readonly totalStepsLanded: number
}

export interface CothinkSurfacesSummary {
  readonly observed: boolean
  readonly records: number
  readonly quarantined: number
  readonly contradictions: number
}

export interface CothinkTeachSummary {
  readonly observed: boolean
  readonly sessions: number
  readonly demonstrations: number
  readonly compiled: number
}

export interface CothinkDevicesSummary {
  readonly observed: boolean
  readonly machines: number
  readonly online: number
  readonly offline: number
  readonly journalEntries: number
  readonly activeLeases: number
  readonly zones: number
}

export interface CothinkSelfevolveSummary {
  readonly observed: boolean
  readonly dimensions: number
  readonly proposals: number
  readonly enacted: number
  readonly reverted: number
}

export interface CothinkAmbientSummary {
  readonly observed: boolean
  readonly events: number
  readonly signals: number
  readonly deduped: number
  readonly days: number
}

export interface CothinkRadarSummary {
  readonly observed: boolean
  readonly sources: number
  readonly sweeps: number
  readonly finds: number
  readonly deduped: number
  readonly surfaced: number
  readonly held: number
}

export interface CothinkAssaySummary {
  readonly observed: boolean
  readonly experiments: number
  readonly running: number
  readonly decided: number
  readonly rolledBack: number
  readonly kept: number
}

export interface CothinkNarrativeSummary {
  readonly observed: boolean
  readonly briefings: number
  readonly threads: number
}

export interface CothinkPortableSummary {
  readonly observed: boolean
  readonly providers: number
  readonly local: number
  readonly cloud: number
  readonly rules: number
  readonly packs: number
}

/** Honest, derived inventory of the capability modules linked into the app. */
export interface CothinkEngineSummary {
  readonly observed: boolean
  readonly modules: number
  readonly exports: number
  readonly families: number
}

export interface CothinkCapabilitiesSnapshot {
  readonly focus: CothinkFocusSummary
  readonly energy: CothinkEnergySummary
  readonly evolve: CothinkEvolveSummary
  readonly capture: CothinkCaptureSummary
  readonly pursuit: CothinkPursuitSummary
  readonly surfaces: CothinkSurfacesSummary
  readonly teach: CothinkTeachSummary
  readonly devices: CothinkDevicesSummary
  readonly selfevolve: CothinkSelfevolveSummary
  readonly ambient: CothinkAmbientSummary
  readonly radar: CothinkRadarSummary
  readonly assay: CothinkAssaySummary
  readonly narrative: CothinkNarrativeSummary
  readonly portable: CothinkPortableSummary
  readonly engine: CothinkEngineSummary
  readonly hasData: boolean
}

export interface SelfImpulseApi {
  /** Personal engine: the typed engine bridge (see `shared/cothink`). */
  cothink: CothinkPreloadApi
  cothinkHandoffs: () => Promise<CoThinkHandoff[]>
  cothinkContinue: (handoffId: string) => Promise<TaskSummary>
  cothinkLaunch: () => Promise<{ launched: boolean; error: string | null }>
  coworkAgentState: (taskId: string) => Promise<CoWorkRunView>
  coworkAgentTrace: (input: { taskId: string; afterSeq?: number }) => Promise<CoWorkTraceEvent[]>
  coworkRunSubscribe: (taskId: string) => Promise<{ ok: true }>
  onCoworkRunEvent: (cb: (event: CoworkRunLiveEvent) => void) => () => void
  coworkAgentApprovePlan: (input: { taskId: string; edits?: CoWorkPlanEdit }) => Promise<{ ok: true }>
  coworkAgentRejectPlan: (input: { taskId: string; feedback: string }) => Promise<{ ok: true }>
  coworkAgentRespondPermission: (input: {
    taskId: string
    questionId: string
    choice: 'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny'
  }) => Promise<{ ok: true }>
  coworkAgentHealth: () => Promise<CoWorkAgentHealth>
  coworkAgentEnterprise: () => Promise<CoWorkEnterpriseSnapshot>
  coworkAgentEnterprisePacks: () => Promise<CoWorkEnterprisePack[]>
  coworkAgentApplyEnterprisePack: (packId: string) => Promise<{
    packId: string
    applied: string[]
    skipped: string[]
    appliedAt: string
  }>
  coworkAgentExportEvidence: (runId: string) => Promise<CoWorkEvidenceExport>
  coworkStatus: () => Promise<CoworkState>
  coworkRun: (input: CoworkRunInput) => Promise<CoworkRunResult>
  coworkCancel: (sessionKey: string) => Promise<{ ok: true }>
  coworkShutdown: () => Promise<{ ok: boolean }>
  coworkChannelStatus: () => Promise<{ channels: CoworkChannelStatus[] }>
  coworkChannelManifests: () => Promise<{ manifests: CoworkChannelManifest[] }>
  coworkChannelConfigure: (input: {
    id: string
    config: Record<string, unknown>
  }) => Promise<{ ok: true; id: string } | { ok: false; reason: string }>
  coworkChannelDisconnect: (id: string) => Promise<{ ok: true }>
  getAppInfo: () => Promise<AppInfo>
  /** Read-only status of the code merged from the SelfImpulse platform bundle. */
  zipStatus: () => Promise<{
    product: 'SelfImpulse'
    namespaces: Array<{ namespace: string; root: string; available: boolean; files: number }>
    totalFiles: number
  }>
  /** Score a message with the merged, product-activated voice classifier. */
  zipVoiceScore: (input: { text: string }) => Promise<{
    toneConsistency: number
    valueAdherence: number
    personaStability: number
    overall: number
    evidence: string[]
  }>
  /** Detect delimiter/header/columns of attached structured text. */
  zipDetectShape: (input: { sample: string }) => Promise<{
    delimiter: string
    delimiterScore: number
    isHeader: boolean
    headerConfidence: number
    columns: string[]
  }>
  /** Portable path-containment check from the merged Work engine. */
  zipPathWithin: (input: { parent: string; child: string }) => Promise<{
    within: boolean
    normalizedParent: string
    normalizedChild: string
  }>
  windowControl: (
    action:
      | 'minimize' | 'maximize' | 'close' | 'new-window' | 'toggle-fullscreen'
      | 'zoom-reset' | 'zoom-in' | 'zoom-out' | 'reload' | 'toggle-devtools'
      | 'edit-undo' | 'edit-redo' | 'edit-cut' | 'edit-copy' | 'edit-paste' | 'edit-delete' | 'edit-select-all'
  ) => Promise<void>
  /** Work engine (SI-MODE/1). */
  coworkListCases: () => Promise<CoworkQueueEntry[]>
  coworkGetCase: (id: string) => Promise<CoworkCaseDetail | undefined>
  coworkCreateCase: (input: CoworkCreateCaseInput) => Promise<CoworkCase>
  coworkStartCase: (input: { caseId: string; principalId: string; prompt: string }) => Promise<CoworkCase>
  coworkCancelCase: (input: { caseId: string; principalId: string; reason: string }) => Promise<CoworkCase>
  coworkVerifyCase: (id: string) => Promise<CoworkOutcome>
  coworkRecordEvidence: (input: CoworkEvidenceInput) => Promise<CoworkEvidence>
  coworkBuildPassport: (input: {
    caseId: string
    principalId: string
    role?: string
  }) => Promise<{ passport: CoworkPassport; readable: boolean }>
  coworkCompile: (input: {
    sourceId: string
    sourceVersion: string
    title: string
    text: string
  }) => Promise<CoworkWorkflow>
  coworkListWorkflows: () => Promise<CoworkWorkflow[]>
  coworkActivateWorkflow: (input: { workflowId: string; principalId: string }) => Promise<CoworkWorkflow>
  coworkRehearse: (input: CoworkRehearseInput) => Promise<CoworkRehearsalReport>
  /** Whether the window is maximized, so the caption button can draw itself. */
  windowState: () => Promise<{ maximized: boolean; minimized: boolean; alwaysOnTop: boolean }>
  /** Fires whenever the window is maximized or restored. */
  onWindowState: (
    listener: (state: { maximized: boolean; minimized: boolean; alwaysOnTop: boolean }) => void,
  ) => () => void
  getSettings: () => Promise<PublicSettings>
  saveSettings: (patch: SettingsPatch) => Promise<PublicSettings>
  testProvider: (input: ProviderInput) => Promise<TestProviderResult>
  fetchModels: (input: ProviderInput) => Promise<string[]>
  getSecurityPosture: () => Promise<SecurityPosture>
  /** Read-only, non-elevated agent isolation readiness for this machine. */
  vmStatus: () => Promise<AgentVmProbeResult>
  /** Runs the fixed elevated setup after the card's confirm dialog. */
  vmEnable: () => Promise<AgentVmEnableResult>
  getEngineStatus: () => Promise<EngineStatusPublic>
  /**
   * The engine surface: what each engine allows, answered by the same core
   * the backend enforces with. Display names come from `shared/engines`.
   */
  engines: {
    list: () => Promise<EngineSummaryView[]>
    effectiveTools: (input: { engineId: EngineId; enabledTools?: string[] }) => Promise<EngineEffectiveToolsView>
    checkSettings: (input: { engineId: EngineId; patch: Record<string, unknown> }) => Promise<EnginePolicyCheckView>
    checkModel: (input: {
      engineId: EngineId
      model?: string | null
      facts?: { id: string; freeTier?: boolean; cloud?: boolean }
    }) => Promise<EnginePolicyCheckView>
    /** The persisted settings-scope record (main is the enforcement copy). */
    scopeGet: () => Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }>
    scopeSet: (input: {
      group: string
      scope: 'personal' | 'work' | 'shared'
    }) => Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }>
    scopeSeed: (input: {
      group: string
      engineId: EngineId
      value: unknown
    }) => Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }>
  }
  /** Authoritative engine spec + isolated SQLite memory layers. */
  engine: {
    getSpec: (input: { engineId: EngineId }) => Promise<EngineSpec>
    listMemory: (input: EngineListMemoryInput) => Promise<EngineMemoryEntryView[]>
    writeMemory: (input: EngineWriteMemoryInput) => Promise<EngineMemoryEntryView>
    deleteMemory: (input: EngineDeleteMemoryInput) => Promise<{ deleted: boolean }>
    searchMemory: (input: EngineSearchMemoryInput) => Promise<EngineMemorySearchHitView[]>
    memoryStats: (input: EngineMemoryStatsInput) => Promise<EngineMemoryStatsView>
  }
  /** Durable execution control plane: real SQLite telemetry, runs, HITL, kill-switches. */
  durable: {
    telemetry: () => Promise<DurableTelemetryView>
    listRuns: (input?: DurableListRunsInput) => Promise<DurableRunListView>
    approve: (input: DurableApproveInput) => Promise<DurableApprovalView>
    reject: (input: DurableRejectInput) => Promise<DurableApprovalView>
    pauseRun: (input: DurablePauseRunInput) => Promise<DurableKillSwitchView>
    cancelRun: (input: DurableCancelRunInput) => Promise<{ runId: string; state: DurableRunStateView }>
    freezeSchedule: (input: DurableFreezeScheduleInput) => Promise<DurableKillSwitchView>
    haltMutations: (input: DurableHaltMutationsInput) => Promise<DurableKillSwitchView>
    resumeMutations: () => Promise<{ resumed: boolean }>
  }
  /** Proactive mode & event-based sub-agent spawning swarm bridges. */
  proactive: {
    status: () => Promise<ProactiveSwarmStatusView>
    setMode: (input: ProactiveSwarmSetModeInput) => Promise<{ mode: ProactiveSwarmMode }>
    listProposals: (input?: ProactiveSwarmListProposalsInput) => Promise<ProactiveSwarmProposalView[]>
    acceptProposal: (input: ProactiveSwarmAcceptProposalInput) => Promise<ProactiveSwarmSpawnView>
    dismissProposal: (input: ProactiveSwarmDismissProposalInput) => Promise<ProactiveSwarmProposalView>
    listSpawns: (input?: ProactiveSwarmListSpawnsInput) => Promise<ProactiveSwarmSpawnView[]>
    pause: () => Promise<{ paused: true }>
    resume: () => Promise<{ paused: false }>
  }
  /** Read-only capability snapshot; no writes, no network, no raw arguments. */
  getCothinkCapabilities: () => Promise<CothinkCapabilitiesSnapshot>
  /** One validated systems door over the shared runtime. */
  cothinkSystems: (request: CothinkSystemsRequest) => Promise<CothinkSystemsResponse>

  listTasks: () => Promise<TaskSummary[]>
  /** Trigram search over session transcripts; ranked hits with snippets. */
  sessionSearch: (input: SessionSearchInput) => Promise<SessionSearchHit[]>
  /** Archived rows, excluded from the rail list but still restorable. */
  listArchivedTasks: () => Promise<TaskSummary[]>
  createTask: (input: CreateTaskInput) => Promise<Task>
  getTask: (id: string) => Promise<Task | null>
  deleteTask: (id: string) => Promise<void>
  sendMessage: (input: SendMessageInput) => Promise<Task>
  /** Steer the running turn (joins its context at the next safe point, never stops it). */
  steerTask: (input: SendMessageInput) => Promise<Task>
  /** Withdraw a steer that has not been consumed by the running turn yet. */
  cancelSteer: (input: CancelSteerInput) => Promise<Task>
  editMessage: (input: EditMessageInput) => Promise<Task>
  deleteMessage: (input: DeleteMessageInput) => Promise<Task>
  /** Drops the last answer and runs the turn again from the same question. */
  retryTask: (id: string) => Promise<Task>
  stopTask: (id: string) => Promise<void>
  resumeTask: (id: string) => Promise<void>
  updateTask: (input: UpdateTaskInput) => Promise<Task>
  /** A pin is not an edit to the work: it never moves the task's clock. */
  setTaskPinned: (id: string, pinned: boolean) => Promise<Task>
  setTaskArchived: (id: string, archived: boolean) => Promise<Task>
  /** Same clock rules as pinning: organising labels never bumps updatedAt. */
  setTaskLabels: (id: string, labels: string[]) => Promise<Task>
  /** Copies the conversation into a new task server-side. */
  branchTask: (input: BranchTaskInput) => Promise<Task>
  /** Writes the transcript where the user chose; null means they backed out. */
  exportTask: (id: string) => Promise<TaskExportResult | null>
  compactTask: (input: TaskCompactInput) => Promise<TaskCompactResult>
  /** Read-only context composition for one task (the Context pane). */
  contextBreakdown: (taskId: string) => Promise<ContextBreakdownView>
  reactToMessage: (input: MessageReactionInput) => Promise<Task>
  rateMessage: (input: MessageFeedbackInput) => Promise<Task>
  /** The profile's reaction library and quick row, shared by picker and agent. */
  reactionSet: {
    get: () => Promise<ReactionSetView>
    save: (input: ReactionSetView) => Promise<ReactionSetView>
  }
  addFolder: (id: string) => Promise<Task | null>
  removeFolder: (id: string, folder: string) => Promise<Task>
  setFolderExpiry: (id: string, folder: string, hours: number | null) => Promise<Task>
  listChanges: (id: string) => Promise<SnapshotEntry[]>
  revertChanges: (id: string, toStep?: string) => Promise<RevertOutcome>
  redoChanges: (id: string, toStep?: string) => Promise<RevertOutcome>
  redoTurn: (id: string) => Promise<Task>
  pickFolder: () => Promise<string | null>
  pickFiles: () => Promise<AttachmentRef[]>
  attachDroppedFiles: (files: File[]) => Promise<AttachmentRef[]>
  /** Writes a clipboard image into this task's attachments and returns its ref. */
  attachPastedImage: (input: PastedImageInput) => Promise<AttachmentRef>
  /** Grabs the current screen in the main process and returns its attachment ref. */
  captureScreen: (taskId?: string) => Promise<AttachmentRef>

  respondApproval: (decision: ApprovalDecision) => Promise<void>
  openArtifact: (taskId: string, relPath: string) => Promise<void>
  revealArtifact: (taskId: string, relPath: string) => Promise<void>
  /** Lists one governed directory for the in-app file explorer. */
  listDirectory: (taskId: string, relPath: string) => Promise<ExplorerListing>
  /** Reads one contained workspace file (path-validated, size-capped). */
  readWorkspaceFile: (taskId: string, relPath: string) => Promise<WorkspaceFileContent>

  listSchedules: () => Promise<ScheduleRecord[]>
  createSchedule: (input: CreateScheduleInput) => Promise<ScheduleRecord>
  updateSchedule: (id: string, patch: Partial<CreateScheduleInput> & { enabled?: boolean }) => Promise<ScheduleRecord>
  deleteSchedule: (id: string) => Promise<void>
  runScheduleNow: (id: string) => Promise<void>

  listMcp: () => Promise<McpServerStatus[]>
  upsertMcp: (config: McpServerConfig) => Promise<McpServerStatus[]>
  removeMcp: (id: string) => Promise<void>
  restartMcp: (id?: string) => Promise<McpServerStatus[]>
  addReaPreset: () => Promise<McpServerStatus[]>
  addComposioPreset: () => Promise<{ statuses: McpServerStatus[]; ready: boolean; signInUrl: string }>
  /** Composio connector service: sealed API key, session status, disconnect. */
  composio?: {
    status: () => Promise<ComposioStatus>
    connect: (input: { apiKey: string }) => Promise<ComposioStatus>
    disconnect: () => Promise<ComposioStatus>
    /** Connected app accounts, refreshed from the service (network). */
    accounts: () => Promise<ComposioAccountView[]>
    /** Toolkit catalog the connected session exposes. */
    toolkits: () => Promise<ComposioJsonRecord[]>
    toolkitActions: (toolkit: string) => Promise<ComposioJsonRecord[]>
    toolkitAuthConfigs: (toolkit: string) => Promise<ComposioJsonRecord[]>
    /** Begin an app sign-in; the returned URL is opened by the caller. */
    initiateConnection: (input: {
      authConfigId: string
      redirectUrl?: string
    }) => Promise<ComposioConnectionStart>
    /** Most-recent status of one pending connection (shape owned by the service). */
    connectionStatus: (connectedAccountId: string) => Promise<unknown>
    setAccountEnabled: (input: { id: string; enabled: boolean }) => Promise<boolean>
    /** Forgets the account locally; the service has no remote unlink call. */
    removeAccount: (id: string) => Promise<boolean>
  }
  searchMcpMarket: (query: string) => Promise<McpMarketSearchResult[]>
  readMcpMarket: (id: string) => Promise<McpMarketDetail | null>
  installMcpMarket: (id: string) => Promise<McpMarketInstallResult>

  listAgentTools: () => Promise<BuiltinToolSummary[]>
  listSkills: () => Promise<SkillSummary[]>
  readSkill: (id: string) => Promise<SkillDetail | null>
  createSkill: (draft: SkillDraft) => Promise<SkillSummary[]>
  removeSkill: (id: string) => Promise<SkillSummary[]>
  importWorkspaceSkills: (workspacePath: string) => Promise<SkillSummary[]>
  skillsHubList: (category?: string, query?: string) => Promise<Array<{
    id: string
    name: string
    description: string
    category: string
    tags: string[]
    source: string
    modality: string
  }>>
  skillsHubInstall: (skillId: string) => Promise<SkillSummary[]>

  contextSpineStatus: () => Promise<unknown>
  contextSpineSearch: (query: string, sourceFilter?: string) => Promise<unknown>
  contextSpineVerify: (answerText: string) => Promise<unknown>
  contextSpineIndexAll: (workspaceFolders?: string[]) => Promise<unknown>

  egressGatewayStatus: () => Promise<unknown>
  egressGatewayToggle: (enabled: boolean) => Promise<unknown>
  egressGatewayReceipts: () => Promise<unknown[]>

  /** Proposals distilled from documents; a human decision is the only path to a skill. */
  knowledgeList: () => Promise<KnowledgeProposalView[]>
  knowledgeDecide: (input: KnowledgeDecisionInput) => Promise<KnowledgeDecideResult>

  marketspaceList: (query?: string) => Promise<MarketspaceEntry[]>
  marketspaceRead: (id: string) => Promise<MarketspaceDetail | null>
  marketspaceInstall: (id: string) => Promise<MarketspaceDetail>
  marketspaceCreate: (input: MarketspaceCreateInput) => Promise<MarketspaceDetail>
  marketspaceRemove: (id: string) => Promise<MarketspaceEntry[]>
  marketspaceApply: (taskId: string, id: string, overwrite?: boolean) => Promise<MarketspaceApplyResult>

  listMemories: () => Promise<MemoryNote[]>
  addMemory: (input: MemoryInput) => Promise<MemoryNote[]>
  /** The person says something about themselves. Believed at once, and shown. */
  attendantStated: (input: {
    category: AttendantCategory
    claim: string
    evidence: string[]
  }) => Promise<{ action: 'recorded' | 'seen' | 'rejected'; reason?: string }>
  attendantList: () => Promise<AttendantProfile>
  attendantRemove: (id: string) => Promise<AttendantProfile>
  /** The person rewrites a line they had said; the old one stays, marked superseded. */
  attendantCorrect: (input: { id: string; claim: string; evidence: string[] }) => Promise<AttendantCorrectOutcome>
  attendantClearStale: () => Promise<AttendantProfile>
  attendantSetRecording: (enabled: boolean) => Promise<AttendantProfile>
  /** Hand a goal over: the agent keeps working it until the checkpoints close. */
  startHandsOff: (input: {
    taskId: string
    objective: string
    criteria?: string[]
  }) => Promise<Task>
  handsOffState: (taskId: string) => Promise<unknown>
  /** Add, reword or drop one checkpoint of the open goal. Never tick one. */
  amendHandsOff: (input: HandsOffAmendInput) => Promise<HandsOffGoal>
  removeMemory: (id: string) => Promise<MemoryNote[]>
  importMemories: (text: string) => Promise<MemoryNote[]>
  syncWorkspaceMemory: (workspacePath: string) => Promise<boolean>

  getUsageSummary: () => Promise<UsageSummary>

  authStatus: () => Promise<AuthState>
  authConnect: (input: AuthConnectInput) => Promise<AuthState>
  authDisconnect: (providerId: string) => Promise<AuthState>

  anydocsStatus: () => Promise<{ hasApiKey: boolean; apiUrl: string; activeEngine: string }>
  anydocsScrape: (options: { url: string; formats?: string[]; onlyMainContent?: boolean; timeoutMs?: number; apiKey?: string; apiUrl?: string }) => Promise<{ url: string; title: string; description?: string; markdown: string; links?: string[]; source: string }>
  anydocsCrawl: (options: { url: string; limit?: number; maxDepth?: number; pathPrefix?: string; saveToWorkspacePath?: string; apiKey?: string; apiUrl?: string }) => Promise<{ baseUrl: string; totalCrawled: number; pages: Array<{ url: string; title: string; markdown: string }>; savedFiles?: string[]; durationMs: number }>
  anydocsMap: (url: string) => Promise<{ url: string; links: string[]; total: number }>
  /** Write-only: the key goes to the OS vault and the renderer sees only hasApiKey. */
  anydocsSetApiKey: (key?: string) => Promise<{ hasApiKey: boolean }>

  /** Hidden search browser. Status is always honest about installation. */
  searchBrowserStatus: () => Promise<EngineStatus>
  searchBrowserSearch: (query: string, limit?: number) => Promise<BrowserSearchResult[]>
  searchBrowserRead: (url: string) => Promise<{ url: string; title: string; text: string }>
  /**
   * Robust web search for every laptop, zero install. Routes through the
   * always-on carrier chain (search browser when installed, plain guarded HTTP
   * otherwise) and reports the carrier honestly. Never throws a raw error.
   */
  webSearch: (query: string, limit?: number) => Promise<WebSearchOutcome>

  connectorsState: (refresh?: boolean) => Promise<ConnectorsState>
  saveConnectors: (input: ConnectorsInput) => Promise<ConnectorsState>
  connectConnectors: (toolkit: string) => Promise<ConnectorsConnectResult>
  disconnectConnectors: (toolkit: string) => Promise<ConnectorsState>

  channelState: () => Promise<ChannelState>
  upsertChannel: (input: ChannelInput) => Promise<ChannelState>
  removeChannel: (id: string) => Promise<ChannelState>
  restartChannels: () => Promise<ChannelState>
  /** F-07: verify a webhook token server-side. Returns only a boolean; the
   *  decrypted secret never crosses IPC. */
  testWebhookToken: (id: string, token: string) => Promise<boolean>
  /** Redeem a pairing code the sender relayed out of band. Operator-only. */
  approveChannelPairing: (input: { channelId: string; code: string }) => Promise<ChannelPairingApproval>
  /** Dismiss a pending pairing request without approving it. */
  rejectChannelPairing: (input: { channelId: string; senderKey: string }) => Promise<{ ok: boolean }>
  /** Bounded in-memory decision tail: ids and verdicts, never message text. */
  channelAuditTrail: (limit?: number) => Promise<ChannelAuditEntry[]>
  /** Operator test send. Only Telegram and WhatsApp have an outbound send. */
  sendChannelTest: (input: { channelId: string; text: string; to?: string }) => Promise<ChannelTestSendResult>

  showBrowser: (taskId: string, scope?: string) => Promise<void>
  browserView: BrowserViewApi
  /**
   * The two-channel catalogue: what is installed on this machine, where each
   * channel's profile lives, and the official way to fetch what is missing.
   * Optional because the preload bridge is owned elsewhere â€” the settings pane
   * reports honestly until it is wired.
   */
  browserChannels?: import('./browserChannels').BrowserChannelsApi
  terminal: TerminalApi

  librarySnapshot: () => Promise<LibrarySnapshot>
  libraryCreateCollection: (name: string) => Promise<LibraryCollection>
  libraryCreatePage: (input: LibraryPageInput) => Promise<LibraryPage>
  libraryUpdatePage: (id: string, patch: LibraryPagePatch) => Promise<LibraryPage>
  libraryDeletePage: (id: string) => Promise<boolean>
  onLibraryChanged: (cb: () => void) => () => void

  tableGetState: () => Promise<TableState>
  tableHost: (input: TableHostInput) => Promise<TableState>
  tableJoin: (input: TableJoinInput) => Promise<TableState>
  tableSetGoal: (input: TableGoalInput) => Promise<TableState>
  tablePropose: (input: TableProposalInput) => Promise<TableState>
  tableTurnKey: (proposalId: string) => Promise<TableState>
  tableWithdraw: (proposalId: string) => Promise<TableState>
  tablePublish: (proposalId: string) => Promise<TableState>
  tableMarkDone: (proposalId: string) => Promise<TableState>
  tableLeave: () => Promise<TableState>

  onTaskEvent: (cb: (event: TaskEvent) => void) => () => void
  onApprovalRequest: (cb: (request: ApprovalRequest) => void) => () => void

  /* ── Common sub-agent layer (shared by both modes) ────────────────────────── */
  /** Runs observed for one task, newest last. Slice 1 returns [] until the runner lands. */
  subagentsList: (taskId?: string) => Promise<SubagentRun[]>
  /** Ask a running sub-agent to stop. Slice 1 returns false until the runner lands. */
  subagentCancel: (id: string) => Promise<boolean>
  /** Read-only switchboard view: run/call lifecycle metadata, never content. */
  subagentsSwitchboard: () => Promise<SubagentSwitchboardView>
  /** Inspect active and recent event-triggered ephemeral sub-agent runs. */
  ephemeralSubagentsList: (filter?: EphemeralSubagentListFilter) => Promise<EphemeralSubagentSnapshot>
  /** Trigger an isolated ephemeral sub-agent run from a test or UI event. */
  ephemeralSubagentTrigger: (input: EphemeralSubagentTriggerInput) => Promise<EphemeralSubagentRun>
  /** Cancel an in-flight ephemeral sub-agent run by id. */
  ephemeralSubagentCancel: (id: string) => Promise<boolean>

  auditSummary: () => Promise<AuditSummary>
  auditEvents: (query?: AuditEventQuery) => Promise<AuditEventView[]>
  auditExport: () => Promise<AuditExportResult | null>
  auditVerify: () => Promise<AuditVerifyResult | null>
  inspectDlp: (
    text: string,
    categories?: SensitiveDataCategory[]
  ) => Promise<DlpInspection>
  enterpriseControl: EnterpriseControlApi
  rsiralsSnapshot: () => Promise<RsiralsSnapshot>

  /* â”€â”€ Nomos: the governance gate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  governanceSummary: () => Promise<GovernanceSummaryView>
  governanceRecent: (limit?: number) => Promise<GovernanceRecordView[]>
  governanceEngageKill: (reason: string) => Promise<KillSwitchState>
  /** F-00: the explicit re-authentication gesture. Mints a fresh, single-use
   *  authorization in the main process; the release step consumes it. */
  governanceAuthorizeKillRelease: (password?: string) => Promise<{ ok: true; at: string }>
  governanceReleaseKill: () => Promise<KillSwitchState>
  /** Replay recorded actions under a candidate rule set, before publishing it. */
  governanceSimulate: (input: PolicySimulateInput) => Promise<PolicySimulateView>

  /* â”€â”€ Sphragis: the signed receipt chain â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  receiptSummary: () => Promise<ReceiptSummaryView>
  receiptRecent: (limit?: number) => Promise<ReceiptView[]>
  receiptVerify: () => Promise<ReceiptVerifyView>

  /* â”€â”€ Missions: the durable missions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  missionList: () => Promise<MissionSummaryView[]>
  missionGet: (missionId: string) => Promise<MissionSummaryView | null>
  missionApprove: (input: {
    missionId: string
    approve: boolean
    by: string
    note?: string
  }) => Promise<MissionSummaryView | null>
  missionCancel: (missionId: string) => Promise<MissionSummaryView | null>
  missionResume: (missionId: string) => Promise<MissionSummaryView | null>
  /** Settle a mission interrupted mid-step. With no resolution the step's own
   *  reconcile hook is asked; with one, the human's verdict wins. */
  missionReconcile: (
    missionId: string,
    resolution?: 'done' | 'failed'
  ) => Promise<MissionSummaryView | null>
  missionStartRepoScan: (root: string) => Promise<MissionSummaryView>

  /* â”€â”€ Team Playbooks & Proof of Work â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  teamPlaybookList: () => Promise<TeamPlaybook[]>
  teamPlaybookDelete: (id: string) => Promise<boolean>
  teamPlaybookSnapshot: (input: { sessionId: string; title: string; description?: string }) => Promise<TeamPlaybook>
  teamPlaybookInstantiate: (input: { playbookId: string; workspacePath: string }) => Promise<{ taskIds: string[] }>
  proofOfWorkList: (teamSessionId?: string) => Promise<ProofOfWorkRecord[]>
  proofOfWorkExportCertificate: (input: {
    teamSessionId?: string
    /** Required when `outputPath` is set: the path is confined to this task's workspace. */
    taskId?: string
    outputPath?: string
    playbookTitle?: string
  }) => Promise<ProofOfWorkCertificate>

  /* â”€â”€ Diabaterion: Agent Passport System â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  passportList: () => Promise<AgentPassport[]>
  passportVerify: (passportId: string) => Promise<{ valid: boolean; reason?: string }>

  /* â”€â”€ Harmonia: Executive Decision Card Feed (Open-Tandem style) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  harmoniaList: (status?: HarmoniaDecisionStatus) => Promise<HarmoniaDecisionCard[]>
  harmoniaCreate: (input: HarmoniaDecisionInput) => Promise<HarmoniaDecisionCard>
  harmoniaDecide: (input: { cardId: string; decision: 'accept' | 'reject'; comment?: string }) => Promise<HarmoniaDecisionCard>

  /* â”€â”€ ROOK: Unified Dual-Engine & Digital Worker â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  rookStatus: () => Promise<{
    ready: boolean
    permissionMode: 'plan' | 'build' | 'yolo'
    executionTurns: number
    deliverablesCount: number
    changeRequestsCount: number

  }>
  rookSetPermission: (mode: 'plan' | 'build' | 'yolo') => Promise<{ activeRegime: 'plan' | 'build' | 'yolo' }>
  rookListChangeRequests: () => Promise<unknown[]>
  rookReviewChangeRequest: (id: string, decision: 'approved' | 'rejected') => Promise<unknown>
  rookApplyChangeRequest: (id: string) => Promise<unknown>
  rookListDeliverables: () => Promise<unknown[]>



  /* â”€â”€ Promey: Proactive Executive Tandem Substrate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  promeyStatus: () => Promise<BriefStatus>
  promeyGenerateBrief: (userName?: string, workspaceName?: string) => Promise<BriefReport>
  promeyListTriage: () => Promise<BriefTriageItem[]>
  promeyIngestTriage: (item: BriefTriageInput) => Promise<BriefTriageItem>
  promeyResolveTriage: (id: string, note?: string) => Promise<boolean>
  promeyListApprovals: () => Promise<BriefApprovalItem[]>
  promeySubmitApproval: (
    id: string,
    decision: BriefDecision,
    note?: string
  ) => Promise<{ success: boolean; item?: BriefApprovalItem; error?: string }>

  /* â”€â”€ Work engine: Skill catalogue â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  coworkSearchSkills: (query: string) => Promise<unknown[]>

  /* â”€â”€ In-Built Secure Vault & Credentials (Ego-Lite Architecture) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  vaultListLogins: () => Promise<Array<{ id: string; website: string; username: string; notes?: string; updatedAt: string; hasPassword: true }>>
  vaultSaveLogin: (input: { id?: string; website: string; username: string; password?: string; notes?: string }) => Promise<unknown>
  vaultDeleteLogin: (id: string) => Promise<boolean>
  vaultListApiKeys: () => Promise<Array<{ id: string; provider: string; label?: string; keyPreview: string; updatedAt: string }>>
  vaultSaveApiKey: (input: { id?: string; provider: string; key: string; label?: string }) => Promise<unknown>
  vaultDeleteApiKey: (id: string) => Promise<boolean>

  /* â”€â”€ Work Discovery & Decision Cards (Agency Engine) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  workDiscoveryScan: (targetPath?: string) => Promise<unknown[]>
  workDiscoveryList: (filterStatus?: string) => Promise<unknown[]>
  workDiscoveryDecide: (id: string, decision: 'approved' | 'dismissed') => Promise<unknown>

  /* â”€â”€ Proactive: the watcher that raises work before it is asked for â”€â”€â”€â”€â”€â”€â”€ */
  proactiveList: () => Promise<ProactiveSnapshot>
  /** Look now, instead of waiting for the next beat. */
  proactiveRefresh: () => Promise<ProactiveSnapshot>
  /** `reason` costs the raising observer trust; the engine clamps its learned
   *  weight either way. Omitted means "not_useful". */
  proactiveDismiss: (id: string, reason?: 'not_useful' | 'noisy' | 'wrong' | 'later') => Promise<ProactiveInsight | null>
  proactiveRestore: (id: string) => Promise<ProactiveInsight | null>
  /** Turn one finding into real work: starts the task and runs it. */
  proactiveAct: (id: string) => Promise<ProactiveInsight>
  proactiveSetConfig: (patch: Partial<ProactiveConfig>) => Promise<ProactiveConfig>
  /** The honest three-way switch; writes level + its real preset. */
  proactiveSetLevel: (level: 'off' | 'balanced' | 'high') => Promise<ProactiveConfig>
  /** Local clock hours 0-23, wrap-around allowed (22â†’7). null clears. */
  proactiveQuietSet: (quiet: { start: number; end: number } | null) => Promise<ProactiveConfig>
  /** Active-interruption allowance per day; null returns to the level default. */
  proactiveBudgetSet: (limit: number | null) => Promise<ProactiveConfig>
  /** Proposal inbox only â€” the rows the person has not decided yet. */
  proactivePending: () => Promise<ProactiveInsight[]>
  /** Engine activity log, newest first. */
  proactiveLog: (limit?: number) => Promise<unknown[]>
  /** Post-quantum posture of this build (ML-DSA-65 / ML-KEM-768 support). */
  pqStatus: () => Promise<{ enabled: boolean; mlkem768: boolean; mldsa65: boolean; x25519: boolean; detail: string }>
  /** Memory engine: four-bank snapshot for the Memory module. */
  memoryEngineSnapshot: () => Promise<MemoryEngineSnapshotView>
  memoryEngineRecall: (input: { query: string; bank?: MemoryBankName; tokenBudget?: number }) => Promise<MemoryEngineRecallHitView[]>
  memoryEngineForget: (input: { id: string }) => Promise<boolean>
  memoryEngineWipe: (input: { bank: MemoryBankName }) => Promise<{ facts: number; observations: number }>
  memoryEngineRemember: (input: { text: string; bank?: MemoryBankName; type?: 'world' | 'experience' | 'opinion' }) => Promise<{ added: number }>
  memoryEngineReflect: (input: { question: string; bank?: MemoryBankName }) => Promise<MemoryEngineReflectView>
  memoryEngineBuildModel: (input: { bank: MemoryBankName }) => Promise<MemoryEngineMentalModelView>
  /** Manual, user-authored fact add (works even when auto-generate is off). */
  memoryEngineAddFact: (input: {
    bank?: MemoryBankName
    vault?: 'personal' | 'work'
    type?: 'world' | 'experience' | 'opinion'
    text: string
  }) => Promise<MemoryEngineFactView | null>
  /** Edit one retained fact's text in place; null when the id is unknown. */
  memoryEngineUpdateFact: (input: { id: string; text: string }) => Promise<MemoryEngineFactView | null>
  /**
   * Secured Memory: the password-locked credential vault. `init`/`unlock`
   * take the vault password (never returned); every entry view is secret-free
   * by type, and there is no read-secret door anywhere in this bridge.
   */
  secureMemory: {
    status: () => Promise<SecureMemoryStatus>
    init: (input: { password: string }) => Promise<SecureMemoryStatus>
    unlock: (input: { password: string }) => Promise<SecureMemoryStatus>
    lock: () => Promise<SecureMemoryStatus>
    list: () => Promise<SecureMemoryEntryView[]>
    add: (input: SecureMemoryAddInput) => Promise<SecureMemoryEntryView>
    update: (input: SecureMemoryUpdateInput) => Promise<SecureMemoryEntryView>
    delete: (input: { id: string }) => Promise<SecureMemoryDeleteResult>
  }
  /** Agent Systems: secret-free status snapshot (teammates, credential
   * references as metadata, tool trust, open human queues). */
  agentSystems: {
    status: () => Promise<AgentSystemsStatus>
    /** Mission Control operations over the same governed services. */
    runPause: (input: { runId: string; reason?: string }) => Promise<unknown>
    runResume: (input: { runId: string }) => Promise<unknown>
    budgetSet: (input: {
      scopeKind: 'company' | 'agent' | 'project'
      scopeId: string
      limitUsd: number
    }) => Promise<unknown>
    incidentResolve: (input: {
      id: string
      approver: string
      raiseLimitUsd?: number
      note?: string
    }) => Promise<unknown>
    grantRevoke: (input: { grantId: string }) => Promise<{ revoked: boolean }>
    computeProbe: (input: { id: string }) => Promise<unknown>
    teammateHandoffCreate: (input: {
      fromTeammateId: string
      toTeammateId: string
      task: string
      payload?: unknown
    }) => Promise<unknown>
    teammateHandoffsList: (input?: { teammateId?: string; limit?: number }) => Promise<TeammateHandoffView[]>
    /** Lifecycle hooks: user commands run at session/tool lifecycle points.
     *  The safety verdict is computed in main; the renderer only displays it. */
    hooksList: () => Promise<HookRecordView[]>
    hooksCreate: (input: HookCreateInput) => Promise<HookRecordView>
    hooksSetEnabled: (input: { id: string; enabled: boolean }) => Promise<HookRecordView>
    hooksDelete: (input: { id: string }) => Promise<HookRecordView>
    hooksCheck: (input: { command: string }) => Promise<HookCheckView>
    /** Goal graph records, oldest first (the same store the agent tools use). */
    goalsList: () => Promise<GoalRecordView[]>
    goalsCreate: (input: GoalCreateInput) => Promise<GoalRecordView>
    goalsGet: (input: { id: string }) => Promise<GoalRecordView | null>
    /** The owner's desk and the proof ledger (see `shared/desk`). */
    desk: DeskApi
    /** Computer takeover state machine (the same one the agent tools gate on). */
    computerHandoff: {
      status: (input?: { scope?: string }) => Promise<ComputerHandoffView>
      request: (input: { reason: string; scope?: string; requestedBy?: string; ttlMs?: number }) => Promise<ComputerHandoffView>
      take: (input?: { scope?: string; by?: string }) => Promise<ComputerHandoffView>
      release: (input?: { scope?: string; reason?: string }) => Promise<ComputerHandoffView>
    }
    /** Proactive loop: the standing-watch engine over the same wiring. */
    proactiveLoop: {
      overview: () => Promise<ProactiveLoopOverviewView>
      setPaused: (input: { paused: boolean }) => Promise<{ paused: boolean }>
      beat: (input: { coworkerId: string }) => Promise<ProactiveLoopHeartbeatView>
      watches: {
        list: (input?: { coworkerId?: string }) => Promise<ProactiveLoopWatchView[]>
        create: (input: ProactiveLoopWatchCreateInput) => Promise<ProactiveLoopWatchView>
        setEnabled: (input: { watchId: string; enabled: boolean }) => Promise<ProactiveLoopWatchView>
      }
      initiatives: {
        list: (input?: {
          status?: ProactiveLoopInitiativeStatus
          coworkerId?: string
        }) => Promise<ProactiveLoopInitiativeView[]>
        dispatch: (input: {
          initiativeId: string
          runId: string
          estimatedCostMicros: number
        }) => Promise<ProactiveLoopInitiativeView>
        settle: (input: { initiativeId: string; outcome: string }) => Promise<ProactiveLoopInitiativeView>
      }
      nudges: {
        list: (input?: { ownerId?: string }) => Promise<ProactiveLoopNudgeView[]>
        resolve: (input: {
          nudgeId: string
          resolution: 'delivered' | 'cancelled' | 'superseded'
        }) => Promise<ProactiveLoopNudgeView>
      }
      cadence: {
        install: (input: { definitions: ProactiveLoopCadenceView[] }) => Promise<{ installed: number }>
        pass: () => Promise<string[]>
      }
    }
    /** Company template and the bootstrap/dismantle lifecycle. */
    company: {
      charter: () => Promise<CompanyCharterView>
      departments: () => Promise<CompanyDepartmentView[]>
      operatingSystem: () => Promise<CompanyOperatingSystemView>
      roster: () => Promise<CompanyPositionView[]>
      bootstrapStatus: () => Promise<CompanyBootstrapStatusView>
      bootstrapRun: () => Promise<{ assignments: Record<string, string>; seatCount: number }>
      dismantle: () => Promise<{ retired: number }>
    }
    /** Harness kernel: metadata and counts only, never call content. */
    harness: {
      status: () => Promise<HarnessStatusView>
      verifyReceipts: () => Promise<HarnessReceiptVerifyView>
    }
  }
  /**
   * Coworkers: the real bridge onto the teammate registry. Creation resolves
   * the Engine and records its toolbelt and approval posture on the new
   * coworker; an update can never move it to another Engine. Both replies are
   * the secret-free `TeammateCoworkerView`.
   */
  teammate: {
    create: (input: TeammateCreateInput) => Promise<TeammateCoworkerView>
    update: (input: TeammateUpdateInput) => Promise<TeammateCoworkerView>
    delete: (input: { id: string }) => Promise<boolean>
  }
  /** The person's permission rules, in authored order. */
  permissionsRulesList: () => Promise<PermissionRule[]>
  permissionsRulesAdd: (input: { tool: string; pattern: string; action: 'allow' | 'ask' | 'deny' }) => Promise<PermissionRule>
  permissionsRulesRemove: (id: string) => Promise<boolean>
  /** Start a durable long-horizon mission from a goal; returns it immediately. */
  horizonMissionCreate: (input: { goal: string; folder?: string; permissionMode?: PermissionMode; title?: string }) => Promise<HorizonMission>
  horizonMissionList: () => Promise<HorizonMission[]>
  horizonMissionGet: (id: string) => Promise<HorizonMission | null>
  horizonMissionCancel: (id: string) => Promise<HorizonMission | null>
  /** Approve the human step and continue a parked mission. */
  horizonMissionResume: (id: string) => Promise<HorizonMission>

  /* â”€â”€ Marketplace Extensions (H-Engine Plugin Catalog) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  marketplaceCatalog: () => Promise<unknown[]>
  marketplaceInstall: (slug: string, config?: Record<string, string>) => Promise<boolean>
  marketplaceUninstall: (slug: string) => Promise<boolean>

  /* â”€â”€ 24/7 Autonomous Background Routines â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  autonomousScheduleRoutine: (input: unknown) => Promise<unknown>
  autonomousListRoutines: () => Promise<unknown[]>
  autonomousCancelRoutine: (id: string) => Promise<boolean>

  /* ── Read-only Work engine analytics ─────────────────────────────────────── */
  engineKnowledgeSearch: (
    input: EngineKnowledgeSearchInput
  ) => Promise<EngineResult<EngineKnowledgeHitView[]>>
  engineEvaluationRuns: (
    input: EngineEvalRunsInput
  ) => Promise<EngineResult<EngineEvalRunView[]>>
  engineOpsReport: (input: Record<string, never>) => Promise<EngineOpsReportView>
  engineWorkflowList: (
    input: EngineWorkflowListInput
  ) => Promise<EngineResult<EngineWorkflowListView>>
  engineReliabilityHealth: (
    input: EngineReliabilityHealthInput
  ) => Promise<EngineReliabilityHealthView>
  engineMissionProgress: (
    input: EngineMissionProgressInput
  ) => Promise<EngineResult<EngineMissionProgressView>>

  backend: BackendApi
  os?: {
    getState: () => Promise<{
      vault: 'personal' | 'work'
      airgapped: boolean
      ledgerOk: boolean
      workLocked?: boolean
      policyBundleId?: string | null
      activeFacts?: number
      quarantinedFacts?: number
      ledgerCount?: number
      workflowsCount?: number
    }>
    switchVault: (vault: 'personal' | 'work') => Promise<{ vault: 'personal' | 'work'; memoryDir: string; quietHoursPolicy: string }>
    checkMismatch: (text: string) => Promise<{ mismatch: boolean; activeCluster: 'personal' | 'work'; suggestedCluster: 'personal' | 'work'; reasons: string[]; latencyMs: number }>
    setAirgap: (enabled: boolean) => Promise<{ airgapped: boolean }>
    unlearnSource: (input: { vault: 'personal' | 'work'; sourceId: string }) => Promise<{ removed: number; certificate?: unknown }>
    listMemory?: (vault?: 'personal' | 'work') => Promise<{ vault: 'personal' | 'work'; active: unknown[]; quarantined: unknown[] }>
    lockFact?: (input: { factId: string; locked: boolean }) => Promise<{ ok: boolean }>
    promoteQuarantine?: (factId: string) => Promise<{ ok: boolean }>
    exportAudit?: (input: { vault?: 'personal' | 'work'; format: 'otlp' | 'cef' | 'eu_ai_act' }) => Promise<{ format: string; content: string }>
    listLedger?: (vault?: 'personal' | 'work') => Promise<{ vault: 'personal' | 'work'; verified: { ok: boolean }; entries: unknown[] }>
    listWorkflows?: (vault?: 'personal' | 'work') => Promise<unknown[]>
    listCowCommits?: (vault?: 'personal' | 'work') => Promise<Array<{ commitId: string; targetRoot: string; committedAt: string }>>
    rollbackCow?: (commitId: string) => Promise<{ ok: boolean }>
    lockWork?: () => Promise<{ workLocked: boolean }>
    unlockWork?: (passcode?: string) => Promise<{ workLocked: boolean }>
    wipeWorkVault?: () => Promise<{ wipedVault: 'work'; personalIntact: boolean }>
  }
  controlPlane?: {
    status: () => Promise<{ directory: string; ready: boolean }>
    openInstallation: (input: { id?: string; name: string; ownerPrincipalId?: string }) => Promise<unknown>
    listNamespaces: (installationId: string, principalId: string) => Promise<unknown>
    createNamespace: (input: {
      installationId: string
      principalId: string
      name: string
      description?: string
    }) => Promise<unknown>
    listAgents: (installationId: string, namespaceId: string, principalId: string) => Promise<unknown>
    defineAgent: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      name: string
      spec: Record<string, unknown>
    }) => Promise<unknown>
    deployRevision: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      agentId: string
      revisionId: string
      driver?: string
    }) => Promise<unknown>
    rollbackRevision: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      agentId: string
      targetRevisionId: string
    }) => Promise<unknown>
    listAudit: (installationId: string, namespaceId: string, principalId: string, limit?: number) => Promise<unknown>
    onEvent?: (cb: (event: unknown) => void) => () => void
  }
  triggers?: {
    status: () => Promise<{
      initialized: boolean
      configured: boolean
      directory: string
      manifestFile: string
      revision: number | null
      error: string | null
    }>
    reload: () => Promise<{
      initialized: boolean
      configured: boolean
      directory: string
      manifestFile: string
      revision: number | null
      error: string | null
    }>
    dispatchEvent: (input: {
      triggerId: string
      kind?: 'app' | 'connector'
      app?: string
      connector?: string
      event?: string
      payload?: Record<string, unknown>
    }) => Promise<
      | { admitted: true; triggerId: string; eventId: string; fingerprint: string; queuedAt: string }
      | { admitted: false; triggerId: string; reason: string; detail: string }
    >
  }
  workforce: {
    snapshot: () => Promise<{
      specialists: unknown[]
      tasks: unknown[]
      relays: unknown[]
      killState: unknown
      totalBudgetCents: number
      totalSpentCents: number
    }>
    spawn: (input: {
      shortName: string
      primaryJob: string
      standingNote?: string
      role?: 'lead' | 'specialist'
      compartment?: 'work' | 'personal' | 'shared'
      /** One-time Engine choice, stored on the specialist charter. */
      engineId?: 'personal' | 'work'
      modelBinding?: { providerId: string; modelId: string; endpointUrl?: string }
      skills?: string[]
      connectors?: string[]
      allotmentCents?: number
    }) => Promise<unknown>
    bindModel: (
      specialistId: string,
      binding: { providerId: string; modelId: string; endpointUrl?: string }
    ) => Promise<unknown>
    decompose: (input: {
      goal: string
      compartment: 'work' | 'personal' | 'shared'
      budgetCents: number
      subtasks?: Array<{ title: string; ownerSpecialistId?: string }>
    }) => Promise<unknown>
    updateTask: (
      taskId: string,
      state: 'queued' | 'active' | 'blocked' | 'done',
      addSpentCents?: number
    ) => Promise<unknown>
    relay: (input: {
      fromSpecialistId: string
      toSpecialistId: string
      missionId: string
      summary: string
    }) => Promise<unknown>
    killCompartment: (compartment: 'work' | 'personal', paused: boolean) => Promise<unknown>
    morningBrief: () => Promise<{
      generatedAt: string
      headline: string
      workSummary: string
      personalSummary: string
      activeTasks: number
      blockedTasks: number
      proactiveHighlights: Array<{
        id: string
        title: string
        compartment: 'work' | 'personal' | 'shared'
      }>
    }>
  }
  appAdapters: {
    list: () => Promise<AppAdapterInfo[]>
    probeAll: () => Promise<AppAdapterInfo[]>
    probe: (adapterId: string) => Promise<AppAdapterInfo>
    execute: (input: AppAdapterExecuteInput) => Promise<AppAdapterExecuteResult>
    history: (filter?: AdapterHistoryFilter) => Promise<AdapterOperationRecord[]>
    resources: {
      open: (input: { adapterId: string; workspace: string; path: string }) => Promise<AppAdapterResourceOpenResult>
      stage: (draftId: string, content: string) => Promise<AdapterResourceDraft>
      commit: (draftId: string) => Promise<AdapterResourceCommitResult>
      discard: (draftId: string) => Promise<AdapterResourceDraft>
      list: (filter?: { adapterId?: string; state?: AdapterDraftState }) => Promise<AdapterResourceDraft[]>
      get: (draftId: string) => Promise<AdapterResourceDraft>
    }
    bundles: {
      create: (input: { name: string; workspace: string; paths: string[] }) => Promise<ContextBundle>
      list: () => Promise<ContextBundle[]>
      get: (bundleId: string) => Promise<ContextBundle>
      check: (bundleId: string) => Promise<ContextBundleCheck>
      delete: (bundleId: string) => Promise<{ deleted: boolean }>
    }
    instances: {
      create: (input: { adapterId: string; workspace: string; label?: string; path?: string }) => Promise<AppInstanceCreateResult>
      list: (filter?: { state?: 'open' | 'closed' }) => Promise<AppInstance[]>
      get: (instanceId: string) => Promise<AppInstance>
      activate: (instanceId: string) => Promise<AppInstance>
      close: (instanceId: string) => Promise<AppInstance>
      stage: (instanceId: string, content: string) => Promise<AdapterResourceDraft>
      commit: (instanceId: string) => Promise<AppInstanceCommitResult>
    }
    mcp: {
      list: () => Promise<McpHostView[]>
      restart: (serverId: string) => Promise<McpHostView>
      call: (input: { serverId: string; tool: string; workspace: string; args?: Record<string, unknown> }) => Promise<McpHostCallResult>
    }
  }
  checkForUpdates: () => Promise<unknown>
  /** Open a URL externally iff main validates it (public https, or mailto:). Resolves false when refused — never throws for policy. */
  openExternal: (url: string) => Promise<boolean>
  /** Proceeder: voice + screen computer-use loop (secret-free status surface). */
  proceeder: {
    run: (input: {
      task: string
      mode?: import('./proceeder/core').ProceedMode
      planner?: string
      decider?: string
      maxSteps?: number
      maxFrames?: number
      confirmCountdownSeconds?: number
    }) => Promise<import('./proceeder/core').ProceedRunResult>
    stop: () => Promise<{ stopped: boolean }>
    status: () => Promise<{
      state: import('./proceeder/core').ProceedRunState
      mode: import('./proceeder/core').ProceedMode
      plannerRef: string
      framesSent: number
      framesSkipped: number
      stepsRun: number
      journalEntries: number
      browser: { searches: number; opens: number; acts: number }
      lastError?: string
    }>
    observe: (input?: { saveDir?: string }) => Promise<{
      frame: { id: string; width: number; height: number; hash: string; takenAt: number }
      windows: { title: string; pid: number; x: number; y: number; w: number; h: number }[]
      framePath?: string
    }>
    setMode: (mode: import('./proceeder/core').ProceedMode) => Promise<unknown>
    transcribe: (audioBase64: string, mimeType: string) => Promise<string>
    speak: (text: string) => Promise<{ ok: true }>
    browserSearch: (
      req: import('./proceeder/browser').BrowserSearchRequest
    ) => Promise<import('./proceeder/browser').BrowserSearchResultPage>
    browserOpen: (
      url: string,
      interactive?: boolean
    ) => Promise<import('./proceeder/browser').BrowserSnapshot>
    browserAct: (
      req: import('./proceeder/browser').BrowserActRequest
    ) => Promise<import('./proceeder/browser').BrowserSnapshot>
    browserVerifyAuth: (marker: string) => Promise<boolean>
    getSettings: () => Promise<Record<string, unknown>>
    setSettings: (patch: Record<string, unknown>) => Promise<Record<string, unknown>>
    getJournal: (limit?: number) => Promise<unknown[]>
    answerConfirm: (id: string, approved: boolean) => Promise<{ answered: boolean }>
    /** Subscribe to live secret-free run events; returns the unsubscribe. */
    onEvent: (cb: (event: unknown) => void) => () => void
    /** Subscribe to a pending confirmation; returns the unsubscribe. */
    onConfirm: (cb: (request: unknown) => void) => () => void
  }
}

/* -- Channel session isolation (src/main/services/channels.ts) ------------ */

/** Trust of an inbound channel sender. Assigned by authorization, never by message text. */
export type ChannelTrustLabel = 'allowlisted' | 'paired' | 'authenticated' | 'untrusted'

/** Media metadata only; bytes stay with the transport. */
export interface ChannelAttachmentMeta {
  name: string
  mime?: string
  sizeBytes?: number
  /** Transport-local id, never a URL with credentials. */
  id?: string
}

/** One normalized inbound message from any channel transport. */
export interface ChannelInboundEnvelope {
  channelId: string
  channelKind: ChannelRecord['kind']
  workspaceId: string
  accountId: string
  chatId: string
  chatType: 'direct' | 'group' | 'channel'
  senderId: string
  messageId: string
  text: string
  attachments: ChannelAttachmentMeta[]
  receivedAt: string
  trust: ChannelTrustLabel
}

export type ChannelAuditEventKind =
  | 'admitted'
  | 'refused'
  | 'duplicate'
  | 'queue-full'
  | 'pairing-issued'
  | 'pairing-approved'
  | 'pairing-rejected'
  | 'delivery-failed'

/** Audit entries carry identifiers and verdicts, never message text, tokens or pairing codes. */
export interface ChannelAuditEntry {
  at: string
  channelId: string
  event: ChannelAuditEventKind
  sessionKey?: string
  chatId?: string
  senderId?: string
  messageId?: string
  taskId?: string
  trust?: ChannelTrustLabel
  detail?: string
}

/** A pending pairing request as an operator surface sees it: no code. */
export interface ChannelPairingRequestView {
  channelId: string
  senderKey: string
  requestedAt: string
  expiresAt: string
}

/** The result of asking the pairing service for access. `code` is shown to the sender once. */
export interface ChannelPairingIssue {
  status: 'issued' | 'pending' | 'capped'
  code?: string
  expiresAt?: string
}

export type ChannelAdmissionStatus =
  | 'delivered'
  | 'pending'
  | 'refused'
  | 'duplicate'
  | 'queue-full'
  | 'pairing-required'
  | 'failed'

/** Where a reply may go: always the conversation the message arrived from. */
export interface ChannelOutboundTarget {
  channelId: string
  accountId: string
  chatId: string
}

export interface ChannelTurnResult {
  status: ChannelAdmissionStatus
  sessionKey?: string
  taskId?: string
  reply?: string
  pending?: boolean
  pairing?: ChannelPairingIssue
  outbound?: ChannelOutboundTarget
  detail?: string
}

/* ── Engine-bound memory & durable runtime IPC view types ────────────────── */

export interface EngineMemoryProvenanceView {
  sourceType: 'user' | 'tool' | 'document' | 'web' | 'agent' | 'code' | 'ticket' | 'meeting' | 'api'
  sourceRef: string
  inheritedPermission: 'public' | 'internal' | 'confidential' | 'restricted' | 'workspace-member' | 'owner-only'
  verifiedAt: string | null
}

export interface EngineMemoryEntryView {
  id: string
  engine: EngineId
  category: string
  title: string
  content: string
  tags: string[]
  agentId: string | null
  tenantId?: string
  workspaceId?: string
  projectId?: string | null
  emotionalTone?: string | null
  contextTags?: string[]
  userEditable?: boolean
  sourcePermission?: string
  provenance?: EngineMemoryProvenanceView
  metadata: Record<string, unknown>
  createdAt: string
  updatedAt: string
  expiresAt: string | null
}

export interface EngineMemorySearchHitView {
  entry: EngineMemoryEntryView
  score: number
  matchedTokens: string[]
  citation?: {
    entryId: string
    title: string
    sourceType: string
    sourceRef: string
    inheritedPermission: string
    verifiedAt: string | null
    snippet: string
  }
}

export interface EngineMemoryStatsView {
  engine: EngineId
  dbPath: string
  inMemory: boolean
  schemaVersion: number
  totalEntries: number
  activeEntries: number
  expiredEntries: number
  byCategory: Record<string, number>
  auditLogCount?: number
  oldestEntryAt: string | null
  newestEntryAt: string | null
}

export interface EngineListMemoryInput {
  engineId: EngineId
  agentId?: string
  tenantId?: string
  workspaceId?: string
  projectId?: string
  categories?: string[]
  tags?: string[]
  includeExpired?: boolean
  limit?: number
  offset?: number
}

export interface EngineWriteMemoryInput {
  engineId: EngineId
  agentId?: string
  tenantId?: string
  workspaceId?: string
  projectId?: string | null
  id?: string
  category: string
  title?: string
  content: string
  tags?: string[]
  emotionalTone?: string | null
  contextTags?: string[]
  userEditable?: boolean
  sourcePermission?: string
  provenance?: {
    sourceType: EngineMemoryProvenanceView['sourceType']
    sourceRef: string
    inheritedPermission: EngineMemoryProvenanceView['inheritedPermission']
    verifiedAt?: string | null
  }
  metadata?: Record<string, unknown>
  ttlMs?: number | null
  expiresAt?: string | null
}

export interface EngineDeleteMemoryInput {
  engineId: EngineId
  id: string
  agentId?: string
  tenantId?: string
  workspaceId?: string
  actorId?: string
}

export interface EngineSearchMemoryInput {
  engineId: EngineId
  query: string
  agentId?: string
  tenantId?: string
  workspaceId?: string
  projectId?: string
  categories?: string[]
  tags?: string[]
  verifiedOnly?: boolean
  limit?: number
}

export interface EngineMemoryStatsInput {
  engineId: EngineId
  agentId?: string
  tenantId?: string
  workspaceId?: string
}

export type DurableRunStateView =
  | 'SCHEDULED'
  | 'RUNNING'
  | 'WAITING_HUMAN'
  | 'WAITING_TIMER'
  | 'COMPENSATING'
  | 'NEEDS_HUMAN'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'COMPLETED'
  | 'FAILED'

export interface DurableKillSwitchView {
  switchId: string
  scope: 'run' | 'schedule' | 'global_mutations'
  targetId: string
  reason: string
  active: boolean
  activatedBy: string
  activatedAt: number
  clearedAt: number | null
}

export interface DurableTelemetryView {
  capturedAt: number
  parkedWaitingHuman: number
  parkedWaitingTimer: number
  oldestApprovalAgeMs: number
  timerFiringLagMs: number
  timerFiringLagMaxMs: number
  staleFenceRejects: number
  unknownInvocations: number
  unknownLlmInvocations: number
  unknownToolMutations: number
  budgetHits: number
  driftAborts: number
  needsHumanCount: number
  activeKillSwitches: DurableKillSwitchView[]
}

export interface DurableRunRecordView {
  runId: string
  tenantId: string
  workflowName: string
  workflowVersion: string
  state: DurableRunStateView
  checkpointId: string | null
  checkpointSeq: number
  fenceTok: number
  configRevision: string
  deadlineAt: number | null
  stepCount: number
  lastError: string | null
  createdAt: number
  updatedAt: number
  parkedAt: number | null
}

export interface DurableApprovalView {
  approvalId: string
  tenantId: string
  runId: string
  stepId: string
  op: string
  target: string
  argsHash: string
  policyVersion: string
  configRevision: string
  approver: string | null
  status: 'pending' | 'approved' | 'rejected' | 'superseded' | 'expired' | 'consumed'
  decisionNote: string | null
  originalDeadlineAt: number
  expiresAt: number
  escalationLevel: number
  maxEscalations: number
  timeoutAction: 'escalate' | 'fail_closed'
  createdAt: number
  decidedAt: number | null
  consumedAt: number | null
}

export interface DurableTimerView {
  timerId: string
  runId: string
  tenantId: string
  kind: string
  wakeAt: number
  status: 'pending' | 'fired' | 'cancelled'
  payloadRef: string | null
  scheduleId: string | null
  firedAt: number | null
  createdAt: number
}

export interface DurableListRunsInput {
  tenantId?: string
  state?: DurableRunStateView
  limit?: number
}

export interface DurableRunListView {
  runs: DurableRunRecordView[]
  pendingApprovals: DurableApprovalView[]
  pendingTimers: DurableTimerView[]
  activeKillSwitches: DurableKillSwitchView[]
}

export interface DurableApproveInput {
  approvalId: string
  approver?: string
  decisionNote?: string
  tenantId?: string
  runId?: string
  stepId?: string
  argsHash?: string
  policyVersion?: string
  configRevision?: string
}

export interface DurableRejectInput {
  approvalId: string
  approver?: string
  reason: string
  transitionToState?: 'CANCELLED' | 'FAILED' | 'COMPENSATING'
}

export interface DurablePauseRunInput {
  runId: string
  reason: string
  activatedBy?: string
}

export interface DurableCancelRunInput {
  runId: string
  reason: string
  actor?: string
}

export interface DurableFreezeScheduleInput {
  scheduleId: string
  reason: string
  activatedBy?: string
}

export interface DurableHaltMutationsInput {
  reason: string
  activatedBy?: string
}

/* ── Proactive mode & event-swarm IPC view types ─────────────────────────── */

export type ProactiveSwarmMode = 'off' | 'suggest' | 'auto'

export type ProactiveSwarmProposalStatus =
  | 'pending'
  | 'accepted'
  | 'dismissed'
  | 'expired'
  | 'deferred'

export type ProactiveSwarmSpawnStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'rejected'

export interface ProactiveSwarmSetModeInput {
  mode: ProactiveSwarmMode
}

export interface ProactiveSwarmListProposalsInput {
  engine?: EngineId
  status?: ProactiveSwarmProposalStatus
  limit?: number
}

export interface ProactiveSwarmAcceptProposalInput {
  proposalId: string
  engine?: EngineId
  note?: string
}

export interface ProactiveSwarmDismissProposalInput {
  proposalId: string
  engine?: EngineId
  note?: string
}

export interface ProactiveSwarmListSpawnsInput {
  engine?: EngineId
  status?: ProactiveSwarmSpawnStatus
  ruleId?: string
  limit?: number
}

export interface ProactiveSwarmProposalView {
  proposalId: string
  engine: EngineId
  ruleId: string
  ruleName: string
  targetRole: string
  permissionMode: PermissionMode
  instruction: string
  parentEventId: string
  parentRunId: string | null
  depth: number
  priority: number
  status: ProactiveSwarmProposalStatus
  reason: 'suggest_mode' | 'quiet_hours'
  createdAt: number
  expiresAt: number | null
  decidedAt: number | null
  decisionNote: string | null
  spawnId: string | null
}

export interface ProactiveSwarmSpawnView {
  spawnId: string
  engine: EngineId
  ruleId: string
  ruleName: string
  targetRole: string
  instruction: string
  permissionMode: PermissionMode
  requestedPermissionMode: PermissionMode
  permissionClamped: boolean
  requestedTools: string[]
  deniedBoundaryTools: string[]
  parentEventId: string
  parentRunId: string | null
  parentDepth: number
  depth: number
  status: ProactiveSwarmSpawnStatus
  startedAt: number
  endedAt: number | null
  error: string | null
  summary?: string
  runId?: string
  proposalId?: string
}

export interface ProactiveSwarmStatusView {
  mode: ProactiveSwarmMode
  paused: boolean
  quietHours: {
    enabled: boolean
    startHour: number
    endHour: number
    timezone: string
    allowCriticalBypass: boolean
  }
  quietHoursActive: boolean
  stats: Record<string, unknown>
  rules: Array<Record<string, unknown>>
}
