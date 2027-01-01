/**
 * Application adapter registry — the backend mechanism every local app
 * runtime in SelfImpulse answers to.
 *
 * Builtin engines (the document writers that ship in-process) and external
 * CLIs (the bundled craft tools) register in one place with the file types
 * they handle and the operations they offer. Health is always probed, never
 * assumed: builtins verify their libraries actually load, external CLIs are
 * discovered on disk and report `--version` on a full probe. A missing CLI
 * reports `missing` with its install hint — the registry never fabricates
 * an available app.
 */

import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  AdapterDraftState,
  AdapterHistoryFilter,
  AdapterOperationRecord,
  AdapterResourceCommitResult,
  AdapterResourceDraft,
  AppInstance,
  AppInstanceCommitResult,
  AppInstanceCreateResult,
  McpHostCallResult,
  McpHostView,
  ContextBundle,
  ContextBundleCheck,
  ContextBundleEntry,
  AppAdapterExecuteResult,
  AppAdapterHealth,
  AppAdapterInfo,
  AppAdapterKind,
  AppAdapterResourceOpenResult,
  AppAdapterSource
} from '@shared/appAdapters'
import { CRAFT_APPS, type CraftAppDefinition } from '../craftApps/catalog'
import { craftApps } from '../craftApps/service'
import { mcpManager } from './mcp'
import { store } from '../store'
import { resolveSafePath } from '../security'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { atomicWriteJson, newId, nowIso } from '../util'

export interface AdapterProbeOutcome {
  health: AppAdapterHealth
  detail?: string
  source?: AppAdapterSource
  version?: string
}

export interface AppAdapterExecuteContext {
  /** Absolute workspace folder every relative path resolves inside. */
  workspace: string
}

export type AppAdapterOperationHandler = (
  operation: string,
  params: Record<string, unknown>,
  ctx: AppAdapterExecuteContext
) => Promise<Omit<AppAdapterExecuteResult, 'adapterId' | 'operation' | 'ok'>>

export interface AppAdapterDefinition {
  id: string
  label: string
  kind: AppAdapterKind
  category: string
  purpose: string
  extensions: readonly string[]
  operations: readonly string[]
  /** Cheap health check used by list — filesystem-level only. */
  probe(): Promise<AdapterProbeOutcome>
  /** Full probe (may spawn the CLI for its version). Defaults to probe(). */
  deepProbe?(): Promise<AdapterProbeOutcome>
  /** Operations this adapter can actually execute through the registry. */
  executableOperations?: readonly string[]
  /** Operation executor; required for any executableOperations entry to run. */
  execute?: AppAdapterOperationHandler
}

