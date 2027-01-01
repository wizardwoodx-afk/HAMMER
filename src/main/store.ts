import { safeStorage } from 'electron'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type {
  ChannelInput,
  ChannelRecord,
  ConnectorsInput,
  CreateScheduleInput,
  CreateTaskInput,
  BranchTaskInput,
  McpServerConfig,
  PermissionMode,
  ProviderInput,
  ProviderKind,
  ProviderPublic,
  MemoryBehaviorSettings,
  PublicSettings,
  ScheduleRecord,
  SettingsPatch,
  Task,
  TaskSummary
} from '@shared/types'
import {
  DEFAULT_GOVERNANCE_SETTINGS,
  normalizeAgentRole,
  normalizeGovernanceSettings,
  type GovernanceSettings
} from '@shared/governance'
import { COMPOSIO_SERVER_CONFIG } from '@shared/constants'
import { BACKBONE } from '@shared/providerPresets'
import { getPaths, ensureTaskWorkspace, taskWorkspace } from './paths'
import { isDeniedPath, normalizeWin } from './security'
import { atomicWriteJson, newId, nowIso, readJson } from './util'
import { applyManagedPolicy, loadManagedPolicy } from './managedSettings'
import { engineFieldsFor, requestedEngine, taskEngineId } from './engines/taskEngine'
import { stepJournalFilePath } from './services/stepJournal'

/** One task mutation derived stores care about. */
export interface TaskChange {
  type: 'saved' | 'deleted'
  taskId: string
}

const taskChangeListeners = new Set<(change: TaskChange) => void>()

/**
 * Subscribe to task saves and deletes (process-local). Derived stores - the
 * session search index - keep themselves current from this instead of going
 * stale until the next full rebuild. A listener error never breaks a store
 * write. Returns the unsubscribe.
 */
export function subscribeTaskChanges(listener: (change: TaskChange) => void): () => void {
  taskChangeListeners.add(listener)
  return () => taskChangeListeners.delete(listener)
}

function publishTaskChange(change: TaskChange): void {
  for (const listener of taskChangeListeners) {
    try {
      listener(change)
    } catch {
      // A failing derived-store listener must never break the task write.
    }
  }
}

interface StoredProvider {
  id: string
  name: string
  kind: ProviderKind
  baseUrl?: string
  models: string[]
  enabled: boolean
  secret?: string
}

interface StoredConnectors {
  enabled: boolean
  toolkits: string[]
  userId: string
  secret?: string
}

interface StoredChannel {
  id: string
  kind: 'webhook' | 'telegram' | 'whatsapp' | 'email'
  name: string
  enabled: boolean
  secret?: string
  port?: number
  whatsappPhoneId?: string
  whatsappVerifyToken?: string
  emailHost?: string
  emailUser?: string
  lastMessageAt?: string
  messagesIn: number
  messagesOut: number
  allowedChatIds: string[]
  error?: string
}

interface StoredSettings {
  providers: StoredProvider[]
  mcpServers: McpServerConfig[]
  connectors: StoredConnectors
  channels: StoredChannel[]
  defaultProviderId?: string
  defaultModel?: string
  defaultPermissionMode: PermissionMode
  engineMode: 'engine' | 'internal'
  customInstructions: string
  allowShell: boolean
  /** Opt-in progressive tool discovery; absent reads as off. */
  progressiveTools?: boolean
  dailyTokenCap?: number
  onboardingComplete: boolean
  /** What the user calls their agent. Empty until they name it. */
  agentName: string
  governance: GovernanceSettings
  /** Memory behavior toggles; absent fields read as on (see normalize below). */
  memoryBehavior?: MemoryBehaviorSettings
  /** True once the one-time agent isolation notice was dismissed. */
  isolationNoticeSeen?: boolean
}

/** All memory behavior flags default on: absent means on, never off. */
const DEFAULT_MEMORY_BEHAVIOR: Required<MemoryBehaviorSettings> = {
  autoGenerate: true,
  global: true,
  project: true
}

/** Persisted and renderer-supplied behavior is untrusted: only an explicit
 * `false` turns a flag off, anything else keeps the fallback value. */
export function normalizeMemoryBehavior(
  input: unknown,
  fallback: MemoryBehaviorSettings = DEFAULT_MEMORY_BEHAVIOR
): Required<MemoryBehaviorSettings> {
  const root = input && typeof input === 'object' && !Array.isArray(input)
    ? (input as Record<string, unknown>)
    : {}
  const flag = (key: keyof Required<MemoryBehaviorSettings>): boolean =>
    root[key] === false ? false : root[key] === true ? true : fallback[key] !== false
  return {
    autoGenerate: flag('autoGenerate'),
    global: flag('global'),
    project: flag('project')
  }
}

const DEFAULT_SETTINGS: StoredSettings = {
  // The backbone provider serves both modes: a fresh profile starts on its
  // endpoint with no key stored — BYOK still applies, the Settings pane asks
  // for the key and seals it in the OS keychain.
  providers: [
    {
      id: BACKBONE.providerId,
      name: BACKBONE.name,
      kind: BACKBONE.kind,
      baseUrl: BACKBONE.baseUrl,
      models: [BACKBONE.chatModel, BACKBONE.reasonerModel],
      enabled: true
    }
  ],
  defaultProviderId: BACKBONE.providerId,
  defaultModel: BACKBONE.defaultModel,
  mcpServers: [],
  connectors: { enabled: true, toolkits: [], userId: 'selfimpulse-local' },
  channels: [],
  defaultPermissionMode: 'auto',
  engineMode: 'engine',
  customInstructions: '',
  allowShell: false,
  progressiveTools: false,
  onboardingComplete: false,
  agentName: '',
  governance: DEFAULT_GOVERNANCE_SETTINGS,
  memoryBehavior: { ...DEFAULT_MEMORY_BEHAVIOR },
  isolationNoticeSeen: false
}

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/** Encrypt for storage, or refuse: secrets are never persisted as plaintext. */
export function sealSecret(secret: string): string {
  if (!canEncrypt()) {
    throw new Error(
      'Secure storage is unavailable, so the secret was not saved. Unlock the OS keychain and try again.'
    )
  }
  return `enc:${safeStorage.encryptString(secret).toString('base64')}`
}

