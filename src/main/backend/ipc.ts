import { clipboard, dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { z } from 'zod'
import { IPC } from '@shared/ipc'
import type {
  BackendCredits,
  BackendGatewayState,
  BackendWorkFile,
  BackendWorkMail,
  BackendWorkState,
  BackendMemoryNote,
  BackendModeInfo,
  BackendProviderInfo,
  BackendSettingsPublic,
  BackendThemeStyle,
  BackendTierInfo,
  BackendUsageSummary,
  CoworkChannelManifest
} from '@shared/types'
import { getBackend, WORK_MODES, type BackendSettings } from './index'
import { availableProviders, DEFAULT_TIER_CONFIG, MODEL_TIERS, tierModel } from './provider'
import { styles } from './themes'
import { getAvailableChannels } from './gateway/channels'
import { assertTrustedMainFrame } from '../ipcTrust'
import { validateIpc } from '../ipcValidate'
import { getMainWindow } from '../window'
import { runtimeAudit } from '../audit/runtime'
import { getAgentSystemsStatus } from '../services/agentSystems'
import { RateLimiter } from './security'
import { assertSettingsWriteAllowed } from '../engines/settingsGuard'
import type { EngineId } from '@shared/engines'

/* ── Uniform IPC boundary (pattern published in ipcValidate.ts) ────────────
 * Every door asserts the trusted main frame before anything runs, then parses
 * each renderer argument positionally against its schema. `handleValidated`
 * from that module always parses argument 0 and therefore cannot be used on
 * the many no-argument channels here; this wrapper keeps the same two
 * primitives (`assertTrustedMainFrame` + `validateIpc`) and applies them
 * uniformly, including to multi-argument doors. Schemas are bounded to what
 * the declared handler types accept so a legitimate preload call cannot be
 * silently rejected. */

const BoundedId = z.string().trim().min(1).max(255)

/* Settings responses are an allowlist, not a redaction-only projection. A new
 * runtime field must be deliberately reviewed before it can cross IPC. The two
 * displayed key fields accept only the exact masks produced by maskSecret(). */
const MaskedSecretSchema = z.string().refine(
  (value) => value === '' || /^(?:••••••••|.{4}••••.{4})$/s.test(value),
  'Expected an empty or masked secret'
)

const PublicProviderSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    defaultModel: z.string(),
    available: z.boolean(),
    keyEnv: z.string().nullable()
  })
  .strict()

const PublicGroundedActionsSchema = z
  .object({
    enabled: z.boolean(),
    baseUrl: z.string(),
    apiKey: MaskedSecretSchema,
    model: z.string(),
    language: z.string(),
    temperature: z.number(),
    maxTokens: z.number(),
    maxSteps: z.number()
  })
  .strict()

const PublicAccountSchema = z
  .object({
    name: z.string(),
    email: z.string(),
    role: z.string(),
    planName: z.string(),
    planCredits: z.number(),
    addOnCredits: z.number(),
    creditBudget: z.number()
  })
  .strict()

export const BackendSettingsPublicResponseSchema = z
  .object({
    providerId: z.string(),
    baseUrl: z.string(),
    apiKey: MaskedSecretSchema,
    hasApiKey: z.boolean(),
    model: z.string(),
    resolvedModel: z.string(),
    systemPrompt: z.string(),
    temperature: z.number(),
    maxOutputTokens: z.number(),
    maxIterations: z.number(),
    sandbox: z.boolean(),
    memoryEnabled: z.boolean(),
    permissions: z.record(z.string(), z.enum(['allow', 'deny', 'ask'])),
    workspace: z.string().nullable(),
    tier: z.string(),
    tierConfig: z.record(z.string(), z.unknown()),
    permissionMode: z.string(),
    computerUse: z.boolean(),
    avatar: z.string(),
    appIcon: z.string(),
    groundedActions: PublicGroundedActionsSchema,
    mode: z.string(),
    account: PublicAccountSchema,
    providers: z.array(PublicProviderSchema)
  })
  .strict()