function normalizeExtension(ext: string): string {
  const trimmed = ext.trim().toLowerCase()
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`
}

/**
 * Transport-agnostic registry: register adapters, query by file type,
 * probe one or all. A throwing probe degrades to `unknown` for that
 * adapter only — one broken runtime never blanks the whole list.
 */
export class AppAdapterRegistry {
  private readonly definitions = new Map<string, AppAdapterDefinition>()
  private readonly historyStore?: AdapterHistoryStore
  private readonly draftStore?: AdapterDraftStore
  private readonly bundleStore?: ContextBundleStore
  private readonly instanceStore?: AppInstanceStore

  constructor(
    options: {
      history?: AdapterHistoryStore
      drafts?: AdapterDraftStore
      bundles?: ContextBundleStore
      instances?: AppInstanceStore
    } = {}
  ) {
    this.historyStore = options.history
    this.draftStore = options.drafts
    this.bundleStore = options.bundles
    this.instanceStore = options.instances
  }

  register(definition: AppAdapterDefinition): this {
    if (!definition.id.trim()) throw new Error('Adapter id must not be blank.')
    if (this.definitions.has(definition.id)) {
      throw new Error(`Adapter "${definition.id}" is already registered.`)
    }
    this.definitions.set(definition.id, definition)
    return this
  }

  get(id: string): AppAdapterDefinition | undefined {
    return this.definitions.get(id)
  }

  ids(): string[] {
    return [...this.definitions.keys()]
  }

  /** Adapters that claim a file extension (leading dot optional, any case). */
  forExtension(extension: string): AppAdapterDefinition[] {
    const wanted = normalizeExtension(extension)
    return [...this.definitions.values()].filter((def) =>
      def.extensions.some((ext) => normalizeExtension(ext) === wanted)
    )
  }

  private async describe(
    definition: AppAdapterDefinition,
    deep: boolean
  ): Promise<AppAdapterInfo> {
    let outcome: AdapterProbeOutcome
    try {
      outcome = await (deep && definition.deepProbe ? definition.deepProbe() : definition.probe())
    } catch (error) {
      outcome = {
        health: 'unknown',
        detail: error instanceof Error ? error.message : 'Probe failed.'
      }
    }
    return {
      id: definition.id,
      label: definition.label,
      kind: definition.kind,
      category: definition.category,
      purpose: definition.purpose,
      extensions: [...definition.extensions],
      operations: [...definition.operations],
      executableOperations: definition.execute
        ? (definition.executableOperations ?? []).filter((op) => definition.operations.includes(op))
        : [],
      health: outcome.health,
      ...(outcome.detail ? { healthDetail: outcome.detail } : {}),
      ...(outcome.source ? { source: outcome.source } : {}),
      ...(outcome.version ? { version: outcome.version } : {})
    }
  }

  /** Cheap pass: filesystem-level health, no processes spawned. */
  async list(): Promise<AppAdapterInfo[]> {
    return Promise.all([...this.definitions.values()].map((def) => this.describe(def, false)))
  }

  /** Full pass: deep probes (CLI versions) where available. */
  async probeAll(): Promise<AppAdapterInfo[]> {
    return Promise.all([...this.definitions.values()].map((def) => this.describe(def, true)))
  }

  /**
   * Execute one declared operation through the registry — the single door
   * both IPC and the agent tool use. Unknown adapters/operations, listed-
   * but-not-executable operations, and non-workspace folders all throw
   * actionable errors; nothing is ever reported executed that did not run.
   */
  async execute(
    adapterId: string,
    operation: string,
    params: Record<string, unknown>,
    ctx: AppAdapterExecuteContext
  ): Promise<AppAdapterExecuteResult> {
    const definition = this.definitions.get(adapterId)
    if (!definition) throw new Error(`Unknown application adapter "${adapterId}".`)
    if (!definition.operations.includes(operation)) {
      throw new Error(
        `Adapter "${definition.label}" has no operation "${operation}". Known operations: ${definition.operations.join(', ')}.`
      )
    }
    if (!definition.execute || !(definition.executableOperations ?? []).includes(operation)) {
      throw new Error(
        `Operation "${operation}" of "${definition.label}" is listed but not executable through the registry yet.`
      )
    }
    const workspace = await assertWorkspaceFolder(ctx.workspace)
    try {
      const out = await definition.execute(operation, params ?? {}, { workspace })
      const result: AppAdapterExecuteResult = { adapterId, operation, ok: true, ...out }
      await this.recordAttempt({
        adapterId,
        operation,
        workspace,
        ok: true,
        summary: out.summary,
        filePath: out.filePath
      })
      return result
    } catch (error) {
      await this.recordAttempt({
        adapterId,
        operation,
        workspace,
        ok: false,
        summary: '',
        error: error instanceof Error ? error.message : String(error)
      })
      throw error
    }
  }

  /** Persist one executed attempt; history must never break execution itself. */
  private async recordAttempt(input: AdapterHistoryAppendInput): Promise<void> {
    if (!this.historyStore) return
    try {
      await this.historyStore.append(input)
    } catch {
      /* A failed history write loses the record, never the operation. */
    }
  }

  /** Recorded executions, newest first (empty when no store is attached). */
  async history(filter: AdapterHistoryFilter = {}): Promise<AdapterOperationRecord[]> {
    return this.historyStore ? this.historyStore.list(filter) : []
  }

  /* ---------------------------------------------------------------- */
  /* Resource lifecycle: open → stage → commit (revision-checked).    */
  /* A commit lands only when the file on disk still hashes to the    */
  /* base captured at open; a changed file is a conflict, never an    */
  /* overwrite.                                                       */
  /* ---------------------------------------------------------------- */

  private async currentRevisionFor(filePath: string, sha256: string | undefined): Promise<number> {
    if (!sha256 || !this.historyStore) return 0
    const records = await this.historyStore.list({ limit: ADAPTER_HISTORY_LIMIT })
    const match = records.find((r) => r.filePath === filePath && r.fileSha256 === sha256)
    return match?.fileRevision ?? 0
  }

  async openResource(input: {
    adapterId: string
    workspace: string
    path: string
  }): Promise<AppAdapterResourceOpenResult> {
    if (!this.draftStore) throw new Error('Resource drafts are not enabled on this registry.')
    const definition = this.definitions.get(input.adapterId)
    if (!definition) throw new Error(`Unknown application adapter "${input.adapterId}".`)
    const ext = extname(input.path).toLowerCase()
    if (!ext || !definition.extensions.some((e) => normalizeExtension(e) === ext)) {
      throw new Error(
        `Adapter "${definition.label}" does not handle "${ext || 'extensionless'}" files. It handles: ${definition.extensions.join(', ')}.`
      )
    }
    const workspace = await assertWorkspaceFolder(input.workspace)
    let absolutePath: string
    try {
      absolutePath = await resolveSafePath([workspace], input.path, { mode: 'read' })
    } catch {
      absolutePath = await resolveSafePath([workspace], input.path, { mode: 'write' })
    }
    const stat = await fs.stat(absolutePath).catch(() => null)
    const exists = Boolean(stat?.isFile())
    const currentSha256 = exists ? await sha256OfFile(absolutePath) : undefined
    const currentRevision = await this.currentRevisionFor(absolutePath, currentSha256)
    let contentPreview: string | undefined
    if (exists && stat && stat.size <= RESOURCE_PREVIEW_MAX_BYTES && TEXT_RESOURCE_EXTENSIONS.has(ext)) {
      contentPreview = await fs.readFile(absolutePath, 'utf8').catch(() => undefined)
    }
    const draft: AdapterResourceDraft = {
      id: newId('adapter-draft'),
      adapterId: input.adapterId,
      workspace,
      path: absolutePath.slice(workspace.length).replace(/^[/\\]/, '').split(sep).join('/'),
      absolutePath,
      state: 'open',
      baseSha256: currentSha256,
      baseRevision: currentRevision,
      hasStagedContent: false,
      contentPreview,
      openedAt: nowIso(),
      updatedAt: nowIso()
    }
    await this.draftStore.put(draft)
    return { draft, currentSha256, currentRevision, sizeBytes: stat?.size ?? 0 }
  }

  private async mustGetDraft(draftId: string): Promise<AdapterResourceDraft> {
    if (!this.draftStore) throw new Error('Resource drafts are not enabled on this registry.')
    const draft = await this.draftStore.get(draftId)
    if (!draft) throw new Error(`Unknown resource draft "${draftId}".`)
    return draft
  }

  async stageResource(draftId: string, content: string): Promise<AdapterResourceDraft> {
    const draft = await this.mustGetDraft(draftId)
    if (draft.state === 'committed' || draft.state === 'discarded') {
      throw new Error(`Draft is ${draft.state} and can no longer be staged. Open the resource again.`)
    }
    if (Buffer.byteLength(content, 'utf8') > RESOURCE_STAGE_MAX_BYTES) {
      throw new Error(`Staged content exceeds the ${RESOURCE_STAGE_MAX_BYTES / (1024 * 1024)} MB draft limit.`)
    }
    const staged = await this.mustGetDraftStore()
    draft.stagedContent = content
    draft.stagedSha256 = createHash('sha256').update(content, 'utf8').digest('hex')
    draft.hasStagedContent = true
    draft.state = 'staged'
    draft.updatedAt = nowIso()
    await staged.put(draft)
    return draft
  }

  async commitResource(draftId: string): Promise<AdapterResourceCommitResult> {
    const draft = await this.mustGetDraft(draftId)
    if (draft.state === 'committed') throw new Error('Draft was already committed. Open the resource again to edit further.')
    if (draft.state === 'discarded') throw new Error('Draft was discarded. Open the resource again.')
    if (!draft.hasStagedContent || draft.stagedContent === undefined) {
      throw new Error('Nothing is staged on this draft. Stage content before committing.')
    }
    const stat = await fs.stat(draft.absolutePath).catch(() => null)
    const currentSha256 = stat?.isFile() ? await sha256OfFile(draft.absolutePath) : undefined
    if (currentSha256 !== draft.baseSha256) {
      const currentRevision = await this.currentRevisionFor(draft.absolutePath, currentSha256)
      const message =
        `Resource changed since it was opened (base revision ${draft.baseRevision}` +
        `${draft.baseSha256 ? `, sha ${draft.baseSha256.slice(0, 12)}…` : ''}; now revision ${currentRevision}` +
        `${currentSha256 ? `, sha ${currentSha256.slice(0, 12)}…` : ', missing'}). ` +
        'Refusing to overwrite. Re-open the resource to work on the current version.'
      await this.recordAttempt({
        adapterId: draft.adapterId,
        operation: 'commit-resource',
        workspace: draft.workspace,
        ok: false,
        summary: '',
        error: message
      })
      throw new Error(message)
    }
    await atomicWriteFile(draft.absolutePath, draft.stagedContent)
    draft.state = 'committed'
    draft.updatedAt = nowIso()
    await (await this.mustGetDraftStore()).put(draft)
    const fileSha256 = await sha256OfFile(draft.absolutePath)
    let fileRevision: number | undefined
    if (this.historyStore) {
      try {
        const record = await this.historyStore.append({
          adapterId: draft.adapterId,
          operation: 'commit-resource',
          workspace: draft.workspace,
          ok: true,
          summary: `Committed ${draft.path}.`,
          filePath: draft.absolutePath
        })
        fileRevision = record.fileRevision
      } catch {
        /* The commit landed; a lost history row only loses the revision number. */
      }
    }
    return { draft, filePath: draft.absolutePath, fileSha256, fileRevision }
  }

  async discardResource(draftId: string): Promise<AdapterResourceDraft> {
    const draft = await this.mustGetDraft(draftId)
    if (draft.state !== 'committed') {
      draft.state = 'discarded'
      draft.updatedAt = nowIso()
      await (await this.mustGetDraftStore()).put(draft)
    }
    return draft
  }

  async listResourceDrafts(filter?: { adapterId?: string; state?: AdapterDraftState }): Promise<AdapterResourceDraft[]> {
    if (!this.draftStore) return []
    return this.draftStore.list(filter)
  }

  async getResourceDraft(draftId: string): Promise<AdapterResourceDraft> {
    return this.mustGetDraft(draftId)
  }

  private async mustGetDraftStore(): Promise<AdapterDraftStore> {
    if (!this.draftStore) throw new Error('Resource drafts are not enabled on this registry.')
    return this.draftStore
  }

  /* ---------------------------------------------------------------- */
  /* Context bundles: revisioned sets of workspace resources. A       */
  /* bundle pins each file's SHA-256 + history revision (and a text   */
  /* snapshot when small); checking re-hashes the live files and      */
  /* reports unchanged / changed / missing per entry.                 */
  /* ---------------------------------------------------------------- */

  private mustGetBundleStore(): ContextBundleStore {
    if (!this.bundleStore) throw new Error('Context bundles are not enabled on this registry.')
    return this.bundleStore
  }

  async createContextBundle(input: {
    name: string
    workspace: string
    paths: string[]
  }): Promise<ContextBundle> {
    const store = this.mustGetBundleStore()
    const name = input.name.trim()
    if (!name || name.length > 80) throw new Error('Bundle name must be 1–80 characters.')
    if (!Array.isArray(input.paths) || input.paths.length === 0 || input.paths.length > 50) {
      throw new Error('A bundle needs 1–50 resource paths.')
    }
    const workspace = await assertWorkspaceFolder(input.workspace)
    const entries: ContextBundleEntry[] = []
    const seen = new Set<string>()
    let snapshotBytes = 0
    for (const rawPath of input.paths) {
      const rel = typeof rawPath === 'string' ? rawPath.trim() : ''
      if (!rel) throw new Error('Bundle paths must be non-empty strings.')
      const absolutePath = await resolveSafePath([workspace], rel, { mode: 'read' })
      const dedupeKey = absolutePath.toLowerCase()
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      const stat = await fs.stat(absolutePath).catch(() => null)
      if (!stat?.isFile()) throw new Error(`Bundle resource is not an existing file: ${rel}`)
      const sha256 = await sha256OfFile(absolutePath)
      const revision = await this.currentRevisionFor(absolutePath, sha256)
      const ext = extname(absolutePath).toLowerCase()
      let textSnapshot: string | undefined
      if (
        TEXT_RESOURCE_EXTENSIONS.has(ext) &&
        stat.size <= RESOURCE_PREVIEW_MAX_BYTES &&
        snapshotBytes + stat.size <= BUNDLE_SNAPSHOT_BUDGET_BYTES
      ) {
        textSnapshot = await fs.readFile(absolutePath, 'utf8').catch(() => undefined)
        if (textSnapshot !== undefined) snapshotBytes += Buffer.byteLength(textSnapshot, 'utf8')
      }
      entries.push({
        path: relative(workspace, absolutePath).split(sep).join('/'),
        absolutePath,
        sha256,
        revision,
        sizeBytes: stat.size,
        ...(textSnapshot !== undefined ? { textSnapshot } : {})
      })
    }
    if (entries.length === 0) throw new Error('Bundle contains no resources.')
    const bundle: ContextBundle = {
      id: newId('context-bundle'),
      name,
      workspace,
      createdAt: nowIso(),
      entries
    }
    await store.put(bundle)
    return bundle
  }

  async listContextBundles(): Promise<ContextBundle[]> {
    return this.bundleStore ? this.bundleStore.list() : []
  }

  async getContextBundle(bundleId: string): Promise<ContextBundle> {
    const bundle = await this.mustGetBundleStore().get(bundleId)
    if (!bundle) throw new Error(`Unknown context bundle "${bundleId}".`)
    return bundle
  }

  async checkContextBundle(bundleId: string): Promise<ContextBundleCheck> {
    const bundle = await this.getContextBundle(bundleId)
    const entries = await Promise.all(
      bundle.entries.map(async (entry) => {
        const stat = await fs.stat(entry.absolutePath).catch(() => null)
        if (!stat?.isFile()) {
          return {
            path: entry.path,
            status: 'missing' as const,
            capturedSha256: entry.sha256,
            capturedRevision: entry.revision,
            currentRevision: 0
          }
        }
        const currentSha256 = await sha256OfFile(entry.absolutePath)
        const currentRevision = await this.currentRevisionFor(entry.absolutePath, currentSha256)
        return {
          path: entry.path,
          status: currentSha256 === entry.sha256 ? ('unchanged' as const) : ('changed' as const),
          capturedSha256: entry.sha256,
          capturedRevision: entry.revision,
          currentSha256,
          currentRevision
        }
      })
    )
    return { bundleId: bundle.id, checkedAt: nowIso(), entries }
  }

  async deleteContextBundle(bundleId: string): Promise<{ deleted: boolean }> {
    return { deleted: await this.mustGetBundleStore().remove(bundleId) }
  }

  /* ---------------------------------------------------------------- */
  /* Application instances (tabs): persisted open-app sessions. An    */
  /* instance opened on a file holds that file's live resource draft; */
  /* committing through the instance rotates to a fresh draft on the  */
  /* next revision so the tab keeps editing.                          */
  /* ---------------------------------------------------------------- */

  private mustGetInstanceStore(): AppInstanceStore {
    if (!this.instanceStore) throw new Error('Application instances are not enabled on this registry.')
    return this.instanceStore
  }

  async createInstance(input: {
    adapterId: string
    workspace: string
    label?: string
    path?: string
  }): Promise<AppInstanceCreateResult> {
    const store = this.mustGetInstanceStore()
    const definition = this.definitions.get(input.adapterId)
    if (!definition) throw new Error(`Unknown application adapter "${input.adapterId}".`)
    const workspace = await assertWorkspaceFolder(input.workspace)
    let draft: AdapterResourceDraft | undefined
    let absolutePath: string | undefined
    let relPath: string | undefined
    if (input.path?.trim()) {
      const opened = await this.openResource({ adapterId: input.adapterId, workspace, path: input.path.trim() })
      draft = opened.draft
      absolutePath = draft.absolutePath
      relPath = draft.path
    }
    const now = nowIso()
    const instance: AppInstance = {
      id: newId('app-instance'),
      adapterId: input.adapterId,
      workspace,
      label: input.label?.trim().slice(0, 80) || definition.label,
      path: relPath,
      absolutePath,
      draftId: draft?.id,
      state: 'open',
      createdAt: now,
      lastActiveAt: now
    }
    await store.put(instance)
    return { instance, draft }
  }

  async listInstances(filter?: { state?: 'open' | 'closed' }): Promise<AppInstance[]> {
    return this.instanceStore ? this.instanceStore.list(filter) : []
  }

  async getInstance(instanceId: string): Promise<AppInstance> {
    const instance = await this.mustGetInstanceStore().get(instanceId)
    if (!instance) throw new Error(`Unknown application instance "${instanceId}".`)
    return instance
  }

  async activateInstance(instanceId: string): Promise<AppInstance> {
    const instance = await this.getInstance(instanceId)
    if (instance.state !== 'open') throw new Error('Instance is closed and cannot be activated.')
    instance.lastActiveAt = nowIso()
    await this.mustGetInstanceStore().put(instance)
    return instance
  }

  async stageInstanceDraft(instanceId: string, content: string): Promise<AdapterResourceDraft> {
    const instance = await this.getInstance(instanceId)
    if (instance.state !== 'open') throw new Error('Instance is closed.')
    if (!instance.draftId) throw new Error('Instance has no resource draft — open it with a file path to stage edits.')
    return this.stageResource(instance.draftId, content)
  }

  async commitInstanceDraft(instanceId: string): Promise<AppInstanceCommitResult> {
    const instance = await this.getInstance(instanceId)
    if (instance.state !== 'open') throw new Error('Instance is closed.')
    if (!instance.draftId || !instance.path) {
      throw new Error('Instance has no resource draft — open it with a file path to commit edits.')
    }
    const commit = await this.commitResource(instance.draftId)
    const reopened = await this.openResource({
      adapterId: instance.adapterId,
      workspace: instance.workspace,
      path: instance.path
    })
    instance.draftId = reopened.draft.id
    instance.lastActiveAt = nowIso()
    await this.mustGetInstanceStore().put(instance)
    return { instance, commit, draft: reopened.draft }
  }

  async closeInstance(instanceId: string): Promise<AppInstance> {
    const instance = await this.getInstance(instanceId)
    if (instance.state === 'open' && instance.draftId && this.draftStore) {
      const draft = await this.draftStore.get(instance.draftId).catch(() => undefined)
      if (draft && (draft.state === 'open' || draft.state === 'staged')) {
        await this.discardResource(instance.draftId).catch(() => undefined)
      }
    }
    instance.state = 'closed'
    instance.lastActiveAt = nowIso()
    await this.mustGetInstanceStore().put(instance)
    return instance
  }

  /* ---------------------------------------------------------------- */
  /* Supervised MCP hosts: external tool servers under the same       */
  /* registry discipline — listed with health, restarted through the  */
  /* supervisor, and called only through validated, history-recorded  */
  /* execution (allowlist honored exactly like the agent tool door).  */
  /* ---------------------------------------------------------------- */

  private toMcpHostView(status: ReturnType<typeof mcpManager.getStatuses>[number]): McpHostView {
    return {
      serverId: status.id,
      name: status.name,
      status: status.status,
      health: status.status === 'ready' ? 'ready' : status.status === 'starting' ? 'unknown' : 'missing',
      error: status.error,
      tools: status.tools.map((t) => t.name)
    }
  }

  async listMcpHosts(): Promise<McpHostView[]> {
    return mcpManager.getStatuses().map((s) => this.toMcpHostView(s))
  }

  async restartMcpHost(serverId: string): Promise<McpHostView> {
    const config = store.getMcpServerConfigs().find((c) => c.id === serverId)
    if (!config) throw new Error(`Unknown MCP server "${serverId}".`)
    await mcpManager.connect(config)
    // connect() settles asynchronously in the manager; wait (bounded) for
    // the status to leave 'starting' so callers see the real outcome.
    const deadline = Date.now() + 30_000
    let view: McpHostView | undefined
    while (Date.now() < deadline) {
      const status = mcpManager.getStatuses().find((s) => s.id === serverId)
      view = status ? this.toMcpHostView(status) : undefined
      if (!view || view.status !== 'starting') break
      await new Promise((r) => setTimeout(r, 250))
    }
    const settled = view ?? {
      serverId,
      name: config.name,
      status: 'stopped' as const,
      health: 'missing' as const,
      tools: []
    }
    await this.recordAttempt({
      adapterId: `mcp:${serverId}`,
      operation: 'host-restart',
      workspace: (() => {
        try {
          return getPaths().root
        } catch {
          return tmpdir()
        }
      })(),
      ok: settled.status === 'ready',
      summary: `Restarted MCP host ${settled.name}: ${settled.status}, ${settled.tools.length} tool(s).`,
      error: settled.status === 'ready' ? undefined : (settled.error ?? `Host did not become ready (status ${settled.status}).`)
    })
    return settled
  }

  async executeMcpOperation(
    serverId: string,
    toolName: string,
    args: Record<string, unknown>,
    ctx: AppAdapterExecuteContext
  ): Promise<McpHostCallResult> {
    const workspace = await assertWorkspaceFolder(ctx.workspace)
    const status = mcpManager.getStatuses().find((s) => s.id === serverId)
    if (!status) throw new Error(`Unknown MCP server "${serverId}".`)
    if (status.status !== 'ready') {
      throw new Error(
        `MCP server "${status.name}" is not ready (status ${status.status}${status.error ? `: ${status.error}` : ''}). Restart it before calling tools.`
      )
    }
    if (!status.tools.some((t) => t.name === toolName)) {
      throw new Error(
        `MCP server "${status.name}" has no tool "${toolName}". Known tools: ${status.tools.map((t) => t.name).join(', ') || '(none)'}.`
      )
    }
    const config = store.getMcpServerConfigs().find((c) => c.id === serverId)
    if (config?.toolAllowlist?.length && !config.toolAllowlist.includes(toolName)) {
      throw new Error(`Tool "${toolName}" is not allowlisted on MCP server "${status.name}".`)
    }
    const result = await mcpManager.callTool(serverId, toolName, args ?? {})
    await this.recordAttempt({
      adapterId: `mcp:${serverId}`,
      operation: `tool:${toolName}`,
      workspace,
      ok: !result.isError,
      summary: `Called ${toolName} on ${status.name}.`,
      error: result.isError ? result.text.slice(0, 1000) : undefined
    })
    if (result.isError) throw new Error(result.text)
    return { serverId, tool: toolName, ok: true, text: result.text }
  }

  /** Deep-probe one adapter; throws for an unknown id (boundary-validated input). */
  async probe(id: string): Promise<AppAdapterInfo> {
    const definition = this.definitions.get(id)
    if (!definition) throw new Error(`Unknown application adapter "${id}".`)
    return this.describe(definition, true)
  }
}

/** Builtin document engine: ships in-process, so health = its libraries load. */
async function probeBuiltinDocuments(): Promise<AdapterProbeOutcome> {
  try {
    await import('docx')
    await import('exceljs')
    await import('pptxgenjs')
    return { health: 'ready', detail: 'Built-in document engine — ships with the app.' }
  } catch (error) {
    return {
      health: 'unknown',
      detail: `Document libraries failed to load: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

function isBundledCliPath(cliPath: string): boolean {
  const bundledRoot = join(process.resourcesPath ?? '', 'craft-apps')
  const devRoot = join(process.cwd(), 'resources', 'craft-apps')
  return cliPath.startsWith(bundledRoot + sep) || cliPath.startsWith(devRoot + sep)
}

/* ------------------------------------------------------------------ */
/* Operation parameter helpers — every handler validates before acting */
/* ------------------------------------------------------------------ */

function reqString(params: Record<string, unknown>, key: string, hint: string): string {
  const value = params[key]
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Missing or invalid parameter "${key}". ${hint}`)
  }
  return value
}

function optString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (truncated, ${text.length} chars total)` : text
}

/* ------------------------------------------------------------------ */
/* Builtin document operations — delegate to the in-process writers.   */
/* The documents service is imported lazily: it loads the renderer     */
/* PDF printer, which list/probe calls must never pay for.             */
/* ------------------------------------------------------------------ */

const executeBuiltinDocuments: AppAdapterOperationHandler = async (operation, params, ctx) => {
  const docs = await import('./documents')
  const workspace = ctx.workspace
  switch (operation) {
    case 'extract-text': {
      const rel = reqString(params, 'path', 'Pass the workspace-relative path to read, e.g. "notes/report.docx".')
      const abs = await resolveSafePath([workspace], rel, { mode: 'read' })
      const text = await docs.extractDocumentContent(abs)
      return {
        summary: `Extracted ${text.length} characters from ${rel}.`,
        text: truncate(text, 100_000)
      }
    }
    case 'create-document': {
      const filename = reqString(params, 'filename', 'Pass the output filename, e.g. "brief.docx".')
      const markdown = reqString(params, 'markdown', 'Pass the document body as Markdown.')
      const made = await docs.generateDocx(workspace, { filename, title: optString(params, 'title'), markdown })
      return { summary: `Created document ${basename(made.filePath)}.`, filePath: made.filePath }
    }
    case 'create-pdf': {
      const filename = reqString(params, 'filename', 'Pass the output filename, e.g. "brief.pdf".')
      const markdown = reqString(params, 'markdown', 'Pass the document body as Markdown.')
      const made = await docs.generatePdf(workspace, { filename, title: optString(params, 'title'), markdown })
      return { summary: `Created PDF ${basename(made.filePath)}.`, filePath: made.filePath }
    }
    case 'create-spreadsheet': {
      const filename = reqString(params, 'filename', 'Pass the output filename, e.g. "budget.xlsx".')
      const sheets = params.sheets
      if (!Array.isArray(sheets) || sheets.length === 0) {
        throw new Error('Missing or invalid parameter "sheets". Pass [{ "name": "Sheet1", "rows": [[...], ...] }].')
      }
      const parsed = sheets.map((sheet, i) => {
        if (!sheet || typeof sheet !== 'object') throw new Error(`sheets[${i}] must be an object with name and rows.`)
        const s = sheet as Record<string, unknown>
        if (typeof s.name !== 'string' || !Array.isArray(s.rows)) {
          throw new Error(`sheets[${i}] needs a string "name" and a "rows" array.`)
        }
        return { name: s.name, rows: s.rows as Array<Array<string | number | boolean | null>> }
      })
      const made = await docs.generateSpreadsheet(workspace, { filename, title: optString(params, 'title'), sheets: parsed })
      return { summary: `Created spreadsheet ${basename(made.filePath)} (${parsed.length} sheet(s)).`, filePath: made.filePath }
    }
    case 'create-presentation': {
      const filename = reqString(params, 'filename', 'Pass the output filename, e.g. "deck.pptx".')
      const slides = params.slides
      if (!Array.isArray(slides) || slides.length === 0) {
        throw new Error('Missing or invalid parameter "slides". Pass [{ "title": "...", "bullets": ["..."] }].')
      }
      const parsed = slides.map((slide, i) => {
        if (!slide || typeof slide !== 'object') throw new Error(`slides[${i}] must be an object with a title.`)
        const s = slide as Record<string, unknown>
        if (typeof s.title !== 'string') throw new Error(`slides[${i}] needs a string "title".`)
        return {
          title: s.title,
          bullets: Array.isArray(s.bullets) ? s.bullets.filter((b): b is string => typeof b === 'string') : undefined
        }
      })
      const made = await docs.generatePresentation(workspace, {
        filename,
        title: optString(params, 'title'),
        subtitle: optString(params, 'subtitle'),
        slides: parsed
      })
      return { summary: `Created presentation ${basename(made.filePath)} (${parsed.length} slide(s)).`, filePath: made.filePath }
    }
    case 'convert-to-pdf': {
      const rel = optString(params, 'path') ?? optString(params, 'sourcePath')
      if (!rel) throw new Error('Missing parameter "path". Pass the workspace-relative source (.docx, .md, .txt).')
      const abs = await resolveSafePath([workspace], rel, { mode: 'read' })
      const made = await docs.convertDocumentToPdf(workspace, { sourcePath: abs, filename: optString(params, 'filename') })
      return { summary: `Converted ${rel} to ${basename(made.filePath)}.`, filePath: made.filePath }
    }
    default:
      throw new Error(`Builtin document engine cannot execute "${operation}".`)
  }
}

/* ------------------------------------------------------------------ */
/* External CLI operations — one factory over the catalog. The craft   */
/* service already enforces workspace containment on every file path.  */
/* ------------------------------------------------------------------ */

function craftExecuteHandler(app: CraftAppDefinition): AppAdapterOperationHandler {
  return async (operation, params, ctx) => {
    const workspace = ctx.workspace
    switch (operation) {
      case 'detect': {
        const status = craftApps.status(app.id)
        if (!status?.installed || !status.cliPath) {
          throw new Error(`${app.name} is not installed. ${app.installHint}`)
        }
        const version = await craftApps.version(app.id).catch(() => null)
        const source = isBundledCliPath(status.cliPath) ? 'bundled' : 'external'
        return {
          summary: `${app.name} is ready${version ? ` (${version})` : ''} — ${source === 'bundled' ? 'bundled with the app' : 'your install'}.`,
          data: { cliPath: status.cliPath, version, source }
        }
      }
      case 'run-commands': {
        const commands = params.commands
        if (!Array.isArray(commands) || commands.length === 0 || commands.length > 50) {
          throw new Error('Missing or invalid parameter "commands". Pass 1–50 entries: [{ "command": "...", "params": { ... } }].')
        }
        const parsed = commands.map((entry, i) => {
          if (!entry || typeof entry !== 'object') throw new Error(`commands[${i}] must be an object.`)
          const c = entry as Record<string, unknown>
          if (typeof c.command !== 'string' || !c.command.trim()) {
            throw new Error(`commands[${i}] needs a non-empty "command" string.`)
          }
          return {
            command: c.command,
            params:
              c.params && typeof c.params === 'object' && !Array.isArray(c.params)
                ? (c.params as Record<string, unknown>)
                : undefined
          }
        })
        const save = Array.isArray(params.save)
          ? params.save.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
          : undefined
        const result = await craftApps.runCommands(app.id, parsed, { cwd: workspace, save, timeoutMs: 120_000 })
        return {
          summary: `Ran ${parsed.length} command(s) through ${app.name}: exit ${result.code ?? 'null'} in ${result.durationMs}ms.`,
          data: {
            code: result.code,
            stdout: truncate(result.stdout, 20_000),
            stderr: truncate(result.stderr, 20_000)
          }
        }
      }
      case 'read-info': {
        const rel = reqString(params, 'path', 'Pass the workspace-relative file to inspect.')
        const info = await craftApps.info(app.id, rel, workspace)
        return { summary: `Read info for ${rel} via ${app.name}.`, data: info }
      }
      case 'convert': {
        const input = reqString(params, 'input', 'Pass the workspace-relative input file.')
        const output = reqString(params, 'output', 'Pass the workspace-relative output file.')
        const result = await craftApps.convert(app.id, input, output, { cwd: workspace })
        const filePath = await resolveSafePath([workspace], output, { mode: 'write' })
        return {
          summary: `Converted ${input} to ${output} via ${app.name} (exit ${result.code ?? 'null'}, ${result.durationMs}ms).`,
          filePath,
          data: { code: result.code, stderr: truncate(result.stderr, 5_000) }
        }
      }
      default:
        throw new Error(`Adapter "${app.name}" cannot execute "${operation}".`)
    }
  }
}

/* ------------------------------------------------------------------ */
/* Operation history — every executed attempt, persisted, with a       */
/* per-file content revision (SHA-256) so "the file changed" is a      */
/* fact, not a guess. Corrupt files quarantine like every other      */
/* durable store in this app.                                          */
/* ------------------------------------------------------------------ */

export const ADAPTER_HISTORY_LIMIT = 500
const REVISION_HASH_MAX_BYTES = 256 * 1024 * 1024

export interface AdapterHistoryAppendInput {
  adapterId: string
  operation: string
  workspace: string
  ok: boolean
  summary: string
  error?: string
  filePath?: string
}

async function sha256OfFile(filePath: string): Promise<string | undefined> {
  try {
    const stat = await fs.stat(filePath)
    if (!stat.isFile() || stat.size > REVISION_HASH_MAX_BYTES) return undefined
    const hash = createHash('sha256')
    await new Promise<void>((resolvePromise, rejectPromise) => {
      const stream = createReadStream(filePath)
      stream.on('data', (chunk) => hash.update(chunk as Buffer))
      stream.on('error', rejectPromise)
      stream.on('end', resolvePromise)
    })
    return hash.digest('hex')
  } catch {
    return undefined
  }
}

function reviveOperationRecord(row: unknown): AdapterOperationRecord | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<AdapterOperationRecord>
  if (
    typeof r.id !== 'string' || !r.id ||
    typeof r.adapterId !== 'string' || !r.adapterId ||
    typeof r.operation !== 'string' || !r.operation ||
    typeof r.workspace !== 'string' || !r.workspace ||
    typeof r.ok !== 'boolean'
  ) {
    return null
  }
  return {
    id: r.id,
    adapterId: r.adapterId,
    operation: r.operation,
    workspace: r.workspace,
    ok: r.ok,
    summary: typeof r.summary === 'string' ? r.summary.slice(0, 1000) : '',
    ...(typeof r.error === 'string' && r.error ? { error: r.error.slice(0, 1000) } : {}),
    ...(typeof r.filePath === 'string' && r.filePath ? { filePath: r.filePath } : {}),
    ...(typeof r.fileRevision === 'number' && r.fileRevision > 0 ? { fileRevision: Math.floor(r.fileRevision) } : {}),
    ...(typeof r.fileSha256 === 'string' && r.fileSha256 ? { fileSha256: r.fileSha256 } : {}),
    at: typeof r.at === 'string' && r.at ? r.at : new Date(0).toISOString()
  }
}