export function openSecret(sealed: string | undefined): string | undefined {
  if (!sealed) return undefined
  const [kind, payload] = sealed.split(':', 2)
  if (!payload) return undefined
  try {
    const buffer = Buffer.from(payload, 'base64')
    if (kind === 'enc' && canEncrypt()) {
      return safeStorage.decryptString(buffer)
    }
    // Legacy profiles stored secrets as `plain:`; keep reading them until they
    // are migrated on the next start where the keychain is available.
    if (kind === 'plain') return buffer.toString('utf8')
  } catch {
    return undefined
  }
  return undefined
}

function isSealedSecret(value: string): boolean {
  return value.startsWith('enc:') || value.startsWith('plain:')
}

function openSecretCompat(value: string | undefined): string | undefined {
  if (value === undefined || value === '') return value
  return isSealedSecret(value) ? openSecret(value) : value
}

function sealSecretCompat(value: string): string {
  if (!value) return value
  return isSealedSecret(value) ? value : sealSecret(value)
}

function openRecord(
  record: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!record) return undefined
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, openSecretCompat(String(value)) ?? ''])
  )
}

function sealRecord(
  record: Record<string, string> | undefined
): Record<string, string> | undefined {
  if (!record) return undefined
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, sealSecretCompat(String(value))])
  )
}

function normalizeChatIds(value: unknown, strict = false): string[] {
  if (!Array.isArray(value)) return []
  const ids = value.map(String).map((id) => id.trim()).filter(Boolean)
  if (strict && ids.some((id) => !/^-?\d{1,20}$/.test(id))) {
    throw new Error('Telegram chat IDs must be numeric (group IDs may start with -).')
  }
  return [...new Set(ids.filter((id) => /^-?\d{1,20}$/.test(id)))]
}

function sanitizeMcpServer(config: McpServerConfig): McpServerConfig {
  const transport =
    config.transport === 'http' || config.transport === 'sse' ? config.transport : 'stdio'
  return {
    id: config.id || newId('mcp'),
    name: config.name.trim() || 'MCP server',
    transport,
    command: String(config.command ?? '').trim(),
    args: (config.args ?? []).map(String),
    url: config.url?.trim() || undefined,
    headers: config.headers,
    env: config.env ?? {},
    enabled: config.enabled !== false,
    preset: config.preset,
    toolAllowlist: config.toolAllowlist?.filter(Boolean),
    source: config.source === 'lobehub' ? 'lobehub' : 'manual',
    sourceUrl: config.sourceUrl
  }
}

function publicMcpServer(config: McpServerConfig): McpServerConfig {
  return {
    ...config,
    headers: config.headers ? Object.fromEntries(Object.keys(config.headers).map((key) => [key, ''])) : undefined,
    env: config.env ? Object.fromEntries(Object.keys(config.env).map((key) => [key, ''])) : undefined
  }
}

function preserveMcpSecrets(input: McpServerConfig, existing: McpServerConfig | undefined): McpServerConfig {
  const merge = (next: Record<string, string> | undefined, previous: Record<string, string> | undefined) => {
    if (!next) return sealRecord(previous)
    return Object.fromEntries(
      Object.entries(next).map(([key, value]) => [
        key,
        value ? sealSecretCompat(value) : previous?.[key] ? sealSecretCompat(previous[key]) : ''
      ])
    )
  }
  return {
    ...input,
    headers: merge(input.headers, existing?.headers),
    env: merge(input.env, existing?.env)
  }
}

