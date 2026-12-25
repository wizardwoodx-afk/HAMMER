/**
 * Application adapters — the one registry every local app runtime answers
 * to. A builtin engine or an external CLI both register here with the file
 * types they handle, the operations they offer, and a probe that reports
 * honest health (ready / missing / unknown). The Computer module renders
 * this list; nothing is ever shown as available unless a probe said so.
 */

export type AppAdapterKind = 'builtin' | 'external-cli'

export type AppAdapterHealth = 'ready' | 'missing' | 'unknown'

export type AppAdapterSource = 'bundled' | 'external'

export interface AppAdapterInfo {
  id: string
  label: string
  kind: AppAdapterKind
  category: string
  purpose: string
  /** Lowercase extensions with leading dot, e.g. `.docx`. */
  extensions: string[]
  operations: string[]
  /** Operations executable through the registry today (subset of `operations`). */
  executableOperations: string[]
  health: AppAdapterHealth
  healthDetail?: string
  /** Where an external CLI was found: shipped with the app, or the user's own install. */
  source?: AppAdapterSource
  /** Reported by a full probe (`--version`); absent from the cheap list pass. */
  version?: string
}

/** One validated operation execution through the registry. */
export type AdapterDraftState = 'open' | 'staged' | 'committed' | 'discarded'

/** One optimistic-concurrency edit session over a workspace resource. */
export interface AdapterResourceDraft {
  id: string
  adapterId: string
  workspace: string
  /** Workspace-relative path, `/`-normalized. */
  path: string
  absolutePath: string
  state: AdapterDraftState
  /** Content hash of the file when the draft was opened (undefined = did not exist). */
  baseSha256?: string
  /** History revision matching `baseSha256` (0 = untracked or new). */
  baseRevision: number
  stagedSha256?: string
  hasStagedContent: boolean
  stagedContent?: string
  /** Text preview captured at open (text resources only). */
  contentPreview?: string
  openedAt: string
  updatedAt: string
}

export interface AppAdapterResourceOpenResult {
  draft: AdapterResourceDraft
  currentSha256?: string
  currentRevision: number
  sizeBytes: number
}

export interface AdapterResourceCommitResult {
  draft: AdapterResourceDraft
  filePath: string
  fileSha256?: string
  fileRevision?: number
}

/** One workspace file captured into a context bundle at its then-current revision. */
export interface ContextBundleEntry {
  path: string
  absolutePath: string
  sha256?: string
  revision: number
  sizeBytes: number
  textSnapshot?: string
}

/** A named, revisioned set of workspace resources (context beyond single files). */
export interface ContextBundle {
  id: string
  name: string
  workspace: string
  createdAt: string
  entries: ContextBundleEntry[]
}

export type ContextBundleEntryStatus = 'unchanged' | 'changed' | 'missing'

export interface ContextBundleCheckEntry {
  path: string
  status: ContextBundleEntryStatus
  capturedSha256?: string
  capturedRevision: number
  currentSha256?: string
  currentRevision: number
}

export interface ContextBundleCheck {
  bundleId: string
  checkedAt: string
  entries: ContextBundleCheckEntry[]
}

export type AppInstanceState = 'open' | 'closed'

/** One open application session over an adapter (a tab), optionally editing a resource. */
export interface AppInstance {
  id: string
  adapterId: string
  workspace: string
  label: string
  /** Workspace-relative resource path, when the instance opened a file. */
  path?: string
  absolutePath?: string
  /** Live resource draft id for `path`, when drafts are enabled. */
  draftId?: string
  state: AppInstanceState
  createdAt: string
  lastActiveAt: string
}

export interface AppInstanceCreateResult {
  instance: AppInstance
  draft?: AdapterResourceDraft
}

export interface AppInstanceCommitResult {
  instance: AppInstance
  commit: AdapterResourceCommitResult
  /** Fresh draft opened on the committed resource (next editing generation). */
  draft?: AdapterResourceDraft
}

/** One supervised external MCP host as the registry sees it. */
export interface McpHostView {
  serverId: string
  name: string
  status: 'ready' | 'starting' | 'stopped' | 'error'
  health: AppAdapterHealth
  error?: string
  tools: string[]
}

export interface McpHostCallResult {
  serverId: string
  tool: string
  ok: boolean
  text: string
}

export interface AppAdapterExecuteInput {
  adapterId: string
  operation: string
  /** Absolute workspace folder; every file path in `params` resolves inside it. */
  workspace: string
  params?: Record<string, unknown>
}

/** One persisted adapter-operation execution (history + resource revision). */
export interface AdapterOperationRecord {
  id: string
  adapterId: string
  operation: string
  workspace: string
  ok: boolean
  summary: string
  error?: string
  /** Absolute path of the produced file, when the operation wrote one. */
  filePath?: string
  /** 1-based content revision of `filePath`: increments only when its bytes change. */
  fileRevision?: number
  fileSha256?: string
  at: string
}

export interface AdapterHistoryFilter {
  adapterId?: string
  workspace?: string
  limit?: number
}

export interface AppAdapterExecuteResult {
  adapterId: string
  operation: string
  ok: boolean
  summary: string
  /** Absolute path of the primary produced file, when the operation writes one. */
  filePath?: string
  /** Extracted/read text payload, when the operation reads. */
  text?: string
  /** Structured payload (CLI info JSON, run output), when available. */
  data?: unknown
}