export class AdapterHistoryStore {
  private records: AdapterOperationRecord[] = []
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly target: string | (() => string)) {}

  private filePath(): string {
    return typeof this.target === 'function' ? this.target() : this.target
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    /* One shared read. `loaded` used to flip before the await, so a second
     * caller (a list racing an append) saw "loaded" while the records were
     * still empty and its persist overwrote the file with only its own row. */
    this.loadPromise ??= this.load().finally(() => {
      this.loadPromise = null
    })
    await this.loadPromise
    this.loaded = true
  }

  private async load(): Promise<void> {
    const file = this.filePath()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch {
      return // No history yet — an empty book, not an error.
    }
    try {
      const parsed = JSON.parse(raw) as { records?: unknown }
      const rows = Array.isArray(parsed?.records) ? parsed.records : []
      this.records = rows
        .map(reviveOperationRecord)
        .filter((r): r is AdapterOperationRecord => Boolean(r))
        .slice(0, ADAPTER_HISTORY_LIMIT)
    } catch {
      await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
      this.records = []
    }
  }

  async list(filter: AdapterHistoryFilter = {}): Promise<AdapterOperationRecord[]> {
    await this.ensureLoaded()
    const limit = Math.min(Math.max(Math.floor(filter.limit ?? 100), 1), ADAPTER_HISTORY_LIMIT)
    return this.records
      .filter(
        (r) =>
          (!filter.adapterId || r.adapterId === filter.adapterId) &&
          (!filter.workspace || r.workspace === filter.workspace)
      )
      .slice(0, limit)
  }

  append(input: AdapterHistoryAppendInput): Promise<AdapterOperationRecord> {
    const run = async (): Promise<AdapterOperationRecord> => {
      await this.ensureLoaded()
      let fileRevision: number | undefined
      let fileSha256: string | undefined
      if (input.filePath && input.ok) {
        fileSha256 = await sha256OfFile(input.filePath)
        if (fileSha256) {
          const last = this.records.find((r) => r.filePath === input.filePath && r.fileSha256)
          fileRevision =
            last?.fileSha256 === fileSha256 ? last.fileRevision ?? 1 : (last?.fileRevision ?? 0) + 1
        }
      }
      const record: AdapterOperationRecord = {
        id: newId('adapter-op'),
        adapterId: input.adapterId,
        operation: input.operation,
        workspace: input.workspace,
        ok: input.ok,
        summary: input.summary.slice(0, 1000),
        ...(input.error ? { error: input.error.slice(0, 1000) } : {}),
        ...(input.filePath ? { filePath: input.filePath } : {}),
        ...(fileRevision ? { fileRevision } : {}),
        ...(fileSha256 ? { fileSha256 } : {}),
        at: nowIso()
      }
      this.records.unshift(record)
      this.records = this.records.slice(0, ADAPTER_HISTORY_LIMIT)
      await this.persist()
      return record
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }

  private async persist(): Promise<void> {
    const file = this.filePath()
    await fs.mkdir(dirname(file), { recursive: true })
    await atomicWriteJson(file, { version: 1, records: this.records })
  }
}