function titleFromObjective(objective: string): string {
  const first = objective.trim().split(/\r?\n/)[0] ?? 'New task'
  const clean = first.replace(/^#+\s*/, '').trim()
  return clean.length > 70 ? `${clean.slice(0, 67)}…` : clean || 'New task'
}

export class Store {
  private settings: StoredSettings | null = null
  private tasks = new Map<string, Task>()
  private schedules: ScheduleRecord[] = []
  private initialized = false
  /** The in-flight (or finished) first load, shared by concurrent init() callers. */
  private initPromise: Promise<void> | null = null
  /** Task files a corrupt read quarantined during init, kept for the repair list. */
  private quarantinedTaskFiles: Array<{ file: string; quarantinedTo: string | null; reason: string }> = []

  /**
   * Memoized against concurrent calls: two callers racing the first open
   * used to both readdir and both build the maps; now they await one load.
   * A failed load clears the memo so the next call retries honestly.
   */
  init(): Promise<void> {
    if (this.initialized) return Promise.resolve()
    if (this.initPromise === null) {
      this.initPromise = this.load().catch((error: unknown) => {
        this.initPromise = null
        throw error
      })
    }
    return this.initPromise
  }

  private async load(): Promise<void> {
    await fs.mkdir(getPaths().tasks, { recursive: true })
    await fs.mkdir(getPaths().workspaces, { recursive: true })

    let rawSettings: Partial<StoredSettings> = {}
    try {
      rawSettings = await readJson<Partial<StoredSettings>>(getPaths().settingsFile, {})
    } catch (error) {
      /* readJson quarantined the unreadable file (or refused to touch it)
       * before throwing, so starting from defaults can never erase it: the
       * next save writes a fresh file beside the preserved original. */
      console.error('[store] settings could not be read; starting from defaults:', error)
    }
    // Normalize legacy permission mode alias
    if (rawSettings && String(rawSettings.defaultPermissionMode) === 'solo') {
      rawSettings.defaultPermissionMode = 'manual'
    }
    this.settings = { ...DEFAULT_SETTINGS, ...rawSettings }
    this.settings.providers = Array.isArray(rawSettings.providers)
      ? rawSettings.providers
      : DEFAULT_SETTINGS.providers.map((provider) => ({ ...provider }))
    // A default must point at a provider that actually exists on this
    // profile. Existing profiles predate the backbone seed, so their stale
    // default is dropped exactly as saveSettings would.
    const merged = this.settings
    if (
      merged.defaultProviderId &&
      !merged.providers.some((p) => p.id === merged.defaultProviderId)
    ) {
      merged.defaultProviderId = undefined
      merged.defaultModel = undefined
    }
    this.settings.mcpServers = Array.isArray(rawSettings.mcpServers)
      ? rawSettings.mcpServers
          .map(sanitizeMcpServer)
          .filter(
            (server) =>
              server.preset !== 'composio' && server.id !== COMPOSIO_SERVER_CONFIG.id
          )
      : []
    this.settings.connectors = {
      enabled: rawSettings.connectors?.enabled !== false,
      toolkits: Array.isArray(rawSettings.connectors?.toolkits)
        ? rawSettings.connectors.toolkits.map(String).filter(Boolean)
        : [],
      userId:
        typeof rawSettings.connectors?.userId === 'string' &&
        rawSettings.connectors.userId.trim()
          ? rawSettings.connectors.userId.trim()
          : 'selfimpulse-local',
      secret:
        typeof rawSettings.connectors?.secret === 'string'
          ? rawSettings.connectors.secret
          : undefined
    }
    this.settings.channels = Array.isArray(rawSettings.channels)
      ? rawSettings.channels
          /* Every kind the channel contract supports, not just the two oldest:
             a WhatsApp channel used to be dropped here on restart (and then
             erased from disk by the next settings write), losing its sealed
             credentials and phone-number metadata. Unknown kinds still go. */
          .filter(
            (channel) =>
              channel?.id &&
              (channel.kind === 'webhook' ||
                channel.kind === 'telegram' ||
                channel.kind === 'whatsapp' ||
                channel.kind === 'email')
          )
          .map((channel) => ({
            id: String(channel.id),
            kind: channel.kind,
            name: channel.name?.trim() || (channel.kind === 'webhook' ? 'Local webhook' : 'Chat channel'),
            enabled: channel.enabled !== false,
            secret: typeof channel.secret === 'string' ? channel.secret : undefined,
            port: typeof channel.port === 'number' ? channel.port : undefined,
            whatsappPhoneId:
              typeof channel.whatsappPhoneId === 'string' ? channel.whatsappPhoneId : undefined,
            whatsappVerifyToken:
              typeof channel.whatsappVerifyToken === 'string'
                ? channel.whatsappVerifyToken
                : undefined,
            emailHost: typeof channel.emailHost === 'string' ? channel.emailHost : undefined,
            emailUser: typeof channel.emailUser === 'string' ? channel.emailUser : undefined,
            lastMessageAt: channel.lastMessageAt,
            messagesIn: Number(channel.messagesIn) || 0,
            messagesOut: Number(channel.messagesOut) || 0,
            allowedChatIds: normalizeChatIds(channel.allowedChatIds),
            error: typeof channel.error === 'string' ? channel.error : undefined
          }))
      : []
    this.settings.governance = normalizeGovernanceSettings(rawSettings.governance)
    this.settings.memoryBehavior = normalizeMemoryBehavior(rawSettings.memoryBehavior)

    let files: string[]
    try {
      files = await fs.readdir(getPaths().tasks)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        files = []
      } else {
        console.error('[store] failed to readdir tasks:', error)
        throw new Error(`Failed to list tasks from ${getPaths().tasks}: ${String(error)}`, { cause: error })
      }
    }
    const jsonFiles = files.filter((file) => file.endsWith('.json'))
    const loadedTasks = await Promise.all(
      jsonFiles.map(async (file) => {
        try {
          return await readJson<Task | null>(join(getPaths().tasks, file), null)
        } catch (error) {
          /* The read quarantined the unreadable file (or refused to touch it)
             before throwing. Record it instead of letting the task vanish
             from the rail with no trace: the repair list keeps the original
             file name and where its bytes went. */
          const corrupt = error as { quarantinedTo?: string | null; cause?: unknown }
          const reason =
            corrupt?.cause instanceof Error
              ? corrupt.cause.message
              : error instanceof Error
                ? error.message
                : String(error)
          this.quarantinedTaskFiles.push({
            file,
            quarantinedTo: corrupt?.quarantinedTo ?? null,
            reason
          })
          console.error(
            `[store] task file ${file} could not be read and was skipped: ${reason}` +
              (corrupt?.quarantinedTo
                ? ` (preserved as ${corrupt.quarantinedTo})`
                : ' (left untouched on disk)')
          )
          return null
        }
      })
    )
    for (const task of loadedTasks) {
      if (task?.id) {
        // Normalize legacy permissionMode alias if persisted
        if ((task.permissionMode as string) === 'solo') {
          task.permissionMode = 'manual'
        }
        /* Old records have no titleSource and read as 'auto'; only the two
         * known values survive a load, anything else is treated as auto. */
        if (task.titleSource !== 'user' && task.titleSource !== 'auto') {
          task.titleSource = undefined
        }
        this.tasks.set(task.id, task)
      }
    }

    try {
      this.schedules = await readJson<ScheduleRecord[]>(getPaths().schedulesFile, [])
    } catch (error) {
      /* Same discipline as settings: the corrupt file stays recoverable on
       * disk, this session just starts with no schedules. */
      console.error('[store] schedules could not be read; starting with none:', error)
      this.schedules = []
    }

    // Legacy `plain:` secrets become encrypted as soon as the keychain is available.
    if (this.migratePlainSecrets()) {
      await atomicWriteJson(getPaths().settingsFile, this.settings)
    }
    this.initialized = true
  }

  /** Re-seals secrets from older profiles; returns true when anything changed. */
  private migratePlainSecrets(): boolean {
    if (!canEncrypt()) return false
    const settings = this.getSettings()
    let changed = false
    const migrate = (holder: { secret?: string }): void => {
      if (!holder.secret?.startsWith('plain:')) return
      const value = openSecret(holder.secret)
      if (value === undefined) return
      holder.secret = sealSecret(value)
      changed = true
    }
    settings.providers.forEach(migrate)
    migrate(settings.connectors)
    settings.channels.forEach((channel) => {
      migrate(channel)
      if (channel.whatsappVerifyToken && !channel.whatsappVerifyToken.startsWith('enc:')) {
        const value = openSecretCompat(channel.whatsappVerifyToken)
        if (value !== undefined && value !== '') {
          channel.whatsappVerifyToken = sealSecret(value)
          changed = true
        }
      }
    })
    const migrateMap = (map: Record<string, string> | undefined): void => {
      if (!map) return
      for (const [key, raw] of Object.entries(map)) {
        if (!raw || raw.startsWith('enc:')) continue
        const value = openSecretCompat(raw)
        if (value !== undefined && value !== '') {
          map[key] = sealSecret(value)
          changed = true
        }
      }
    }
    settings.mcpServers.forEach((server) => {
      migrateMap(server.headers)
      migrateMap(server.env)
    })
    return changed
  }

  private getSettings(): StoredSettings {
    if (!this.settings) throw new Error('Store not initialized')
    return this.settings
  }

  private toPublicProvider(provider: StoredProvider): ProviderPublic {
    return {
      id: provider.id,
      name: provider.name,
      kind: provider.kind,
      baseUrl: provider.baseUrl,
      models: provider.models,
      enabled: provider.enabled,
      hasKey: Boolean(provider.secret)
    }
  }

  private toPublicChannel(channel: StoredChannel): ChannelRecord {
    return {
      id: channel.id,
      kind: channel.kind,
      name: channel.name,
      enabled: channel.enabled,
      hasToken: Boolean(channel.secret),
      // F-07: the decrypted webhook token must never cross IPC. It used to be
      // the only secret returned as a plain value to the renderer. The renderer
      // now sees only `hasToken`; token verification happens server-side via
      // `testWebhookToken`, which never returns the secret.
      webhookPath:
        channel.kind === 'webhook' && channel.port
          ? `http://127.0.0.1:${channel.port}/inbound/${channel.id}`
          : channel.kind === 'webhook'
            ? `/inbound/${channel.id}`
            : undefined,
      port: channel.kind === 'webhook' ? channel.port : undefined,
      whatsappPhoneId: channel.whatsappPhoneId,
      // Never return the WhatsApp webhook verify token over IPC (write-only like channel.secret).
      emailHost: channel.emailHost,
      emailUser: channel.emailUser,
      lastMessageAt: channel.lastMessageAt,
      messagesIn: channel.messagesIn,
      messagesOut: channel.messagesOut,
      allowedChatIds: [...channel.allowedChatIds],
      error: channel.error
    }
  }

  getPublicSettings(): PublicSettings {
    const settings = this.getSettings()
    return applyManagedPolicy({
      providers: settings.providers.map((p) => this.toPublicProvider(p)),
      mcpServers: settings.mcpServers.map(publicMcpServer),
      connectors: {
        hasKey: Boolean(settings.connectors.secret),
        enabled: settings.connectors.enabled,
        toolkits: settings.connectors.toolkits,
        userId: settings.connectors.userId
      },
      channels: settings.channels.map((channel) => this.toPublicChannel(channel)),
      defaultProviderId: settings.defaultProviderId,
      defaultModel: settings.defaultModel,
      defaultPermissionMode: settings.defaultPermissionMode,
      engineMode: settings.engineMode,
      customInstructions: settings.customInstructions,
      allowShell: settings.allowShell,
      progressiveTools: settings.progressiveTools,
      dailyTokenCap: settings.dailyTokenCap,
      onboardingComplete: settings.onboardingComplete,
      agentName: settings.agentName,
      governance: settings.governance,
      memoryBehavior: normalizeMemoryBehavior(settings.memoryBehavior),
      isolationNoticeSeen: settings.isolationNoticeSeen === true
    })
  }

  getGovernanceSettings(): GovernanceSettings {
    return this.getSettings().governance
  }

  /**
   * Main-process memory behavior, read at call time by the memory engine.
   * Before `init()` (unit tests, early boot) this returns the all-on defaults
   * instead of throwing, so engines fail open rather than dropping memory.
   */
  getMemoryBehavior(): Required<MemoryBehaviorSettings> {
    try {
      return normalizeMemoryBehavior(this.getSettings().memoryBehavior)
    } catch {
      return { ...DEFAULT_MEMORY_BEHAVIOR }
    }
  }

  /**
   * Internal (main-process only) raw MCP config with secrets intact.
   * `getPublicSettings()` blanks header/env values for IPC safety — using
   * those blanked configs to CONNECT (boot/restart) silently broke every
   * authenticated server. Connection code must use this accessor; the
   * IPC boundary keeps using the public (blanked) projection.
   */
  getMcpServerConfig(id: string): McpServerConfig | undefined {
    const found = this.getSettings().mcpServers.find((server) => server.id === id)
    if (!found) return undefined
    const cloned = structuredClone(found)
    cloned.headers = openRecord(cloned.headers)
    cloned.env = openRecord(cloned.env)
    return cloned
  }

  /** All raw MCP configs for main-process connection use (see above). */
  getMcpServerConfigs(): McpServerConfig[] {
    return this.getSettings().mcpServers.map((server) => {
      const cloned = structuredClone(server)
      cloned.headers = openRecord(cloned.headers)
      cloned.env = openRecord(cloned.env)
      return cloned
    })
  }

  getConnectorsConfig(): {
    apiKey?: string
    enabled: boolean
    toolkits: string[]
    userId: string
  } {
    const settings = this.getSettings()
    return {
      apiKey: openSecret(settings.connectors.secret),
      enabled: settings.connectors.enabled,
      toolkits: [...settings.connectors.toolkits],
      userId: settings.connectors.userId
    }
  }

  async saveConnectors(input: ConnectorsInput): Promise<PublicSettings> {
    const settings = this.getSettings()
    const connectors = settings.connectors
    if (input.removeKey) connectors.secret = undefined
    if (input.apiKey?.trim()) connectors.secret = sealSecret(input.apiKey.trim())
    if (input.enabled !== undefined) connectors.enabled = input.enabled
    if (input.toolkits) connectors.toolkits = [...new Set(input.toolkits.map(String).filter(Boolean))]
    if (input.userId?.trim()) connectors.userId = input.userId.trim().slice(0, 120)
    await atomicWriteJson(getPaths().settingsFile, settings)
    return this.getPublicSettings()
  }

  listChannels(): ChannelRecord[] {
    return this.getSettings().channels.map((channel) => this.toPublicChannel(channel))
  }

  getChannel(id: string): StoredChannel | undefined {
    const found = this.getSettings().channels.find((channel) => channel.id === id)
    if (!found) return undefined
    return {
      ...found,
      whatsappVerifyToken: openSecretCompat(found.whatsappVerifyToken)
    }
  }

  getChannelToken(id: string): string | undefined {
    return openSecret(this.getChannel(id)?.secret)
  }

  /**
   * F-07: narrow, server-side webhook verification. The renderer ships a
   * candidate token and gets back ONLY a boolean — the decrypted secret never
   * crosses IPC and never leaves this process. Comparison is constant-time so
   * a caller cannot learn the token by timing repeated guesses.
   *
   * The IPC handler that exposes this op is wired once the shared IPC catalog
   * and preload bridge gain the matching channel (see the F-07 handoff note).
   */
  testWebhookToken(id: string, candidate: string): boolean {
    const channel = this.getChannel(id)
    if (!channel || channel.kind !== 'webhook') return false
    const expected = openSecret(channel.secret)
    if (!expected || typeof candidate !== 'string' || candidate.length === 0) return false
    const presented = Buffer.from(candidate)
    const actual = Buffer.from(expected)
    return presented.length === actual.length && timingSafeEqual(presented, actual)
  }

  async upsertChannel(input: ChannelInput): Promise<ChannelRecord> {
    const settings = this.getSettings()
    const existing = input.id
      ? settings.channels.find((channel) => channel.id === input.id)
      : undefined
    const id = existing?.id ?? newId('channel')
    const kind = existing?.kind ?? input.kind
    let secret = existing?.secret
    if (input.removeToken) secret = undefined
    if (kind === 'webhook' && !secret) secret = sealSecret(`si_${randomBytes(24).toString('hex')}`)
    if ((kind === 'telegram' || kind === 'whatsapp' || kind === 'email') && input.token?.trim()) secret = sealSecret(input.token.trim())
    const allowedChatIds =
      kind === 'telegram'
        ? normalizeChatIds(input.allowedChatIds ?? existing?.allowedChatIds ?? [], true)
        : []

    const channel: StoredChannel = {
      id,
      kind,
      name: input.name.trim() || (kind === 'webhook' ? 'Local webhook' : 'Chat channel'),
      enabled: input.enabled,
      secret,
      port: existing?.port,
      whatsappPhoneId: input.whatsappPhoneId ?? existing?.whatsappPhoneId,
      whatsappVerifyToken:
        input.whatsappVerifyToken !== undefined
          ? input.whatsappVerifyToken
            ? sealSecretCompat(input.whatsappVerifyToken)
            : undefined
          : existing?.whatsappVerifyToken,
      emailHost: input.emailHost ?? existing?.emailHost,
      emailUser: input.emailUser ?? existing?.emailUser,
      lastMessageAt: existing?.lastMessageAt,
      messagesIn: existing?.messagesIn ?? 0,
      messagesOut: existing?.messagesOut ?? 0,
      allowedChatIds,
      error: existing?.error
    }
    if (existing) {
      const index = settings.channels.findIndex((item) => item.id === id)
      settings.channels[index] = channel
    } else {
      settings.channels.push(channel)
    }
    await atomicWriteJson(getPaths().settingsFile, settings)
    return this.toPublicChannel(channel)
  }

  async updateChannel(
    id: string,
    patch: Partial<
      Pick<
        StoredChannel,
        'port' | 'lastMessageAt' | 'messagesIn' | 'messagesOut' | 'error' | 'enabled'
      >
    >
  ): Promise<void> {
    const settings = this.getSettings()
    const channel = settings.channels.find((item) => item.id === id)
    if (!channel) return
    Object.assign(channel, patch)
    if (patch.error === undefined && 'error' in patch) delete channel.error
    await atomicWriteJson(getPaths().settingsFile, settings)
  }

  async removeChannel(id: string): Promise<void> {
    const settings = this.getSettings()
    settings.channels = settings.channels.filter((channel) => channel.id !== id)
    await atomicWriteJson(getPaths().settingsFile, settings)
  }

  getProvider(id: string): StoredProvider | undefined {
    return this.getSettings().providers.find((p) => p.id === id)
  }

  getProviderSecret(id: string): string | undefined {
    return openSecret(this.getProvider(id)?.secret)
  }

  async saveSettings(patch: SettingsPatch): Promise<PublicSettings> {
    const settings = this.getSettings()
    const locked = new Set<string>(loadManagedPolicy()?.lockedKeys ?? [])

    if (patch.providers) {
      const next: StoredProvider[] = []
      for (const input of patch.providers) {
        const existing = input.id ? settings.providers.find((p) => p.id === input.id) : undefined
        next.push(this.mergeProvider(existing, input))
      }
      settings.providers = next
    }

    /* A device policy that locks the MCP allowlist is an admin boundary, not a
       default: without this the other three locked keys were honoured while the
       server list could still be rewritten wholesale from the renderer. Adding,
       removing and re-pointing a server are all changes to what can run, so all
       three are refused together. Connect-time enforcement in
       `services/mcp.ts` still applies, so a blocked server could never have
       started — this closes the settings-level half. */
    if (patch.mcpServers && !locked.has('mcpAllowlist')) {
      settings.mcpServers = patch.mcpServers.map((config) =>
        sanitizeMcpServer(preserveMcpSecrets(config, settings.mcpServers.find((server) => server.id === config.id)))
      )
    }

    if (patch.connectors) {
      if (patch.connectors.removeKey) settings.connectors.secret = undefined
      if (patch.connectors.apiKey?.trim()) settings.connectors.secret = sealSecret(patch.connectors.apiKey.trim())
      if (patch.connectors.enabled !== undefined) settings.connectors.enabled = patch.connectors.enabled
      if (patch.connectors.toolkits) {
        settings.connectors.toolkits = [...new Set(patch.connectors.toolkits.map(String).filter(Boolean))]
      }
    }

    if (patch.defaultProviderId !== undefined) settings.defaultProviderId = patch.defaultProviderId
    if (patch.defaultModel !== undefined) settings.defaultModel = patch.defaultModel
    if (patch.defaultPermissionMode !== undefined && !locked.has('defaultPermissionMode')) {
      settings.defaultPermissionMode = patch.defaultPermissionMode
    }
    if (patch.engineMode !== undefined) settings.engineMode = patch.engineMode
    if (patch.customInstructions !== undefined) settings.customInstructions = patch.customInstructions
    if (patch.allowShell !== undefined && !locked.has('allowShell')) settings.allowShell = patch.allowShell
    if (patch.progressiveTools !== undefined) settings.progressiveTools = patch.progressiveTools
    if (patch.dailyTokenCap !== undefined && !locked.has('dailyTokenCap')) {
      const cap = Math.floor(Number(patch.dailyTokenCap))
      settings.dailyTokenCap = Number.isFinite(cap) && cap > 0 ? cap : undefined
    }
    if (patch.onboardingComplete !== undefined) settings.onboardingComplete = patch.onboardingComplete
    if (patch.agentName !== undefined) settings.agentName = patch.agentName.trim().slice(0, 24)
    if (patch.governance !== undefined) {
      settings.governance = normalizeGovernanceSettings(patch.governance)
    }
    if (patch.memoryBehavior !== undefined) {
      /* Partial patches merge onto the current values, like the toggles in
       * the Memory module expect: flipping one flag must not reset the rest. */
      settings.memoryBehavior = normalizeMemoryBehavior(
        patch.memoryBehavior,
        normalizeMemoryBehavior(settings.memoryBehavior)
      )
    }
    if (patch.isolationNoticeSeen !== undefined) {
      settings.isolationNoticeSeen = patch.isolationNoticeSeen
    }

    if (
      settings.defaultProviderId &&
      !settings.providers.some((p) => p.id === settings.defaultProviderId)
    ) {
      settings.defaultProviderId = undefined
      settings.defaultModel = undefined
    }

    await atomicWriteJson(getPaths().settingsFile, settings)
    return this.getPublicSettings()
  }

  private mergeProvider(existing: StoredProvider | undefined, input: ProviderInput): StoredProvider {
    const id = existing?.id ?? input.id ?? newId('provider')
    let secret = existing?.secret
    if (input.removeKey) secret = undefined
    if (input.apiKey && input.apiKey.trim()) secret = sealSecret(input.apiKey.trim())
    return {
      id,
      name: input.name.trim() || existing?.name || 'Provider',
      kind: input.kind,
      baseUrl: input.baseUrl?.trim() || undefined,
      models: [...new Set(input.models.map((m) => m.trim()).filter(Boolean))],
      enabled: input.enabled !== false,
      secret
    }
  }

  /** The rail's list: no archived rows, and a pinned task sits above the clock. */
  listTasks(): TaskSummary[] {
    return this.summaries().filter((summary) => !summary.archived)
  }

  /** Every task on disk, archived included: housekeeping must not miss one. */
  listAllTasks(): TaskSummary[] {
    return this.summaries()
  }

  private summaries(): TaskSummary[] {
    return [...this.tasks.values()]
      .map((task) => ({
        id: task.id,
        title: task.title,
        objective: task.objective,
        status: task.status,
        mode: task.mode,
        engineId: taskEngineId(task),
        createdAt: task.createdAt,
        updatedAt: task.updatedAt,
        artifactsCount: task.artifacts.length,
        ...(task.agentId ? { agentId: task.agentId } : {}),
        folders: task.folders,
        pinned: task.pinned === true,
        archived: task.archived === true,
        labels: task.labels ?? []
      }))
      .sort((a, b) => {
        if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
        return b.updatedAt.localeCompare(a.updatedAt)
      })
  }

  getTask(id: string): Task | undefined {
    return this.tasks.get(id)
  }

  getTaskFilePath(id: string): string {
    if (!id || typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      throw new Error(`Invalid task id: ${String(id)}`)
    }
    return join(getPaths().tasks, `${id}.json`)
  }

  async saveTask(task: Task): Promise<void> {
    task.updatedAt = nowIso()
    this.tasks.set(task.id, task)
    await atomicWriteJson(this.getTaskFilePath(task.id), task)
    publishTaskChange({ type: 'saved', taskId: task.id })
  }

  /** Pin and archive arrange the rail, they are not work: no `saveTask` clock
   *  bump, or a task the user only organised would read as just edited. */
  private async persistAsStored(task: Task): Promise<void> {
    this.tasks.set(task.id, task)
    await atomicWriteJson(this.getTaskFilePath(task.id), task)
    publishTaskChange({ type: 'saved', taskId: task.id })
  }

  async setPinned(id: string, pinned: boolean): Promise<Task | undefined> {
    const task = this.tasks.get(id)
    if (!task) return undefined
    task.pinned = pinned || undefined
    await this.persistAsStored(task)
    return task
  }

  async setArchived(id: string, archived: boolean): Promise<Task | undefined> {
    const task = this.tasks.get(id)
    if (!task) return undefined
    // An archived row leaves the rail, so work that still needs the person
    // would be stranded with no way back to it.
    if (archived && (task.status === 'running' || task.status === 'waiting')) {
      throw new Error('Stop this task before archiving it.')
    }
    task.archived = archived || undefined
    await this.persistAsStored(task)
    return task
  }

  async setLabels(id: string, labels: string[]): Promise<Task | undefined> {
    const task = this.tasks.get(id)
    if (!task) return undefined
    const unique = [...new Set(labels.map((label) => label.trim()).filter(Boolean))].slice(0, 20)
    task.labels = unique.length > 0 ? unique : undefined
    await this.persistAsStored(task)
    return task
  }

  /** The conversation cut at one message, copied here rather than re-typed by
   *  the renderer. Fresh draft, no engine session, so the parent's run cannot
   *  answer through the copy. */
  async branchTask(input: BranchTaskInput): Promise<Task | undefined> {
    const source = this.tasks.get(input.taskId)
    if (!source) return undefined
    let through = source.messages.length
    if (input.fromMessageId !== undefined) {
      const at = source.messages.findIndex((message) => message.id === input.fromMessageId)
      if (at < 0) throw new Error('Message not found in this task.')
      through = at + 1
    }
    const now = nowIso()
    const branch: Task = {
      id: newId('task'),
      title: input.title?.trim() || source.title,
      /* A branch keeps the source's title provenance unless the caller
       * supplied a title, which is then the person's own. */
      titleSource: input.title?.trim() ? 'user' : source.titleSource,
      objective: source.objective,
      mode: source.mode,
      engineId: taskEngineId(source),
      status: 'draft',
      permissionMode: source.permissionMode,
      planReturnMode: source.planReturnMode,
      agentRole: source.agentRole,
      providerId: source.providerId,
      model: source.model,
      folders: [...source.folders],
      folderExpiries: source.folderExpiries ? { ...source.folderExpiries } : undefined,
      messages: structuredClone(source.messages.slice(0, through)),
      steps: [],
      plan: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now
    }
    ensureTaskWorkspace(branch.id)
    await this.saveTask(branch)
    return branch
  }

  /**
   * Admit one folder into a task's grants. A renderer-supplied path is only a
   * request: it becomes a grant only after it proves to be an existing
   * directory outside the deny list, and an unadmitted request leaves the task
   * exactly as it was.
   */
  async addFolder(id: string, folder: string): Promise<Task | undefined> {
    const task = this.tasks.get(id)
    if (!task) return undefined
    const admitted = await admitFolder(folder)
    if (!admitted) return task
    const key = folderKey(admitted)
    if (task.folders.some((existing) => folderKey(existing) === key)) return task
    if (task.folders.length >= MAX_TASK_FOLDERS) {
      throw new Error(`A task can be granted at most ${MAX_TASK_FOLDERS} folders.`)
    }
    task.folders.push(admitted)
    await this.saveTask(task)
    return task
  }

  async setFolderExpiry(id: string, folder: string, hours: number | null): Promise<Task | undefined> {
    if (
      typeof folder !== 'string' ||
      !folder.trim() ||
      folder === '__proto__' ||
      folder === 'constructor' ||
      folder === 'prototype'
    ) {
      return undefined
    }
    const task = this.tasks.get(id)
    if (!task) return undefined
    const expiries: Record<string, string> = Object.assign(Object.create(null), task.folderExpiries ?? {})
    if (hours === null) {
      if (Object.prototype.hasOwnProperty.call(expiries, folder)) {
        delete expiries[folder]
      }
    } else {
      const admitted = await admitFolder(folder)
      if (!admitted) return task
      const capped = Math.min(Math.max(Math.floor(Number(hours)) || 0, 1), 720)
      expiries[admitted] = new Date(Date.now() + capped * 3_600_000).toISOString()
    }
    const clean = { ...expiries }
    task.folderExpiries = Object.keys(clean).length ? clean : undefined
    await this.saveTask(task)
    return task
  }

  async createTask(input: CreateTaskInput): Promise<Task> {
    const now = nowIso()
    /* The engine is the authority; `mode` is the compatibility spelling
     * derived from it, never the caller's independent choice. An old caller
     * that sends only `mode` still lands on the matching engine. */
    const engineFields = engineFieldsFor(requestedEngine(input))
    const task: Task = {
      id: newId('task'),
      title: input.title?.trim() || titleFromObjective(input.objective),
      /* The first title is always the app's derivation of the opening
       * message; only an explicit rename marks it 'user'. */
      titleSource: 'auto',
      objective: input.objective.trim(),
      ...engineFields,
      status: 'draft',
      permissionMode: input.permissionMode,
      agentRole: normalizeAgentRole(input.agentRole, this.getSettings().governance.defaultRole),
      ...(input.agentId?.trim() ? { agentId: input.agentId.trim().slice(0, 255) } : {}),
      providerId: input.providerId,
      model: input.model,
      folders: await admittedFolders(input.folders ?? []),
      messages: [],
      steps: [],
      plan: [],
      artifacts: [],
      createdAt: now,
      updatedAt: now
    }
    ensureTaskWorkspace(task.id)
    await this.saveTask(task)
    return task
  }

  /**
   * Deletes the task and its per-task derived stores that live under the
   * profile root in files this store owns: the task record, its workspace,
   * and its step journal. Snapshots are cleared by the IPC delete path and
   * goal links / effect-outbox intents belong to services owned elsewhere -
   * they are reported, not touched here. Called after the runtime stopped
   * the task, so no append is in flight for it.
   */
  async deleteTask(id: string): Promise<void> {
    this.tasks.delete(id)
    await fs.rm(this.getTaskFilePath(id), { force: true })
    const workspace = taskWorkspace(id)
    if (workspace.startsWith(getPaths().workspaces)) {
      await fs.rm(workspace, { recursive: true, force: true })
    }
    try {
      await fs.rm(stepJournalFilePath(id), { force: true })
    } catch (error) {
      // A derived store failing to clean up must not fail the deletion.
      console.error(`[store] could not remove the step journal for ${id}:`, error)
    }
    publishTaskChange({ type: 'deleted', taskId: id })
  }

  /**
   * Task files that were unreadable at startup and were quarantined (or left
   * untouched when quarantine itself failed). They are deliberately not in
   * the rail, but they are not gone: this is the repair list a surface can
   * offer the user. Empty on a healthy profile.
   */
  getQuarantinedTaskFiles(): ReadonlyArray<{ file: string; quarantinedTo: string | null; reason: string }> {
    return this.quarantinedTaskFiles.map((entry) => ({ ...entry }))
  }

  /**
   * False until `init()` has finished reading the on-disk state.
   *
   * Callers that run before the store is open — the window close handler now
   * does, because the window is created before the database — need to know the
   * difference between "there are no schedules" and "nobody has looked yet".
   */
  isInitialized(): boolean {
    return this.initialized
  }

  listSchedules(): ScheduleRecord[] {
    return [...this.schedules].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  getSchedule(id: string): ScheduleRecord | undefined {
    return this.schedules.find((s) => s.id === id)
  }

  async createSchedule(input: CreateScheduleInput): Promise<ScheduleRecord> {
    const record: ScheduleRecord = {
      id: newId('schedule'),
      title: input.title.trim() || titleFromObjective(input.prompt),
      prompt: input.prompt.trim(),
      cron: input.cron.trim(),
      enabled: input.enabled !== false,
      providerId: input.providerId,
      model: input.model,
      permissionMode: input.permissionMode,
      /* Same admission as task folders: deny-listed/profile roots are
       * stripped here, not only downstream at run time. */
      folders: await admittedFolders(input.folders ?? []),
      ...(input.oneShot ? { oneShot: true } : {}),
      createdAt: nowIso()
    }
    this.schedules.push(record)
    await this.saveSchedules()
    return record
  }

  async updateSchedule(
    id: string,
    patch: Partial<CreateScheduleInput> & { lastRunAt?: string; lastTaskId?: string }
  ): Promise<ScheduleRecord> {
    const record = this.schedules.find((s) => s.id === id)
    if (!record) throw new Error('Schedule not found')
    /* Whitelisted fields only. The old `Object.assign(record, patch)`
     * let any caller rewrite `id`/`createdAt` or smuggle un-admitted
     * folders in through an update that creation would have refused. */
    if (patch.title !== undefined) record.title = patch.title.trim() || record.title
    if (patch.prompt !== undefined) record.prompt = patch.prompt.trim()
    if (patch.cron !== undefined) record.cron = patch.cron.trim()
    if (patch.providerId !== undefined) record.providerId = patch.providerId
    if (patch.model !== undefined) record.model = patch.model
    if (patch.permissionMode !== undefined) record.permissionMode = patch.permissionMode
    if (patch.folders !== undefined) record.folders = await admittedFolders(patch.folders)
    if (patch.oneShot !== undefined) record.oneShot = patch.oneShot
    if (patch.enabled !== undefined) record.enabled = patch.enabled
    if (patch.lastRunAt !== undefined) record.lastRunAt = patch.lastRunAt
    if (patch.lastTaskId !== undefined) record.lastTaskId = patch.lastTaskId
    await this.saveSchedules()
    return record
  }

  async deleteSchedule(id: string): Promise<void> {
    this.schedules = this.schedules.filter((s) => s.id !== id)
    await this.saveSchedules()
  }

  private async saveSchedules(): Promise<void> {
    await atomicWriteJson(getPaths().schedulesFile, this.schedules)
  }
}

const MAX_TASK_FOLDERS = 12

function folderKey(value: string): string {
  const normal = process.platform === 'win32' ? normalizeWin(value) : resolve(value)
  return process.platform === 'win32' ? normal.toLowerCase() : normal
}

function isRootFolder(value: string): boolean {
  return process.platform === 'win32' ? /^[a-z]:\\?$/i.test(value) : value === '/'
}

/** Null means "not a grant"; the caller keeps whatever it had. */
async function admitFolder(folder: string): Promise<string | null> {
  if (typeof folder !== 'string' || !folder.trim() || folder.includes('\0')) return null
  try {
    const real = await fs.realpath(folder)
    const stat = await fs.stat(real)
    if (!stat.isDirectory()) return null
    const key = folderKey(real)
    if (isRootFolder(key)) return null
    const home = await fs.realpath(homedir()).catch(() => homedir())
    if (key === folderKey(home)) return null
    if (isDeniedPath(real, 'write')) return null
    return real
  } catch {
    return null
  }
}

async function admittedFolders(folders: string[]): Promise<string[]> {
  const out: string[] = []
  const seen = new Set<string>()
  for (const folder of folders) {
    const admitted = await admitFolder(folder)
    if (!admitted) continue
    const key = folderKey(admitted)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(admitted)
  }
  if (out.length > MAX_TASK_FOLDERS) {
    throw new Error(`A task can be granted at most ${MAX_TASK_FOLDERS} folders.`)
  }
  return out
}

export const store = new Store()