function publicSettingsResponse(value: unknown): BackendSettingsPublic {
  const source = value as Record<string, unknown>
  const grounded = (source.groundedActions ?? {}) as Record<string, unknown>
  const account = (source.account ?? {}) as Record<string, unknown>
  const providers = Array.isArray(source.providers)
    ? source.providers.map((provider) => {
        const item = provider as Record<string, unknown>
        return {
          id: item.id,
          name: item.name,
          defaultModel: item.defaultModel,
          available: item.available,
          keyEnv: item.keyEnv
        }
      })
    : source.providers

  return BackendSettingsPublicResponseSchema.parse({
    providerId: source.providerId,
    baseUrl: source.baseUrl,
    apiKey: source.apiKey,
    hasApiKey: source.hasApiKey,
    model: source.model,
    resolvedModel: source.resolvedModel,
    systemPrompt: source.systemPrompt,
    temperature: source.temperature,
    maxOutputTokens: source.maxOutputTokens,
    maxIterations: source.maxIterations,
    sandbox: source.sandbox,
    memoryEnabled: source.memoryEnabled,
    permissions: source.permissions,
    workspace: source.workspace,
    tier: source.tier,
    tierConfig: source.tierConfig,
    permissionMode: source.permissionMode,
    computerUse: source.computerUse,
    avatar: source.avatar,
    appIcon: source.appIcon,
    groundedActions: {
      enabled: grounded.enabled,
      baseUrl: grounded.baseUrl,
      apiKey: grounded.apiKey,
      model: grounded.model,
      language: grounded.language,
      temperature: grounded.temperature,
      maxTokens: grounded.maxTokens,
      maxSteps: grounded.maxSteps
    },
    mode: source.mode,
    account: {
      name: account.name,
      email: account.email,
      role: account.role,
      planName: account.planName,
      planCredits: account.planCredits,
      addOnCredits: account.addOnCredits,
      creditBudget: account.creditBudget
    },
    providers
  }) as unknown as BackendSettingsPublic
}

const ChannelSchemas: Record<string, z.ZodTypeAny[]> = {
  [IPC.backendSettingsSave]: [z.record(z.string(), z.unknown())],
  [IPC.backendMemoryAdd]: [
    z.object({
      text: z.string().min(1).max(20_000),
      scope: z.string().max(120).optional(),
      tags: z.array(z.string().max(120)).max(50).optional()
    }).passthrough()
  ],
  [IPC.backendMemoryRemove]: [BoundedId],
  [IPC.backendMemoryImport]: [z.string().max(20_000)],
  [IPC.backendWorkBeginSignIn]: [z.string().max(255).optional()],
  [IPC.backendMarketplaceSearch]: [z.string().max(500)],
  [IPC.backendMarketplaceInstall]: [BoundedId],
  [IPC.backendRegistrySearch]: [z.string().max(500)],
  [IPC.backendPermissionAnswer]: [BoundedId, z.boolean()],
  [IPC.coworkChannelConfigure]: [
    z.object({ id: BoundedId, config: z.record(z.string(), z.unknown()) }).passthrough()
  ],
  [IPC.coworkChannelDisconnect]: [BoundedId],
  'cowork:run': [
    z.object({
      objective: z.string().min(1).max(20_000),
      sessionKey: z.string().max(255).optional(),
      mode: z.literal('cowork').optional(),
      teamSize: z.number().int().min(1).max(64).optional(),
      approvalPolicy: z.enum(['strict', 'lenient']).optional(),
      checkpointInterval: z.number().int().min(1).max(86_400).optional()
    }).passthrough()
  ],
  'cowork:cancel': [BoundedId]
}

/* Rest args typed never[]: a handler with concrete param types is
 * assignable (never flows into any param), while the validated unknown[]
 * is cast once at the single dispatch site below. */
type IpcHandler = (event: IpcMainInvokeEvent, ...args: never[]) => unknown

function handleTrusted(channel: string, handler: IpcHandler): void {
  ipcMain.handle(channel, (event, ...raw: unknown[]) => {
    assertTrustedMainFrame(event)
    const schemas = ChannelSchemas[channel] ?? []
    const args: unknown[] = [...raw]
    for (let i = 0; i < schemas.length; i += 1) {
      args[i] = validateIpc(schemas[i], args[i], `${channel}[${i}]`)
    }
    return (handler as (e: IpcMainInvokeEvent, ...a: unknown[]) => unknown)(event, ...args)
  })
}

/**
 * The backend, exposed to the renderer.
 *
 * Everything the renderer can ask the backend for goes through here: the
 * provider registry and model tiers, the memory ledger, the usage ledger, the
 * local gateway, the skill marketplaces, Work Files, computer use, Grounded Actions
 * and the appearance styles.
 */

let eventsTarget: BrowserWindow | null = null

export function setBackendEventTarget(window: BrowserWindow): void {
  eventsTarget = window
}

/** Forwards a backend event to the renderer. */
export function emitBackendEvent(event: unknown): void {
  if (!eventsTarget || eventsTarget.isDestroyed()) return
  eventsTarget.webContents.send(IPC.eventBackend, event)
}