/* ------------------------------------------------------------------ */
/* Resource drafts — persisted edit sessions with base revisions.      */
/* ------------------------------------------------------------------ */

export const ADAPTER_DRAFT_LIMIT = 100
const RESOURCE_STAGE_MAX_BYTES = 5 * 1024 * 1024
const RESOURCE_PREVIEW_MAX_BYTES = 256 * 1024
const TEXT_RESOURCE_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.csv', '.log', '.html', '.htm', '.xml',
  '.yaml', '.yml', '.ts', '.js', '.tsx', '.jsx', '.py', '.css', '.ini', '.toml'
])

async function assertWorkspaceFolder(workspace: string): Promise<string> {
  if (!isAbsolute(workspace)) {
    throw new Error('Execution requires an absolute workspace folder path.')
  }
  const resolved = resolve(workspace)
  const stat = await fs.stat(resolved).catch(() => null)
  if (!stat?.isDirectory()) {
    throw new Error(`Workspace folder does not exist: ${resolved}`)
  }
  return resolved
}

function reviveDraft(row: unknown): AdapterResourceDraft | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<AdapterResourceDraft>
  if (
    typeof r.id !== 'string' || !r.id ||
    typeof r.adapterId !== 'string' || !r.adapterId ||
    typeof r.workspace !== 'string' || !r.workspace ||
    typeof r.path !== 'string' || !r.path ||
    typeof r.absolutePath !== 'string' || !r.absolutePath
  ) {
    return null
  }
  const state: AdapterDraftState =
    r.state === 'staged' || r.state === 'committed' || r.state === 'discarded' ? r.state : 'open'
  return {
    id: r.id,
    adapterId: r.adapterId,
    workspace: r.workspace,
    path: r.path,
    absolutePath: r.absolutePath,
    state,
    baseSha256: typeof r.baseSha256 === 'string' && r.baseSha256 ? r.baseSha256 : undefined,
    baseRevision: typeof r.baseRevision === 'number' && r.baseRevision >= 0 ? Math.floor(r.baseRevision) : 0,
    stagedSha256: typeof r.stagedSha256 === 'string' && r.stagedSha256 ? r.stagedSha256 : undefined,
    hasStagedContent: r.hasStagedContent === true,
    stagedContent: typeof r.stagedContent === 'string' ? r.stagedContent : undefined,
    openedAt: typeof r.openedAt === 'string' && r.openedAt ? r.openedAt : new Date(0).toISOString(),
    updatedAt: typeof r.updatedAt === 'string' && r.updatedAt ? r.updatedAt : new Date(0).toISOString()
  }
}

