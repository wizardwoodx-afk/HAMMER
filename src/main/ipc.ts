import { app, dialog, ipcMain, safeStorage, shell } from 'electron'
import { existsSync, promises as fs, readFileSync } from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { getPaths } from './paths'
import { engineSpec, resolveEngine } from '@shared/engines'
import { getDefaultEngineRuntimeHub, resolveEngineRuntime } from './agent/engineRuntime'
import { getEventSwarm } from './agent/eventSwarm'
import { consumeHandoff, launchCoThink, readHandoffs, taskInputForHandoff } from './cothinkHandoffs'
import { COTHINK_IPC } from '@shared/cothink'
import {
  dispatchCoThinkInvoke,
  dispatchCoThinkSystems,
  registerCoThinkAppInfo
} from './cothinkService/service'
import { getCothinkCapabilities } from './cothinkService/capabilities'
import { assertTrustedMainFrame } from './ipcTrust'
import { installIpcBoundary } from './ipcBoundary'
import { registerControlPlaneIpc } from './enterprise/controlPlane/ipc'
import { registerTriggerIpc } from './triggers/ipc'
import { registerSovereignIpc } from './sovereign-ipc'
import { registerEngineIpc } from './engines/ipc'
import { assertSettingsWriteAllowed } from './engines/settingsGuard'
import { assertTaskEngineUnchanged, engineFieldsFor, taskEngineId } from './engines/taskEngine'
import { z } from 'zod'
import {
  validateIpc,
  Schemas,
  handleValidated,
  handleTrustedValidated,
  CothinkCapabilitiesResponseSchema,
  CothinkSystemsResponseSchema
} from './ipcValidate'
import { IPC } from '@shared/ipc'
import { getHostOs, switchHostVault } from './agent/os/hostOs'
import { osCoreStatus } from './os'
import { COMPOSIO_SERVER_CONFIG, REA_SERVER_CONFIG } from '@shared/constants'
import { LOCAL_OWNER_PRINCIPAL_ID } from '@shared/coworkControl'
import type {
  AttachmentRef,
  AuthConnectInput,
  CancelSteerInput,
  ChatMessage,
  ChannelInput,
  ConnectorsInput,
  CreateScheduleInput,
  CreateTaskInput,
  DeleteMessageInput,
  EditMessageInput,
  KnowledgeDecideResult,
  KnowledgeDecisionInput,
  KnowledgeProposalView,
  McpServerConfig,
  McpServerStatus,
  MemoryInput,
  MessageFeedbackInput,
  MessageReactionInput,
  MessageVote,
  PastedImageInput,
  ProviderInput,
  SendMessageInput,
  SettingsPatch,
  SkillDraft,
  SubagentRun,
  TableGoalInput,
  TableHostInput,
  TableJoinInput,
  TableProposalInput,
  Task,
  TaskCompactInput,
  TaskCompactResult,
  TeammateCoworkerView,
  TeammateCreateInput,
  TeammateUpdateInput,
  UpdateTaskInput
} from '@shared/types'
import { agentRuntime } from './agent/runtime'
import { ephemeralSubagentManager, subagentService } from './agent/subagents'
import { recordAnswerVerdict } from './agent/rsiralsLearning'
import { amendHandsOffCheckpoints } from './agent/handsOff'
import {
  isHandsOffAmendment,
  type HandsOffAmendInput,
  type HandsOffGoal
} from '@shared/handsOff'
import { engineToolRegistry, getBuiltinToolsForEngine } from './agent/tools'
import { effectiveToolsForEngine } from './engines/effective-tools'
import { coworkTools } from './agent/tools/coworkTools'
import { rookTools } from './agent/tools/rookTools'
import { deriveChangeRequestGates, evaluateGatedMerge } from './agent/subagents/gatedMerge'
import { rsiralsTools } from './agent/tools/rsiralsTools'
import { promeyTools } from './agent/tools/promeyTools'
import type { ApprovalDecision } from './promey/types'
import { impulseSecureAuth } from './auth/betterAuth'
import { rookEngineBridge } from './engine/rookBridge'
import { promeyEngineBridge } from './engine/promeyBridge'
import { coworkEngineBridge } from './engine/coworkBridge'
import { anydocsService } from './services/anydocs'
import {
  searchBrowserStatus,
  searchBrowserSearch,
  searchBrowserRead
} from './services/browserChannels/engines/searchBrowser'
import { stealthSearchRouter } from './services/stealthBrowser/stealthSearchRouter'
import { sessionSearchIndex } from './services/searchIndex'
import { fetchProviderModels, verifyProvider } from './agent/providers'
import { refreshSelfImpulseEngine } from './selfimpulse/bridge/facade'
import { mergedPlatformStatus } from './selfimpulse/bridge'
import { scoreVoice } from './zipVoice'
import { detectTextShape } from './zipDetect'
import { isWithin as zipPathWithin, normalizePath } from './zipPaths'
import { getSecurityPosture } from './impdesk/posture'
import { enableAgentVmProtection, probeAgentVm } from './services/agentVmProbe'
import { engineStatus } from './engine'
import { approvals } from './approvals'
import { sendTaskEvent } from './emitter'
import { store } from './store'
import { thumbnailDataUrl } from './agent/multimodal'
import { taskWorkspace, ensureTaskWorkspace } from './paths'
import { removeCoworkerTask, taskIdForBrowserScope } from './selfimpulse/coworker/workspaces'
import { normalizeAgentRole } from '@shared/governance'
import { resolveAgentName } from '@shared/identity'
import { isDeniedPath, resolveSafePath } from './security'
import { Vault, type SafeStorageAdapter } from './security/vault'
import { isMcpServerAllowed } from './managedSettings'
import { browserService } from './services/browser'
import {
  detectBrowserProfiles,
  importBrowserHistory,
  importBrowserSignIns,
  listImportableSites,
  readBookmarks
} from './services/browserImport'
import { agentIam, budgetIncidents, computeDrivers, computerHandoff, getSubagentSwitchboardView, goalGraph, proceederService, runControl, teammateRoutines, teammateService, wakeQueue } from './services/agentSystems'
import { recoverr } from './services/recoverr'
import {
  RecoverrCancelInputSchema,
  RecoverrNoArgSchema,
  RecoverrSuspendInputSchema,
  RecoverrTaskInputSchema
} from '@shared/recoverr'
import {
  assertTeammatePatchEngineUnchanged,
  TeammateError,
  type TeammateProfile,
  type TeammateService
} from './services/teammateProfile'
import { lifecycleHooks, scanHookCommand } from './services/lifecycleHooks'
import { newId } from './util'
import { terminalService } from './services/terminal'
import { listExplorerDirectory } from './services/fileExplorer'
import { exportTranscript } from './services/taskExport'
import { breakdownContext } from './services/contextBreakdown'
import { buildSystemPrompt } from './agent/prompt'
import { findRuleFiles, loadRuleFiles, renderRules } from './agent/rules'
import { DEFAULT_CONTEXT_TOKEN_BUDGET } from './agent/compaction'
import { captureScreen, savePastedImage } from './capture'
import { toggleMessageReaction } from './services/reactions'
import { reactionSet } from './services/reactionSet'
import { setMessageFeedback } from './services/feedback'
import { ownerDesk } from './services/ownerDesk'
import { readProof } from './services/proofLedger'
import { getLibraryService } from './selfimpulse/library'
import { getMarketspace } from './marketspace'
import type { MarketspaceCreateInput } from '@shared/marketspace'
import { assertMcpLaunchAllowed, assertMcpUpsertSafe, mcpManager } from './services/mcp'
import { mcpMarketService } from './services/mcpMarket'
import { mimeForPath } from './services/documents'
import { teamPlaybookService } from './selfimpulse/team/playbooks'
import { vaultService } from './services/vault/vaultService'
import { workDiscoveryService, type WorkCardStatus } from './services/workDiscovery'
import { proactiveService } from './services/proactiveService'
import { companyBootstrapper, companyBootstrapState, harnessKernel, proactiveLoop } from './services/agentSystems'
import {
  COMPANY_CHARTER,
  DEPARTMENTS,
  charterDigest,
  companyOperatingSystem
} from './services/companyCharter'
import { COMPANY_ROSTER } from './services/companyRoster'
import { permissionRulesStore } from './agent/os/permissionRulesStore'
import { pqStatus } from './security/postQuantum'
import { memoryEngine } from './services/memoryEngine/engine'
import { secureMemory } from './services/secureMemory'
import { systemClock } from './security/clock'
import {
  SecurityShell,
  SECURITY_SHELL_IPC_SPECS,
  bindSecurityShellHandlers,
  createSecurityIpcRegistry,
  passwordLockedService,
  validateSecurityShellPlan,
  vaultService as credentialVaultService,
  type LockReason,
  type SecretStoreLike,
  type SecurityIpcRegistry
} from './securityShell'
import { grantPickedPaths, watchSenderGrants } from './services/attachmentGrants'
import { appAdapters } from './services/appAdapters'
import { horizonService } from './services/horizonService'
import {
  simulatePolicy,
  summarizeReplay,
  readRecordedActions,
  profilesFromTools,
  candidateRulesFromRecords,
  permissionModeFromValue
} from './nomos/simulator'
import type { PolicySimulateView } from '@shared/enterprise'
import { attachProactiveEngine } from './services/proactive/bootstrap'
import { marketplaceService, pluginServerConfigs } from './services/marketplace/marketplaceService'
import {
  agentMarketplace,
  MarketplaceAgentInstallArgs,
  MarketplaceAgentListArgs
} from './services/agentMarketplace'
import { selfImpulseAutonomousEngine, type WorkspaceDirectives } from './services/autonomousEngine'
import { proofOfWorkService } from './selfimpulse/team/proofOfWork'
import { passportManager } from './sphragis/passport'
import { harmoniaService } from './selfimpulse/harmonia/service'
import type { HarmoniaDecisionStatus } from '@shared/types'
import { scheduler } from './services/scheduler'
import {
  clear as clearSnapshots,
  list as listSnapshots,
  redo as redoSnapshots,
  revert as revertSnapshots
} from './services/snapshots'
import { tableService } from './services/table'
import { skillService } from './services/skills'
import {
  decideKnowledgeProposal,
  loadKnowledgeProposals,
  type KnowledgeProposal
} from './selfimpulse/mission/knowledgeSkills'
import { memoryService } from './services/memory'
import { attendantStore } from './attendant'
import type { AttendantCategory } from '@shared/attendant'
import { autoMemoryService } from './services/autoMemory'
import { autoSkillService } from './services/autoSkill'
import { contextSpine } from './services/contextSpine/spineEngine'
import type { CorpusSource } from './services/contextSpine/types'
import { workforceService } from './workforce'
import {
  CompartmentSchema,
  DispatchTaskStateSchema,
  ModelBindingSchema,
  SpawnSpecialistInputSchema
} from './workforce/schemas'
import { checkForUpdates } from './services/updater'
import { egressGateway } from './services/egressRedaction/gatewayServer'
import { usageService } from './services/usage'
import { connectorsManager } from './services/connectors'
import { keepsSignIns, setKeepsSignIns } from './services/keptSignIns'
import { channelService } from './services/channels'
import { applyTitleBarTheme, controlWindow, createMainWindow, getMainWindow, isAllowedExternalUrl, openSignInWindow } from './window'
import { getBackend } from './backend'
import { registerBackendIpc, setSettingsEngineResolver } from './backend/ipc'
import { registerCoworkIpc } from './cowork/ipc'
import { registerCoWorkAgentIpc } from './coworkEngine/ipc'
import { coworkAnalytics } from './coworkEngine/analytics'
import { registerAuditIpc } from './audit'
import { runtimeAudit } from './audit/runtime'
import { registerEnterpriseIpc, noteGrantedFolder, resolveScanRoot, grantedScanRoots } from './enterprise/ipc'
import { registerEnterpriseControlIpc } from './coworkControl/ipc'
import { registerSelfImpulseCoworkIpc } from './selfimpulseCowork'
import { registerRsiralsIpc } from './selfimpulse/mission/rsiralsIpc'
import { requireLocalEnterprise } from './coworkControl/runtime'
import type { BackendSettingsPublic } from '@shared/types'

/** Vault provider slug for the hidden web-fetch/crawl key (Firecrawl). */
const WEB_FETCH_VAULT_PROVIDER = 'firecrawl'

function publishTask(task: Task): void {
  sendTaskEvent({ type: 'task', task })
}

async function restartMcp(): Promise<void> {
  await mcpManager.closeAll()
  await mcpManager.startAll()
}

/**
 * Install-side effect for the marketplace: the MCP servers a plugin's apps
 * declare become saved settings rows and connect immediately, so an installed
 * plugin is usable rather than only flagged. Servers whose credentials were
 * not supplied are skipped by `pluginServerConfigs` (the app stays listed as
 * needing authorization).
 */
async function activatePluginServers(slug: string, config: Record<string, string>): Promise<void> {
  const plugin = await marketplaceService.getPlugin(slug)
  if (!plugin) return
  const derived = pluginServerConfigs(plugin, config)
  if (derived.length === 0) return
  const servers = [...store.getPublicSettings().mcpServers]
  for (const server of derived) {
    const index = servers.findIndex((row) => row.id === server.id)
    if (index >= 0) servers[index] = server
    else servers.push(server)
  }
  await store.saveSettings({ mcpServers: servers })
  for (const server of derived) {
    const persisted = store.getMcpServerConfig(server.id)
    if (persisted) await mcpManager.connect(persisted)
  }
}

/** Uninstall-side effect: the servers a plugin added are namespaced under
 *  `plugin-<slug>-`, so removing the plugin removes exactly those and no
 *  hand-configured server. */
async function deactivatePluginServers(slug: string): Promise<void> {
  const prefix = `plugin-${slug.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}-`
  const current = store.getPublicSettings().mcpServers
  const removed = current.filter((server) => server.id.startsWith(prefix))
  if (removed.length === 0) return
  await store.saveSettings({
    mcpServers: current.filter((server) => !server.id.startsWith(prefix))
  })
  for (const server of removed) await mcpManager.disconnect(server.id)
}