function publicSettings(): BackendSettingsPublic {
  return publicSettingsResponse(getBackend().publicSettings())
}

const gatewayPairingLimiter = new RateLimiter({ windowMs: 60_000, max: 3 })

async function recordGatewayPairing(
  outcome: 'allowed' | 'denied' | 'error',
  fingerprint: string,
  detail: string
): Promise<void> {
  const recorded = await runtimeAudit.record({
    actor: 'captain',
    actorId: 'local-user',
    action: 'backend.gateway.pairing',
    outcome,
    target: 'local-gateway',
    detail,
    metadata: { fingerprint }
  })
  if (!recorded) throw new Error('Gateway pairing audit could not be recorded.')
}

/**
 * Native-menu pairing action. The durable bearer is read and copied entirely in
 * main; IPC exposes only its fingerprint. Confirmation, throttling, and the
 * audit record all fail closed before the clipboard is touched.
 */
export async function copyGatewayPairingToken(): Promise<string | null> {
  if (!gatewayPairingLimiter.check('local-user')) {
    const fingerprint = getBackend().gatewayToken.fingerprint()
    await recordGatewayPairing('denied', fingerprint, 'Pairing rate limit exceeded.')
    throw new Error('Gateway pairing rate limit exceeded. Try again in one minute.')
  }

  const backend = getBackend()
  const fingerprint = backend.gatewayToken.fingerprint()
  const options = {
    type: 'warning' as const,
    title: 'Copy gateway pairing token',
    message: 'Copy the local gateway access token?',
    detail:
      'This token grants full local agent-control access. Copy it only into a trusted integration. ' +
      `Token fingerprint: ${fingerprint}`,
    buttons: ['Cancel', 'Copy token'],
    defaultId: 1,
    cancelId: 0,
    noLink: true
  }
  const parent = getMainWindow()
  const confirmation = parent
    ? await dialog.showMessageBox(parent, options)
    : await dialog.showMessageBox(options)

  if (confirmation.response !== 1) {
    await recordGatewayPairing('denied', fingerprint, 'Native confirmation cancelled.')
    return null
  }

  await recordGatewayPairing('allowed', fingerprint, 'Native confirmation accepted.')
  try {
    clipboard.writeText(backend.gatewayToken.ensure())
  } catch (error) {
    await recordGatewayPairing(
      'error',
      fingerprint,
      `Clipboard write failed: ${error instanceof Error ? error.message : String(error)}`
    )
    throw error
  }
  return fingerprint
}

function memoryNotes(): BackendMemoryNote[] {
  return getBackend().memory.list().map((note) => ({
    id: note.id,
    text: note.text,
    scope: note.scope,
    tags: note.tags ?? [],
    source: note.source ?? 'agent',
    createdAt: note.createdAt
  }))
}

function gatewayState(): BackendGatewayState {
  const backend = getBackend()
  const gateway = backend.gateway
  if (!gateway) {
    return {
      running: false,
      url: null,
      port: null,
      agents: [],
      bindings: [],
      automations: [],
      channels: []
    }
  }
  const address = gateway.address()
  return {
    running: true,
    url: address.url,
    port: address.port,
    agents: gateway.agents() as unknown[],
    bindings: gateway.bindings() as unknown[],
    automations: gateway.automations() as unknown[],
    channels: []
  }
}

/**
 * The engine whose hidden-setting policy applies to backend settings writes.
 * The deployment wires this to the active vault; a test that does not wire it
 * stays on the permissive personal engine, which hides nothing.
 */
let activeEngineForSettings: () => EngineId = () => 'personal'

/** Wire the active engine (main/ipc calls this with the active vault). */
export function setSettingsEngineResolver(resolver: () => EngineId): void {
  activeEngineForSettings = resolver
}