export class AdapterDraftStore {
  private drafts: AdapterResourceDraft[] = []
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly target: string | (() => string)) {}

  private filePath(): string {
    return typeof this.target === 'function' ? this.target() : this.target
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    /* One shared read: a put racing a list must never persist before the
     * stored drafts have been merged in (it would erase them). */
    this.loadPromise ??= (async () => {
      const file = this.filePath()
      let raw: string
      try {
        raw = await fs.readFile(file, 'utf8')
      } catch {
        return
      }
      try {
        const parsed = JSON.parse(raw) as { drafts?: unknown }
        const rows = Array.isArray(parsed?.drafts) ? parsed.drafts : []
        this.drafts = rows
          .map(reviveDraft)
          .filter((d): d is AdapterResourceDraft => Boolean(d))
          .slice(0, ADAPTER_DRAFT_LIMIT)
      } catch {
        await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
        this.drafts = []
      }
    })().finally(() => {
      this.loadPromise = null
    })
    await this.loadPromise
    this.loaded = true
  }

  async get(draftId: string): Promise<AdapterResourceDraft | undefined> {
    await this.ensureLoaded()
    return this.drafts.find((d) => d.id === draftId)
  }

  /** Summaries only — staged content stays out of bulk listings. */
  async list(filter?: { adapterId?: string; state?: AdapterDraftState }): Promise<AdapterResourceDraft[]> {
    await this.ensureLoaded()
    return this.drafts
      .filter(
        (d) =>
          (!filter?.adapterId || d.adapterId === filter.adapterId) &&
          (!filter?.state || d.state === filter.state)
      )
      .map((d) => ({ ...d, stagedContent: undefined, contentPreview: undefined }))
  }

  put(draft: AdapterResourceDraft): Promise<void> {
    const run = async (): Promise<void> => {
      await this.ensureLoaded()
      this.drafts = [draft, ...this.drafts.filter((d) => d.id !== draft.id)].slice(0, ADAPTER_DRAFT_LIMIT)
      const file = this.filePath()
      await fs.mkdir(dirname(file), { recursive: true })
      await atomicWriteJson(file, { version: 1, drafts: this.drafts })
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }
}