async function fileRef(path: string): Promise<AttachmentRef | null> {
  try {
    const stat = await fs.stat(path)
    const isDir = stat.isDirectory()
    if (!stat.isFile() && !isDir) return null
    return {
      id: `attachment_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      name: basename(path),
      path,
      size: isDir ? 0 : stat.size,
      mimeType: isDir ? 'inode/directory' : mimeForPath(path),
      previewDataUrl: isDir ? undefined : thumbnailDataUrl(path, stat.size)
    }
  } catch {
    return null
  }
}

function safeOsUserName(): string | undefined {
  try {
    const name = userInfo().username.trim()
    return name || undefined
  } catch {
    return undefined
  }
}

/**
 * F-07: defence in depth at the IPC edge. `Store.toPublicChannel` already stops
 * returning the decrypted webhook token, but this guarantees that even a future
 * facade regression cannot carry plaintext across IPC. The renderer only ever
 * needs `hasToken`; verification is server-side via `store.testWebhookToken()`.
 */
function stripChannelSecrets<T>(settings: T): T {
  const record = settings as { channels?: Array<Record<string, unknown>> }
  if (Array.isArray(record?.channels)) {
    for (const channel of record.channels) {
      if (channel && typeof channel === 'object') delete channel.webhookToken
    }
  }
  return settings
}

/**
 * Common sub-agent layer — one runner shared by both modes. These two doors
 * only read and cancel runs; delegation itself is a tool the main agent calls
 * through `subagentService.run`, never a renderer-reachable channel.
 */
function listSubagents(taskId?: string): SubagentRun[] {
  return subagentService.list(taskId)
}

function cancelSubagent(id: string): boolean {
  return subagentService.cancel(id)
}

/* ── Coworkers: the bridge onto the teammate registry ───────────────────── */

/**
 * The secret-free coworker projection both doors return. Built field by
 * field on purpose: spreading the stored profile would carry instructions,
 * reporting links and storage details the renderer never needs.
 */
export function teammateCoworkerView(profile: TeammateProfile): TeammateCoworkerView {
  return {
    id: profile.id,
    name: profile.name,
    job: profile.job,
    description: profile.description,
    engineId: profile.engineId,
    status: profile.status,
    model: profile.model,
    toolCount:
      profile.enabledTools?.length ??
      effectiveToolsForEngine(profile.engineId, engineToolRegistry(profile.engineId)).tools
        .length,
    avatarHue: profile.avatarHue,
    avatarGlyph: profile.avatarGlyph,
    ...(profile.avatarFace === undefined ? {} : { avatarFace: profile.avatarFace }),
    createdAt: profile.createdAt
  }
}

/**
 * Create a real coworker on the chosen Engine: the Engine is resolved once,
 * its effective toolbelt and approval posture are recorded on the profile,
 * and the secret-free view comes back. The Engine is fixed from here on.
 */
export async function createTeammateForBridge(
  service: TeammateService,
  input: TeammateCreateInput
): Promise<TeammateCoworkerView> {
  const engine = resolveEngine(input.engineId)
  const enabledTools = effectiveToolsForEngine(
    input.engineId,
    engineToolRegistry(input.engineId)
  ).tools.map((tool) => tool.id)
  const profile = await service.create({
    name: input.name,
    job: input.job,
    description: input.description,
    instructions: input.instructions ?? '',
    engineId: input.engineId,
    model: input.model,
    avatarHue: input.avatarHue,
    avatarGlyph: input.avatarGlyph,
    avatarFace: input.avatarFace,
    enabledTools,
    approvals: engine.approvals,
    author: 'agents-page'
  })
  return teammateCoworkerView(profile)
}

/**
 * Update a coworker's editable fields through the registry's own update
 * methods. The Engine is never among them: the strict IPC schema refuses an
 * `engineId`, and the registry guard is the typed backstop if a caller ever
 * gets past it.
 */
export async function updateTeammateForBridge(
  service: TeammateService,
  input: TeammateUpdateInput & { engineId?: unknown }
): Promise<TeammateCoworkerView> {
  const current = await service.get(input.id)
  if (!current) throw new TeammateError(`No Teammate with id "${input.id}" exists.`)
  assertTeammatePatchEngineUnchanged(current, input)
  let profile = current
  if (input.name !== undefined) profile = await service.rename(input.id, input.name, 'agents-page')
  if (input.job !== undefined) profile = await service.setJob(input.id, input.job, 'agents-page')
  if (input.description !== undefined) {
    profile = await service.setDescription(input.id, input.description, 'agents-page')
  }
  if (input.instructions !== undefined) {
    profile = await service.updateInstructions(input.id, input.instructions, 'agents-page')
  }
  if (input.model !== undefined) {
    profile = await service.setModel(input.id, input.model, 'agents-page')
  }
  if (
    input.avatarHue !== undefined ||
    input.avatarGlyph !== undefined ||
    input.avatarFace !== undefined
  ) {
    profile = await service.setAvatar(
      input.id,
      { hue: input.avatarHue, glyph: input.avatarGlyph, face: input.avatarFace },
      'agents-page'
    )
  }
  return teammateCoworkerView(profile)
}

export function registerIpc(): void {
  // First statement, because it replaces `ipcMain.handle`: every channel
  // registered below and by the subsystems this call reaches is then guarded
  // by the same two rules (declared channel, trusted main frame).
  installIpcBoundary()
  registerControlPlaneIpc()
  registerTriggerIpc()
  registerSovereignIpc()
  registerEngineIpc()

  // Authoritative EngineSpec + isolated PersonalSpace/WorkSpace SQLite memory layers.
  handleValidated(IPC.engineGetSpec, Schemas.engineGetSpec, (_event, input) =>
    engineSpec(input.engineId)
  )

  handleValidated(IPC.engineListMemory, Schemas.engineListMemory, (_event, input) => {
    const rt = resolveEngineRuntime({
      agentId: input.agentId ?? 'agent-local',
      engineId: input.engineId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      projectId: input.projectId
    })
    return rt.memory.list({
      categories: input.categories as never,
      tags: input.tags,
      includeExpired: input.includeExpired,
      limit: input.limit,
      offset: input.offset
    })
  })

  handleValidated(IPC.engineWriteMemory, Schemas.engineWriteMemory, (_event, input) => {
    const rt = resolveEngineRuntime({
      agentId: input.agentId ?? 'agent-local',
      engineId: input.engineId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      projectId: input.projectId ?? undefined
    })
    return rt.memory.write({
      id: input.id,
      category: input.category as never,
      title: input.title,
      content: input.content,
      tags: input.tags,
      emotionalTone: input.emotionalTone,
      contextTags: input.contextTags,
      userEditable: input.userEditable,
      sourcePermission: input.sourcePermission,
      projectId: input.projectId,
      provenance:
        input.engineId === 'work'
          ? (input.provenance ?? {
              sourceType: 'user',
              sourceRef: 'ipc:engine.writeMemory',
              inheritedPermission: 'internal'
            })
          : undefined,
      metadata: input.metadata,
      ttlMs: input.ttlMs,
      expiresAt: input.expiresAt,
      actorId: input.agentId ?? 'operator'
    })
  })

  handleValidated(IPC.engineDeleteMemory, Schemas.engineDeleteMemory, (_event, input) => {
    const rt = resolveEngineRuntime({
      agentId: input.agentId ?? 'agent-local',
      engineId: input.engineId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId
    })
    return { deleted: rt.memory.deleteById(input.id, input.actorId ?? 'operator') }
  })

  handleValidated(IPC.engineSearchMemory, Schemas.engineSearchMemory, (_event, input) => {
    const rt = resolveEngineRuntime({
      agentId: input.agentId ?? 'agent-local',
      engineId: input.engineId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId,
      projectId: input.projectId
    })
    return rt.memory.search(input.query, {
      categories: input.categories as never,
      tags: input.tags,
      verifiedOnly: input.verifiedOnly,
      limit: input.limit
    })
  })

  handleValidated(IPC.engineMemoryStats, Schemas.engineMemoryStats, (_event, input) => {
    const rt = resolveEngineRuntime({
      agentId: input.agentId ?? 'agent-local',
      engineId: input.engineId,
      tenantId: input.tenantId,
      workspaceId: input.workspaceId
    })
    return rt.memory.stats()
  })

  // Durable execution control plane: real SQLite telemetry, runs, HITL, kill-switches.
  handleValidated(IPC.durableTelemetry, Schemas.noArg, () =>
    getDefaultEngineRuntimeHub().telemetry()
  )

  handleValidated(IPC.durableListRuns, Schemas.durableListRuns, (_event, input) => {
    const hub = getDefaultEngineRuntimeHub()
    const limit = input?.limit ?? 50
    const tenantId = input?.tenantId
    const runs = hub.store
      .listRuns({
        tenantId,
        state: input?.state
      })
      .slice(0, limit)
    const pendingApprovals = hub.approvals
      .listApprovals({ status: 'pending' })
      .filter((approval) => !tenantId || approval.tenantId === tenantId)
    const pendingTimers = hub.timers
      .listTimers({ status: 'pending' })
      .filter((timer) => !tenantId || timer.tenantId === tenantId)
    return {
      runs,
      pendingApprovals,
      pendingTimers,
      activeKillSwitches: hub.gateway.getActiveKillSwitches()
    }
  })

  handleValidated(IPC.durableApprove, Schemas.durableApprove, (_event, input) => {
    const hub = getDefaultEngineRuntimeHub()
    const approval = hub.approvals.requireApproval(input.approvalId)
    const run = hub.store.requireRun(approval.runId)
    return hub.approvals.approve({
      approvalId: approval.approvalId,
      tenantId: input.tenantId ?? approval.tenantId,
      runId: input.runId ?? approval.runId,
      stepId: input.stepId ?? approval.stepId,
      argsHash: input.argsHash ?? approval.argsHash,
      policyVersion: input.policyVersion ?? approval.policyVersion,
      approver: input.approver ?? 'operator',
      decisionNote: input.decisionNote,
      liveContext: {
        configRevision: input.configRevision ?? run.configRevision,
        policyVersion: input.policyVersion ?? approval.policyVersion
      }
    })
  })

  handleValidated(IPC.durableReject, Schemas.durableReject, (_event, input) => {
    const hub = getDefaultEngineRuntimeHub()
    return hub.approvals.reject({
      approvalId: input.approvalId,
      approver: input.approver ?? 'operator',
      reason: input.reason,
      transitionToState: input.transitionToState
    })
  })

  handleValidated(IPC.durablePauseRun, Schemas.durablePauseRun, (_event, input) =>
    getDefaultEngineRuntimeHub().gateway.pauseRun(
      input.runId,
      input.reason,
      input.activatedBy ?? 'operator'
    )
  )

  handleValidated(IPC.durableCancelRun, Schemas.durableCancelRun, (_event, input) => {
    const hub = getDefaultEngineRuntimeHub()
    const result = hub.store.transitionRun({
      runId: input.runId,
      toState: 'CANCELLED',
      eventType: 'run.cancelled',
      summary: `Cancelled by ${input.actor ?? 'operator'}: ${input.reason}`
    })
    return { runId: result.run.runId, state: result.run.state }
  })

  handleValidated(IPC.durableFreezeSchedule, Schemas.durableFreezeSchedule, (_event, input) =>
    getDefaultEngineRuntimeHub().gateway.freezeSchedule(
      input.scheduleId,
      input.reason,
      input.activatedBy ?? 'operator'
    )
  )

  handleValidated(IPC.durableHaltMutations, Schemas.durableHaltMutations, (_event, input) =>
    getDefaultEngineRuntimeHub().gateway.haltAllMutations(
      input.reason,
      input.activatedBy ?? 'operator'
    )
  )

  handleValidated(IPC.durableResumeMutations, Schemas.noArg, () => ({
    resumed: getDefaultEngineRuntimeHub().gateway.resumeAllMutations()
  }))

  // Proactive mode & event-based sub-agent spawning swarm bridges.
  handleValidated(IPC.proactiveStatus, Schemas.noArg, () =>
    getEventSwarm().getStatus()
  )

  handleValidated(IPC.proactiveSetMode, Schemas.proactiveSwarmSetMode, (_event, input) => ({
    mode: getEventSwarm().setMode(input.mode)
  }))

  handleValidated(IPC.proactiveListProposals, Schemas.proactiveSwarmListProposals, (_event, input) =>
    getEventSwarm().listProposals(input)
  )

  handleValidated(IPC.proactiveAcceptProposal, Schemas.proactiveSwarmAcceptProposal, (_event, input) =>
    getEventSwarm().acceptProposal(input.proposalId, {
      engine: input.engine,
      note: input.note
    })
  )

  handleValidated(IPC.proactiveDismissProposal, Schemas.proactiveSwarmDismissProposal, (_event, input) =>
    getEventSwarm().dismissProposal(input.proposalId, {
      engine: input.engine,
      note: input.note
    })
  )

  handleValidated(IPC.proactiveListSpawns, Schemas.proactiveSwarmListSpawns, (_event, input) =>
    getEventSwarm().listSpawns(input)
  )

  handleValidated(IPC.proactivePause, Schemas.noArg, () => {
    getEventSwarm().pause()
    return { paused: true as const }
  })

  handleValidated(IPC.proactiveResume, Schemas.noArg, () => {
    getEventSwarm().resume()
    return { paused: false as const }
  })

  /* The security shell's own doors: the 13 channels declared in
   * `src/shared/ipc.ts`, enforced by its registry (frame trust, per-channel
   * budget, unlock gate, request/response schemas) and registered through the
   * same boundary as every other channel. */
  registerSecurityShellIpc()

  handleValidated(IPC.appInfo, Schemas.noArg, () => ({
    version: app.getVersion(),
    platform: process.platform,
    userDataPath: app.getPath('userData'),
    isDev: !app.isPackaged,
    userName: safeOsUserName()
  }))

  handleValidated(IPC.zipStatus, Schemas.noArg, () => mergedPlatformStatus())
  handleValidated(IPC.osCoreStatus, Schemas.noArg, () => osCoreStatus())

  handleValidated(
    IPC.zipVoiceScore,
    z.object({ text: z.string().min(1).max(20000) }),
    (_event, input: { text: string }) => scoreVoice(input.text)
  )

  handleValidated(
    IPC.zipDetectShape,
    z.object({ sample: z.string().min(1).max(20000) }),
    (_event, input: { sample: string }) => detectTextShape(input.sample)
  )

  handleValidated(
    IPC.zipPathWithin,
    z.object({ parent: z.string().min(1), child: z.string().min(1) }),
    (_event, input: { parent: string; child: string }) => ({
      within: zipPathWithin(input.parent, input.child),
      normalizedParent: normalizePath(input.parent),
      normalizedChild: normalizePath(input.child)
    })
  )

  /* Window + app-menu actions (the renderer's hamburger menu rides this one
   * channel): window ops target the control window; edit/zoom/reload ops
   * target the SENDING frame's webContents (the focused editor wins for
   * edit actions, exactly like a native menu). DevTools stays packaged-off,
   * matching enforcePackagedDevToolsPolicy's posture. */
  handleValidated(
    IPC.windowControl,
    z.enum([
      'minimize', 'maximize', 'close', 'new-window', 'toggle-fullscreen',
      'zoom-reset', 'zoom-in', 'zoom-out', 'reload', 'toggle-devtools',
      'edit-undo', 'edit-redo', 'edit-cut', 'edit-copy', 'edit-paste', 'edit-delete', 'edit-select-all'
    ]),
    (event, action) => {
      const contents = event.sender
      switch (action) {
        case 'edit-undo': contents.undo(); return
        case 'edit-redo': contents.redo(); return
        case 'edit-cut': contents.cut(); return
        case 'edit-copy': contents.copy(); return
        case 'edit-paste': contents.paste(); return
        case 'edit-delete': contents.delete(); return
        case 'edit-select-all': contents.selectAll(); return
        case 'reload': contents.reload(); return
        case 'toggle-devtools':
          if (!app.isPackaged) contents.toggleDevTools()
          return
        case 'zoom-reset': contents.setZoomLevel(0); return
        case 'zoom-in':
        case 'zoom-out': {
          const levels = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2]
          const zoom = contents.getZoomLevel()
          const factor = Math.pow(1.2, zoom)
          const next =
            action === 'zoom-in'
              ? levels.find((level) => level > factor + 0.01) ?? levels[levels.length - 1]!
              : [...levels].reverse().find((level) => level < factor - 0.01) ?? levels[0]!
          contents.setZoomLevel(Math.log(next) / Math.log(1.2))
          return
        }
        case 'new-window':
          createMainWindow()
          return
        default: {
          const win = controlWindow()
          if (!win) {
            console.warn('[window] control: no window to act on for', action)
            return
          }
          if (action === 'minimize') win.minimize()
          else if (action === 'maximize') {
            if (win.isMaximized() || win.isMinimized()) win.restore()
            else win.maximize()
          } else if (action === 'toggle-fullscreen') win.setFullScreen(!win.isFullScreen())
          else win.close()
        }
      }
    }
  )

  handleValidated(IPC.windowState, Schemas.noArg, () => {
    const win = controlWindow()
    return {
      maximized: win?.isMaximized() ?? false,
      minimized: win?.isMinimized() ?? false,
      alwaysOnTop: win?.isAlwaysOnTop() ?? false
    }
  })

  /* â”€â”€ settings â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  handleValidated(IPC.settingsGet, Schemas.noArg, () => ({
    ...stripChannelSecrets(store.getPublicSettings()),
    backend: getBackend().publicSettings() as unknown as BackendSettingsPublic
  }))

  handleValidated(IPC.settingsSave, Schemas.settingsSave, async (event, patch: SettingsPatch) => {
    assertTrustedMainFrame(event)
    /* The active engine owns the hidden-setting policy: while the work vault
       is active, a raw IPC call cannot write chat colour or voice, exactly as
       the missing control suggests. */
    assertSettingsWriteAllowed(getHostOs().mode.getActiveVault(), patch as Record<string, unknown>)
    const previous = store.getPublicSettings()
    const settings = await store.saveSettings(patch)
    applyTitleBarTheme()
    if (JSON.stringify(settings.mcpServers) !== JSON.stringify(previous.mcpServers)) {
      void restartMcp().catch((error) => {
        console.error('[mcp] could not restart configured servers:', error)
      })
    }
    /* Provider and permission changes are inputs to the engine's binding.
     * Rebuild it now, so the user does not have to restart the app to make
     * the agent they just configured actually reachable. */
    if (
      previous.defaultProviderId !== settings.defaultProviderId ||
      previous.defaultModel !== settings.defaultModel ||
      previous.allowShell !== settings.allowShell ||
      JSON.stringify(previous.providers) !== JSON.stringify(settings.providers)
    ) {
      const engine = refreshSelfImpulseEngine()
      console.log(`[selfimpulse] engine re-bound: wired=${engine.wired} tools=${engine.tools.length}`)
    }
    return settings
  })

  handleTrustedValidated(IPC.providerTest, Schemas.providerInput, (_event, input: ProviderInput) => verifyProvider(input))
  handleTrustedValidated(IPC.providerFetchModels, Schemas.providerInput, (_event, input: ProviderInput) =>
    fetchProviderModels(input)
  )

    handleValidated(IPC.securityPosture, Schemas.noArg, () => getSecurityPosture())
  /* Agent isolation setup: a read-only probe that never elevates, and the one
   * fixed elevated feature-enable the card's confirm dialog can ask for. No
   * user input crosses either door. */
  handleValidated(IPC.vmStatus, Schemas.noArg, () => probeAgentVm())
  handleValidated(IPC.vmEnable, Schemas.noArg, () => enableAgentVmProtection())
  handleValidated(IPC.engineStatus, Schemas.noArg, () => engineStatus())

  handleValidated(IPC.tasksList, Schemas.noArg, () => store.listTasks())
  handleValidated(IPC.tasksArchived, Schemas.noArg, () => store.listAllTasks().filter((task) => task.archived))
  handleTrustedValidated(IPC.taskGet, Schemas.taskId, (_event, id) => store.getTask(id) ?? null)

  /* Context pane: the real composition of what the next request carries.
     Read-only, and every catalog is the one the runtime itself assembles -
     the system prompt from the same builder, the skill index from the same
     service, the tool catalog from the same belt plus connected MCP tools.
     The numbers are estimates from the agent's own char/4 estimator; the
     budget is the engine's compaction budget. No provider measurement or
     cache figure is persisted per task, so both stay absent (null) here. */
  handleValidated(
    IPC.contextBreakdown,
    z.object({ taskId: Schemas.taskId }),
    async (_event, input) => {
      const task = store.getTask(input.taskId)
      if (!task) throw new Error('Task not found.')
      const settings = store.getPublicSettings()
      const workspace = taskWorkspace(task.id)
      const skills = await skillService.promptIndex().catch(() => '')
      /* Workspace persona/directives are plain file reads; no active-workspace
         switch is needed for them. */
      const directives: WorkspaceDirectives = task.folders[0]
        ? await selfImpulseAutonomousEngine
            .loadWorkspaceDirectives(task.folders[0])
            .catch((): WorkspaceDirectives => ({}))
        : {}
      const rulePaths = findRuleFiles(task.folders, workspace).filter(
        (path) => path !== join(workspace, 'AGENTS.md')
      )
      const projectRulesText = [renderRules(loadRuleFiles(rulePaths)), directives.agents ?? '']
        .filter(Boolean)
        .join('\n\n')
      const systemPrompt = buildSystemPrompt({
        task,
        workspace,
        settings,
        skills,
        ...(directives.soul ? { soul: directives.soul } : {}),
        ...(directives.agents ? { agentsDirectives: directives.agents } : {})
      })
      const mcpTools = (() => {
        try {
          return mcpManager.getAgentTools()
        } catch {
          /* MCP is optional context; a broken connection is not a failed read */
          return []
        }
      })()
      const serializeSchema = (schema: unknown): string => {
        try {
          return JSON.stringify(schema) ?? ''
        } catch {
          return ''
        }
      }
      const toolCatalog = [...getBuiltinToolsForEngine(taskEngineId(task)), ...mcpTools].map(
        (tool) => ({
          name: tool.name,
          description: tool.description,
          schema: serializeSchema(tool.inputSchema)
        })
      )
      return breakdownContext(task, {
        budget: DEFAULT_CONTEXT_TOKEN_BUDGET,
        systemPrompt,
        skills,
        ...(projectRulesText
          ? {
              projectRules: {
                text: projectRulesText,
                files: rulePaths.length + (directives.agents ? 1 : 0)
              }
            }
          : {}),
        tools: toolCatalog
      })
    }
  )

  /* Trigram session search for the palette: ranked transcript hits with
     snippets, rebuilt lazily from the task store on first use. */
  handleValidated(
    IPC.searchQuery,
    z.object({
      query: z.string().trim().min(1).max(200),
      limit: z.number().int().min(1).max(50).optional()
    }),
    (_event, input) => sessionSearchIndex.search(input.query, input.limit ?? 20)
  )

  handleValidated(IPC.taskCreate, Schemas.createTask, async (event, input: CreateTaskInput) => {
    assertTrustedMainFrame(event)
    const task = await store.createTask(input)
    publishTask(task)
    return task
  })

  /* Home handoff capsules. The inbox is read-only; continuing one creates
     a task under SelfImpulse's own permission model — a capsule grants nothing. */
  handleValidated(IPC.cothinkHandoffs, Schemas.noArg, () => readHandoffs())

  handleValidated(IPC.cothinkContinue, Schemas.ipcId, async (event, handoffId) => {
    assertTrustedMainFrame(event)
    const handoff = readHandoffs().find((entry) => entry.id === handoffId)
    if (!handoff) throw new Error(`Unknown Home handoff: ${handoffId}`)
    const task = await store.createTask(taskInputForHandoff(handoff))
    consumeHandoff(handoff.id)
    publishTask(task)
    return task
  })

  handleValidated(IPC.cothinkLaunch, Schemas.noArg, () => launchCoThink())

  /* One read-only capability door. The four engines keep their own in-memory
     state; the reply is parsed through the bounded response mirror before it
     crosses the boundary, and no renderer argument reaches an engine. */
  handleValidated(IPC.cothinkCapabilities, Schemas.cothinkCapabilities, () =>
    CothinkCapabilitiesResponseSchema.parse(getCothinkCapabilities())
  )

  /* Home mode: the personal agent's engine runs in-process (see
     `cothinkService/service.ts`). One validated door carries the engine's
     per-channel contract; the handshake pins the preload's API version
     before renderer code runs. */
  handleValidated(COTHINK_IPC.invoke, Schemas.cothinkInvoke, (_event, input) =>
    dispatchCoThinkInvoke(input)
  )

  /* One systems door. The request union is parsed by the shared contract
     schema before the body runs; the reply is parsed through the bounded
     response mirror so no engine text or unbounded payload crosses IPC. */
  handleValidated(COTHINK_IPC.systems, Schemas.cothinkSystems, async (_event, input) =>
    CothinkSystemsResponseSchema.parse(await dispatchCoThinkSystems(input))
  )
  registerCoThinkAppInfo()

  /* Common sub-agent layer — one runner shared by both modes, backed by the
     in-memory registry. `run` is a main-agent tool, not an IPC channel. */
  handleValidated(IPC.subagentsList, Schemas.subagentsList, (_event, taskId) => listSubagents(taskId))
  handleValidated(IPC.subagentCancel, Schemas.subagentCancel, (_event, id) => cancelSubagent(id))
  /* The switchboard's read-only surface: lifecycle metadata only, never the
     mandates, briefs or result text its records carry. */
  handleValidated(IPC.subagentsSwitchboard, Schemas.noArg, () => getSubagentSwitchboardView())
  /* Event-triggered ephemeral sub-agents: inspect active/recent runs, trigger
     a bounded test event run, or cancel an active run. */
  handleValidated(IPC.ephemeralSubagentsList, Schemas.ephemeralSubagentsList, (_event, filter) =>
    ephemeralSubagentManager.list(filter)
  )
  handleValidated(IPC.ephemeralSubagentTrigger, Schemas.ephemeralSubagentTrigger, (_event, input) =>
    ephemeralSubagentManager.trigger(input)
  )
  handleValidated(IPC.ephemeralSubagentCancel, Schemas.ephemeralSubagentCancel, (_event, id) =>
    ephemeralSubagentManager.cancel(id)
  )

  handleValidated(IPC.taskDelete, Schemas.taskId, async (event, id) => {
    assertTrustedMainFrame(event)
    await agentRuntime.stop(id)
    terminalService.removeForTask(id)
    await browserService.disposeTask(id)
    await removeCoworkerTask(id)
    approvals.cancelTask(id)
    await clearSnapshots(id)
    await store.deleteTask(id)
  })

  handleValidated(IPC.taskChangesList, Schemas.taskId, (_event, id) => listSnapshots(id))

  ipcMain.handle(IPC.taskRevert, (_event, id: string, toStep?: string) =>
    revertSnapshots(id, { toStep })
  )

  handleValidated(IPC.taskRedo, Schemas.taskRedo, (_event, input) =>
    redoSnapshots(input.id, { toStep: input.toStep })
  )

  handleValidated(IPC.taskTurnRedo, Schemas.ipcId, (_event, id) => agentRuntime.redoTurn(id))

  handleValidated(IPC.taskSend, Schemas.sendMessage, (event, input: SendMessageInput) =>
    agentRuntime.sendMessage(input, event.sender.id)
  )
  handleValidated(IPC.taskSteer, Schemas.sendMessage, (_event, input: SendMessageInput) => agentRuntime.steer(input))
  handleValidated(IPC.taskSteerCancel, Schemas.cancelSteer, (_event, input: CancelSteerInput) =>
    agentRuntime.cancelSteer(input)
  )
  handleValidated(IPC.taskEditMessage, Schemas.editMessage, (_event, input: EditMessageInput) => agentRuntime.editMessage(input))
  handleValidated(IPC.taskDeleteMessage, Schemas.deleteMessage, (_event, input: DeleteMessageInput) => agentRuntime.deleteMessage(input))
  handleValidated(IPC.taskRetry, Schemas.ipcId, (_event, id) => agentRuntime.retry(id))
  handleValidated(IPC.taskStop, Schemas.ipcId, (_event, id) => agentRuntime.stop(id))
  handleValidated(IPC.taskResume, Schemas.ipcId, (_event, id) => agentRuntime.resume(id))

  handleValidated(IPC.taskUpdate, Schemas.updateTask, async (_event, input: UpdateTaskInput) => {
    const task = store.getTask(input.taskId)
    if (!task) throw new Error('Task not found.')
    if (input.mode !== undefined || input.engineId !== undefined) {
      /* The engine is fixed at creation. A mode update that would cross
       * engines is refused with the same typed error as an explicit switch;
       * a same-engine update still writes the compatibility mode back. */
      const engineId = assertTaskEngineUnchanged(task, input)
      task.engineId = engineId
      task.mode = engineFieldsFor(engineId).mode
    }
    if (input.permissionMode !== undefined) {
      /* Plan mode is a detour, not a destination: remember the mode the user
       * leaves behind so approving the plan can hand control back to it. A
       * task that starts in plan has no earlier choice, and exit_plan_mode
       * falls back to manual. */
      if (input.permissionMode === 'plan') {
        if (task.permissionMode !== 'plan') task.planReturnMode = task.permissionMode
      } else {
        task.planReturnMode = undefined
      }
      task.permissionMode = input.permissionMode
    }
    const previousRole = task.agentRole
    if (input.agentRole !== undefined) {
      task.agentRole = normalizeAgentRole(input.agentRole, previousRole ?? 'executor')
    }
    if (input.providerId !== undefined) task.providerId = input.providerId || undefined
    if (input.model !== undefined) task.model = input.model || undefined
    if (input.title !== undefined && input.title.trim()) {
      task.title = input.title.trim()
      /* a person named it: the auto-titler must never touch it again */
      task.titleSource = 'user'
    }
    await store.saveTask(task)
    if (previousRole !== task.agentRole) {
      void runtimeAudit.record({
        actor: 'system',
        actorId: 'local-policy-administrator',
        taskId: task.id,
        role: task.agentRole,
        action: 'policy.role_changed',
        outcome: 'ok',
        target: task.agentRole,
        metadata: { previousRole: previousRole ?? 'executor' }
      }).catch((error) => console.error('[audit] runtime audit write failed:', error))
    }
    publishTask(task)
    return task
  })

  handleValidated(IPC.taskSetPinned, Schemas.taskSetPinned, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = await store.setPinned(input.id, input.pinned)
    if (!task) throw new Error('Task not found.')
    publishTask(task)
    return task
  })

  handleValidated(IPC.taskSetArchived, Schemas.taskSetArchived, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = await store.setArchived(input.id, input.archived)
    if (!task) throw new Error('Task not found.')
    publishTask(task)
    return task
  })

  handleValidated(IPC.taskSetLabels, Schemas.taskSetLabels, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = await store.setLabels(input.id, input.labels)
    if (!task) throw new Error('Task not found.')
    publishTask(task)
    return task
  })

  /* The copy happens here, not in the renderer: a branch has to carry the
   * conversation itself, and nothing but main may write messages into a task. */
  handleValidated(IPC.taskBranch, Schemas.branchTask, async (event, input) => {
    assertTrustedMainFrame(event)
    const branch = await store.branchTask({
      taskId: String(input?.taskId ?? ''),
      fromMessageId: input?.fromMessageId === undefined ? undefined : String(input.fromMessageId),
      title: input?.title === undefined ? undefined : String(input.title)
    })
    if (!branch) throw new Error('Task not found.')
    publishTask(branch)
    return branch
  })

  handleValidated(IPC.taskExport, Schemas.ipcId, async (event, id) => {
    assertTrustedMainFrame(event)
    const task = store.getTask(String(id))
    if (!task) throw new Error('Task not found.')
    return exportTranscript(task, resolveAgentName(store.getPublicSettings().agentName))
  })

  handleValidated(IPC.taskCompact, Schemas.taskCompact, async (_event, input: TaskCompactInput): Promise<TaskCompactResult> => {
    const task = store.getTask(String(input?.taskId ?? ''))
    if (!task) throw new Error('Task not found.')
    if (!task.messages || task.messages.length <= 2) {
      return {
        success: false,
        taskId: task.id,
        foldedCount: 0,
        savedTokens: 0,
        summary: '',
        message: 'Not enough conversation history to compact.'
      }
    }

    const keepTail = Math.max(2, input.keepTailCount ?? 4)
    if (task.messages.length <= keepTail && !input.force) {
      return {
        success: false,
        taskId: task.id,
        foldedCount: 0,
        savedTokens: 0,
        summary: '',
        message: `Need more than ${keepTail} messages to compact.`
      }
    }

    const splitIndex = task.messages.length <= keepTail
      ? Math.max(1, Math.floor(task.messages.length / 2))
      : task.messages.length - keepTail

    const toFold = task.messages.slice(0, splitIndex)
    const toKeep = task.messages.slice(splitIndex)

    const charactersBefore = toFold.reduce(
      (acc, m) => acc + (m.content?.length || 0) + (m.thinking?.length || 0),
      0
    )
    const tokensBefore = Math.ceil(charactersBefore / 4)

    const userObjectives = toFold
      .filter((m) => m.role === 'user' && m.content?.trim())
      .map((m) => m.content.trim())

    const summaryHighlights = userObjectives.length
      ? userObjectives
          .slice(0, 4)
          .map((item) => `â€¢ ${item.slice(0, 140).replace(/\r?\n/g, ' ')}`)
          .join('\n')
      : 'â€¢ Ongoing conversational task progression'

    const summary = [
      '### Context Executive Summary',
      `- **Task Focus**: ${task.title || task.objective || 'Active Session'}`,
      `- **Folded turns**: Compressed ${toFold.length} earlier turns to preserve token budget.`,
      `- **Key Requirements & Directives**:\n${summaryHighlights}`,
      `- **State Retention**: Retaining active work trail and most recent ${toKeep.length} context messages for seamless continuation.`
    ].join('\n\n')

    const tokensAfter = Math.ceil(summary.length / 4)
    const savedTokens = Math.max(0, tokensBefore - tokensAfter)

    const compactedMessage: ChatMessage = {
      id: `compact-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      role: 'assistant',
      content: summary,
      createdAt: new Date().toISOString(),
      isCompacted: true,
      compactedSummary: summary,
      savedTokens,
      foldedCount: toFold.length,
      foldedMessages: toFold
    }

    task.messages = [compactedMessage, ...toKeep]
    await store.saveTask(task)
    publishTask(task)

    return {
      success: true,
      taskId: task.id,
      foldedCount: toFold.length,
      savedTokens,
      summary
    }
  })

  handleValidated(IPC.taskReact, Schemas.messageReaction, async (_event, input: MessageReactionInput) => {
    const task = store.getTask(String(input?.taskId ?? ''))
    if (!task) throw new Error('Task not found.')
    const messageId = String(input?.messageId ?? '')
    const emoji = String(input?.emoji ?? '')

    // Reactions are quiet metadata only. They never become a message and
    // never trigger an agent turn. The profile's own library is the allow-list.
    toggleMessageReaction(task, messageId, emoji, 'user', (await reactionSet.get()).reactions)
    await store.saveTask(task)
    publishTask(task)

    return task
  })

  /* The reaction library and quick row are one profile-local document: the
     picker reads it on mount and saves the whole arranged view after every
     change. The agent's react tool reads the same store in main, so both
     surfaces agree on what is allowed. */
  handleValidated(IPC.reactionSetGet, Schemas.noArg, async () => reactionSet.get())

  handleValidated(IPC.reactionSetSave, Schemas.reactionSetSave, async (_event, input) =>
    reactionSet.save(input)
  )

  handleValidated(IPC.taskFeedback, Schemas.messageFeedback, async (_event, input: MessageFeedbackInput) => {
    const task = store.getTask(String(input?.taskId ?? ''))
    if (!task) throw new Error('Task not found.')
    const raw = input?.vote
    const vote: MessageVote | null = raw === 'up' || raw === 'down' ? raw : null

    // Like/dislike is quiet metadata only. It never becomes a message and
    // never triggers an agent turn.
    setMessageFeedback(task, String(input?.messageId ?? ''), vote, String(input?.note ?? ''))
    if (vote) recordAnswerVerdict(task, String(input?.messageId ?? ''), vote, String(input?.note ?? ''))
    await store.saveTask(task)
    publishTask(task)

    return task
  })

  handleValidated(IPC.pickFolder, Schemas.noArg, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a folder for this task',
      properties: ['openDirectory', 'createDirectory']
    })
    const folder = result.canceled ? null : result.filePaths[0] ?? null
    /* A folder the user pointed at in a native dialog is the only way an
     * arbitrary root becomes trusted enough for a repository scan. */
    if (folder) noteGrantedFolder(folder)
    return folder
  })

  handleValidated(IPC.pickFiles, Schemas.noArg, async (event) => {
    const result = await dialog.showOpenDialog({
      title: 'Attach files',
      properties: ['openFile', 'multiSelections']
    })
    if (result.canceled) return []
    /* The dialog is the grant: only these exact paths, for this sender,
     * may later be attached (see attachmentGrants.ts). A sender-less event
     * (destroyed mid-dialog) simply grants nothing — refs still build, and
     * the copy-time grant check stays fail-closed downstream. */
    if (event.sender && typeof event.sender.id === 'number') {
      grantPickedPaths(event.sender.id, result.filePaths)
      watchSenderGrants(event.sender)
    }
    const refs = await Promise.all(result.filePaths.map((path) => fileRef(path)))
    return refs.filter((ref): ref is AttachmentRef => Boolean(ref))
  })

  handleValidated(IPC.filesFromDrop, Schemas.filesFromDrop, async (event, input) => {
    assertTrustedMainFrame(event)
    const unique = [
      ...new Set(input.paths.filter((path): path is string => typeof path === 'string' && path.length > 0))
    ].slice(0, 40)
    const allowed = unique.filter((path) => isDeniedPath(path, 'read') === null)
    /* A verified drop is a user gesture in the main process — grant the
     * surviving paths to this sender exactly like the picker does. */
    if (event.sender && typeof event.sender.id === 'number') {
      grantPickedPaths(event.sender.id, allowed)
      watchSenderGrants(event.sender)
    }
    const refs = await Promise.all(allowed.map((path) => fileRef(path)))
    return refs.filter((ref): ref is AttachmentRef => Boolean(ref))
  })

  /* A pasted screenshot arrives as bytes because the sandboxed renderer cannot
   * write a file. Main writes it into the task's own attachments folder and then
   * builds the ref with the same `fileRef` used by the picker and the drop path,
   * so a paste is indistinguishable from a dropped file downstream. */
  handleValidated(IPC.filesFromClipboard, Schemas.pastedImage, async (event, input: PastedImageInput) => {
    assertTrustedMainFrame(event)
    const ref = await fileRef(await savePastedImage(input))
    if (!ref) throw new Error('The pasted image could not be saved as an attachment.')
    return ref
  })

  handleValidated(IPC.screenCapture, Schemas.screenCapture, async (event, input) => {
    assertTrustedMainFrame(event)
    const ref = await fileRef(await captureScreen(input.taskId))
    if (!ref) throw new Error('The screen capture could not be saved as an attachment.')
    return ref
  })

  handleValidated(IPC.taskAddFolder, Schemas.ipcId, async (_event, id) => {
    if (!store.getTask(id)) throw new Error('Task not found.')
    const result = await dialog.showOpenDialog({
      title: 'Grant folder access',
      properties: ['openDirectory', 'createDirectory']
    })
    if (result.canceled || !result.filePaths[0]) return null
    noteGrantedFolder(result.filePaths[0])
    /* The dialog only proposes a folder; the store decides whether it may be
     * granted (a real directory, outside the deny list, under the cap). */
    const task = await store.addFolder(id, result.filePaths[0])
    if (!task) throw new Error('Task not found.')
    publishTask(task)
    return task
  })

  handleValidated(IPC.taskRemoveFolder, Schemas.taskRemoveFolder, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = store.getTask(input.id)
    if (!task) throw new Error('Task not found.')
    task.folders = task.folders.filter((item) => item !== input.folder)
    if (task.folderExpiries) {
      delete task.folderExpiries[input.folder]
      if (!Object.keys(task.folderExpiries).length) task.folderExpiries = undefined
    }
    await store.saveTask(task)
    publishTask(task)
    return task
  })

  handleValidated(IPC.taskSetFolderExpiry, Schemas.taskSetFolderExpiry, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = await store.setFolderExpiry(input.id, input.folder, input.hours ?? null)
    if (!task) throw new Error('Task not found.')
    publishTask(task)
    return task
  })

  handleValidated(IPC.fsListDirectory, Schemas.fsListDirectory, async (event, input) => {
    assertTrustedMainFrame(event)
    const validRelPath = validateIpc(z.string().max(4096).optional().default(''), input.relPath, 'fsListDirectory.relPath')
    return listExplorerDirectory(input.taskId, validRelPath)
  })

  handleValidated(IPC.fsReadFile, Schemas.fsReadFile, async (event, input) => {
    assertTrustedMainFrame(event)
    const task = store.getTask(input.taskId)
    if (!task) throw new Error('Task not found.')
    const abs = await resolveSafePath([taskWorkspace(input.taskId)], input.relPath, { mode: 'read' })
    const stat = await fs.stat(abs)
    if (stat.size > 25 * 1024 * 1024) throw new Error('File is too large to read.')
    const buf = await fs.readFile(abs)
    return isUtf8(buf)
      ? { content: buf.toString('utf8'), encoding: 'utf8' }
      : { content: buf.toString('base64'), encoding: 'base64' }
  })

  handleValidated(
    IPC.approvalRespond,
    Schemas.approvalDecision,
    async (event, decision) => {
      assertTrustedMainFrame(event)
      await requireLocalEnterprise('approval.decide', 'approval', String(decision.id))
      await approvals.respond(decision.id, decision)
    }
  )

  handleValidated(IPC.artifactOpen, Schemas.artifactOpen, async (event, input) => {
    assertTrustedMainFrame(event)
    const target = await safeArtifactPath(input.taskId, input.relPath)
    const error = await shell.openPath(target)
    if (error) throw new Error(error)
  })

  handleValidated(IPC.artifactReveal, Schemas.artifactReveal, async (event, input) => {
    assertTrustedMainFrame(event)
    shell.showItemInFolder(await safeArtifactPath(input.taskId, input.relPath))
  })

  handleValidated(IPC.scheduleList, Schemas.noArg, () => store.listSchedules())

  handleValidated(IPC.scheduleCreate, Schemas.createSchedule, async (_event, input: CreateScheduleInput) => {
    const record = await store.createSchedule(input)
    scheduler.sync(record.id)
    return record
  })

  handleValidated(IPC.scheduleUpdate, Schemas.scheduleUpdate, async (_event, input) => {
    const record = await store.updateSchedule(input.id, input)
    scheduler.sync(input.id)
    return record
  })

  handleValidated(IPC.scheduleDelete, Schemas.ipcId, async (_event, id) => {
    scheduler.remove(id)
    await store.deleteSchedule(id)
  })

  handleValidated(IPC.scheduleRun, Schemas.ipcId, async (_event, id) => {
    await scheduler.runNow(id)
  })

  ipcMain.handle(IPC.mcpList, (): McpServerStatus[] => mcpManager.getStatuses())
  ipcMain.handle(IPC.mcpRestart, async (_event, id?: string): Promise<McpServerStatus[]> => {
    if (id) {
      /* Raw config: the public projection blanks header/env values and a
         reconnect with those blanks silently breaks an authenticated server. */
      const config = store.getMcpServerConfig(id)
      if (config) await mcpManager.connect(config)
    } else {
      await restartMcp()
    }
    return mcpManager.getStatuses()
  })

  ipcMain.handle(IPC.mcpUpsert, async (event, config: McpServerConfig) => {
    assertTrustedMainFrame(event)
    const validated = validateIpc(Schemas.mcpServerConfig, config, 'mcpUpsert')
    if (!isMcpServerAllowed(validated)) {
      throw new Error(`MCP server "${validated.name}" is not permitted by enterprise policy.`)
    }
    const existing = store.getMcpServerConfig(validated.id)
    /* A stored secret must never follow a re-pointed endpoint, and a stdio
     * server is local command execution: both are decided before persisting. */
    assertMcpUpsertSafe(validated, existing)
    assertMcpLaunchAllowed(validated, store.getPublicSettings().allowShell)
    const settings = store.getPublicSettings()
    const servers = [...settings.mcpServers]
    const index = servers.findIndex((server) => server.id === validated.id)
    if (index >= 0) servers[index] = validated
    else servers.push(validated)
    await store.saveSettings({ mcpServers: servers })
    /* Connect from the persisted raw config: the renderer's copy carries
     * blank header/env values and must never overwrite the stored secrets. */
    const persisted = store.getMcpServerConfig(validated.id)
    if (persisted) await mcpManager.connect(persisted)
    return mcpManager.getStatuses()
  })

  handleValidated(IPC.mcpRemove, Schemas.ipcId, async (event, id) => {
    assertTrustedMainFrame(event)
    const settings = store.getPublicSettings()
    await store.saveSettings({
      mcpServers: settings.mcpServers.filter((server) => server.id !== id)
    })
    await mcpManager.disconnect(id)
  })

  ipcMain.handle(IPC.mcpReaPreset, async () => {
    const settings = store.getPublicSettings()
    if (!settings.mcpServers.some((server) => server.preset === 'rea' || server.id === REA_SERVER_CONFIG.id)) {
      await store.saveSettings({
        mcpServers: [...settings.mcpServers, { ...REA_SERVER_CONFIG, args: [...REA_SERVER_CONFIG.args] }]
      })
    }
    const match = store
      .getPublicSettings()
      .mcpServers.find((server) => server.preset === 'rea' || server.id === REA_SERVER_CONFIG.id)
    /* Raw config: connecting with the public projection's blanked env/headers
       would break the server the moment anyone customized it. */
    const config = match ? store.getMcpServerConfig(match.id) : undefined
    if (config) await mcpManager.connect(config)
    return mcpManager.getStatuses()
  })

  ipcMain.handle(IPC.mcpComposioPreset, async () => {
    /* The connector service is reached through the Connectors pane and its API
     * key. This used to persist an stdio MCP server that can never start
     * without an account, so pressing the button produced a failing entry and
     * nothing else. Clear any leftover of that preset and take the person to
     * the sign-in page instead. */
    const settings = store.getPublicSettings()
    const stale = settings.mcpServers.filter(
      (server) => server.preset === 'composio' || server.id === COMPOSIO_SERVER_CONFIG.id
    )
    if (stale.length) {
      await store.saveSettings({
        mcpServers: settings.mcpServers.filter((server) => !stale.includes(server))
      })
      for (const server of stale) await mcpManager.disconnect(server.id)
    }
    const signInUrl = COMPOSIO_SERVER_CONFIG.signInUrl
    if (!isAllowedExternalUrl(signInUrl)) {
      throw new Error(`Refusing to open an unvalidated sign-in URL (${signInUrl}).`)
    }
    const signInWin = openSignInWindow(signInUrl, 'Connector service sign-in')
    /* openSignInWindow shows its window on ready-to-show and fire-and-forgets
     * a system-browser fallback if the load fails, so returning at once used
     * to report success for a login page nobody could see. Wait until the
     * window is actually visible; if it never shows (load blocked/failed),
     * close it and open the page in the system browser — awaited, so a
     * failure here throws instead of vanishing. (A duplicate system tab in
     * that rare double-fallback path beats an invisible login.) */
    let opened = false
    const deadline = Date.now() + 15_000
    while (Date.now() < deadline) {
      if (signInWin.isDestroyed()) break
      if (signInWin.isVisible()) {
        opened = true
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!opened) {
      if (!signInWin.isDestroyed()) signInWin.close()
      try {
        await shell.openExternal(signInUrl)
      } catch {
        throw new Error(
          `Could not open the Composio sign-in page (${signInUrl}). Open it in your browser, sign in, then paste the API key in Settings > Connections.`
        )
      }
    }
    return {
      statuses: mcpManager.getStatuses(),
      ready: true,
      signInUrl
    }
  })

  /* The connector service's own session door: the person pastes an API key
     in Settings → Connections, it is sealed in the secret store and the
     native MCP client connects with the session surface. Status replies are
     secret-free by construction (never the key). */
  handleValidated(IPC.composioStatus, Schemas.noArg, () => getBackend().composio.getStatus())

  handleValidated(IPC.composioConnect, Schemas.composioApiKey, async (_event, input) => {
    const composio = getBackend().composio
    await composio.connect(input.apiKey)
    return composio.getStatus()
  })

  handleValidated(IPC.composioDisconnect, Schemas.noArg, async () => {
    const composio = getBackend().composio
    await composio.disconnect()
    return composio.getStatus()
  })

  /* The connected-account surface behind the same service. Reads go through
     the live MCP session (they answer with the service's own records); the
     account catalog itself is local and never carries credentials. */
  const composioEmptyPayload = z.object({}).strict()
  const composioToolkitPayload = z.object({ toolkit: z.string().trim().min(1).max(200) })
  const composioInitiatePayload = z.object({
    authConfigId: z.string().trim().min(1).max(300),
    redirectUrl: z.string().trim().max(2_000).optional()
  })
  const composioConnectionStatusPayload = z.object({
    connectedAccountId: z.string().trim().min(1).max(300)
  })
  const composioAccountEnabledPayload = z.object({
    id: z.string().trim().min(1).max(300),
    enabled: z.boolean()
  })
  const composioAccountRefPayload = z.object({ id: z.string().trim().min(1).max(300) })

  handleValidated(IPC.composioAccounts, composioEmptyPayload, () =>
    getBackend().composio.refreshAccounts()
  )
  handleValidated(IPC.composioToolkits, composioEmptyPayload, () =>
    getBackend().composio.getAvailableToolkits()
  )
  handleValidated(IPC.composioToolkitActions, composioToolkitPayload, (_event, input) =>
    getBackend().composio.getToolkitActions(input.toolkit)
  )
  handleValidated(IPC.composioToolkitAuthConfigs, composioToolkitPayload, (_event, input) =>
    getBackend().composio.getToolkitAuthConfigs(input.toolkit)
  )
  handleValidated(IPC.composioInitiateConnection, composioInitiatePayload, (_event, input) =>
    getBackend().composio.initiateConnection(input.authConfigId, input.redirectUrl)
  )
  handleValidated(IPC.composioConnectionStatus, composioConnectionStatusPayload, (_event, input) =>
    getBackend().composio.getConnectionStatus(input.connectedAccountId)
  )
  handleValidated(IPC.composioSetAccountEnabled, composioAccountEnabledPayload, (_event, input) =>
    getBackend().composio.setAccountEnabled(input.id, input.enabled)
  )
  handleValidated(IPC.composioRemoveAccount, composioAccountRefPayload, (_event, input) =>
    getBackend().composio.removeAccount(input.id)
  )

  handleValidated(IPC.mcpMarketSearch, Schemas.ipcQuery, (_event, query) =>
    mcpMarketService.search(String(query ?? ''))
  )
  handleValidated(IPC.mcpMarketRead, Schemas.ipcId, (_event, id) => mcpMarketService.read(String(id ?? '')))
  handleValidated(IPC.mcpMarketInstall, Schemas.ipcId, (_event, id) =>
    mcpMarketService.install(String(id ?? ''))
  )

  ipcMain.handle(IPC.browserShow, (_event, taskId: string, scope?: string) => {
    const requestedScope = typeof scope === 'string' && scope ? scope : taskId
    if (taskIdForBrowserScope(requestedScope) !== taskId) {
      throw new Error('Invalid task browser scope.')
    }
    browserService.show(requestedScope)
  })

  const browserViewState = async (taskId: string) => {
    const scope = taskIdForBrowserScope(taskId) === taskId ? taskId : null
    if (!scope) throw new Error('Invalid task browser scope.')
    const workspace = ensureTaskWorkspace(taskId)
    const live = await browserService.peek(scope, workspace, { capture: false })
    if (!live) {
      return {
        open: false,
        url: '',
        title: '',
        loading: false,
        canGoBack: false,
        canGoForward: false,
        embedded: false,
        updatedAt: new Date().toISOString()
      }
    }
    return {
      open: live.open === true,
      url: live.url,
      title: live.title,
      loading: live.loading === true,
      canGoBack: live.canGoBack === true,
      canGoForward: live.canGoForward === true,
      embedded: live.embedded === true,
      screenshotRelPath: live.screenshotRelPath,
      updatedAt: live.updatedAt
    }
  }

  handleValidated(IPC.browserViewState, Schemas.ipcId, (_event, taskId) => browserViewState(String(taskId ?? '')))
  ipcMain.handle(IPC.browserViewNavigate, async (event, taskId: unknown, url: unknown) => {
    assertTrustedMainFrame(event)
    const validTaskId = validateIpc(Schemas.ipcId, taskId, 'browserViewNavigate.taskId')
    const validUrl = validateIpc(
      z
        .string()
        .max(4096)
        .refine((raw) => {
          try {
            const parsed = new URL(raw)
            return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          } catch {
            return false
          }
        }, 'Only http:// and https:// URLs are allowed'),
      url,
      'browserViewNavigate.url'
    )
    await browserService.open(validTaskId, validUrl)
    return browserViewState(validTaskId)
  })
  handleValidated(IPC.browserViewCreate, Schemas.ipcId, async (_event, taskId) => {
    const id = String(taskId ?? '')
    await browserService.ensureEmbedded(id)
    return browserViewState(id)
  })
  handleValidated(IPC.browserViewBack, Schemas.ipcId, async (_event, taskId) => {
    const id = String(taskId ?? '')
    await browserService.back(id)
    return browserViewState(id)
  })
  handleValidated(IPC.browserViewForward, Schemas.ipcId, async (_event, taskId) => {
    const id = String(taskId ?? '')
    await browserService.forward(id)
    return browserViewState(id)
  })
  handleValidated(IPC.browserViewReload, Schemas.ipcId, async (_event, taskId) => {
    const id = String(taskId ?? '')
    await browserService.reload(id)
    return browserViewState(id)
  })
  handleValidated(IPC.browserViewClose, Schemas.ipcId, async (_event, taskId) => {
    const id = String(taskId ?? '')
    browserService.closeEmbedded(id)
    return browserViewState(id)
  })
  handleValidated(
    IPC.browserViewSetBounds,
    z.object({
      taskId: z.string().min(1).max(200),
      bounds: z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          width: z.number().finite(),
          height: z.number().finite()
        })
        .nullable()
    }),
    (_event, input) => {
      browserService.setEmbeddedBounds(input.taskId, input.bounds)
    }
  )
  handleValidated(
    IPC.browserTabsList,
    z.object({ taskId: z.string().min(1).max(200) }),
    async (_event, input) => {
      // First read after a restart brings the saved strip back (lazy pages);
      // later reads are plain list calls. Invalid scopes throw as before.
      await browserService.restoreEmbeddedTabs(input.taskId).catch(() => undefined)
      return browserService.listEmbeddedTabs(input.taskId)
    }
  )
  handleValidated(
    IPC.browserTabCreate,
    z.object({
      taskId: z.string().min(1).max(200),
      url: z.string().max(4096).optional()
    }),
    (_event, input) => browserService.createEmbeddedTab(input.taskId, input.url)
  )
  handleValidated(
    IPC.browserTabClose,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.closeEmbeddedTab(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabActivate,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.activateEmbeddedTab(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabSetBounds,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200),
      bounds: z
        .object({
          x: z.number().finite(),
          y: z.number().finite(),
          width: z.number().finite(),
          height: z.number().finite()
        })
        .nullable()
    }),
    (_event, input) => {
      browserService.setEmbeddedTabBounds(input.taskId, input.tabId, input.bounds)
    }
  )
  handleValidated(
    IPC.browserTabNavigate,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200),
      url: z
        .string()
        .max(4096)
        .refine((raw) => {
          try {
            const parsed = new URL(raw)
            return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          } catch {
            return false
          }
        }, 'Only http:// and https:// URLs are allowed')
    }),
    (_event, input) => browserService.navigateEmbeddedTab(input.taskId, input.tabId, input.url)
  )
  handleValidated(
    IPC.browserTabBack,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.embeddedTabBack(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabForward,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.embeddedTabForward(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabReload,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.embeddedTabReload(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabStop,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.stopEmbeddedTab(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabFind,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200),
      text: z.string().max(200),
      forward: z.boolean().optional()
    }),
    (_event, input) =>
      browserService.findInEmbeddedTab(input.taskId, input.tabId, input.text, input.forward ?? true)
  )
  handleValidated(
    IPC.browserTabZoom,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200),
      level: z.number().finite().min(-4).max(4)
    }),
    (_event, input) => browserService.setEmbeddedTabZoom(input.taskId, input.tabId, input.level)
  )
  handleValidated(
    IPC.browserTabDuplicate,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.duplicateEmbeddedTab(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserTabReopen,
    z.object({ taskId: z.string().min(1).max(200) }),
    (_event, input) => browserService.reopenClosedTab(input.taskId)
  )
  handleValidated(
    IPC.browserTabPrint,
    z.object({
      taskId: z.string().min(1).max(200),
      tabId: z.string().min(1).max(200)
    }),
    (_event, input) => browserService.printEmbeddedTab(input.taskId, input.tabId)
  )
  handleValidated(
    IPC.browserBrowsingClear,
    z.object({ taskId: z.string().min(1).max(200).optional() }),
    async (_event, input) => {
      await browserService.clearBrowsingData(input.taskId)
    }
  )
  /* Mission Control operations: the same governed services the tools use,
     acted on directly from the dashboard cards. Every input is zod-parsed
     here; the services re-validate their own invariants. */
  handleValidated(
    IPC.enterpriseRunPause,
    z.object({
      runId: z.string().min(1).max(200),
      reason: z.string().max(500).optional()
    }),
    (_event, input) => runControl.pause(input.runId, input.reason)
  )
  handleValidated(
    IPC.enterpriseRunResume,
    z.object({ runId: z.string().min(1).max(200) }),
    (_event, input) => runControl.resume(input.runId)
  )
  handleValidated(
    IPC.enterpriseBudgetSet,
    z.object({
      scopeKind: z.enum(['company', 'agent', 'project']),
      scopeId: z.string().trim().min(1).max(200),
      limitUsd: z.number().nonnegative().finite()
    }),
    (_event, input) => {
      wakeQueue.setBudget(input.scopeKind, input.scopeId, input.limitUsd)
      return wakeQueue.assessment(input.scopeKind, input.scopeId)
    }
  )
  handleValidated(
    IPC.enterpriseIncidentResolve,
    z.object({
      id: z.string().min(1).max(200),
      approver: z.string().trim().min(1).max(200),
      raiseLimitUsd: z.number().nonnegative().finite().optional(),
      note: z.string().max(2000).optional()
    }),
    (_event, input) =>
      budgetIncidents.resolveIncident(input.id, {
        approver: input.approver,
        ...(input.raiseLimitUsd !== undefined ? { raiseLimitUsd: input.raiseLimitUsd } : {}),
        ...(input.note ? { note: input.note } : {})
      })
  )
  handleValidated(
    IPC.enterpriseGrantRevoke,
    z.object({ grantId: z.string().min(1).max(200) }),
    (_event, input) => ({ revoked: agentIam.revokeGrant(input.grantId) })
  )
  handleValidated(
    IPC.enterpriseComputeProbe,
    z.object({ id: z.string().min(1).max(200) }),
    (_event, input) => computeDrivers.probe(input.id)
  )
  /* Computer takeover: the same state machine the agent tools gate on.
     request is the operator-initiated entry (the agent requests through
     its computer_handoff tool); take/release are the banner's buttons. */
  const handoffScope = z.object({ scope: z.string().trim().min(1).max(200).optional() })
  handleValidated(IPC.computerHandoffStatus, handoffScope, (_event, input) =>
    computerHandoff.status(input.scope)
  )
  handleValidated(
    IPC.computerHandoffRequest,
    z.object({
      scope: z.string().trim().min(1).max(200).optional(),
      reason: z.string().trim().min(1).max(500),
      requestedBy: z.string().trim().min(1).max(200).optional(),
      ttlMs: z.number().int().min(1000).max(3_600_000).optional()
    }),
    (_event, input) => {
      computerHandoff.request({
        ...(input.scope ? { scope: input.scope } : {}),
        reason: input.reason,
        ...(input.requestedBy ? { requestedBy: input.requestedBy } : {}),
        ...(input.ttlMs !== undefined ? { ttlMs: input.ttlMs } : {})
      })
      return computerHandoff.status(input.scope)
    }
  )
  handleValidated(
    IPC.computerHandoffTake,
    z.object({
      scope: z.string().trim().min(1).max(200).optional(),
      by: z.string().trim().min(1).max(200).optional()
    }),
    (_event, input) => {
      computerHandoff.take({
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.by ? { by: input.by } : {})
      })
      return computerHandoff.status(input.scope)
    }
  )
  handleValidated(
    IPC.computerHandoffRelease,
    z.object({
      scope: z.string().trim().min(1).max(200).optional(),
      reason: z.string().trim().min(1).max(500).optional()
    }),
    (_event, input) => {
      computerHandoff.release({
        ...(input.scope ? { scope: input.scope } : {}),
        ...(input.reason ? { reason: input.reason } : {})
      })
      return computerHandoff.status(input.scope)
    }
  )
  /* Proceeder: the voice/screen loop service. Every handler resolves the one
     lazy singleton; run() itself enforces blocker -> safety gate -> confirmer
     (deny-by-default when no UI confirmer is wired). */
  handleValidated(
    IPC.proceederRun,
    z.object({
      task: z.string().trim().min(1).max(4000),
      mode: z.enum(['dry-run', 'background', 'drive', 'guide']).optional(),
      planner: z.string().trim().min(3).max(200).optional(),
      decider: z.string().trim().min(3).max(200).optional(),
      maxSteps: z.number().int().min(1).max(200).optional(),
      maxFrames: z.number().int().min(1).max(200).optional(),
      confirmCountdownSeconds: z.number().finite().min(0).max(120).optional()
    }),
    (_event, input) => proceederService().run(input)
  )
  handleValidated(IPC.proceederStop, Schemas.noArg, () => ({
    stopped: proceederService().stop()
  }))
  handleValidated(IPC.proceederStatus, Schemas.noArg, () => proceederService().status())
  handleValidated(
    IPC.proceederObserve,
    z.object({ saveDir: z.string().trim().min(1).max(500).optional() }).default({}),
    async (_event, input) => {
      const observed = await proceederService().observe({
        ...(input.saveDir ? { saveDir: input.saveDir } : {})
      })
      /* Frame bytes never cross IPC; the renderer gets identity + metadata
         (and a workspace-relative path when the caller asked to save). */
      return {
        frame: {
          id: observed.frame.id,
          width: observed.frame.width,
          height: observed.frame.height,
          hash: observed.frame.hash,
          takenAt: observed.frame.takenAt
        },
        windows: observed.windows,
        ...(observed.framePath ? { framePath: observed.framePath } : {})
      }
    }
  )
  handleValidated(
    IPC.proceederSetMode,
    z.object({ mode: z.enum(['dry-run', 'background', 'drive', 'guide']) }),
    async (_event, input) => {
      await proceederService().setMode(input.mode)
      return proceederService().status()
    }
  )
  handleValidated(
    IPC.proceederTranscribe,
    z.object({
      audioBase64: z.string().min(1).max(25_000_000),
      mimeType: z.string().trim().min(1).max(100)
    }),
    (_event, input) =>
      proceederService().transcribe({
        audio: new Uint8Array(Buffer.from(input.audioBase64, 'base64')),
        mimeType: input.mimeType
      })
  )
  handleValidated(
    IPC.proceederSpeak,
    z.object({ text: z.string().trim().min(1).max(4000) }),
    async (_event, input) => {
      await proceederService().speak(input.text)
      return { ok: true }
    }
  )
  handleValidated(IPC.proceederGetSettings, Schemas.noArg, () =>
    proceederService().getSettings()
  )
  handleValidated(
    IPC.proceederSetSettings,
    z.object({
      mode: z.enum(['dry-run', 'background', 'drive', 'guide']).optional(),
      plannerRef: z.string().trim().min(3).max(200).optional(),
      deciderRef: z.string().trim().max(200).optional(),
      confirmCountdownSeconds: z.number().finite().min(0).max(120).optional(),
      keyRefNames: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
      sttRef: z.string().trim().max(200).optional()
    }),
    (_event, input) => proceederService().updateSettings(input)
  )
  handleValidated(
    IPC.proceederGetJournal,
    z.object({ limit: z.number().int().min(1).max(500).optional() }).optional(),
    (_event, input) => proceederService().readJournal(input?.limit)
  )
  handleValidated(
    IPC.proceederAnswerConfirm,
    z.object({ id: z.string().trim().min(1).max(200), approved: z.boolean() }),
    (_event, input) => ({ answered: proceederService().answerConfirm(input.id, input.approved) })
  )
  /* Proceeder browser tiers: search/read stay headless; interactive opens and
     acts go to the headed window behind the service's own gates. */
  handleValidated(
    IPC.proceederBrowserSearch,
    z.object({
      query: z.string().trim().min(1).max(1000),
      maxResults: z.number().int().min(1).max(20).optional()
    }),
    (_event, input) => proceederService().browserSearch(input)
  )
  handleValidated(
    IPC.proceederBrowserOpen,
    z.object({
      url: z.string().trim().min(1).max(4000),
      interactive: z.boolean().optional()
    }),
    (_event, input) =>
      proceederService().browserOpen(input.url, { interactive: input.interactive === true })
  )
  handleValidated(
    IPC.proceederBrowserAct,
    z.object({
      ref: z.string().trim().min(1).max(64).optional(),
      action: z.enum(['click', 'fill', 'submit', 'press']).optional(),
      value: z.string().max(4000).optional(),
      key: z.string().trim().min(1).max(64).optional(),
      actions: z
        .array(
          z.object({
            action: z.enum(['click', 'fill', 'submit', 'press']),
            ref: z.string().trim().min(1).max(64).optional(),
            value: z.string().max(4000).optional(),
            key: z.string().trim().min(1).max(64).optional()
          })
        )
        .min(1)
        .max(20)
        .optional()
    }),
    (_event, input) => proceederService().browserAct(input)
  )
  handleValidated(
    IPC.proceederBrowserVerifyAuth,
    z.object({ marker: z.string().trim().min(1).max(500) }),
    (_event, input) => proceederService().browserVerifyAuth(input.marker)
  )
  handleValidated(
    IPC.teammateHandoffCreate,
    z.object({
      fromTeammateId: z.string().trim().min(1).max(200),
      toTeammateId: z.string().trim().min(1).max(200),
      task: z.string().trim().min(1).max(4000),
      payload: z.unknown().optional()
    }),
    (_event, input) => teammateRoutines.handoff(input)
  )
  handleValidated(
    IPC.teammateHandoffsList,
    z
      .object({
        teammateId: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(1000).optional()
      })
      .default({}),
    (_event, input) => teammateRoutines.listHandoffs(input)
  )
  /* Coworkers: the real registry bridge behind the Agents page. Creation
     resolves the Engine and records its toolbelt and approval posture; an
     update goes through the registry's own update methods and can never
     move the coworker to another Engine. */
  handleValidated(IPC.teammateCreate, Schemas.teammateCreate, (_event, input) =>
    createTeammateForBridge(teammateService, input)
  )
  handleValidated(IPC.teammateUpdate, Schemas.teammateUpdate, (_event, input) =>
    updateTeammateForBridge(teammateService, input)
  )
  handleValidated(IPC.teammateDelete, Schemas.teammateDelete, (_event, input) =>
    teammateService.deleteTeammate(input.id)
  )
  /* Lifecycle hooks: the own-module singleton the runtime dispatches to.
     The safety verdict is computed in the service (and re-checked here for
     a draft command); the renderer only ever displays it. */
  handleValidated(IPC.hooksList, Schemas.noArg, () => lifecycleHooks.list())
  handleValidated(
    IPC.hooksCreate,
    z.object({
      event: z.enum([
        'SessionStart',
        'UserPromptSubmit',
        'PreToolUse',
        'PostToolUse',
        'SubagentStart',
        'QueryEnd'
      ]),
      matcher: z.string().trim().max(200).optional(),
      command: z.string().trim().min(1).max(500)
    }),
    (_event, input) =>
      lifecycleHooks.create({
        event: input.event,
        ...(input.matcher ? { matcher: input.matcher } : {}),
        command: input.command
      })
  )
  handleValidated(
    IPC.hooksSetEnabled,
    z.object({
      id: z.string().min(1).max(200),
      enabled: z.boolean()
    }),
    (_event, input) => lifecycleHooks.setEnabled(input.id, input.enabled)
  )
  handleValidated(
    IPC.hooksDelete,
    z.object({ id: z.string().min(1).max(200) }),
    (_event, input) => lifecycleHooks.remove(input.id)
  )
  handleValidated(
    IPC.hooksCheck,
    z.object({ command: z.string().min(1).max(500) }),
    (_event, input) => scanHookCommand(input.command)
  )
  /* Goal graph: the same singleton the agent tools write to. Criterion ids
     are minted here — the renderer names checks, never their identities. */
  handleValidated(IPC.goalsList, Schemas.noArg, () => goalGraph.listGoals())
  handleValidated(
    IPC.goalsCreate,
    z.object({
      title: z.string().trim().min(1).max(200),
      parentGoalId: z.string().trim().min(1).max(200).optional(),
      definitionOfDone: z.string().trim().max(2000).optional(),
      maxContinuations: z.number().int().min(0).max(100).optional(),
      outcomeCriteria: z
        .array(
          z.object({
            description: z.string().trim().min(1).max(300),
            kind: z.enum(['test', 'file-exists', 'command', 'manual']),
            target: z.string().trim().min(1).max(500).optional(),
            expected: z.string().trim().min(1).max(300).optional()
          })
        )
        .max(10)
        .optional()
    }),
    (_event, input) =>
      goalGraph.createGoal({
        title: input.title,
        ...(input.parentGoalId ? { parentGoalId: input.parentGoalId } : {}),
        ...(input.definitionOfDone ? { definitionOfDone: input.definitionOfDone } : {}),
        ...(input.maxContinuations !== undefined
          ? { maxContinuations: input.maxContinuations }
          : {}),
        ...(input.outcomeCriteria?.length
          ? {
              outcomeCriteria: input.outcomeCriteria.map((criterion) => ({
                id: newId('criterion'),
                description: criterion.description,
                kind: criterion.kind,
                ...(criterion.target ? { target: criterion.target } : {}),
                ...(criterion.expected ? { expected: criterion.expected } : {})
              }))
            }
          : {})
      })
  )
  handleValidated(
    IPC.goalsGet,
    z.object({ id: z.string().trim().min(1).max(200) }),
    (_event, input) => goalGraph.getGoal(input.id)
  )
  /* The owner's desk: the lists behind the Desk page, the same ones the desk
     tools read, and the ledger of what finished jobs can show for themselves. */
  handleValidated(IPC.deskGet, Schemas.noArg, () => ownerDesk.view())
  handleValidated(IPC.deskSave, Schemas.deskSave, (_event, input) => ownerDesk.save(input))
  handleValidated(IPC.deskClose, Schemas.deskClose, (_event, input) => ownerDesk.close(input.id, input.closed))
  handleValidated(IPC.deskRemove, Schemas.deskRemove, (_event, input) => ownerDesk.remove(input.id))
  handleValidated(IPC.deskChased, Schemas.deskChased, (_event, input) =>
    ownerDesk.chased(input.ids, input.nextOn, input.taskId)
  )
  handleValidated(IPC.deskSettings, Schemas.deskSettings, (_event, input) => ownerDesk.settings(input))
  handleValidated(IPC.deskOpenFile, Schemas.noArg, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Bring in a list',
      properties: ['openFile'],
      filters: [{ name: 'Spreadsheets', extensions: ['xlsx', 'csv', 'tsv', 'txt'] }]
    })
    const path = result.canceled ? undefined : result.filePaths[0]
    return path ? ownerDesk.preview(path) : null
  })
  handleValidated(IPC.deskImportFile, Schemas.deskImportFile, (_event, input) =>
    ownerDesk.importFile(input.token, input.kind, input.mapping, input.dayOrder)
  )
  handleValidated(IPC.deskProof, Schemas.noArg, () => readProof(store))
  handleValidated(IPC.deskFinishLine, Schemas.deskFinishLine, async (_event, input) => {
    if (!store.getTask(input.taskId)) throw new Error('Task not found.')
    const goal = await goalGraph.createGoal({
      title: input.what,
      outcomeCriteria: input.checks.map((check) => ({
        id: newId('criterion'),
        description: check.what,
        kind: check.kind === 'file' ? ('file-exists' as const) : ('manual' as const),
        ...(check.kind === 'file' && check.file ? { target: check.file } : {})
      }))
    })
    await goalGraph.linkTask({ taskId: input.taskId, goalId: goal.id })
    return { goalId: goal.id }
  })
  handleValidated(IPC.deskSignoff, Schemas.deskSignoff, (_event, input) => {
    if (!store.getTask(input.taskId)) throw new Error('Task not found.')
    return ownerDesk.signoff(input.taskId, input.verdict, input.note)
  })
  /* RECOVERR: durable-execution recovery over the step journal, Run Control,
     the effect outbox and task leases. Inputs are parsed here against the
     contract in @shared/recoverr; the service re-checks its own invariants and
     refuses terminal/corrupt runs with typed errors. Resume and cancel compose
     with the runtime so the durable ledger and the live run move together. */
  handleValidated(IPC.recoverrStatus, RecoverrNoArgSchema, () => recoverr.status())
  handleValidated(IPC.recoverrList, RecoverrNoArgSchema, () => recoverr.list())
  handleValidated(IPC.recoverrRecover, RecoverrTaskInputSchema, (_event, input) =>
    recoverr.recover(input.taskId)
  )
  handleValidated(IPC.recoverrSuspend, RecoverrSuspendInputSchema, (_event, input) =>
    recoverr.suspend(input.taskId, input.until)
  )
  handleValidated(IPC.recoverrResume, RecoverrTaskInputSchema, async (_event, input) => {
    const view = await recoverr.resume(input.taskId)
    /* Continue the actual run: the durable ledger resumed first, then the
       runtime picks the task back up (its resume is a no-op while live). */
    await agentRuntime.resume(input.taskId)
    return view
  })
  handleValidated(IPC.recoverrCancel, RecoverrCancelInputSchema, async (_event, input) => {
    const view = await recoverr.cancel(input.taskId, input.reason)
    /* Cancelling the ledger does not abort an in-process run by itself;
       stop it too (no-op when the task is idle). */
    await agentRuntime.stop(input.taskId)
    return view
  })
  handleValidated(IPC.browserHistoryList, Schemas.noArg, () => browserService.listBrowserHistory())
  handleValidated(
    IPC.browserSignIns,
    z.object({ keep: z.boolean().optional(), forget: z.enum(['personal', 'work']).optional() }).strict(),
    async (_event, input) => {
      if (input.forget) await browserService.forgetSignIns(input.forget)
      if (input.keep !== undefined) setKeepsSignIns(input.keep)
      return { keep: keepsSignIns() }
    }
  )
  handleValidated(IPC.browserImportDetect, Schemas.noArg, () => detectBrowserProfiles())
  handleValidated(
    IPC.browserImportBookmarks,
    z.object({
      browserId: z.enum(['edge', 'chrome']),
      profileDir: z.string().trim().min(1).max(64)
    }),
    (_event, input) => readBookmarks(input.browserId, input.profileDir)
  )
  handleValidated(
    IPC.browserImportHistory,
    z.object({
      browserId: z.enum(['edge', 'chrome']),
      profileDir: z.string().trim().min(1).max(64),
      limit: z.number().int().min(1).max(500).optional(),
      /* omitted = every site; a list limits the import to those hosts */
      sites: z.array(z.string().trim().min(1).max(253)).max(100).optional()
    }),
    (_event, input) =>
      importBrowserHistory(input.browserId, input.profileDir, input.limit, undefined, input.sites)
  )
  handleValidated(
    IPC.browserImportSignIns,
    z.object({
      browserId: z.enum(['edge', 'chrome']),
      profileDir: z.string().trim().min(1).max(64),
      /* a browser scope: task id, optionally with a :crew: actor segment */
      scope: z
        .string()
        .trim()
        .min(1)
        .max(240)
        .regex(/^[A-Za-z0-9_:-]+$/),
      sites: z.array(z.string().trim().min(1).max(253)).max(100).optional()
    }),
    (_event, input) =>
      importBrowserSignIns(input.browserId, input.profileDir, input.scope, input.sites)
  )
  handleValidated(
    IPC.browserImportSites,
    z.object({
      browserId: z.enum(['edge', 'chrome']),
      profileDir: z.string().trim().min(1).max(64)
    }),
    (_event, input) => listImportableSites(input.browserId, input.profileDir)
  )
  handleValidated(IPC.browserHistoryClear, Schemas.noArg, () => browserService.clearBrowserHistory())
  handleValidated(IPC.browserDownloadsList, Schemas.noArg, () => browserService.listDownloads())
  handleValidated(
    IPC.browserDownloadReveal,
    z.object({ id: z.string().min(1).max(200) }),
    (_event, input) => browserService.revealDownload(input.id)
  )

  ipcMain.handle(IPC.terminalCreate, (event, input: { taskId: string; cols?: number; rows?: number; title?: string }) => {
    assertTrustedMainFrame(event)
    if (!store.getPublicSettings().allowShell) {
      throw new Error('Shell access is disabled in Settings â†’ Permissions.')
    }
    // The terminal opens in the task workspace, so an unvalidated id would let
    // the renderer name any path for the shell to start in.
    const taskId = String(input?.taskId ?? '').trim()
    if (!taskId || !store.getTask(taskId)) throw new Error('Task not found.')
    return terminalService.create(input)
  })
  handleValidated(IPC.terminalList, Schemas.ipcId, (_event, taskId) => terminalService.list(String(taskId ?? '')))
  handleValidated(IPC.terminalBuffer, Schemas.ipcId, (event, sessionId) => {
    assertTrustedMainFrame(event)
    return terminalService.buffer(String(sessionId ?? ''))
  })
  ipcMain.handle(IPC.terminalWrite, (event, sessionId: string, data: string) => {
    assertTrustedMainFrame(event)
    if (!store.getPublicSettings().allowShell) {
      throw new Error('Shell access is disabled in Settings â†’ Permissions.')
    }
    return terminalService.write(String(sessionId ?? ''), String(data ?? ''))
  })
  ipcMain.handle(IPC.terminalResize, (event, sessionId: string, cols: number, rows: number) => {
    assertTrustedMainFrame(event)
    return terminalService.resize(String(sessionId ?? ''), Number(cols), Number(rows))
  })
  handleValidated(IPC.terminalStop, Schemas.ipcId, (event, sessionId) => {
    assertTrustedMainFrame(event)
    return terminalService.stop(String(sessionId ?? ''))
  })
  handleValidated(IPC.terminalRemove, Schemas.ipcId, (event, sessionId) => {
    assertTrustedMainFrame(event)
    return terminalService.remove(String(sessionId ?? ''))
  })

  ipcMain.handle(IPC.librarySnapshot, () => getLibraryService().snapshot())
  handleValidated(IPC.libraryCollectionCreate, Schemas.ipcId, async (_event, name) => {
    await requireLocalEnterprise('tool.use', 'tool', 'library')
    const collection = await getLibraryService().createCollection(name)
    void runtimeAudit.record({
      actor: 'system',
      actorId: 'human:local',
      action: 'library.collection_created',
      outcome: 'ok',
      target: collection.id
    }).catch((error) => console.error('[audit] runtime audit write failed:', error))
    return collection
  })
  handleValidated(IPC.libraryPageCreate, Schemas.libraryPage, async (event, input) => {
    assertTrustedMainFrame(event)
    await requireLocalEnterprise('tool.use', 'tool', 'library')
    const page = await getLibraryService().createPage(input)
    void runtimeAudit.record({
      actor: 'system',
      actorId: 'human:local',
      action: 'library.page_created',
      outcome: 'ok',
      target: page.id,
      metadata: { revision: page.revision, collectionId: page.collectionId }
    }).catch((error) => console.error('[audit] runtime audit write failed:', error))
    return page
  })
  ipcMain.handle(IPC.libraryPageUpdate, async (event, id: unknown, patch: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'libraryPageUpdate.id')
    const validPatch = validateIpc(Schemas.libraryPagePatch, patch, 'libraryPageUpdate.patch')
    await requireLocalEnterprise('tool.use', 'tool', 'library')
    const page = await getLibraryService().updatePage(validId, validPatch)
    void runtimeAudit.record({
      actor: 'system',
      actorId: 'human:local',
      action: 'library.page_updated',
      outcome: 'ok',
      target: page.id,
      metadata: { revision: page.revision }
    }).catch((error) => console.error('[audit] runtime audit write failed:', error))
    return page
  })
  handleValidated(IPC.libraryPageDelete, Schemas.ipcId, async (_event, id) => {
    await requireLocalEnterprise('tool.use', 'tool', 'library')
    const deleted = await getLibraryService().deletePage(id)
    if (deleted) {
      void runtimeAudit.record({
        actor: 'system',
        actorId: 'human:local',
        action: 'library.page_deleted',
        outcome: 'ok',
        target: id
      }).catch((error) => console.error('[audit] runtime audit write failed:', error))
    }
    return deleted
  })

  ipcMain.handle(IPC.agentToolsList, () =>
    [...coworkTools, ...rookTools, ...rsiralsTools, ...promeyTools].map((tool) => ({ name: tool.name, title: ('title' in tool ? tool.title : undefined) || tool.name, description: tool.description }))
  )
  ipcMain.handle(IPC.skillsList, () => skillService.list())
  handleValidated(IPC.skillsRead, Schemas.ipcId, (_event, id) => skillService.read(id))
  handleValidated(IPC.skillsCreate, Schemas.skillDraft, (_event, draft: SkillDraft) => skillService.create(draft))
  handleValidated(IPC.skillsRemove, Schemas.ipcId, (_event, id) => skillService.remove(id))
  handleValidated(IPC.skillsImportWorkspace, Schemas.ipcId, async (event, workspacePath) => {
    assertTrustedMainFrame(event)
    const root = await resolveScanRoot(workspacePath)
    return autoSkillService.discoverAndImportWorkspaceSkills(root)
  })
  ipcMain.handle(IPC.skillsHubList, (_event, category?: string, query?: string) => {
    const registry = coworkEngineBridge.getRegistry()
    if (query && query.trim()) {
      return registry.searchSkills(query).map((res) => res.skill)
    }
    if (category && category.trim() && category !== 'all') {
      return registry.getSkillsByCategory(category)
    }
    return registry.getAllSkills()
  })
  handleValidated(IPC.skillsHubInstall, Schemas.ipcId, async (_event, skillId) => {
    const registry = coworkEngineBridge.getRegistry()
    const skill = registry.getSkill(skillId)
    if (!skill) throw new Error(`Skill ${skillId} not found in Skill Hub.`)
    const draft = {
      name: skill.name,
      description: skill.description,
      body: `# ${skill.name}\n\n${skill.description}\n\n### Tags\n${skill.tags.map((t) => `- ${t}`).join('\n')}\n\n### Modality\n${skill.modality}`
    }
    return skillService.create(draft)
  })

  ipcMain.handle(IPC.contextSpineStatus, async () =>
    contextSpine.getStatus()
  )
  ipcMain.handle(IPC.contextSpineSearch, async (event, query: unknown, sourceFilter?: unknown) => {
    assertTrustedMainFrame(event)
    const validQuery = validateIpc(Schemas.ipcQuery, query, 'contextSpineSearch.query')
    const validFilter = validateIpc(z.string().max(100).optional(), sourceFilter, 'contextSpineSearch.sourceFilter')
    return contextSpine.search(validQuery, validFilter as CorpusSource | undefined)
  })
  handleValidated(IPC.contextSpineVerify, Schemas.ipcQuery, async (_event, answerText) =>
    contextSpine.verifyAnswerEvidence(String(answerText ?? ''))
  )
  ipcMain.handle(IPC.contextSpineIndexAll, async (event, workspaceFolders?: unknown) => {
    assertTrustedMainFrame(event)
    const validFolders = validateIpc(z.array(z.string().max(4096)).max(50).optional(), workspaceFolders, 'contextSpineIndexAll.workspaceFolders')
    return contextSpine.indexAll(validFolders ?? [])
  })

  ipcMain.handle(IPC.egressGatewayStatus, async () =>
    egressGateway.getStatus()
  )
  ipcMain.handle(IPC.egressGatewayToggle, async (event, enabled: unknown) => {
    assertTrustedMainFrame(event)
    const validEnabled = validateIpc(z.boolean(), enabled, 'egressGatewayToggle.enabled')
    egressGateway.setEnabled(validEnabled)
    return egressGateway.getStatus()
  })
  ipcMain.handle(IPC.egressGatewayReceipts, async () =>
    egressGateway.getReceipts()
  )

  /* â”€â”€ Knowledge forge: the human decision, and nothing else â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
   * A distilled document becomes a skill only through the decision made here.
   * The renderer names a proposal by id and nothing more: it cannot address a
   * store key or a path, and the id is validated in this process before the
   * service sees it. There is deliberately no auto-apply and no "always
   * approve" â€” the mirror inside the service runs on this one call, once per
   * proposal, and writes through the governed ledger as a human RECOURSE write. */
  ipcMain.handle(IPC.knowledgeList, (): KnowledgeProposalView[] =>
    knowledgeProposalViews(loadKnowledgeProposals())
  )

  ipcMain.handle(
    IPC.knowledgeDecide,
    async (event, input: KnowledgeDecisionInput): Promise<KnowledgeDecideResult> => {
      assertTrustedMainFrame(event)
      const current = (): KnowledgeProposalView[] => knowledgeProposalViews(loadKnowledgeProposals())
      const id = typeof input?.id === 'string' ? input.id.trim() : ''
      if (!KNOWLEDGE_PROPOSAL_ID.test(id)) {
        return { ok: false, error: 'That is not a knowledge proposal. Nothing was decided.', proposals: current() }
      }
      const decision = input?.decision
      if (decision !== 'approve' && decision !== 'discard') {
        return { ok: false, error: 'Choose approve or discard. Nothing was decided.', proposals: current() }
      }
      await requireLocalEnterprise('approval.decide', 'approval', id)
      const result = decideKnowledgeProposal({
        id,
        decision: decision === 'approve' ? 'APPROVED' : 'REJECTED',
        /** The actor is this process's own local identity, never a renderer string. */
        by: LOCAL_OWNER_PRINCIPAL_ID
      })
      if (!result.ok) return { ok: false, error: result.error, proposals: current() }
      void runtimeAudit.record({
        actor: 'system',
        actorId: LOCAL_OWNER_PRINCIPAL_ID,
        action: decision === 'approve' ? 'knowledge.approved' : 'knowledge.discarded',
        outcome: 'ok',
        target: id,
        metadata: { mirrored: result.mirrored }
      }).catch((error) => console.error('[audit] runtime audit write failed:', error))
      return { ok: true, error: null, proposals: current() }
    }
  )

  ipcMain.handle(IPC.marketspaceList, (_event, query?: string) =>
    getMarketspace().list(typeof query === 'string' ? query : '')
  )
  handleValidated(IPC.marketspaceRead, Schemas.ipcId, (_event, id) => getMarketspace().read(String(id ?? '')))
  handleValidated(IPC.marketspaceInstall, Schemas.ipcId, (_event, id) => getMarketspace().install(String(id ?? '')))
  ipcMain.handle(IPC.marketspaceCreate, (_event, input: MarketspaceCreateInput) => {
    if (!input || typeof input !== 'object') throw new Error('A design system draft is required.')
    return getMarketspace().create(input)
  })
  handleValidated(IPC.marketspaceRemove, Schemas.ipcId, async (_event, id) => {
    await getMarketspace().remove(String(id ?? ''))
    return getMarketspace().list()
  })
  ipcMain.handle(IPC.marketspaceApply, async (event, taskId: unknown, id: unknown, overwrite?: unknown) => {
    assertTrustedMainFrame(event)
    const validTaskId = validateIpc(Schemas.ipcId, taskId, 'marketspaceApply.taskId')
    const validId = validateIpc(Schemas.ipcId, id, 'marketspaceApply.id')
    const validOverwrite = validateIpc(z.boolean().optional(), overwrite, 'marketspaceApply.overwrite')
    const task = store.getTask(validTaskId)
    if (!task) throw new Error('Task not found.')
    const workspace = ensureTaskWorkspace(task.id)
    const result = await getMarketspace().apply(validId, workspace, validOverwrite === true)
    for (const file of result.files) {
      await agentRuntime.registerArtifact(task, join(workspace, file))
    }
    return result
  })

  ipcMain.handle(IPC.memoryList, () => memoryService.list())
  handleValidated(IPC.memoryAdd, Schemas.memory, (_event, input: MemoryInput) => memoryService.add(input))
  ipcMain.handle(IPC.attendantStated, (_event, input: { category: AttendantCategory; claim: string; evidence: string[] }) =>
    attendantStore.record({ ...input, source: 'stated' })
  )
  ipcMain.handle(IPC.attendantList, () => attendantStore.get())
  handleValidated(IPC.attendantRemove, Schemas.ipcId, async (_event, id) => {
    await attendantStore.remove(String(id ?? ''))
    return attendantStore.get()
  })
  ipcMain.handle(IPC.attendantCorrect, (_event, input: { id: string; claim: string; evidence: string[] }) =>
    attendantStore.correct(String(input?.id ?? ''), {
      claim: String(input?.claim ?? ''),
      evidence: Array.isArray(input?.evidence) ? input.evidence.map((id) => String(id)) : []
    })
  )
  ipcMain.handle(IPC.attendantClearStale, () => attendantStore.clearStale())
  ipcMain.handle(IPC.attendantSetRecording, (_event, enabled: boolean) =>
    attendantStore.setRecording(enabled === true)
  )
  ipcMain.handle(IPC.handsOffStart, (_event, input: { taskId: string; objective: string; criteria?: string[] }) =>
    agentRuntime.startHandsOff(input)
  )
  handleValidated(IPC.handsOffState, Schemas.ipcId, (_event, taskId) => agentRuntime.getHandsOff(String(taskId ?? '')))
  /* The person's hand on the plan, and only on the plan: `met` is not reachable
   * from this channel, so a checkpoint still closes on the run's own evidence. */
  handleValidated(IPC.handsOffAmend, Schemas.handsOffAmend, async (event, input: HandsOffAmendInput): Promise<HandsOffGoal> => {
    assertTrustedMainFrame(event)
    const task = store.getTask(input.taskId)
    if (!task) throw new Error('Task not found.')
    if (!isHandsOffAmendment(input)) throw new Error('That is not a checkpoint edit.')
    const amended = amendHandsOffCheckpoints(task.messages, input)
    if (!amended.ok) {
      throw new Error(
        amended.refusal === 'no-goal'
          ? 'No open hands-off goal.'
          : 'That checkpoint is no longer in the list.'
      )
    }
    await store.saveTask(task)
    publishTask(task)
    return amended.record.goal
  })

  handleValidated(IPC.memoryRemove, Schemas.ipcId, (_event, id) => memoryService.remove(id))
  handleValidated(IPC.memoryImport, Schemas.ipcQuery, (_event, text) => memoryService.importText(text))
  handleValidated(IPC.memorySyncWorkspace, Schemas.ipcId, async (event, workspacePath) => {
    assertTrustedMainFrame(event)
    const root = await resolveScanRoot(workspacePath)
    return autoMemoryService.syncWorkspaceMemory(root)
  })

  ipcMain.handle(IPC.usageSummary, () => usageService.summary())

  ipcMain.handle(IPC.authStatus, () => impulseSecureAuth.getStatus())
  handleValidated(IPC.authConnect, Schemas.authConnect, (_event, input: AuthConnectInput) =>
    impulseSecureAuth.connect(input)
  )
  handleValidated(IPC.authDisconnect, Schemas.ipcId, (_event, providerId) =>
    impulseSecureAuth.disconnect(providerId)
  )

  ipcMain.handle(IPC.anydocsStatus, () => anydocsService.getStatus())
  handleValidated(IPC.anydocsScrape, Schemas.anydocsScrape, async (event, options) => {
    assertTrustedMainFrame(event)
    return anydocsService.scrapeDoc(options)
  })
  handleValidated(IPC.anydocsCrawl, Schemas.anydocsCrawl, async (event, options) => {
    assertTrustedMainFrame(event)
    // A crawl save target is an arbitrary renderer path otherwise; it gets the
    // same granted-folder boundary as every other bulk read or write.
    if (options.saveToWorkspacePath) {
      options.saveToWorkspacePath = await resolveScanRoot(options.saveToWorkspacePath)
    }
    return anydocsService.crawlDocs(options)
  })
  handleValidated(IPC.anydocsMap, Schemas.docsUrl, (_event, url) => anydocsService.mapDocs(url))

  /* ── Hidden search browser + write-only web key ─────────────────────────
   * Status is an honest EngineStatus: when the browser build is not installed
   * the engine says so and gives the install command — never faked results.
   * Search/read hand back text only, so no remote page enters the renderer DOM.
   */
  ipcMain.handle(IPC.searchBrowserStatus, () => searchBrowserStatus())
  handleValidated(IPC.searchBrowserSearch, Schemas.searchBrowserSearch, (_event, input) =>
    searchBrowserSearch(input.query, input.limit)
  )
  handleValidated(IPC.searchBrowserRead, Schemas.searchBrowserRead, (_event, input) => searchBrowserRead(input.url))

  /* ── One robust web-search door for every laptop ─────────────────────────
   * The router owns the carrier chain: the search browser when it is installed,
   * otherwise a plain guarded HTTP request. Both need no API key and no install.
   * This handler exposes the router — never the raw search-browser call — merges
   * its honest `route()` report, and keeps a total failure off the IPC wire as a
   * same-shape result with empty results, carrier 'none' and a plain note. The
   * real error is logged main-side only.
   */
  handleValidated(IPC.webSearch, Schemas.webSearch, async (_event, input) => {
    try {
      const outcome = await stealthSearchRouter.search(input.query, input.limit)
      const route = stealthSearchRouter.route()
      return { ...outcome, carrier: route.carrier, note: route.note }
    } catch (error) {
      console.error('[webSearch] every carrier failed:', error)
      return {
        query: input.query,
        results: [],
        sourceEngine: 'unavailable',
        carrier: 'none' as const,
        note: 'Web search is unavailable right now. Please try again in a moment.',
        durationMs: 0,
        stealthEvaded: false
      }
    }
  })

  handleValidated(IPC.anydocsSetApiKey, Schemas.anydocsSetApiKey, async (_event, input) => {
    if (input.key) {
      // Save the secret to the OS vault, then unlock the API engine in memory.
      // The vault summary (which previews the last four characters) is discarded
      // on purpose: only hasApiKey ever crosses back to the renderer.
      await vaultService.saveApiKey({
        provider: WEB_FETCH_VAULT_PROVIDER,
        key: input.key,
        label: 'Web fetch / crawl'
      })
      anydocsService.setApiKey(input.key)
    } else {
      anydocsService.setApiKey(undefined)
    }
    return { hasApiKey: anydocsService.getStatus().hasApiKey }
  })

  ipcMain.handle(IPC.connectorsState, (_event, refresh?: boolean) =>
    connectorsManager.getState(Boolean(refresh))
  )
  handleValidated(IPC.connectorsSave, Schemas.connectors, async (_event, input: ConnectorsInput) => {
    await store.saveConnectors(input)
    connectorsManager.invalidate()
    return connectorsManager.getState(true)
  })
  handleValidated(IPC.connectorsConnect, Schemas.ipcId, async (_event, toolkit) => {
    const started = await connectorsManager.connect(toolkit)
    /* the real browser, where the person's own logins and password manager are */
    await shell.openExternal(started.redirectUrl)
    return started
  })
  handleValidated(IPC.connectorsDisconnect, Schemas.ipcId, (_event, toolkit) =>
    connectorsManager.disconnect(toolkit)
  )

  ipcMain.handle(IPC.channelState, () => channelService.getState())
  handleValidated(IPC.channelUpsert, Schemas.channel, (_event, input: ChannelInput) =>
    channelService.upsert(input)
  )
  handleValidated(IPC.channelRemove, Schemas.ipcId, (_event, id) => channelService.remove(id))
  ipcMain.handle(IPC.channelRestart, () => channelService.restart())

  /* F-07: boolean-only webhook token verification. Two positional arguments are
   * validated by the boundary through `IPC_ARG_SCHEMAS[channelTestWebhook]`, so
   * this is a raw `ipcMain.handle` rather than `handleValidated` (which forwards
   * only one parsed value). The decrypted secret never crosses this door; the
   * store compares the candidate in constant time and returns a boolean. */
  ipcMain.handle(IPC.channelTestWebhook, (_event, id: unknown, candidate: unknown) =>
    store.testWebhookToken(String(id), String(candidate))
  )

  /* Channels page: pairing decisions, the bounded decision tail, and an
     operator test send. Every payload is one bounded object parsed here. */
  const channelPairingApprovePayload = z.object({
    channelId: z.string().trim().min(1).max(200),
    code: z.string().trim().min(1).max(64)
  })
  const channelPairingRejectPayload = z.object({
    channelId: z.string().trim().min(1).max(200),
    senderKey: z.string().trim().min(1).max(200)
  })
  const channelAuditPayload = z.object({
    limit: z.number().int().min(1).max(200).optional()
  })
  const channelSendTestPayload = z.object({
    channelId: z.string().trim().min(1).max(200),
    text: z.string().trim().min(1).max(4_000),
    to: z.string().trim().min(1).max(64).optional()
  })

  handleValidated(IPC.channelApprovePairing, channelPairingApprovePayload, (_event, input) =>
    channelService.approvePairing(input.channelId, input.code)
  )
  handleValidated(IPC.channelRejectPairing, channelPairingRejectPayload, async (_event, input) =>
    channelService.rejectPairing(input.channelId, input.senderKey)
  )
  handleValidated(IPC.channelAuditTrail, channelAuditPayload, (_event, input) => {
    const entries = channelService.auditTrail()
    return input.limit ? entries.slice(-input.limit) : entries
  })
  handleValidated(IPC.channelSendTest, channelSendTestPayload, (_event, input) =>
    channelService.sendTestMessage(input)
  )

  ipcMain.handle(IPC.tableGetState, () => tableService.getState())
  tableService.workStarter = async (proposal) => {
    const task = await store.createTask({
      title: proposal.title,
      objective: `${proposal.summary}\n\nCo-signed at the table by both ${resolveAgentName(store.getPublicSettings().agentName)}s. This task is your desk's side of the joint action.`,
      mode: 'cowork',
      permissionMode: 'manual'
    })
    await agentRuntime.sendMessage({ taskId: task.id, text: task.objective })
    return task.id
  }
  ipcMain.handle(IPC.tableHost, (_event, input: TableHostInput) => tableService.hostTable(input))
  ipcMain.handle(IPC.tableJoin, (_event, input: TableJoinInput) => tableService.joinTable(input))
  handleValidated(IPC.tableSetGoal, Schemas.tableGoal, (_event, input: TableGoalInput) => tableService.setGoal(input))
  handleValidated(IPC.tablePropose, Schemas.tablePropose, (_event, input: TableProposalInput) =>
    tableService.propose(input)
  )
  handleValidated(IPC.tableTurnKey, Schemas.ipcId, (_event, proposalId) => tableService.turnKey(proposalId))
  handleValidated(IPC.tableWithdraw, Schemas.ipcId, (_event, proposalId) => tableService.withdraw(proposalId))
  handleValidated(IPC.tablePublish, Schemas.ipcId, (_event, proposalId) => tableService.publish(proposalId))
  handleValidated(IPC.tableMarkDone, Schemas.ipcId, (_event, proposalId) => tableService.markDone(proposalId))
  ipcMain.handle(IPC.tableLeave, () => tableService.leave())

  ipcMain.handle(IPC.teamPlaybookList, () => teamPlaybookService.list())
  handleValidated(IPC.teamPlaybookDelete, Schemas.ipcId, (_event, id) => teamPlaybookService.delete(id))
  ipcMain.handle(IPC.teamPlaybookSnapshot, (_event, input) => teamPlaybookService.snapshotSession(input))
  ipcMain.handle(IPC.teamPlaybookInstantiate, (_event, input) => teamPlaybookService.instantiate(input))

  ipcMain.handle(IPC.proofOfWorkList, (_event, teamSessionId?: string) => proofOfWorkService.listProofs(teamSessionId))
  handleValidated(IPC.proofOfWorkExportCertificate, Schemas.proofOfWorkExport, async (_event, input) => {
    if (!input.outputPath) return proofOfWorkService.exportCertificate(input)
    /* The renderer may name a file, never a location: the path is resolved
     * inside the task workspace (lexically and by real path) before write. */
    if (!input.taskId) {
      throw new Error('A taskId is required when exporting the certificate to a file.')
    }
    if (!store.getTask(input.taskId)) throw new Error('Task not found.')
    const outputPath = await resolveSafePath([taskWorkspace(input.taskId)], input.outputPath, {
      mode: 'write'
    })
    return proofOfWorkService.exportCertificate({ ...input, outputPath })
  })

  ipcMain.handle(IPC.passportList, () => passportManager.listPassports())
  handleValidated(IPC.passportVerify, Schemas.ipcId, (_event, passportId) => passportManager.verifyPassport(passportId))

  ipcMain.handle(IPC.harmoniaList, (_event, status?: HarmoniaDecisionStatus) => harmoniaService.listCards(status))
  ipcMain.handle(IPC.harmoniaCreate, (_event, input) => harmoniaService.createCard(input))
  ipcMain.handle(IPC.harmoniaDecide, (_event, input) => harmoniaService.decideCard(input))

  // ROOK & Digital Worker IPC handlers
  ipcMain.handle(IPC.rookStatus, () => rookEngineBridge.getStatus())
  ipcMain.handle(IPC.rookSetPermission, (_event, mode: 'plan' | 'build' | 'yolo') => {
    rookEngineBridge.setPermissionMode(mode)
    return { activeRegime: rookEngineBridge.getPermissionMode() }
  })
  ipcMain.handle(IPC.rookListChangeRequests, () =>
    rookEngineBridge.getKernel().worker.changeRequests.listChangeRequests()
  )
  ipcMain.handle(IPC.rookReviewChangeRequest, (_event, id: string, decision: 'approved' | 'rejected') => {
    const changeRequests = rookEngineBridge.getKernel().worker.changeRequests
    const cr = changeRequests.getChangeRequest(id)
    if (!cr) throw new Error(`Change Request not found: ${id}`)
    if (cr.status === 'applied') {
      throw new Error(`Change Request ${id} was already applied and cannot be reviewed again`)
    }
    if (decision !== 'approved' && decision !== 'rejected') {
      throw new Error(`Invalid review decision '${String(decision)}': expected 'approved' or 'rejected'`)
    }
    return changeRequests.reviewChangeRequest(id, decision)
  })
  handleValidated(IPC.rookApplyChangeRequest, Schemas.ipcId, (_event, id) => {
    const changeRequests = rookEngineBridge.getKernel().worker.changeRequests
    const cr = changeRequests.getChangeRequest(id)
    if (!cr) throw new Error(`Change Request not found: ${id}`)
    /* Apply only what the merge gate proves safe. The gate reads the record the
       kernel actually returns, so missing evidence blocks instead of passing. */
    const gateDecision = evaluateGatedMerge({
      agentId: `rook:${cr.id}`,
      branchOrSlice: cr.targetBranch,
      filesChanged: cr.changedFiles,
      gates: deriveChangeRequestGates(cr)
    })
    if (!gateDecision.approved) throw new Error(gateDecision.reason)
    return changeRequests.applyChangeRequest(id)
  })
  ipcMain.handle(IPC.rookListDeliverables, () =>
    rookEngineBridge.getKernel().worker.getDeliverables()
  )


  // Promey Proactive Tandem IPC handlers
  ipcMain.handle(IPC.promeyStatus, () => promeyEngineBridge.getStatus())
  ipcMain.handle(IPC.promeyGenerateBrief, (_event, userName?: string, workspaceName?: string) =>
    promeyEngineBridge.generateMorningBrief(userName, workspaceName)
  )
  ipcMain.handle(IPC.promeyListTriage, () =>
    promeyEngineBridge.getKernel().triage.listItems()
  )
  ipcMain.handle(IPC.promeyIngestTriage, (_event, item) =>
    promeyEngineBridge.triageStream(item)
  )
  ipcMain.handle(IPC.promeyResolveTriage, (_event, id: string, note?: string) =>
    promeyEngineBridge.getKernel().triage.resolveItem(id, note)
  )
  ipcMain.handle(IPC.promeyListApprovals, () =>
    promeyEngineBridge.getKernel().approvals.listAll()
  )
  ipcMain.handle(IPC.promeySubmitApproval, (_event, id: string, decision: ApprovalDecision, note?: string) =>
    promeyEngineBridge.submitApprovalDecision(id, decision, note)
  )

  // Cowork skill catalogue
  handleValidated(IPC.coworkSearchSkills, Schemas.ipcQuery, (_event, query) =>
    coworkEngineBridge.getRegistry().searchSkills(query)
  )

  /* â”€â”€ In-Built Secure Vault & Credentials â”€â”€ */
  ipcMain.handle(IPC.vaultListLogins, () => vaultService.listLogins())
  ipcMain.handle(IPC.vaultSaveLogin, (_event, input) => vaultService.saveLogin(input))
  handleValidated(IPC.vaultDeleteLogin, Schemas.ipcId, (_event, id) => vaultService.deleteLogin(id))
  ipcMain.handle(IPC.vaultListApiKeys, () => vaultService.listApiKeys())
  ipcMain.handle(IPC.vaultSaveApiKey, (_event, input) => vaultService.saveApiKey(input))
  handleValidated(IPC.vaultDeleteApiKey, Schemas.ipcId, (_event, id) => vaultService.deleteApiKey(id))

  /* â”€â”€ Work Discovery & Decision Cards (Agency Engine) â”€â”€ */
  ipcMain.handle(IPC.workDiscoveryScan, async (event, targetPath?: unknown) => {
    assertTrustedMainFrame(event)
    const validTargetPath = validateIpc(z.string().max(4096).optional(), targetPath, 'workDiscoveryScan.targetPath')
    /* No implicit root. The scan is confined to folders the person granted, and
     * the process working directory is not one of them â€” a shortcut can start
     * the app in System32. An absent target is a question, not a licence to
     * scan whatever the launch directory happens to be (audit C006). */
    if (!validTargetPath) throw new Error('Choose a folder to scan.')
    const root = await resolveScanRoot(validTargetPath)
    return workDiscoveryService.scanWorkspace(root, await grantedScanRoots())
  })
  ipcMain.handle(IPC.workDiscoveryList, (_event, filterStatus?: WorkCardStatus) =>
    workDiscoveryService.listCards(filterStatus)
  )
  ipcMain.handle(IPC.workDiscoveryDecide, (event, id: unknown, decision: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'workDiscoveryDecide.id')
    const validDecision = validateIpc(z.enum(['approved', 'dismissed']), decision, 'workDiscoveryDecide.decision')
    return workDiscoveryService.decide(validId, validDecision)
  })

  /* â”€â”€ Proactive mode: the watcher, its findings, and acting on them â”€â”€â”€â”€â”€â”€â”€
   * Registered here because `registerIpc()` is the one moment the app is both
   * past its own start-up and guaranteed to run: `src/main/index.ts` is where
   * the other long-lived services start, and the watcher attaches to the
   * heartbeat the same way. */
  proactiveService.attach()
  attachProactiveEngine()

  ipcMain.handle(IPC.proactiveList, async (event) => {
    assertTrustedMainFrame(event)
    return proactiveService.list()
  })
  ipcMain.handle(IPC.proactiveRefresh, async (event) => {
    assertTrustedMainFrame(event)
    return proactiveService.refresh()
  })
  ipcMain.handle(IPC.proactiveDismiss, async (event, id: unknown, reason?: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'proactiveDismiss.id')
    const validReason = validateIpc(
      z.enum(['not_useful', 'noisy', 'wrong', 'later']).optional(),
      reason,
      'proactiveDismiss.reason'
    )
    return proactiveService.dismiss(validId, validReason)
  })
  handleValidated(IPC.proactiveRestore, Schemas.ipcId, async (event, id) => {
    assertTrustedMainFrame(event)
    return proactiveService.restore(String(id ?? ''))
  })
  handleValidated(IPC.proactiveAct, Schemas.ipcId, async (event, id) => {
    assertTrustedMainFrame(event)
    return proactiveService.actNow(String(id ?? ''))
  })
  ipcMain.handle(IPC.proactiveSetConfig, async (event, patch: unknown) => {
    assertTrustedMainFrame(event)
    const validPatch = validateIpc(Schemas.proactiveConfig.partial(), patch, 'proactiveSetConfig.patch')
    return proactiveService.setConfig(validPatch)
  })

  /* Engine facade doors (src/main/services/proactiveService.ts). */
  ipcMain.handle(IPC.proactiveSetLevel, async (event, level: unknown) => {
    assertTrustedMainFrame(event)
    const validLevel = validateIpc(z.enum(['off', 'balanced', 'high']), level, 'proactiveSetLevel.level')
    return proactiveService.setLevel(validLevel)
  })
  ipcMain.handle(IPC.proactiveQuietSet, async (event, quiet: unknown) => {
    assertTrustedMainFrame(event)
    const QuietHoursSchema = z.object({
      start: z.number().int().min(0).max(23),
      end: z.number().int().min(0).max(23)
    }).nullable()
    const validQuiet = validateIpc(QuietHoursSchema, quiet, 'proactiveQuietSet.quiet')
    return proactiveService.setQuietHours(validQuiet)
  })
  ipcMain.handle(IPC.proactiveBudgetSet, async (event, limit: unknown) => {
    assertTrustedMainFrame(event)
    const validLimit = validateIpc(z.number().int().min(0).max(50).nullable(), limit, 'proactiveBudgetSet.limit')
    return proactiveService.setBudgetPerDay(validLimit)
  })
  ipcMain.handle(IPC.proactivePending, async (event) => {
    assertTrustedMainFrame(event)
    return proactiveService.getPendingInsights()
  })
  ipcMain.handle(IPC.proactiveLog, async (event, limit?: unknown) => {
    assertTrustedMainFrame(event)
    const validLimit = validateIpc(z.number().int().positive().max(10_000).optional(), limit, 'proactiveLog.limit')
    return proactiveService.activityLog(validLimit ?? 100)
  })

  /* ── Proactive loop: the standing-watch engine ─────────────────────────────
   * Same profile-local posture as the watcher above, but the loop's state is
   * its own document (proactive-loop/state.json): watches, initiatives,
   * nudges, heartbeat counters and the cadence fired-set. Timers are never
   * started here; a beat or a cadence pass is an explicit door. */
  const ProactiveLoopSignalKindSchema = z.enum([
    'task_aging',
    'goal_at_risk',
    'kpi_gap',
    'channel_mention',
    'file_changed',
    'cadence_event',
    'inbox_idle',
    'handoff_stalled',
    'budget_pressure'
  ])
  const ProactiveLoopInitiativeStatusSchema = z.enum([
    'candidate',
    'triaged',
    'drafted',
    'dispatched',
    'observed',
    'settled',
    'parked',
    'dismissed'
  ])
  const ProactiveLoopCadenceKindSchema = z.enum([
    'daily_standup',
    'weekly_business_review',
    'weekly_pipeline_review',
    'monthly_board_pack',
    'monthly_finance_close',
    'quarterly_planning',
    'quarterly_security_review',
    'annual_charter_review'
  ])
  const ProactiveLoopPauseSchema = z.object({ paused: z.boolean() })
  const ProactiveLoopBeatSchema = z.object({ coworkerId: z.string().trim().min(1).max(200) })
  const ProactiveLoopWatchesListSchema = z.object({
    coworkerId: z.string().trim().min(1).max(200).optional()
  })
  const ProactiveLoopWatchCreateSchema = z.object({
    coworkerId: z.string().trim().min(1).max(200),
    label: z.string().trim().min(1).max(120),
    signalKinds: z.array(ProactiveLoopSignalKindSchema).min(1).max(9),
    disposition: z.enum(['draft_initiative', 'message_owner', 'surface_only']),
    cooldownMinutes: z.number().int().min(1).max(10_080),
    maxPerDay: z.number().int().min(1).max(50),
    severityFloor: z.number().min(0).max(1)
  })
  const ProactiveLoopWatchesSetEnabledSchema = z.object({
    watchId: z.string().trim().min(1).max(200),
    enabled: z.boolean()
  })
  const ProactiveLoopInitiativesListSchema = z.object({
    status: ProactiveLoopInitiativeStatusSchema.optional(),
    coworkerId: z.string().trim().min(1).max(200).optional()
  })
  const ProactiveLoopDispatchSchema = z.object({
    initiativeId: z.string().trim().min(1).max(200),
    runId: z.string().trim().min(1).max(200),
    estimatedCostMicros: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
  })
  const ProactiveLoopSettleSchema = z.object({
    initiativeId: z.string().trim().min(1).max(200),
    outcome: z.string().trim().min(1).max(4000)
  })
  const ProactiveLoopNudgesListSchema = z.object({
    ownerId: z.string().trim().min(1).max(200).optional()
  })
  const ProactiveLoopNudgeResolveSchema = z.object({
    nudgeId: z.string().trim().min(1).max(200),
    resolution: z.enum(['delivered', 'cancelled', 'superseded'])
  })
  const ProactiveLoopCadenceSchema = z.object({
    kind: ProactiveLoopCadenceKindSchema,
    on: z.enum(['daily', 'weekly', 'monthly', 'quarterly']),
    hourUtc: z.number().int().min(0).max(23),
    chairId: z.string().trim().min(1).max(200),
    attendeeIds: z.array(z.string().trim().min(1).max(200)).max(500),
    agenda: z.array(z.string().max(2000)).max(100),
    skipAfterHours: z.number().int().min(0).max(10_000)
  })
  const ProactiveLoopCadenceInstallSchema = z.object({
    definitions: z.array(ProactiveLoopCadenceSchema).max(200)
  })

  handleValidated(IPC.proactiveLoopOverview, Schemas.noArg, async () => proactiveLoop.overview())
  handleValidated(IPC.proactiveLoopPause, ProactiveLoopPauseSchema, async (_event, input) => {
    await proactiveLoop.setPaused(input.paused)
    return { paused: await proactiveLoop.paused() }
  })
  handleValidated(IPC.proactiveLoopBeat, ProactiveLoopBeatSchema, async (_event, input) => {
    const brief = await proactiveLoop.beatOnce(input.coworkerId)
    return {
      coworkerId: brief.coworkerId,
      cycle: brief.cycle,
      startedAt: brief.startedAt,
      scored: brief.scored,
      decision: brief.decision,
      initiativeId: brief.initiativeId,
      quiet: brief.quiet
    }
  })
  handleValidated(IPC.proactiveLoopWatchesList, ProactiveLoopWatchesListSchema, async (_event, input) =>
    (await proactiveLoop.watches.list(input.coworkerId)).map((watch) => ({
      id: watch.id,
      coworkerId: watch.coworkerId,
      label: watch.label,
      signalKinds: watch.signalKinds,
      disposition: watch.disposition,
      cooldownMinutes: watch.cooldownMinutes,
      maxPerDay: watch.maxPerDay,
      severityFloor: watch.severityFloor,
      enabled: watch.enabled,
      createdVia: watch.createdVia,
      createdAt: watch.createdAt,
      firedAt: watch.firedAt
    }))
  )
  handleValidated(IPC.proactiveLoopWatchesCreate, ProactiveLoopWatchCreateSchema, async (_event, input) => {
    const watch = await proactiveLoop.watches.create({ ...input, createdVia: 'human_edit' })
    return {
      id: watch.id,
      coworkerId: watch.coworkerId,
      label: watch.label,
      signalKinds: watch.signalKinds,
      disposition: watch.disposition,
      cooldownMinutes: watch.cooldownMinutes,
      maxPerDay: watch.maxPerDay,
      severityFloor: watch.severityFloor,
      enabled: watch.enabled,
      createdVia: watch.createdVia,
      createdAt: watch.createdAt,
      firedAt: watch.firedAt
    }
  })
  handleValidated(IPC.proactiveLoopWatchesSetEnabled, ProactiveLoopWatchesSetEnabledSchema, async (_event, input) => {
    const watch = await proactiveLoop.watches.setEnabled(input.watchId, input.enabled)
    return {
      id: watch.id,
      coworkerId: watch.coworkerId,
      label: watch.label,
      signalKinds: watch.signalKinds,
      disposition: watch.disposition,
      cooldownMinutes: watch.cooldownMinutes,
      maxPerDay: watch.maxPerDay,
      severityFloor: watch.severityFloor,
      enabled: watch.enabled,
      createdVia: watch.createdVia,
      createdAt: watch.createdAt,
      firedAt: watch.firedAt
    }
  })
  handleValidated(IPC.proactiveLoopInitiativesList, ProactiveLoopInitiativesListSchema, async (_event, input) =>
    (await proactiveLoop.initiatives.list(input)).map((initiative) => ({ ...initiative }))
  )
  handleValidated(IPC.proactiveLoopInitiativesDispatch, ProactiveLoopDispatchSchema, async (_event, input) => {
    const initiative = await proactiveLoop.initiatives.dispatch(input)
    return { ...initiative }
  })
  handleValidated(IPC.proactiveLoopInitiativesSettle, ProactiveLoopSettleSchema, async (_event, input) => {
    const initiative = await proactiveLoop.initiatives.settle(input.initiativeId, input.outcome)
    return { ...initiative }
  })
  handleValidated(IPC.proactiveLoopNudgesList, ProactiveLoopNudgesListSchema, async (_event, input) =>
    (await proactiveLoop.nudges.openList(input.ownerId)).map((nudge) => ({ ...nudge }))
  )
  handleValidated(IPC.proactiveLoopNudgesResolve, ProactiveLoopNudgeResolveSchema, async (_event, input) => {
    const nudge = await proactiveLoop.nudges.resolve(input.nudgeId, input.resolution)
    return { ...nudge }
  })
  handleValidated(IPC.proactiveLoopCadenceInstall, ProactiveLoopCadenceInstallSchema, async (_event, input) => {
    proactiveLoop.installCadence(input.definitions)
    return { installed: input.definitions.length }
  })
  handleValidated(IPC.proactiveLoopCadencePass, Schemas.noArg, async () => proactiveLoop.cadencePass())

  /* ── Company template: charter, atlas, operating rhythm, roster ──────────
   * Read-only data plus the bootstrap lifecycle. Bootstrap hires the roster
   * onto the teammate registry, so it is a deliberate human act; dismantle
   * terminates those seats and clears the assignment map. */
  handleValidated(IPC.companyCharter, Schemas.noArg, async () => ({
    ...COMPANY_CHARTER,
    digest: charterDigest(COMPANY_CHARTER)
  }))
  handleValidated(IPC.companyDepartments, Schemas.noArg, async () => [...DEPARTMENTS])
  handleValidated(IPC.companyOperatingSystem, Schemas.noArg, async () => companyOperatingSystem())
  handleValidated(IPC.companyRoster, Schemas.noArg, async () => [...COMPANY_ROSTER])
  handleValidated(IPC.companyBootstrapStatus, Schemas.noArg, async () => {
    const state = await companyBootstrapState.read()
    return {
      templateId: state.templateId,
      bootstrappedAt: state.bootstrappedAt,
      bootstrapped: await companyBootstrapper.isBootstrapped(),
      seatCount: Object.keys(state.positionAssignments).length,
      assignments: state.positionAssignments,
      departmentGoalIds: state.departmentGoalIds,
      charterDigest: state.charterDigest,
      currentCharterDigest: charterDigest(COMPANY_CHARTER)
    }
  })
  handleValidated(IPC.companyBootstrapRun, Schemas.noArg, async () => {
    const assignments = await companyBootstrapper.bootstrap()
    return { assignments, seatCount: Object.keys(assignments).length }
  })
  handleValidated(IPC.companyDismantle, Schemas.noArg, async () => companyBootstrapper.dismantle())

  /* ── Harness kernel: status and the receipt-chain check ──────────────────
   * Metadata only: the act log carries wall/outcome names and finding counts,
   * never the content the walls judged. */
  handleValidated(IPC.harnessStatus, Schemas.noArg, async () => {
    const verify = await harnessKernel.verifyReceipts()
    const recentReceipts = await harnessKernel.receipts(50)
    const hazardReports = await harnessKernel.hazardReports()
    const checkpoints = await harnessKernel.checkpointList()
    return {
      receipts: {
        total: verify.count,
        lastSeq: recentReceipts.at(-1)?.seq ?? 0,
        verified: verify.ok,
        ...(verify.brokenAt !== undefined ? { brokenAt: verify.brokenAt } : {})
      },
      recent: recentReceipts.map((receipt) => ({
        id: receipt.id,
        seq: receipt.seq,
        tool: receipt.tool,
        risk: receipt.risk,
        wall: receipt.wall,
        outcome: receipt.outcome,
        findings: receipt.findings,
        at: receipt.at,
        ...(receipt.reason !== undefined ? { reason: receipt.reason } : {})
      })),
      hazardReports: hazardReports.length,
      checkpoints: {
        total: checkpoints.length,
        unrestored: checkpoints.filter((checkpoint) => checkpoint.restoredAt === null).length
      }
    }
  })
  handleValidated(IPC.harnessReceiptsVerify, Schemas.noArg, async () => harnessKernel.verifyReceipts())

  /* Post-quantum posture: read-only capability report for the Settings
   * surface. Pure feature detection in the main process; no renderer input. */
  ipcMain.handle(IPC.pqStatus, async (event) => {
    assertTrustedMainFrame(event)
    return pqStatus()
  })

  /* Memory engine: Retain · Recall · Reflect over the four banks in the
   * active vault. Every input is schema-validated at this boundary. */
  handleValidated(IPC.memoryEngineSnapshot, Schemas.noArg, async () => memoryEngine.snapshot())
  handleValidated(IPC.memoryEngineRecall, Schemas.memoryEngineRecall, async (_event, input) =>
    memoryEngine.recall(input.query, { banks: input.bank ? [input.bank] : undefined, tokenBudget: input.tokenBudget })
  )
  handleValidated(IPC.memoryEngineForget, Schemas.memoryEngineForget, async (_event, input) =>
    memoryEngine.forget(input.id)
  )
  handleValidated(IPC.memoryEngineWipe, Schemas.memoryEngineWipe, async (_event, input) =>
    memoryEngine.wipe(input.bank)
  )
  handleValidated(IPC.memoryEngineRemember, Schemas.memoryEngineRemember, async (_event, input) => {
    const bank = input.bank ?? 'personal'
    const detailed = await memoryEngine.retainFromTextDetailed(input.text, 'manual', undefined, bank)
    /* Extractable but already known (added=0, candidates>0) is a dedupe
     * hit — honor it instead of re-retaining the raw text as a duplicate. */
    if (detailed.candidates.length) return { added: detailed.added.length }
    const { added } = await memoryEngine.retain([
      {
        bank,
        type: input.type ?? 'world',
        text: input.text,
        quote: input.text,
        sourceKind: 'manual',
        confidence: input.type === 'opinion' ? 0.85 : undefined
      }
    ])
    return { added: added.length }
  })
  handleValidated(IPC.memoryEngineReflect, Schemas.memoryEngineReflect, async (_event, input) =>
    memoryEngine.reflect(input.question, { banks: input.bank ? [input.bank] : undefined })
  )
  handleValidated(IPC.memoryEngineBuildModel, Schemas.memoryEngineBuildModel, async (_event, input) =>
    memoryEngine.buildMentalModel(input.bank)
  )
  handleValidated(IPC.memoryEngineAddFact, Schemas.memoryEngineAddFact, async (_event, input) =>
    memoryEngine.addManualFact(input)
  )
  handleValidated(IPC.memoryEngineUpdateFact, Schemas.memoryEngineUpdateFact, async (_event, input) =>
    memoryEngine.updateFact(input.id, input.text)
  )

  /* Secured Memory: the password-locked credential vault. Every entry view
   * the service returns is secret-free by type; the passwords and entry
   * secrets go in as write-only inputs and never come back out. */
  handleValidated(IPC.secureMemoryStatus, Schemas.noArg, async () => secureMemory.status())
  handleValidated(IPC.secureMemoryInit, Schemas.secureMemoryPassword, async (_event, input) =>
    secureMemory.init(input.password)
  )
  handleValidated(IPC.secureMemoryUnlock, Schemas.secureMemoryPassword, async (_event, input) =>
    secureMemory.unlock(input.password)
  )
  handleValidated(IPC.secureMemoryLock, Schemas.noArg, async () => secureMemory.lock())
  handleValidated(IPC.secureMemoryList, Schemas.noArg, async () => secureMemory.list())
  handleValidated(IPC.secureMemoryAdd, Schemas.secureMemoryAdd, async (_event, input) =>
    secureMemory.add(input)
  )
  handleValidated(IPC.secureMemoryUpdate, Schemas.secureMemoryUpdate, async (_event, input) =>
    secureMemory.update(input)
  )
  handleValidated(IPC.secureMemoryDelete, Schemas.secureMemoryDelete, async (_event, input) =>
    secureMemory.remove(input.id)
  )

  /* Permission rules: the person's own allow/ask/deny patterns. Renderer
   * edits only (trusted frame + schema); the governed path reads the store. */
  ipcMain.handle(IPC.permissionsRulesList, async (event) => {
    assertTrustedMainFrame(event)
    await permissionRulesStore.ensureLoaded()
    return permissionRulesStore.list()
  })
  ipcMain.handle(IPC.permissionsRulesAdd, async (event, input: unknown) => {
    assertTrustedMainFrame(event)
    const valid = validateIpc(Schemas.permissionRuleAdd, input, 'permissionsRulesAdd.input')
    return permissionRulesStore.add(valid)
  })
  ipcMain.handle(IPC.permissionsRulesRemove, async (event, id: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'permissionsRulesRemove.id')
    return permissionRulesStore.remove(String(validId))
  })

  /* Long-horizon missions: durable goals executed as checkpointed steps. */
  ipcMain.handle(IPC.horizonMissionCreate, async (event, input: unknown) => {
    assertTrustedMainFrame(event)
    const valid = validateIpc(Schemas.horizonMissionCreate, input, 'horizonMissionCreate.input')
    return horizonService.createAndRun(valid)
  })
  ipcMain.handle(IPC.horizonMissionList, async (event) => {
    assertTrustedMainFrame(event)
    await horizonService.missions.ensureLoaded()
    return horizonService.missions.list()
  })
  ipcMain.handle(IPC.horizonMissionGet, async (event, id: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'horizonMissionGet.id')
    await horizonService.missions.ensureLoaded()
    return horizonService.missions.get(String(validId))
  })
  ipcMain.handle(IPC.horizonMissionCancel, async (event, id: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'horizonMissionCancel.id')
    return horizonService.cancel(String(validId))
  })
  ipcMain.handle(IPC.horizonMissionResume, async (event, id: unknown) => {
    assertTrustedMainFrame(event)
    const validId = validateIpc(Schemas.ipcId, id, 'horizonMissionResume.id')
    return horizonService.resume(String(validId))
  })
  void horizonService.attach().catch((error) =>
    console.warn('[horizon] attach failed:', error instanceof Error ? error.message : String(error))
  )
  ipcMain.handle(IPC.proactiveActiveSelfState, async (event) => {
    assertTrustedMainFrame(event)
    const activeSelf = proactiveService.getActiveSelf()
    return {
      rings: activeSelf.getRings().getState(),
      ghostCount: activeSelf.getGhostLedger().getAllEntries().length,
      stagedArtifacts: activeSelf.getStagedArtifacts()
    }
  })
  ipcMain.handle(IPC.proactiveActiveSelfSlowTide, async (event) => {
    assertTrustedMainFrame(event)
    return proactiveService.getActiveSelf().runSlowTide()
  })

  /* â”€â”€ Nomos Policy Simulator â”€â”€ */
  handleValidated(IPC.policySimulate, Schemas.policySimulate, async (_event, input) => {
    const root = getPaths().root
    const journalFile = join(root, 'nomos', 'governance.jsonl')
    const records = existsSync(journalFile) ? await readRecordedActions(journalFile) : []
    const agentCatalog = [
      { name: 'fs.read', sideEffect: 'read', risk: 'low', approval: 'never' },
      { name: 'fs.write', sideEffect: 'write', risk: 'medium', approval: 'policy' },
      { name: 'shell.exec', sideEffect: 'execute', risk: 'high', approval: 'always' }
    ] as const
    const profiles = profilesFromTools(agentCatalog)
    const result = simulatePolicy({
      label: 'Policy simulation trial',
      records,
      profiles,
      /* The renderer sends records, not functions: compile them into real rules
       * here, where a malformed one throws and the pane reports it, rather than
       * a cast that would crash the replay the first time a verdict was asked
       * for. The hard four run before any candidate rule either way. */
      candidateRules: input.candidateRules ? candidateRulesFromRecords(input.candidateRules) : undefined,
      candidateMode: permissionModeFromValue(input.candidateMode, 'candidateMode'),
      activeMode: permissionModeFromValue(input.activeMode, 'activeMode'),
      agents: {
        captain: { scopes: ['fs.read', 'fs.write', 'shell.exec', 'tool.other'] }
      }
    })
    const summary = summarizeReplay(result)
    /* A view, not the simulator's own result: the renderer needs the verdict
     * counts and the flips, not identity registries it would then be coupled to. */
    return {
      recorded: result.replay.length,
      active: summary.active,
      candidate: summary.candidate,
      changed: result.changed.map((flip) => ({
        actionId: flip.actionId,
        tool: flip.tool,
        agentId: flip.agentId,
        before: flip.before,
        after: flip.after,
        activeRule: flip.activeRule,
        candidateRule: flip.candidateRule
      })),
      unprofiled: summary.unprofiled,
      hardRulesKept: result.hardRulesKept
    } satisfies PolicySimulateView
  })

  /* â”€â”€ Marketplace Extensions (H-Engine Plugin Catalog) â”€â”€ */
  ipcMain.handle(IPC.marketplaceCatalog, () => marketplaceService.loadCatalog())
  /* Installing a plugin persists it AND activates the MCP servers its apps
     declare (when their credentials are all supplied), so "Installed" means
     the plugin's tools actually became reachable. Uninstalling removes the
     namespaced servers it added. */
  ipcMain.handle(
    IPC.marketplaceInstall,
    async (_event, slug: string, config?: Record<string, string>) => {
      const ok = await marketplaceService.installPlugin(slug, config)
      if (ok) await activatePluginServers(slug, config ?? {})
      return ok
    }
  )
  handleValidated(IPC.marketplaceUninstall, Schemas.ipcId, async (_event, slug) => {
    const removed = await marketplaceService.uninstallPlugin(slug)
    if (removed) await deactivatePluginServers(slug)
    return removed
  })

  /* Ready-made agents marketplace: the shipped catalog of pre-built agents
     plus one idempotent install onto the teammate registry. Both arguments
     are schema-validated before the body runs. */
  handleValidated(IPC.marketplaceAgentsList, MarketplaceAgentListArgs, () =>
    agentMarketplace.list()
  )
  handleValidated(IPC.marketplaceAgentsInstall, MarketplaceAgentInstallArgs, (_event, id) =>
    agentMarketplace.install(id)
  )

  /* â”€â”€ 24/7 Autonomous Background Routines â”€â”€ */
  ipcMain.handle(IPC.autonomousScheduleRoutine, (_event, input) =>
    selfImpulseAutonomousEngine.scheduleRoutine(input)
  )
  ipcMain.handle(IPC.autonomousListRoutines, () => selfImpulseAutonomousEngine.listRoutines())
  handleValidated(IPC.autonomousCancelRoutine, Schemas.ipcId, (_event, id) =>
    selfImpulseAutonomousEngine.cancelRoutine(id)
  )

  /* Read-only Work engine analytics. Every argument is schema-validated
   * before the body runs; the service calls real engine functions and returns
   * sanitized views, never raw engine state. */
  handleValidated(IPC.engineKnowledgeSearch, Schemas.engineKnowledgeSearch, (_event, input) =>
    coworkAnalytics.knowledgeSearch(input)
  )
  handleValidated(IPC.engineEvaluationRuns, Schemas.engineEvaluationRuns, (_event, input) =>
    coworkAnalytics.evaluationRuns(input)
  )
  handleValidated(IPC.engineOpsReport, Schemas.engineOpsReport, () => coworkAnalytics.opsReport())
  handleValidated(IPC.engineWorkflowList, Schemas.engineWorkflowList, (_event, input) =>
    coworkAnalytics.workflowList(input)
  )
  handleValidated(IPC.engineReliabilityHealth, Schemas.engineReliabilityHealth, (_event, input) =>
    coworkAnalytics.reliabilityHealth(input)
  )
  handleValidated(IPC.engineMissionProgress, Schemas.engineMissionProgress, (_event, input) =>
    coworkAnalytics.missionProgress(input)
  )

  /* Backend settings writes consult the active engine's hidden-setting policy. */
  setSettingsEngineResolver(() => getHostOs().mode.getActiveVault())
  registerBackendIpc()
  registerCoworkIpc()
  registerCoWorkAgentIpc()
  registerAuditIpc()
  registerEnterpriseIpc()
  registerEnterpriseControlIpc()
  registerSelfImpulseCoworkIpc()
  registerRsiralsIpc()

  handleTrustedValidated(IPC.osGetState, z.object({}).optional(), () => {
    const os = getHostOs()
    const vault = os.mode.getActiveVault()
    const oidcSession = os.oidc.getSession()
    return {
      vault,
      airgapped: os.egress.isAirgapped(),
      ledgerOk: os.ledger.verifyChain().ok,
      workLocked: Boolean(oidcSession?.locked),
      policyBundleId: os.mode.getEnterprisePolicy()?.bundleId ?? null,
      activeFacts: os.memory.queryActive(vault).length,
      quarantinedFacts: os.memory.queryQuarantined(vault).length,
      ledgerCount: os.ledger.getEntries(vault).length,
      workflowsCount: os.workflows.listWorkflows(vault).length,
    }
  })
  handleTrustedValidated(IPC.osSwitchVault, z.enum(['personal', 'work']), (_event, vault) =>
    switchHostVault(vault)
  )
  handleTrustedValidated(IPC.osCheckMismatch, z.string().max(16_384), (_event, text) =>
    getHostOs().mode.checkModeMismatch(text)
  )
  handleTrustedValidated(IPC.osSetAirgap, z.boolean(), (_event, enabled) => {
    const os = getHostOs()
    os.egress.setAirgap(enabled)
    os.ledger.append(os.mode.getActiveVault(), 'nhi:host:00', enabled ? 'airgap.enabled' : 'airgap.disabled', [])
    return { airgapped: os.egress.isAirgapped() }
  })
  handleTrustedValidated(
    IPC.osUnlearnSource,
    z.object({ vault: z.enum(['personal', 'work']), sourceId: z.string().min(1).max(512) }),
    (_event, input) => {
      const os = getHostOs()
      const { removed, certificate } = os.memory.unlearnBySourceWithCert(input.vault, input.sourceId)
      os.ledger.append(input.vault, 'nhi:host:00', 'memory.unlearn_by_source', [input.sourceId])
      return { removed, certificate }
    }
  )
  handleTrustedValidated(IPC.osListMemory, z.enum(['personal', 'work']).optional(), (_event, v) => {
    const os = getHostOs()
    const vault = v ?? os.mode.getActiveVault()
    return {
      vault,
      active: os.memory.queryActive(vault),
      quarantined: os.memory.queryQuarantined(vault),
    }
  })
  handleTrustedValidated(
    IPC.osLockFact,
    z.object({ factId: z.string().min(1), locked: z.boolean() }),
    (_event, input) => ({ ok: getHostOs().memory.lockFact(input.factId, input.locked) })
  )
  handleTrustedValidated(
    IPC.osPromoteQuarantine,
    z.string().min(1),
    (_event, factId) => ({ ok: getHostOs().memory.promoteFromQuarantine(factId) })
  )
  handleTrustedValidated(
    IPC.osExportAudit,
    z.object({ vault: z.enum(['personal', 'work']).optional(), format: z.enum(['otlp', 'cef', 'eu_ai_act']) }),
    (_event, input) => {
      const os = getHostOs()
      const vault = input.vault ?? os.mode.getActiveVault()
      if (input.format === 'otlp') return { format: input.format, content: os.auditExporter.exportOtlpJson(vault) }
      if (input.format === 'cef') return { format: input.format, content: os.auditExporter.exportSiemCef(vault, os.ledger) }
      return { format: input.format, content: os.auditExporter.exportEuAiActBundle(vault, os.ledger) }
    }
  )
  handleTrustedValidated(IPC.osListLedger, z.enum(['personal', 'work']).optional(), (_event, v) => {
    const os = getHostOs()
    const vault = v ?? os.mode.getActiveVault()
    return {
      vault,
      verified: os.ledger.verifyChain(),
      entries: os.ledger.getEntries(vault).slice(-50),
    }
  })
  handleTrustedValidated(IPC.osListWorkflows, z.enum(['personal', 'work']).optional(), (_event, v) => {
    const os = getHostOs()
    const vault = v ?? os.mode.getActiveVault()
    return os.workflows.listWorkflows(vault)
  })
  handleTrustedValidated(IPC.osListCowCommits, z.enum(['personal', 'work']).optional(), (_event, v) => {
    const os = getHostOs()
    const vault = v ?? os.mode.getActiveVault()
    return os.cow.listCommits(vault)
  })
  handleTrustedValidated(IPC.osRollbackCow, z.string().min(1), (_event, commitId) => {
    const os = getHostOs()
    const ok = os.cow.rollback(commitId)
    if (ok) os.ledger.append(os.mode.getActiveVault(), 'nhi:host:00', 'cow.rollback', [commitId])
    return { ok }
  })
  handleTrustedValidated(IPC.osLockWork, z.object({}).optional(), () => {
    const os = getHostOs()
    os.oidc.lockWork()
    return { workLocked: true }
  })
  handleTrustedValidated(
    IPC.osUnlockWork,
    z.object({
      jwt: z.string().min(10).optional(),
      publicKeyPem: z.string().min(10).optional(),
      issuer: z.string().min(1).optional(),
      audience: z.string().min(1).optional(),
      passcode: z.string().min(6).optional(),
    }).optional(),
    (_event, input) => {
      const os = getHostOs()
      const current = os.oidc.getSession()
      if (input?.jwt && input.publicKeyPem && input.issuer && input.audience) {
        const res = os.oidc.unlockWithVerifiedJwt(input.jwt, input.publicKeyPem, input.issuer, input.audience)
        if (!res.ok) throw new Error(res.reason ?? 'Work JWT verification failed')
        os.ledger.append('work', 'nhi:oidc:01', 'work.unlocked.jwt', [res.session?.subject ?? 'unknown'])
        return { workLocked: false }
      }
      if (!current) {
        return { workLocked: false }
      }
      const expectedLocalSecret = process.env.SI_WORK_UNLOCK_SECRET
      if (expectedLocalSecret && input?.passcode === expectedLocalSecret) {
        os.oidc.setSession({ ...current, locked: false, lastActivityAtMs: Date.now() })
        os.ledger.append('work', 'nhi:oidc:01', 'work.unlocked.passcode', [current.subject])
        return { workLocked: false }
      }
      throw new Error('Work Vault unlock requires a verified OIDC JWT or configured unlock secret')
    }
  )
  handleTrustedValidated(
    IPC.osWipeWorkVault,
    z.object({ confirm: z.literal('WIPE_WORK_VAULT') }),
    async () => {
      /* The renderer's literal proves intent, never authority - any script in
       * the window can send it. The wipe runs only after the person confirms
       * in a native dialog owned by this process. */
      const answer = await dialog.showMessageBox({
        type: 'warning',
        buttons: ['Wipe Work vault', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: 'Wipe the Work vault?',
        message: 'This permanently removes the Work vault from this device.',
        detail: 'Personal data is untouched. This cannot be undone.'
      })
      if (answer.response !== 0) return { wiped: false, cancelled: true }
      const os = getHostOs()
      const res = os.mode.selectiveEnterpriseRemoteWipe()
      os.ledger.append('personal', 'nhi:host:00', 'work.selective_wipe', ['work'])
      return { wiped: true, result: res }
    }
  )

  // Specialist Workforce (D1-D4)
  handleTrustedValidated(IPC.workforceSnapshot, z.object({}).optional(), () => workforceService().snapshot())
  handleTrustedValidated(IPC.workforceSpawn, SpawnSpecialistInputSchema, (_event, input) =>
    workforceService().spawnSpecialist(input)
  )
  handleTrustedValidated(
    IPC.workforceBindModel,
    z.object({ specialistId: z.string().min(1).max(128), binding: ModelBindingSchema }),
    (_event, input) => workforceService().bindSpecialistModel(input.specialistId, input.binding)
  )
  handleTrustedValidated(
    IPC.workforceDecompose,
    z.object({
      goal: z.string().trim().min(1).max(1000),
      compartment: CompartmentSchema,
      budgetCents: z.number().int().min(0).max(10_000_000),
      subtasks: z
        .array(
          z.object({
            title: z.string().trim().min(1).max(240),
            ownerSpecialistId: z.string().trim().min(1).max(128).optional()
          })
        )
        .max(24)
        .optional()
    }),
    (_event, input) => workforceService().decomposeMission(input)
  )
  handleTrustedValidated(
    IPC.workforceUpdateTask,
    z.object({
      taskId: z.string().min(1).max(128),
      state: DispatchTaskStateSchema,
      addSpentCents: z.number().int().min(0).max(10_000_000).optional()
    }),
    (_event, input) =>
      workforceService().updateTaskState(input.taskId, input.state, input.addSpentCents ?? 0)
  )
  handleTrustedValidated(
    IPC.workforceRelay,
    z.object({
      fromSpecialistId: z.string().min(1).max(128),
      toSpecialistId: z.string().min(1).max(128),
      missionId: z.string().min(1).max(128),
      summary: z.string().trim().min(1).max(4000)
    }),
    (_event, input) => workforceService().relayHandoff(input)
  )
  handleTrustedValidated(
    IPC.workforceKillCompartment,
    z.object({ compartment: z.enum(['work', 'personal']), paused: z.boolean() }),
    (_event, input) => workforceService().setCompartmentKillSwitch(input.compartment, input.paused)
  )
  handleTrustedValidated(IPC.workforceMorningBrief, z.object({}).optional(), async () => {
    const insights = (await proactiveService.list()).insights
    return workforceService().generateMorningBrief(insights)
  })

  // Application adapters — registry of local app runtimes (builtin engines + external CLIs)
  handleTrustedValidated(
    IPC.appAdaptersList,
    z.object({ deep: z.boolean().optional() }).optional(),
    (_event, input) => (input?.deep ? appAdapters.probeAll() : appAdapters.list())
  )
  handleTrustedValidated(
    IPC.appAdaptersProbe,
    z.object({ adapterId: z.string().trim().min(1).max(128) }),
    (_event, input) => appAdapters.probe(input.adapterId)
  )
  handleTrustedValidated(
    IPC.appAdaptersExecute,
    z.object({
      adapterId: z.string().trim().min(1).max(128),
      operation: z.string().trim().min(1).max(128),
      workspace: z.string().trim().min(1).max(4096),
      params: z.record(z.string(), z.unknown()).optional()
    }),
    (_event, input) =>
      appAdapters.execute(input.adapterId, input.operation, input.params ?? {}, { workspace: input.workspace })
  )
  handleTrustedValidated(
    IPC.appAdaptersHistory,
    z
      .object({
        adapterId: z.string().trim().min(1).max(128).optional(),
        workspace: z.string().trim().min(1).max(4096).optional(),
        limit: z.number().int().min(1).max(500).optional()
      })
      .optional(),
    (_event, input) => appAdapters.history(input ?? {})
  )
  // Resource lifecycle: open → stage → commit (revision-checked)
  handleTrustedValidated(
    IPC.appAdaptersResourceOpen,
    z.object({
      adapterId: z.string().trim().min(1).max(128),
      workspace: z.string().trim().min(1).max(4096),
      path: z.string().trim().min(1).max(1024)
    }),
    (_event, input) => appAdapters.openResource(input)
  )
  handleTrustedValidated(
    IPC.appAdaptersResourceStage,
    z.object({ draftId: z.string().trim().min(1).max(256), content: z.string().max(5 * 1024 * 1024) }),
    (_event, input) => appAdapters.stageResource(input.draftId, input.content)
  )
  handleTrustedValidated(
    IPC.appAdaptersResourceCommit,
    z.object({ draftId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.commitResource(input.draftId)
  )
  handleTrustedValidated(
    IPC.appAdaptersResourceDiscard,
    z.object({ draftId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.discardResource(input.draftId)
  )
  handleTrustedValidated(
    IPC.appAdaptersResourceList,
    z
      .object({
        adapterId: z.string().trim().min(1).max(128).optional(),
        state: z.enum(['open', 'staged', 'committed', 'discarded']).optional()
      })
      .optional(),
    (_event, input) => appAdapters.listResourceDrafts(input ?? {})
  )
  handleTrustedValidated(
    IPC.appAdaptersResourceGet,
    z.object({ draftId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.getResourceDraft(input.draftId)
  )
  // Context bundles: revisioned multi-resource sets
  handleTrustedValidated(
    IPC.appAdaptersBundleCreate,
    z.object({
      name: z.string().trim().min(1).max(80),
      workspace: z.string().trim().min(1).max(4096),
      paths: z.array(z.string().trim().min(1).max(1024)).min(1).max(50)
    }),
    (_event, input) => appAdapters.createContextBundle(input)
  )
  handleTrustedValidated(IPC.appAdaptersBundleList, z.object({}).optional(), () =>
    appAdapters.listContextBundles()
  )
  handleTrustedValidated(
    IPC.appAdaptersBundleGet,
    z.object({ bundleId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.getContextBundle(input.bundleId)
  )
  handleTrustedValidated(
    IPC.appAdaptersBundleCheck,
    z.object({ bundleId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.checkContextBundle(input.bundleId)
  )
  handleTrustedValidated(
    IPC.appAdaptersBundleDelete,
    z.object({ bundleId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.deleteContextBundle(input.bundleId)
  )
  // Application instances (tabs over adapters, optionally holding a draft)
  handleTrustedValidated(
    IPC.appAdaptersInstanceCreate,
    z.object({
      adapterId: z.string().trim().min(1).max(128),
      workspace: z.string().trim().min(1).max(4096),
      label: z.string().trim().max(80).optional(),
      path: z.string().trim().min(1).max(1024).optional()
    }),
    (_event, input) => appAdapters.createInstance(input)
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceList,
    z.object({ state: z.enum(['open', 'closed']).optional() }).optional(),
    (_event, input) => appAdapters.listInstances(input ?? {})
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceGet,
    z.object({ instanceId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.getInstance(input.instanceId)
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceActivate,
    z.object({ instanceId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.activateInstance(input.instanceId)
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceClose,
    z.object({ instanceId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.closeInstance(input.instanceId)
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceStage,
    z.object({ instanceId: z.string().trim().min(1).max(256), content: z.string().max(5 * 1024 * 1024) }),
    (_event, input) => appAdapters.stageInstanceDraft(input.instanceId, input.content)
  )
  handleTrustedValidated(
    IPC.appAdaptersInstanceCommit,
    z.object({ instanceId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.commitInstanceDraft(input.instanceId)
  )
  // Supervised MCP hosts
  handleTrustedValidated(IPC.appAdaptersMcpList, z.object({}).optional(), () => appAdapters.listMcpHosts())
  handleTrustedValidated(
    IPC.appAdaptersMcpRestart,
    z.object({ serverId: z.string().trim().min(1).max(256) }),
    (_event, input) => appAdapters.restartMcpHost(input.serverId)
  )
  handleTrustedValidated(
    IPC.appAdaptersMcpCall,
    z.object({
      serverId: z.string().trim().min(1).max(256),
      tool: z.string().trim().min(1).max(256),
      workspace: z.string().trim().min(1).max(4096),
      args: z.record(z.string(), z.unknown()).optional()
    }),
    (_event, input) =>
      appAdapters.executeMcpOperation(input.serverId, input.tool, input.args ?? {}, { workspace: input.workspace })
  )

  // Verifiable Update Channel (H3)
  handleTrustedValidated(IPC.appUpdateCheck, z.object({}).optional(), () =>
    checkForUpdates({
      currentVersion: app.getVersion(),
      pinnedPublicKeyPem: releaseSigningPublicKeyPem()
    })
  )

  /* External links. The renderer must never rely on window.open (main
   * denies every window.open; Electron returns null, which read as
   * failure/success backwards). This door returns whether the URL was
   * actually validated + opened: public https (isAllowedExternalUrl) or
   * a plain mailto: with a sane address and no control characters. */
  handleTrustedValidated(
    IPC.appOpenExternal,
    z.object({ url: z.string().min(1).max(4096) }),
    async (_event, input) => {
      const url = input.url.trim()
      if (isAllowedExternalUrl(url)) {
        await shell.openExternal(url)
        return true
      }
      if (/^mailto:[^@\s]+@[^@\s]+\.[^@\s]+(\?[^\s]*)?$/i.test(url) && !/[\u0000-\u001f]/.test(url)) {
        await shell.openExternal(url)
        return true
      }
      return false
    }
  )
}

// ---------------------------------------------------------------------------
// Security shell: one unlock state over the credential vault + secured memory
// ---------------------------------------------------------------------------

/** The live shell (null until registerIpc ran); the app-lock hooks read it. */
let securityShell: SecurityShell | null = null
let credentialVault: Vault | null = null

/** The security shell instance this process booted, if it has. */
export function getSecurityShell(): SecurityShell | null {
  return securityShell
}

/**
 * The real credential vault (`src/main/security/vault.ts`), created on first
 * use: registerIpc() can run before the profile path is resolvable in test
 * harnesses, and the vault only needs the path when it is actually opened.
 *
 * The shipped Vault is the AES-256-GCM file store; when the OS keychain is
 * available its key comes from Electron's safeStorage instead. safeStorage
 * speaks strings only, so adapter bytes cross that seam base64-encoded -
 * lossless for arbitrary ciphertext and for the vault's canary round-trip.
 */
function credentialVaultStore(): Vault {
  if (credentialVault) return credentialVault
  const adapter: SafeStorageAdapter | undefined = safeStorage.isEncryptionAvailable()
    ? {
        encrypt: (plain) =>
          new Uint8Array(safeStorage.encryptString(Buffer.from(plain).toString('base64'))),
        decrypt: (data) =>
          new Uint8Array(Buffer.from(safeStorage.decryptString(Buffer.from(data)), 'base64'))
      }
    : undefined
  credentialVault = new Vault({
    dir: join(getPaths().root, 'security-shell', 'vault'),
    safeStorage: adapter
  })
  return credentialVault
}

/** The vault seen through the shell's secret-store port, without eager creation. */
const shellVault: SecretStoreLike = {
  init: () => credentialVaultStore().init(),
  get: (key) => credentialVaultStore().get(key),
  set: (key, secret) => credentialVaultStore().set(key, secret),
  delete: (key) => credentialVaultStore().delete(key),
  has: (key) => credentialVaultStore().has(key),
  list: () => credentialVaultStore().list(),
  status: () => credentialVaultStore().status()
}

/** The shared catalog is the boundary's allowlist; prove the plan is inside it. */
const IPC_CATALOG_VALUES: ReadonlySet<string> = new Set(Object.values(IPC))

function registerSecurityShellIpc(): void {
  validateSecurityShellPlan()
  const shell = new SecurityShell({
    services: [
      credentialVaultService(shellVault, 'credential-vault'),
      passwordLockedService(secureMemory, 'secured-memory')
    ],
    vault: shellVault,
    clock: systemClock
  })
  securityShell = shell

  const registry: SecurityIpcRegistry = createSecurityIpcRegistry({
    isUnlocked: () => shell.isUnlocked,
    /* Refuse by default: only the main window's main frame may drive these
     * channels. A preload-exposed API is reachable from any frame. */
    isTrustedSender: ({ sender }) => {
      const win = getMainWindow()
      if (!win || win.isDestroyed()) return false
      return sender === win.webContents.mainFrame
    },
    clock: systemClock,
    onRateLimited: (info) => {
      void runtimeAudit
        .record({
          actor: 'system',
          actorId: 'local-policy-administrator',
          action: 'security-shell.rate-limited',
          outcome: 'denied',
          target: info.channel,
          metadata: { retryAfterMs: info.retryAfterMs }
        })
        .catch((error) => console.warn('[security-shell] rate-limit audit failed:', error))
    }
  })
  registry.registerAll(SECURITY_SHELL_IPC_SPECS)
  bindSecurityShellHandlers(registry, shell)
  registry.assertComplete(SECURITY_SHELL_IPC_SPECS)

  /* Lock state is pushed, never polled: the controller reports settled locks,
   * and every renderer-triggered call is reconciled afterwards (unlock has no
   * controller event of its own). */
  let lastLocked = shell.appLock.isLocked
  let lastReason: LockReason | null = shell.appLock.lastReason
  const publishLockState = (): void => {
    const locked = shell.appLock.isLocked
    if (locked === lastLocked) return
    lastLocked = locked
    lastReason = locked ? shell.appLock.lastReason : null
    const win = getMainWindow()
    if (!win || win.isDestroyed()) return
    try {
      const payload = registry.publish(IPC.securityShellLockChanged, {
        locked,
        reason: lastReason,
        at: systemClock.now()
      })
      win.webContents.send(IPC.securityShellLockChanged, payload)
    } catch (error) {
      /* A push is a notification, never the outcome of the call that
       * triggered it: a destroyed window must not fail a vault operation. */
      console.warn('[security-shell] could not publish the lock state:', error)
    }
  }
  shell.appLock.onLock(() => publishLockState())

  for (const spec of SECURITY_SHELL_IPC_SPECS) {
    if (!IPC_CATALOG_VALUES.has(spec.channel)) {
      throw new Error(
        `security shell channel "${spec.channel}" is missing from the shared IPC catalog (src/shared/ipc.ts).`
      )
    }
    if (spec.direction !== 'renderer->main') continue
    registerSecurityShellInvoke(registry, spec.channel, publishLockState)
  }
}

/**
 * One real door per invoke channel. The rest-parameter listener reads its
 * payload from `args[0]` and hands it to the registry, which owns trust,
 * budget, unlock gate and schema - the boundary above it has already asserted
 * the same frame rule.
 */
function registerSecurityShellInvoke(
  registry: SecurityIpcRegistry,
  channel: string,
  onChange: () => void
): void {
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    try {
      return await registry.invoke(channel, args[0], { sender: event.senderFrame })
    } finally {
      onChange()
    }
  })
}

/**
 * The update manifest pinning key ships inside the app resources
 * (`release-signing-pub.pem` next to the packaged files), never in a
 * user-writable config dir — see services/updater.ts. Absent key ⇒
 * checkForUpdates verifies nothing and offers no update (fail closed).
 */
function releaseSigningPublicKeyPem(): string | undefined {
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'release-signing-pub.pem')]
    : [join(app.getAppPath(), 'resources', 'release-signing-pub.pem')]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return readFileSync(candidate, 'utf8')
  }
  return undefined
}

async function safeArtifactPath(taskId: string, relPath: string): Promise<string> {
  const task = store.getTask(taskId)
  if (!task) throw new Error('Task not found.')
  // Real-path checking as well as lexical: a symlink inside the workspace must
  // not hand `shell.openPath` a target that lives outside it.
  return resolveSafePath([taskWorkspace(taskId)], relPath, { mode: 'read' })
}

/** Knowledge proposal ids are minted in the main process as `kn-` plus a
 *  CSPRNG token. Accepting only that shape is what stops a decision call from
 *  addressing anything other than one proposal row: no store key, no path, no
 *  wildcard. */
const KNOWLEDGE_PROPOSAL_ID = /^kn-[A-Za-z0-9_-]{4,64}$/

/** The stored row carries the document's distilled procedure and the distiller
 *  note (which names the harness the pass ran through). Neither belongs in a
 *  decision list, so the view drops both and keeps only what the decision needs. */
function knowledgeProposalViews(list: KnowledgeProposal[]): KnowledgeProposalView[] {
  return list.map((proposal) => ({
    id: proposal.id,
    title: proposal.title,
    summary: proposal.summary,
    dataHandling: proposal.dataHandling,
    endpointClass: proposal.providerInfo?.endpointClass ?? null,
    sourceName: proposal.provenance.sourceName,
    sourceSha256: proposal.provenance.sourceSha256,
    byteLength: proposal.provenance.byteLength,
    distilledAt: proposal.provenance.distilledAt,
    distiller: proposal.distiller.kind,
    status: proposal.status,
    decidedBy: proposal.decidedBy,
    decidedAt: proposal.decidedAt
  }))
}