export function registerBackendIpc(): void {
  const backend = getBackend()
  backend.emitter = (event, payload) => {
    if (event === 'permission:request') {
      emitBackendEvent({
        type: 'permission',
        id: String((payload as { id?: string })?.id ?? ''),
        tool: String((payload as { name?: string })?.name ?? ''),
        description: String((payload as { description?: string })?.description ?? '')
      })
      return
    }
    if (event === 'provider:attempt') {
      const data = payload as { providerId?: string; model?: string }
      emitBackendEvent({
        type: 'provider',
        providerId: data.providerId ?? '',
        model: data.model ?? ''
      })
      return
    }
    if (event === 'gateway:denied') {
      emitBackendEvent({
        type: 'gateway',
        message: String((payload as { reason?: string })?.reason ?? 'The gateway refused a request.')
      })
    }
  }

  handleTrusted(IPC.backendSettingsGet, () => publicSettings())

  handleTrusted(IPC.backendSettingsSave, (_event, patch: Partial<BackendSettingsPublic>) => {
    /* A hidden engine setting is refused before anything is stored: the
     * renderer's missing control is not the enforcement, this guard is. */
    assertSettingsWriteAllowed(activeEngineForSettings(), patch as Record<string, unknown>)
    backend.persistSettings(patch as Partial<BackendSettings>)
    return publicSettings()
  })

  handleTrusted(IPC.backendCredits, () => backend.creditsSummary() as unknown as BackendCredits)

  handleTrusted(IPC.backendThemes, () =>
    styles().map(
      (style): BackendThemeStyle => ({
        id: style.id,
        label: style.label,
        builtin: style.builtin,
        note: style.note,
        accent: style.accent,
        swatches: style.swatches.map((swatch) => ({
          name: swatch.name,
          hex: swatch.hex
        })),
        modes: style.modes.map((mode) => String(mode))
      })
    )
  )

  handleTrusted(IPC.backendModes, () => Object.values(WORK_MODES) as BackendModeInfo[])

  handleTrusted(IPC.backendProviders, () =>
    availableProviders().map(
      (provider): BackendProviderInfo => ({
        id: provider.id,
        name: provider.name,
        defaultModel: provider.defaultModel,
        available: provider.available,
        keyEnv: provider.keyEnv
      })
    )
  )

  handleTrusted(IPC.backendTiers, () => {
    const fallback = backend.settings.model
    return MODEL_TIERS.map((tier): BackendTierInfo => {
      const config = DEFAULT_TIER_CONFIG[tier.id]
      return {
        id: tier.id,
        name: tier.name,
        desc: tier.desc,
        env: tier.env,
        model: tierModel(tier, fallback),
        thinking: config.thinking,
        effort: config.effort,
        multiplier: config.multiplier,
        context: config.context
      }
    })
  })

  handleTrusted(IPC.backendMemoryList, () => memoryNotes())

  handleTrusted(IPC.agentSystemsStatus, () => getAgentSystemsStatus())

  handleTrusted(
    IPC.backendMemoryAdd,
    (_event, input: { text: string; scope?: string; tags?: string[] }) => {
      backend.memory.add({
        text: input.text,
        scope: input.scope ?? 'global',
        tags: input.tags ?? []
      })
      return memoryNotes()
    }
  )

  handleTrusted(IPC.backendMemoryRemove, (_event, id: string) => {
    backend.memory.remove(id)
    return memoryNotes()
  })

  handleTrusted(IPC.backendMemoryImport, (_event, text: string) => {
    backend.memory.importText(text)
    return memoryNotes()
  })

  handleTrusted(IPC.backendUsageSummary, () => backend.usage.summary() as BackendUsageSummary)

  handleTrusted(IPC.backendGatewayStart, async () => {
    await backend.startGateway()
    return gatewayState()
  })

  handleTrusted(IPC.backendGatewayStop, async () => {
    await backend.gateway?.stop()
    backend.gateway = null
    return gatewayState()
  })

  handleTrusted(IPC.backendGatewayStatus, () => gatewayState())

  handleTrusted(IPC.backendGatewayToken, () => backend.gatewayToken.fingerprint())

  handleTrusted(IPC.backendSubscriptionAccountStatus, () => ({
    connected: backend.subscription.connected()
  }))

  handleTrusted(IPC.backendSubscriptionAccountModels, async () => {
    const models = await backend.subscription.models()
    return models.map((model) => model.id)
  })

  handleTrusted(IPC.backendWorkStatus, () => {
    const account = backend.work.account
    return {
      connected: backend.work.connected(),
      account: account ? { email: account.email, name: account.name } : null
    } as BackendWorkState
  })

  handleTrusted(IPC.backendWorkBeginSignIn, async (_event, clientId?: string) => {
    const prompt = await backend.work.beginSignIn(clientId ?? backend.work.clientId())
    return {
      prompt:
        prompt.message ||
        `Open ${prompt.verificationUri ?? 'the sign-in page'} and enter the code ${prompt.userCode ?? ''}.`
    }
  })

  handleTrusted(IPC.backendWorkCompleteSignIn, async () => {
    const result = await backend.work.completeSignIn()
    if (result.pending) {
      return { ok: false, error: 'The sign-in is not finished yet.' }
    }
    const account = backend.work.account
    return { ok: true, email: account?.email }
  })

  handleTrusted(IPC.backendWorkDisconnect, async () => {
    await backend.work.disconnect()
    return { ok: true }
  })

  handleTrusted(IPC.backendWorkFiles, async () => {
    const files = await backend.work.listFiles('root', 50)
    return files.map(
      (file): BackendWorkFile => ({
        id: file.id ?? '',
        name: file.name ?? '',
        size: file.size,
        modified: file.modified
      })
    )
  })

  handleTrusted(IPC.backendWorkMail, async () => {
    const mail = await backend.work.listMail('inbox', 20)
    return mail.map(
      (message): BackendWorkMail => ({
        id: message.id ?? '',
        subject: message.subject ?? '',
        from: message.from,
        received: message.received
      })
    )
  })

  handleTrusted(IPC.backendComputerStatus, () => ({
    enabled: backend.computer.enabled
  }))

  handleTrusted(IPC.backendGroundedActionsStatus, () => ({
    enabled: backend.uitars.enabled,
    model: backend.uitars.config.model,
    baseUrl: backend.uitars.config.baseUrl
  }))

  handleTrusted(IPC.backendMarketplaceSearch, async (_event, query: string) => {
    const result = await backend.marketplace.search({ q: query })
    return result.items ?? []
  })

  handleTrusted(IPC.backendMarketplaceInstall, async (_event, id: string) => {
    const result = await backend.marketplace.install({ id })
    return { ok: Boolean(result.ok ?? true) }
  })

  handleTrusted(IPC.backendRegistrySearch, async (_event, query: string) => {
    const result = await backend.skillHub.search(query)
    return result.items ?? []
  })

  handleTrusted(IPC.backendExternalAgentStatus, async () => {
    const status = await backend.externalAgent.status()
    return { installed: status.gatewayReachable, version: status.version }
  })

  handleTrusted(IPC.backendPermissionAnswer, (_event, id: string, allowed: boolean) =>
    backend.permissions.answer(id, allowed)
  )

  /* Dead registrations removed 2026-11-05: twelve connector doors, four
   * retired-engine doors, and one QR door. Each had zero consumers across
   * src/preload and src/renderer; the grep evidence is in the handoff report.
   * Secret-store keys and persisted channel session-key prefixes are not IPC
   * channels and were left alone. See the inventory doc, section 5.
   *
   * The retired-engine session-list door (`autopilot:sessions`) was removed
   * 2026-11-13 together with the stub engine behind it: the engine never ran
   * (`run()` was unreachable), so the list was always empty, and its only
   * consumer was the unwired office view, which is gone too. */

  // Cowork messaging channels: what is live, and connect / disconnect one.
  handleTrusted(IPC.coworkChannelStatus, async () => {
    if (!backend.cowork) return { channels: [] }
    return { channels: await backend.cowork.channelStatus() }
  })

  handleTrusted(IPC.coworkChannelManifests, async () => {
    return { manifests: getAvailableChannels() as unknown as CoworkChannelManifest[] }
  })

  handleTrusted(
    IPC.coworkChannelConfigure,
    async (_event, input: { id: string; config: Record<string, unknown> }) => {
      if (!backend.cowork) throw new Error('Cowork engine not initialized')
      const result = await backend.cowork.configureChannel(input.id, input.config)
      return result.ok ? { ok: true, id: result.adapter.id } : result
    }
  )

  handleTrusted(IPC.coworkChannelDisconnect, async (_event, id: string) => {
    if (!backend.cowork) throw new Error('Cowork engine not initialized')
    await backend.cowork.disconnectChannel(id)
    return { ok: true }
  })

  // Cowork Engine APIs
  handleTrusted('cowork:status', async () => {
    if (!backend.cowork) return { wired: false, reason: 'Engine not available', sessions: [] }
    return { wired: true, sessions: backend.cowork.getCoworkSessions() }
  })

  handleTrusted('cowork:run', async (_event, input: {
    objective: string
    sessionKey?: string
    mode?: 'cowork'
    teamSize?: number
    approvalPolicy?: 'strict' | 'lenient'
    checkpointInterval?: number
  }) => {
    if (!backend.cowork) throw new Error('Cowork engine not initialized')
    return backend.cowork.createCoworkSession(input)
  })

  handleTrusted('cowork:cancel', async (_event, sessionKey: string) => {
    if (!backend.cowork) throw new Error('Cowork engine not initialized')
    await backend.cowork.cancelCoworkSession(sessionKey)
    return { ok: true }
  })

  handleTrusted('cowork:shutdown', async () => {
    if (!backend.cowork) return { ok: false }
    await backend.cowork.shutdown()
    return { ok: true }
  })
}