/* ------------------------------------------------------------------ */
/* Context bundle store — persisted named resource sets.               */
/* ------------------------------------------------------------------ */

export const CONTEXT_BUNDLE_LIMIT = 20
const BUNDLE_SNAPSHOT_BUDGET_BYTES = 2 * 1024 * 1024

function reviveBundleEntry(row: unknown): ContextBundleEntry | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<ContextBundleEntry>
  if (typeof r.path !== 'string' || !r.path || typeof r.absolutePath !== 'string' || !r.absolutePath) return null
  return {
    path: r.path,
    absolutePath: r.absolutePath,
    sha256: typeof r.sha256 === 'string' && r.sha256 ? r.sha256 : undefined,
    revision: typeof r.revision === 'number' && r.revision >= 0 ? Math.floor(r.revision) : 0,
    sizeBytes: typeof r.sizeBytes === 'number' && r.sizeBytes >= 0 ? Math.floor(r.sizeBytes) : 0,
    textSnapshot: typeof r.textSnapshot === 'string' ? r.textSnapshot : undefined
  }
}

function reviveBundle(row: unknown): ContextBundle | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<ContextBundle>
  if (
    typeof r.id !== 'string' || !r.id ||
    typeof r.name !== 'string' || !r.name ||
    typeof r.workspace !== 'string' || !r.workspace ||
    !Array.isArray(r.entries)
  ) {
    return null
  }
  const entries = r.entries
    .map(reviveBundleEntry)
    .filter((e): e is ContextBundleEntry => Boolean(e))
  if (entries.length === 0) return null
  return {
    id: r.id,
    name: r.name.slice(0, 80),
    workspace: r.workspace,
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : new Date(0).toISOString(),
    entries
  }
}

export class ContextBundleStore {
  private bundles: ContextBundle[] = []
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly target: string | (() => string)) {}

  private filePath(): string {
    return typeof this.target === 'function' ? this.target() : this.target
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    /* One shared read: a put racing a list must merge the stored bundles
     * before it persists, or the write erases them. */
    this.loadPromise ??= (async () => {
      const file = this.filePath()
      let raw: string
      try {
        raw = await fs.readFile(file, 'utf8')
      } catch {
        return
      }
      try {
        const parsed = JSON.parse(raw) as { bundles?: unknown }
        const rows = Array.isArray(parsed?.bundles) ? parsed.bundles : []
        this.bundles = rows
          .map(reviveBundle)
          .filter((b): b is ContextBundle => Boolean(b))
          .slice(0, CONTEXT_BUNDLE_LIMIT)
      } catch {
        await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
        this.bundles = []
      }
    })().finally(() => {
      this.loadPromise = null
    })
    await this.loadPromise
    this.loaded = true
  }

  private async persist(): Promise<void> {
    const file = this.filePath()
    await fs.mkdir(dirname(file), { recursive: true })
    await atomicWriteJson(file, { version: 1, bundles: this.bundles })
  }

  private enqueue(work: () => Promise<void>): Promise<void> {
    const result = this.queue.then(work, work)
    this.queue = result.catch(() => undefined)
    return result
  }

  /** Bundle summaries — text snapshots stay out of bulk listings. */
  async list(): Promise<ContextBundle[]> {
    await this.ensureLoaded()
    return this.bundles.map((b) => ({
      ...b,
      entries: b.entries.map((e) => ({ ...e, textSnapshot: undefined }))
    }))
  }

  async get(bundleId: string): Promise<ContextBundle | undefined> {
    await this.ensureLoaded()
    return this.bundles.find((b) => b.id === bundleId)
  }

  put(bundle: ContextBundle): Promise<void> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      this.bundles = [bundle, ...this.bundles.filter((b) => b.id !== bundle.id)].slice(0, CONTEXT_BUNDLE_LIMIT)
      await this.persist()
    })
  }

  remove(bundleId: string): Promise<boolean> {
    let removed = false
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const before = this.bundles.length
      this.bundles = this.bundles.filter((b) => b.id !== bundleId)
      removed = this.bundles.length !== before
      if (removed) await this.persist()
    }).then(() => removed)
  }
}

/* ------------------------------------------------------------------ */
/* Application instance store — persisted open-app sessions (tabs).    */
/* ------------------------------------------------------------------ */

export const APP_INSTANCE_LIMIT = 100

function reviveInstance(row: unknown): AppInstance | null {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return null
  const r = row as Partial<AppInstance>
  if (
    typeof r.id !== 'string' || !r.id ||
    typeof r.adapterId !== 'string' || !r.adapterId ||
    typeof r.workspace !== 'string' || !r.workspace
  ) {
    return null
  }
  return {
    id: r.id,
    adapterId: r.adapterId,
    workspace: r.workspace,
    label: typeof r.label === 'string' && r.label ? r.label.slice(0, 80) : r.adapterId,
    path: typeof r.path === 'string' && r.path ? r.path : undefined,
    absolutePath: typeof r.absolutePath === 'string' && r.absolutePath ? r.absolutePath : undefined,
    draftId: typeof r.draftId === 'string' && r.draftId ? r.draftId : undefined,
    state: r.state === 'closed' ? 'closed' : 'open',
    createdAt: typeof r.createdAt === 'string' && r.createdAt ? r.createdAt : new Date(0).toISOString(),
    lastActiveAt: typeof r.lastActiveAt === 'string' && r.lastActiveAt ? r.lastActiveAt : new Date(0).toISOString()
  }
}

export class AppInstanceStore {
  private instances: AppInstance[] = []
  private loaded = false
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly target: string | (() => string)) {}

  private filePath(): string {
    return typeof this.target === 'function' ? this.target() : this.target
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    /* One shared read: a put racing a list must merge the stored instances
     * before it persists, or the write erases them. */
    this.loadPromise ??= (async () => {
      const file = this.filePath()
      let raw: string
      try {
        raw = await fs.readFile(file, 'utf8')
      } catch {
        return
      }
      try {
        const parsed = JSON.parse(raw) as { instances?: unknown }
        const rows = Array.isArray(parsed?.instances) ? parsed.instances : []
        this.instances = rows
          .map(reviveInstance)
          .filter((i): i is AppInstance => Boolean(i))
          .slice(0, APP_INSTANCE_LIMIT)
      } catch {
        await fs.rename(file, `${file}.corrupt-${Date.now()}`).catch(() => undefined)
        this.instances = []
      }
    })().finally(() => {
      this.loadPromise = null
    })
    await this.loadPromise
    this.loaded = true
  }

  private async persist(): Promise<void> {
    const file = this.filePath()
    await fs.mkdir(dirname(file), { recursive: true })
    await atomicWriteJson(file, { version: 1, instances: this.instances })
  }

  async list(filter?: { state?: 'open' | 'closed' }): Promise<AppInstance[]> {
    await this.ensureLoaded()
    return this.instances.filter((i) => !filter?.state || i.state === filter.state)
  }

  async get(instanceId: string): Promise<AppInstance | undefined> {
    await this.ensureLoaded()
    return this.instances.find((i) => i.id === instanceId)
  }

  put(instance: AppInstance): Promise<void> {
    const run = async (): Promise<void> => {
      await this.ensureLoaded()
      this.instances = [instance, ...this.instances.filter((i) => i.id !== instance.id)].slice(0, APP_INSTANCE_LIMIT)
      await this.persist()
    }
    const result = this.queue.then(run, run)
    this.queue = result.catch(() => undefined)
    return result
  }
}

/** The production registry: builtin engines + every catalogued external CLI. */
export function buildDefaultAdapterRegistry(
  overrides: {
    history?: AdapterHistoryStore
    drafts?: AdapterDraftStore
    bundles?: ContextBundleStore
    instances?: AppInstanceStore
  } = {}
): AppAdapterRegistry {
  const registry = new AppAdapterRegistry({
    history:
      overrides.history ??
      new AdapterHistoryStore(() => join(getPaths().root, 'app-adapters', 'history.json')),
    drafts:
      overrides.drafts ??
      new AdapterDraftStore(() => join(getPaths().root, 'app-adapters', 'drafts.json')),
    bundles:
      overrides.bundles ??
      new ContextBundleStore(() => join(getPaths().root, 'app-adapters', 'bundles.json')),
    instances:
      overrides.instances ??
      new AppInstanceStore(() => join(getPaths().root, 'app-adapters', 'instances.json'))
  })

  registry.register({
    id: 'documents',
    label: 'Document engine',
    kind: 'builtin',
    category: 'Documents',
    purpose:
      'Creates and reads Word documents, PDFs, spreadsheets and presentations in-process, with Markdown/HTML conversion.',
    extensions: ['.docx', '.pdf', '.xlsx', '.pptx', '.md', '.txt'],
    operations: ['create-document', 'create-pdf', 'create-spreadsheet', 'create-presentation', 'extract-text', 'convert-to-pdf'],
    executableOperations: ['create-document', 'create-pdf', 'create-spreadsheet', 'create-presentation', 'extract-text', 'convert-to-pdf'],
    execute: executeBuiltinDocuments,
    probe: probeBuiltinDocuments
  })

  for (const app of CRAFT_APPS) {
    registry.register({
      id: app.id,
      label: app.name,
      kind: 'external-cli',
      category: app.category,
      purpose: app.purpose,
      extensions: app.outputExtensions,
      operations: ['detect', 'run-commands', 'read-info', 'convert'],
      executableOperations: ['detect', 'run-commands', 'read-info', 'convert'],
      execute: craftExecuteHandler(app),
      probe: async () => {
        const status = craftApps.status(app.id)
        if (!status?.installed || !status.cliPath) {
          return { health: 'missing', detail: app.installHint }
        }
        return {
          health: 'ready',
          source: isBundledCliPath(status.cliPath) ? 'bundled' : 'external',
          detail: status.cliPath
        }
      },
      deepProbe: async () => {
        const status = craftApps.status(app.id)
        if (!status?.installed || !status.cliPath) {
          return { health: 'missing', detail: app.installHint }
        }
        const version = await craftApps.version(app.id).catch(() => null)
        return {
          health: 'ready',
          source: isBundledCliPath(status.cliPath) ? 'bundled' : 'external',
          detail: status.cliPath,
          ...(version ? { version } : {})
        }
      }
    })
  }

  return registry
}

/** The one registry the IPC boundary serves. */
export const appAdapters: AppAdapterRegistry = buildDefaultAdapterRegistry()
