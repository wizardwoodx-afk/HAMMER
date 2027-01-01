import type { DeskApi } from '@shared/desk'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC,
  type BrowserProfileSource,
  type BrowserSignInImportRequest,
  type BrowserSignInImportResult,
  type SecurityShellBridge,
  type SecurityShellLockChangedEvent
} from '@shared/ipc'
import type {
  EngineEffectiveToolsView,
  EngineId,
  EnginePolicyCheckView,
  EngineSpec,
  EngineSummaryView
} from '@shared/engines'
import { AUDIT_IPC, type AuditEventQuery } from '@shared/audit'
import { GOVERNANCE_IPC, type SensitiveDataCategory } from '@shared/governance'
import {
  COWORK_CONTROL_IPC,
  type EnterpriseAuthorization,
  type EnterpriseControlMutation
} from '@shared/coworkControl'
import { RSIRALS_IPC } from '@shared/rsirals'
import type { RecoverrBridge } from '@shared/recoverr'
import type { LibraryPageInput, LibraryPagePatch } from '@shared/library'
import type { MarketspaceCreateInput } from '@shared/marketspace'
import { MISSIONS_IPC, NOMOS_IPC, SPHRAGIS_IPC } from '@shared/enterprise'
import {
  COTHINK_API_VERSION,
  COTHINK_IPC,
  COTHINK_UNSUPPORTED_BRIDGE,
  type CothinkPreloadApi,
  type CothinkSystemsRequest,
  type CothinkSystemsResponse
} from '@shared/cothink'
import {
  IpcRequestSchemas,
  IpcResponseSchemas,
  PushedEventSchema,
  type IpcChannel,
  type IpcRequestOf,
  type IpcResponseOf,
  type PushedEvent
} from '@co-think/contracts'
import type {
  CoWorkAgentHealth,
  CoWorkEnterprisePack,
  CoWorkEnterpriseSnapshot,
  CoWorkEvidenceExport,
  CoWorkPlanEdit,
  CoWorkRunView,
  CoWorkTraceEvent,
  CoworkRunLiveEvent
} from '@shared/coworkEngine'
import type {
  CothinkCapabilitiesSnapshot,
  CoworkRunInput,
  CoworkState,
  CoworkChannelStatus,
  CoworkChannelManifest,
  CoworkRunResult,
  ApprovalRequest,
  AuthConnectInput,
  ApprovalDecision,
  BackendEvent,
  BackendSettingsPublic,
  BranchTaskInput,
  BrowserDownloadEntry,
  BrowserHistoryEntry,
  DetectedBrowser,
  ImportedBookmark,
  BrowserTabsState,
  BrowserViewBounds,
  BrowserViewState,
  ChannelInput,
  ConnectorsInput,
  CancelSteerInput,
  CreateScheduleInput,
  CreateTaskInput,
  DeleteMessageInput,
  EditMessageInput,
  EngineEvalRunView,
  EngineKnowledgeHitView,
  EngineMissionProgressView,
  EngineOpsReportView,
  EngineReliabilityHealthView,
  EngineResult,
  EngineStatusPublic,
  EngineWorkflowListView,
  HarmoniaDecisionInput,
  HarmoniaDecisionStatus,
  KnowledgeDecideResult,
  KnowledgeDecisionInput,
  KnowledgeProposalView,
  SelfImpulseApi,
  ComposioStatus,
  McpServerConfig,
  MemoryInput,
  MessageFeedbackInput,
  MessageReactionInput,
  PastedImageInput,
  ProactiveConfig,
  ProviderInput,
  ReactionSetView,
  SecureMemoryAddInput,
  SecureMemoryDeleteResult,
  SecureMemoryEntryView,
  SecureMemoryStatus,
  SecureMemoryUpdateInput,
  AgentSystemsStatus,
  ComputerHandoffView,
  TeammateCoworkerView,
  TeammateCreateInput,
  TeammateHandoffView,
  TeammateUpdateInput,
  ProactiveLoopOverviewView,
  ProactiveLoopWatchView,
  ProactiveLoopWatchCreateInput,
  ProactiveLoopInitiativeView,
  ProactiveLoopInitiativeStatus,
  ProactiveLoopNudgeView,
  ProactiveLoopHeartbeatView,
  ProactiveLoopCadenceView,
  CompanyCharterView,
  CompanyDepartmentView,
  CompanyOperatingSystemView,
  CompanyPositionView,
  CompanyBootstrapStatusView,
  HarnessStatusView,
  HarnessReceiptVerifyView,
  GoalCreateInput,
  GoalRecordView,
  HookCheckView,
  HookCreateInput,
  HookRecordView,
  SecurityPosture,
  AgentVmEnableResult,
  AgentVmProbeResult,
  SendMessageInput,
  SettingsPatch,
  SkillDraft,
  EphemeralSubagentListFilter,
  EphemeralSubagentRun,
  EphemeralSubagentSnapshot,
  EphemeralSubagentTriggerInput,
  SubagentRun,
  SubagentSwitchboardView,
  TableGoalInput,
  TableHostInput,
  TableJoinInput,
  TableProposalInput,
  TaskCompactInput,
  TaskEvent,
  TerminalDataEvent,
  TerminalSessionInfo,
  UpdateTaskInput,
  WebSearchOutcome
} from '@shared/types'
import type {
  MarketplaceAgentInstallResult,
  MarketplaceAgentView,
  MarketplaceAgentsBridge
} from '@shared/marketplaceAgents'
import type { AttendantCategory } from '@shared/attendant'
import type { AdapterDraftState } from '@shared/appAdapters'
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
} from '@shared/cowork'
import type { HandsOffAmendInput, HandsOffGoal } from '@shared/handsOff'
import type { PolicySimulateInput } from '@shared/enterprise'

/**
 * The personal engine bridge: one invoke door onto the engine's per-channel
 * contract, schema-checked on both ends exactly like the standalone engine's
 * preload, plus the sync handshake that refuses a version mismatch before
 * renderer code runs.
 */
function createCoThinkBridge(): CothinkPreloadApi {
  type InvokeRaw = <C extends IpcChannel>(channel: C, payload: unknown) => Promise<unknown>
  const raw: InvokeRaw = (channel, payload) =>
    ipcRenderer.invoke(COTHINK_IPC.invoke, { channel, payload })

  const invoke = async function invoke<C extends IpcChannel>(
    channel: C,
    payload: IpcRequestOf<C>
  ): Promise<IpcResponseOf<C>> {
    /* The channel arrives as a runtime value, so an own-property check keeps a
       name like `constructor` from resolving an inherited member instead of a
       contract (and from throwing before the error envelope exists). */
    if (typeof channel !== 'string' || !Object.hasOwn(IpcRequestSchemas, channel)) {
      return {
        ok: false,
        error: {
          code: 'ipc/invalid-payload',
          message: 'The renderer asked for an IPC channel the contract does not declare.',
          retryable: false
        }
      } as IpcResponseOf<C>
    }
    const requestCheck = IpcRequestSchemas[channel].safeParse(payload)
    if (!requestCheck.success) {
      return {
        ok: false,
        error: {
          code: 'ipc/invalid-payload',
          message: `Renderer sent an invalid request for ${channel}.`,
          retryable: false
        }
      } as IpcResponseOf<C>
    }
    let response: unknown
    try {
      response = await raw(channel, requestCheck.data)
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'common/internal',
          message: (error as Error).message.slice(0, 500) || 'The request failed.',
          retryable: false
        }
      } as IpcResponseOf<C>
    }
    const responseCheck = IpcResponseSchemas[channel].safeParse(response)
    if (!responseCheck.success) {
      return {
        ok: false,
        error: {
          code: 'ipc/invalid-payload',
          message: `Main returned an invalid response for ${channel}.`,
          retryable: false
        }
      } as IpcResponseOf<C>
    }
    return responseCheck.data as IpcResponseOf<C>
  }

  let pushHandler: ((event: PushedEvent) => void) | null = null
  ipcRenderer.on(COTHINK_IPC.event, (_event, rawEvent: unknown) => {
    if (pushHandler === null) return
    const parsed = PushedEventSchema.safeParse(rawEvent)
    if (parsed.success) pushHandler(parsed.data)
  })

  const handshake = ipcRenderer.sendSync(COTHINK_IPC.appInfo) as { apiVersion?: number } | undefined
  if (handshake?.apiVersion !== COTHINK_API_VERSION) {
    return COTHINK_UNSUPPORTED_BRIDGE
  }
  return {
    invoke,
    onPushedEvent(handler: (event: PushedEvent) => void): () => void {
      pushHandler = handler
      return () => {
        pushHandler = null
      }
    },
    apiVersion: { apiVersion: COTHINK_API_VERSION }
  }
}

const sealed = async <T>(call: Promise<T>): Promise<T | { ok: false; error: { code: string; message: string } }> => {
  try {
    return await call
  } catch (e) {
    return { ok: false, error: { code: 'transport_error', message: e instanceof Error ? e.message : String(e) } }
  }
}

const api: SelfImpulseApi & {
  sovereign: Record<string, (payload?: unknown) => Promise<unknown>>
  securityShell: SecurityShellBridge
  marketplaceAgents: MarketplaceAgentsBridge
  recoverr: RecoverrBridge
  osCoreStatus: () => Promise<{
    enabled: boolean
    version: string
    wired: boolean
    note: string
  }>
} = {
  coworkAgentState: (taskId: string): Promise<CoWorkRunView> =>
    ipcRenderer.invoke(IPC.coworkAgentState, { taskId }),
  coworkAgentTrace: (input: { taskId: string; afterSeq?: number }): Promise<CoWorkTraceEvent[]> =>
    ipcRenderer.invoke(IPC.coworkAgentTrace, input),
  coworkRunSubscribe: (taskId: string) => ipcRenderer.invoke(IPC.coworkRunSubscribe, { taskId }),
  onCoworkRunEvent: (cb: (event: CoworkRunLiveEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: CoworkRunLiveEvent): void => cb(payload)
    ipcRenderer.on(IPC.eventCoworkRun, listener)
    return () => ipcRenderer.removeListener(IPC.eventCoworkRun, listener)
  },
  coworkAgentApprovePlan: (input: { taskId: string; edits?: CoWorkPlanEdit }): Promise<{ ok: true }> =>
    ipcRenderer.invoke(IPC.coworkAgentApprovePlan, input),
  coworkAgentRejectPlan: (input: { taskId: string; feedback: string }): Promise<{ ok: true }> =>
    ipcRenderer.invoke(IPC.coworkAgentRejectPlan, input),
  coworkAgentRespondPermission: (input: {
    taskId: string
    questionId: string
    choice: 'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny'
  }): Promise<{ ok: true }> => ipcRenderer.invoke(IPC.coworkAgentRespondPermission, input),
  coworkAgentHealth: (): Promise<CoWorkAgentHealth> => ipcRenderer.invoke(IPC.coworkAgentHealth),
  coworkAgentEnterprise: (): Promise<CoWorkEnterpriseSnapshot> =>
    ipcRenderer.invoke(IPC.coworkAgentEnterprise),
  coworkAgentEnterprisePacks: (): Promise<CoWorkEnterprisePack[]> =>
    ipcRenderer.invoke(IPC.coworkAgentEnterprisePacks),
  coworkAgentApplyEnterprisePack: (packId: string): Promise<{
    packId: string
    applied: string[]
    skipped: string[]
    appliedAt: string
  }> => ipcRenderer.invoke(IPC.coworkAgentApplyEnterprisePack, packId),
  coworkAgentExportEvidence: (runId: string): Promise<CoWorkEvidenceExport> =>
    ipcRenderer.invoke(IPC.coworkAgentExportEvidence, runId),

  /* Read-only Work engine analytics. Every call carries one bounded object;
   * there is no raw-argument or execute-arbitrary-code door here. */
  engineKnowledgeSearch: (input: {
    workspaceId: string
    query: string
    limit?: number
    mode?: 'hybrid' | 'lexical' | 'vector' | 'graph'
  }): Promise<EngineResult<EngineKnowledgeHitView[]>> =>
    ipcRenderer.invoke(IPC.engineKnowledgeSearch, input),
  engineEvaluationRuns: (input: {
    limit?: number
  }): Promise<EngineResult<EngineEvalRunView[]>> =>
    ipcRenderer.invoke(IPC.engineEvaluationRuns, input),
  engineOpsReport: (input: Record<string, never>): Promise<EngineOpsReportView> =>
    ipcRenderer.invoke(IPC.engineOpsReport, input),
  engineWorkflowList: (input: { limit?: number }): Promise<EngineResult<EngineWorkflowListView>> =>
    ipcRenderer.invoke(IPC.engineWorkflowList, input),
  engineReliabilityHealth: (input: {
    limit?: number
  }): Promise<EngineReliabilityHealthView> =>
    ipcRenderer.invoke(IPC.engineReliabilityHealth, input),
  engineMissionProgress: (input: {
    missionId: string
  }): Promise<EngineResult<EngineMissionProgressView>> =>
    ipcRenderer.invoke(IPC.engineMissionProgress, input),

  getAppInfo: () => ipcRenderer.invoke(IPC.appInfo),
  zipStatus: () => ipcRenderer.invoke(IPC.zipStatus),
  osCoreStatus: () => ipcRenderer.invoke(IPC.osCoreStatus),
  zipVoiceScore: (input: { text: string }) => ipcRenderer.invoke(IPC.zipVoiceScore, input),
  zipDetectShape: (input: { sample: string }) => ipcRenderer.invoke(IPC.zipDetectShape, input),
  zipPathWithin: (input: { parent: string; child: string }) =>
    ipcRenderer.invoke(IPC.zipPathWithin, input),
  windowControl: (
    action:
      | 'minimize' | 'maximize' | 'close' | 'new-window' | 'toggle-fullscreen'
      | 'zoom-reset' | 'zoom-in' | 'zoom-out' | 'reload' | 'toggle-devtools'
      | 'edit-undo' | 'edit-redo' | 'edit-cut' | 'edit-copy' | 'edit-paste' | 'edit-delete' | 'edit-select-all'
  ) =>
    ipcRenderer.invoke(IPC.windowControl, action),
  coworkListCases: (): Promise<CoworkQueueEntry[]> => ipcRenderer.invoke(IPC.coworkListCases),
  coworkGetCase: (id: string): Promise<CoworkCaseDetail | undefined> =>
    ipcRenderer.invoke(IPC.coworkGetCase, { id }),
  coworkCreateCase: (input: CoworkCreateCaseInput): Promise<CoworkCase> =>
    ipcRenderer.invoke(IPC.coworkCreateCase, input),
  coworkStartCase: (input: { caseId: string; principalId: string; prompt: string }): Promise<CoworkCase> =>
    ipcRenderer.invoke(IPC.coworkStartCase, input),
  coworkCancelCase: (input: { caseId: string; principalId: string; reason: string }): Promise<CoworkCase> =>
    ipcRenderer.invoke(IPC.coworkCancelCase, input),
  coworkVerifyCase: (id: string): Promise<CoworkOutcome> =>
    ipcRenderer.invoke(IPC.coworkVerifyCase, { id }),
  coworkRecordEvidence: (input: CoworkEvidenceInput): Promise<CoworkEvidence> =>
    ipcRenderer.invoke(IPC.coworkRecordEvidence, input),
  coworkBuildPassport: (input: { caseId: string; principalId: string; role?: string }): Promise<{
    passport: CoworkPassport
    readable: boolean
  }> => ipcRenderer.invoke(IPC.coworkBuildPassport, input),
  coworkCompile: (input: {
    sourceId: string
    sourceVersion: string
    title: string
    text: string
  }): Promise<CoworkWorkflow> => ipcRenderer.invoke(IPC.coworkCompile, input),
  coworkListWorkflows: (): Promise<CoworkWorkflow[]> => ipcRenderer.invoke(IPC.coworkListWorkflows),
  coworkActivateWorkflow: (input: { workflowId: string; principalId: string }): Promise<CoworkWorkflow> =>
    ipcRenderer.invoke(IPC.coworkActivateWorkflow, input),
  coworkRehearse: (input: CoworkRehearseInput): Promise<CoworkRehearsalReport> =>
    ipcRenderer.invoke(IPC.coworkRehearse, input),
  windowState: (): Promise<{ maximized: boolean; minimized: boolean; alwaysOnTop: boolean }> =>
    ipcRenderer.invoke(IPC.windowState),
  onWindowState: (
    listener: (state: { maximized: boolean; minimized: boolean; alwaysOnTop: boolean }) => void,
  ) => {
    const handler = (_event: unknown, state: { maximized: boolean; minimized: boolean; alwaysOnTop: boolean }) =>
      listener(state)
    ipcRenderer.on(IPC.eventWindow, handler)
    return () => ipcRenderer.removeListener(IPC.eventWindow, handler)
  },
  coworkStatus: (): Promise<CoworkState> => ipcRenderer.invoke(IPC.coworkStatus),
  coworkRun: (input: CoworkRunInput): Promise<CoworkRunResult> => ipcRenderer.invoke(IPC.coworkRun, input),
  coworkCancel: (sessionKey: string): Promise<{ ok: true }> => ipcRenderer.invoke(IPC.coworkCancel, sessionKey),
  coworkShutdown: (): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.coworkShutdown),
  coworkChannelStatus: (): Promise<{ channels: CoworkChannelStatus[] }> =>
    ipcRenderer.invoke(IPC.coworkChannelStatus),
  coworkChannelManifests: (): Promise<{ manifests: CoworkChannelManifest[] }> =>
    ipcRenderer.invoke(IPC.coworkChannelManifests),
  coworkChannelConfigure: (input: { id: string; config: Record<string, unknown> }) =>
    ipcRenderer.invoke(IPC.coworkChannelConfigure, input),
  coworkChannelDisconnect: (id: string): Promise<{ ok: true }> =>
    ipcRenderer.invoke(IPC.coworkChannelDisconnect, id),
  getSettings: () => ipcRenderer.invoke(IPC.settingsGet),
  saveSettings: (patch: SettingsPatch) => ipcRenderer.invoke(IPC.settingsSave, patch),
  testProvider: (input: ProviderInput) => ipcRenderer.invoke(IPC.providerTest, input),
  fetchModels: (input: ProviderInput) => ipcRenderer.invoke(IPC.providerFetchModels, input),
  getSecurityPosture: (): Promise<SecurityPosture> => ipcRenderer.invoke(IPC.securityPosture),
  vmStatus: (): Promise<AgentVmProbeResult> => ipcRenderer.invoke(IPC.vmStatus),
  vmEnable: (): Promise<AgentVmEnableResult> => ipcRenderer.invoke(IPC.vmEnable),
  getEngineStatus: (): Promise<EngineStatusPublic> => ipcRenderer.invoke(IPC.engineStatus),
  getCothinkCapabilities: (): Promise<CothinkCapabilitiesSnapshot> =>
    ipcRenderer.invoke(IPC.cothinkCapabilities, { version: 1 }),
  cothinkSystems: (request: CothinkSystemsRequest): Promise<CothinkSystemsResponse> =>
    ipcRenderer.invoke(COTHINK_IPC.systems, request),

  listTasks: () => ipcRenderer.invoke(IPC.tasksList),
  sessionSearch: (input: { query: string; limit?: number }) =>
    ipcRenderer.invoke(IPC.searchQuery, input),
  listArchivedTasks: () => ipcRenderer.invoke(IPC.tasksArchived),
  createTask: (input: CreateTaskInput) => ipcRenderer.invoke(IPC.taskCreate, input),
  getTask: (id: string) => ipcRenderer.invoke(IPC.taskGet, id),
  /* Read-only context composition for the Context pane. */
  contextBreakdown: (taskId: string) => ipcRenderer.invoke(IPC.contextBreakdown, { taskId }),
  deleteTask: (id: string) => ipcRenderer.invoke(IPC.taskDelete, id),
  sendMessage: (input: SendMessageInput) => ipcRenderer.invoke(IPC.taskSend, input),
  steerTask: (input: SendMessageInput) => ipcRenderer.invoke(IPC.taskSteer, input),
  cancelSteer: (input: CancelSteerInput) => ipcRenderer.invoke(IPC.taskSteerCancel, input),
  editMessage: (input: EditMessageInput) => ipcRenderer.invoke(IPC.taskEditMessage, input),
  deleteMessage: (input: DeleteMessageInput) => ipcRenderer.invoke(IPC.taskDeleteMessage, input),
  retryTask: (id: string) => ipcRenderer.invoke(IPC.taskRetry, id),
  stopTask: (id: string) => ipcRenderer.invoke(IPC.taskStop, id),
  resumeTask: (id: string) => ipcRenderer.invoke(IPC.taskResume, id),
  updateTask: (input: UpdateTaskInput) => ipcRenderer.invoke(IPC.taskUpdate, input),
  setTaskPinned: (id: string, pinned: boolean) => ipcRenderer.invoke(IPC.taskSetPinned, { id, pinned }),
  setTaskLabels: (id: string, labels: string[]) => ipcRenderer.invoke(IPC.taskSetLabels, { id, labels }),
  setTaskArchived: (id: string, archived: boolean) =>
    ipcRenderer.invoke(IPC.taskSetArchived, { id, archived }),
  branchTask: (input: BranchTaskInput) => ipcRenderer.invoke(IPC.taskBranch, input),
  exportTask: (id: string) => ipcRenderer.invoke(IPC.taskExport, id),
  compactTask: (input: TaskCompactInput) => ipcRenderer.invoke(IPC.taskCompact, input),
  reactToMessage: (input: MessageReactionInput) => ipcRenderer.invoke(IPC.taskReact, input),
  rateMessage: (input: MessageFeedbackInput) => ipcRenderer.invoke(IPC.taskFeedback, input),
  /* the profile's reaction library and quick row - one document, saved whole */
  reactionSet: {
    get: (): Promise<ReactionSetView> => ipcRenderer.invoke(IPC.reactionSetGet),
    save: (input: ReactionSetView): Promise<ReactionSetView> =>
      ipcRenderer.invoke(IPC.reactionSetSave, input)
  },
  addFolder: (id: string) => ipcRenderer.invoke(IPC.taskAddFolder, id),
  removeFolder: (id: string, folder: string) =>
    ipcRenderer.invoke(IPC.taskRemoveFolder, { id, folder }),
  setFolderExpiry: (id: string, folder: string, hours: number | null) =>
    ipcRenderer.invoke(IPC.taskSetFolderExpiry, { id, folder, hours }),
  listChanges: (id: string) => ipcRenderer.invoke(IPC.taskChangesList, id),
  revertChanges: (id: string, toStep?: string) => ipcRenderer.invoke(IPC.taskRevert, id, toStep),
  redoChanges: (id: string, toStep?: string) => ipcRenderer.invoke(IPC.taskRedo, { id, toStep }),
  redoTurn: (id: string) => ipcRenderer.invoke(IPC.taskTurnRedo, id),
  pickFolder: () => ipcRenderer.invoke(IPC.pickFolder),
  pickFiles: () => ipcRenderer.invoke(IPC.pickFiles),
  attachDroppedFiles: (files: File[]) => {
    // Chromium no longer exposes a reliable File.path. Resolve real dropped
    // File objects inside the sandboxed preload, then let the main process
    // apply the same regular-file validation used by the native picker.
    const paths = files
      .map((file) => {
        try {
          return webUtils.getPathForFile(file)
        } catch {
          return ''
        }
      })
      .filter(Boolean)
    return ipcRenderer.invoke(IPC.filesFromDrop, paths)
  },
  attachPastedImage: (input: PastedImageInput) => ipcRenderer.invoke(IPC.filesFromClipboard, input),
  captureScreen: (taskId?: string) => ipcRenderer.invoke(IPC.screenCapture, { taskId }),

  respondApproval: (decision: ApprovalDecision) =>
    ipcRenderer.invoke(IPC.approvalRespond, decision),
  listDirectory: (taskId: string, relPath: string) =>
    ipcRenderer.invoke(IPC.fsListDirectory, { taskId, relPath }),
  readWorkspaceFile: (taskId: string, relPath: string) =>
    ipcRenderer.invoke(IPC.fsReadFile, { taskId, relPath }),
  openArtifact: (taskId: string, relPath: string) =>
    ipcRenderer.invoke(IPC.artifactOpen, { taskId, relPath }),
  revealArtifact: (taskId: string, relPath: string) =>
    ipcRenderer.invoke(IPC.artifactReveal, { taskId, relPath }),

  listSchedules: () => ipcRenderer.invoke(IPC.scheduleList),
  createSchedule: (input: CreateScheduleInput) =>
    ipcRenderer.invoke(IPC.scheduleCreate, input),
  updateSchedule: (id: string, patch: Partial<CreateScheduleInput> & { enabled?: boolean }) =>
    ipcRenderer.invoke(IPC.scheduleUpdate, { id, ...patch }),
  deleteSchedule: (id: string) => ipcRenderer.invoke(IPC.scheduleDelete, id),
  runScheduleNow: (id: string) => ipcRenderer.invoke(IPC.scheduleRun, id),

  listMcp: () => ipcRenderer.invoke(IPC.mcpList),
  upsertMcp: (config: McpServerConfig) => ipcRenderer.invoke(IPC.mcpUpsert, config),
  removeMcp: (id: string) => ipcRenderer.invoke(IPC.mcpRemove, id),
  restartMcp: (id?: string) => ipcRenderer.invoke(IPC.mcpRestart, id),
  addReaPreset: () => ipcRenderer.invoke(IPC.mcpReaPreset),
  addComposioPreset: () => ipcRenderer.invoke(IPC.mcpComposioPreset),
  /* The connector service door: the API key goes in, only a secret-free
   * status comes back. */
  composio: {
    status: (): Promise<ComposioStatus> => ipcRenderer.invoke(IPC.composioStatus),
    connect: (input: { apiKey: string }): Promise<ComposioStatus> =>
      ipcRenderer.invoke(IPC.composioConnect, input),
    disconnect: (): Promise<ComposioStatus> => ipcRenderer.invoke(IPC.composioDisconnect),
    accounts: () => ipcRenderer.invoke(IPC.composioAccounts, {}),
    toolkits: () => ipcRenderer.invoke(IPC.composioToolkits, {}),
    toolkitActions: (toolkit: string) =>
      ipcRenderer.invoke(IPC.composioToolkitActions, { toolkit }),
    toolkitAuthConfigs: (toolkit: string) =>
      ipcRenderer.invoke(IPC.composioToolkitAuthConfigs, { toolkit }),
    initiateConnection: (input: { authConfigId: string; redirectUrl?: string }) =>
      ipcRenderer.invoke(IPC.composioInitiateConnection, input),
    connectionStatus: (connectedAccountId: string) =>
      ipcRenderer.invoke(IPC.composioConnectionStatus, { connectedAccountId }),
    setAccountEnabled: (input: { id: string; enabled: boolean }) =>
      ipcRenderer.invoke(IPC.composioSetAccountEnabled, input),
    removeAccount: (id: string) => ipcRenderer.invoke(IPC.composioRemoveAccount, { id })
  },
  searchMcpMarket: (query: string) => ipcRenderer.invoke(IPC.mcpMarketSearch, query),
  readMcpMarket: (id: string) => ipcRenderer.invoke(IPC.mcpMarketRead, id),
  installMcpMarket: (id: string) => ipcRenderer.invoke(IPC.mcpMarketInstall, id),

  listAgentTools: () => ipcRenderer.invoke(IPC.agentToolsList),
  listSkills: () => ipcRenderer.invoke(IPC.skillsList),
  readSkill: (id: string) => ipcRenderer.invoke(IPC.skillsRead, id),
  createSkill: (draft: SkillDraft) => ipcRenderer.invoke(IPC.skillsCreate, draft),
  removeSkill: (id: string) => ipcRenderer.invoke(IPC.skillsRemove, id),
  importWorkspaceSkills: (workspacePath: string) =>
    ipcRenderer.invoke(IPC.skillsImportWorkspace, workspacePath),
  skillsHubList: (category?: string, query?: string) =>
    ipcRenderer.invoke(IPC.skillsHubList, category, query),
  skillsHubInstall: (skillId: string) =>
    ipcRenderer.invoke(IPC.skillsHubInstall, skillId),

  knowledgeList: (): Promise<KnowledgeProposalView[]> => ipcRenderer.invoke(IPC.knowledgeList),
  knowledgeDecide: (input: KnowledgeDecisionInput): Promise<KnowledgeDecideResult> =>
    ipcRenderer.invoke(IPC.knowledgeDecide, input),

  marketspaceList: (query?: string) => ipcRenderer.invoke(IPC.marketspaceList, query),
  marketspaceRead: (id: string) => ipcRenderer.invoke(IPC.marketspaceRead, id),
  marketspaceInstall: (id: string) => ipcRenderer.invoke(IPC.marketspaceInstall, id),
  marketspaceCreate: (input: MarketspaceCreateInput) =>
    ipcRenderer.invoke(IPC.marketspaceCreate, input),
  marketspaceRemove: (id: string) => ipcRenderer.invoke(IPC.marketspaceRemove, id),
  marketspaceApply: (taskId: string, id: string, overwrite?: boolean) =>
    ipcRenderer.invoke(IPC.marketspaceApply, taskId, id, overwrite),

  listMemories: () => ipcRenderer.invoke(IPC.memoryList),
  addMemory: (input: MemoryInput) => ipcRenderer.invoke(IPC.memoryAdd, input),
  attendantStated: (input: { category: AttendantCategory; claim: string; evidence: string[] }) =>
    ipcRenderer.invoke(IPC.attendantStated, input),
  attendantList: () => ipcRenderer.invoke(IPC.attendantList),
  attendantRemove: (id: string) => ipcRenderer.invoke(IPC.attendantRemove, id),
  attendantCorrect: (input: { id: string; claim: string; evidence: string[] }) =>
    ipcRenderer.invoke(IPC.attendantCorrect, input),
  attendantClearStale: () => ipcRenderer.invoke(IPC.attendantClearStale),
  attendantSetRecording: (enabled: boolean) => ipcRenderer.invoke(IPC.attendantSetRecording, enabled),
  startHandsOff: (input: { taskId: string; objective: string; criteria?: string[] }) =>
    ipcRenderer.invoke(IPC.handsOffStart, input),
  handsOffState: (taskId: string) => ipcRenderer.invoke(IPC.handsOffState, taskId),
  amendHandsOff: (input: HandsOffAmendInput): Promise<HandsOffGoal> =>
    ipcRenderer.invoke(IPC.handsOffAmend, input),
  removeMemory: (id: string) => ipcRenderer.invoke(IPC.memoryRemove, id),
  importMemories: (text: string) => ipcRenderer.invoke(IPC.memoryImport, text),
  syncWorkspaceMemory: (workspacePath: string) => ipcRenderer.invoke(IPC.memorySyncWorkspace, workspacePath),

  getUsageSummary: () => ipcRenderer.invoke(IPC.usageSummary),

  authStatus: () => ipcRenderer.invoke(IPC.authStatus),
  authConnect: (input: AuthConnectInput) => ipcRenderer.invoke(IPC.authConnect, input),
  authDisconnect: (providerId: string) => ipcRenderer.invoke(IPC.authDisconnect, providerId),

  anydocsStatus: () => ipcRenderer.invoke(IPC.anydocsStatus),
  anydocsScrape: (options: { url: string; formats?: string[]; onlyMainContent?: boolean; timeoutMs?: number; apiKey?: string; apiUrl?: string }) =>
    ipcRenderer.invoke(IPC.anydocsScrape, options),
  anydocsCrawl: (options: { url: string; limit?: number; maxDepth?: number; pathPrefix?: string; saveToWorkspacePath?: string; apiKey?: string; apiUrl?: string }) =>
    ipcRenderer.invoke(IPC.anydocsCrawl, options),
  anydocsMap: (url: string) => ipcRenderer.invoke(IPC.anydocsMap, url),
  /* Write-only: the key goes to the OS vault; only hasApiKey comes back. */
  anydocsSetApiKey: (key?: string) => ipcRenderer.invoke(IPC.anydocsSetApiKey, { key }),
  /* Hidden search browser — text-only results, never a remote DOM. */
  searchBrowserStatus: () => ipcRenderer.invoke(IPC.searchBrowserStatus),
  searchBrowserSearch: (query: string, limit?: number) => ipcRenderer.invoke(IPC.searchBrowserSearch, { query, limit }),
  searchBrowserRead: (url: string) => ipcRenderer.invoke(IPC.searchBrowserRead, { url }),
  /* Robust web search — the carrier chain, with the carrier + note reported
   * honestly. The UI never calls the raw search-browser door directly. */
  webSearch: (query: string, limit?: number): Promise<WebSearchOutcome> =>
    ipcRenderer.invoke(IPC.webSearch, { query, limit }),

  connectorsState: (refresh?: boolean) => ipcRenderer.invoke(IPC.connectorsState, refresh),
  saveConnectors: (input: ConnectorsInput) => ipcRenderer.invoke(IPC.connectorsSave, input),
  connectConnectors: (toolkit: string) => ipcRenderer.invoke(IPC.connectorsConnect, toolkit),
  disconnectConnectors: (toolkit: string) =>
    ipcRenderer.invoke(IPC.connectorsDisconnect, toolkit),

  channelState: () => ipcRenderer.invoke(IPC.channelState),
  upsertChannel: (input: ChannelInput) => ipcRenderer.invoke(IPC.channelUpsert, input),
  removeChannel: (id: string) => ipcRenderer.invoke(IPC.channelRemove, id),
  restartChannels: () => ipcRenderer.invoke(IPC.channelRestart),
  /* F-07: the candidate token goes up as a plain argument and comes back as a
   * boolean. The stored secret is never returned to this process. */
  testWebhookToken: (id: string, token: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.channelTestWebhook, id, token),
  /* Pairing decisions: the code is what the sender relayed out of band; the
   * queue itself only ever carries sender identity, never a code. */
  approveChannelPairing: (input: { channelId: string; code: string }) =>
    ipcRenderer.invoke(IPC.channelApprovePairing, input),
  rejectChannelPairing: (input: { channelId: string; senderKey: string }) =>
    ipcRenderer.invoke(IPC.channelRejectPairing, input),
  channelAuditTrail: (limit?: number) =>
    ipcRenderer.invoke(IPC.channelAuditTrail, { limit }),
  sendChannelTest: (input: { channelId: string; text: string; to?: string }) =>
    ipcRenderer.invoke(IPC.channelSendTest, input),

  showBrowser: (taskId: string, scope?: string) => ipcRenderer.invoke(IPC.browserShow, taskId, scope),

  contextSpineStatus: () => ipcRenderer.invoke(IPC.contextSpineStatus),
  contextSpineSearch: (query: string, sourceFilter?: string) =>
    ipcRenderer.invoke(IPC.contextSpineSearch, query, sourceFilter),
  contextSpineVerify: (answerText: string) => ipcRenderer.invoke(IPC.contextSpineVerify, answerText),
  contextSpineIndexAll: (workspaceFolders?: string[]) =>
    ipcRenderer.invoke(IPC.contextSpineIndexAll, workspaceFolders),

  egressGatewayStatus: () => ipcRenderer.invoke(IPC.egressGatewayStatus),
  egressGatewayToggle: (enabled: boolean) => ipcRenderer.invoke(IPC.egressGatewayToggle, enabled),
  egressGatewayReceipts: () => ipcRenderer.invoke(IPC.egressGatewayReceipts),

  vaultListLogins: () => ipcRenderer.invoke(IPC.vaultListLogins),
  vaultSaveLogin: (input: unknown) => ipcRenderer.invoke(IPC.vaultSaveLogin, input),
  vaultDeleteLogin: (id: string) => ipcRenderer.invoke(IPC.vaultDeleteLogin, id),
  vaultListApiKeys: () => ipcRenderer.invoke(IPC.vaultListApiKeys),
  vaultSaveApiKey: (input: unknown) => ipcRenderer.invoke(IPC.vaultSaveApiKey, input),
  vaultDeleteApiKey: (id: string) => ipcRenderer.invoke(IPC.vaultDeleteApiKey, id),

  workDiscoveryScan: (targetPath?: string) => ipcRenderer.invoke(IPC.workDiscoveryScan, targetPath),
  workDiscoveryList: (filterStatus?: string) => ipcRenderer.invoke(IPC.workDiscoveryList, filterStatus),
  workDiscoveryDecide: (id: string, decision: 'approved' | 'dismissed') =>
    ipcRenderer.invoke(IPC.workDiscoveryDecide, id, decision),

  proactiveList: () => ipcRenderer.invoke(IPC.proactiveList),
  proactiveRefresh: () => ipcRenderer.invoke(IPC.proactiveRefresh),
  proactiveDismiss: (id: string, reason?: 'not_useful' | 'noisy' | 'wrong' | 'later') =>
    ipcRenderer.invoke(IPC.proactiveDismiss, id, reason),
  proactiveRestore: (id: string) => ipcRenderer.invoke(IPC.proactiveRestore, id),
  proactiveAct: (id: string) => ipcRenderer.invoke(IPC.proactiveAct, id),
  proactiveSetConfig: (patch: Partial<ProactiveConfig>) => ipcRenderer.invoke(IPC.proactiveSetConfig, patch),
  proactiveSetLevel: (level: 'off' | 'balanced' | 'high') => ipcRenderer.invoke(IPC.proactiveSetLevel, level),
  proactiveQuietSet: (quiet: { start: number; end: number } | null) => ipcRenderer.invoke(IPC.proactiveQuietSet, quiet),
  proactiveBudgetSet: (limit: number | null) => ipcRenderer.invoke(IPC.proactiveBudgetSet, limit),
  proactivePending: () => ipcRenderer.invoke(IPC.proactivePending),
  proactiveLog: (limit?: number) => ipcRenderer.invoke(IPC.proactiveLog, limit),
  pqStatus: () => ipcRenderer.invoke(IPC.pqStatus),
  memoryEngineSnapshot: () => ipcRenderer.invoke(IPC.memoryEngineSnapshot),
  memoryEngineRecall: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineRecall, input),
  memoryEngineForget: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineForget, input),
  memoryEngineWipe: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineWipe, input),
  memoryEngineRemember: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineRemember, input),
  memoryEngineReflect: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineReflect, input),
  memoryEngineBuildModel: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineBuildModel, input),
  memoryEngineAddFact: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineAddFact, input),
  memoryEngineUpdateFact: (input: unknown) => ipcRenderer.invoke(IPC.memoryEngineUpdateFact, input),
  /* Secured Memory: password-locked credential vault. Passwords/secrets are
   * write-only inputs; every reply is a secret-free status or entry view. */
  secureMemory: {
    status: (): Promise<SecureMemoryStatus> => ipcRenderer.invoke(IPC.secureMemoryStatus),
    init: (input: { password: string }): Promise<SecureMemoryStatus> =>
      ipcRenderer.invoke(IPC.secureMemoryInit, input),
    unlock: (input: { password: string }): Promise<SecureMemoryStatus> =>
      ipcRenderer.invoke(IPC.secureMemoryUnlock, input),
    lock: (): Promise<SecureMemoryStatus> => ipcRenderer.invoke(IPC.secureMemoryLock),
    list: (): Promise<SecureMemoryEntryView[]> => ipcRenderer.invoke(IPC.secureMemoryList),
    add: (input: SecureMemoryAddInput): Promise<SecureMemoryEntryView> =>
      ipcRenderer.invoke(IPC.secureMemoryAdd, input),
    update: (input: SecureMemoryUpdateInput): Promise<SecureMemoryEntryView> =>
      ipcRenderer.invoke(IPC.secureMemoryUpdate, input),
    delete: (input: { id: string }): Promise<SecureMemoryDeleteResult> =>
      ipcRenderer.invoke(IPC.secureMemoryDelete, input)
  },
  /* Agent Systems: secret-free status snapshot for the Policies surface,
     plus the Mission Control operational actions over the same services. */
  agentSystems: {
    status: (): Promise<AgentSystemsStatus> => ipcRenderer.invoke(IPC.agentSystemsStatus),
    runPause: (input: { runId: string; reason?: string }): Promise<unknown> =>
      ipcRenderer.invoke(IPC.enterpriseRunPause, input),
    runResume: (input: { runId: string }): Promise<unknown> =>
      ipcRenderer.invoke(IPC.enterpriseRunResume, input),
    budgetSet: (input: {
      scopeKind: 'company' | 'agent' | 'project'
      scopeId: string
      limitUsd: number
    }): Promise<unknown> => ipcRenderer.invoke(IPC.enterpriseBudgetSet, input),
    incidentResolve: (input: {
      id: string
      approver: string
      raiseLimitUsd?: number
      note?: string
    }): Promise<unknown> => ipcRenderer.invoke(IPC.enterpriseIncidentResolve, input),
    grantRevoke: (input: { grantId: string }): Promise<{ revoked: boolean }> =>
      ipcRenderer.invoke(IPC.enterpriseGrantRevoke, input),
    computeProbe: (input: { id: string }): Promise<unknown> =>
      ipcRenderer.invoke(IPC.enterpriseComputeProbe, input),
    teammateHandoffCreate: (input: {
      fromTeammateId: string
      toTeammateId: string
      task: string
      payload?: unknown
    }): Promise<unknown> => ipcRenderer.invoke(IPC.teammateHandoffCreate, input),
    teammateHandoffsList: (input?: { teammateId?: string; limit?: number }): Promise<TeammateHandoffView[]> =>
      ipcRenderer.invoke(IPC.teammateHandoffsList, input ?? {}),
    hooksList: (): Promise<HookRecordView[]> => ipcRenderer.invoke(IPC.hooksList),
    hooksCreate: (input: HookCreateInput): Promise<HookRecordView> =>
      ipcRenderer.invoke(IPC.hooksCreate, input),
    hooksSetEnabled: (input: { id: string; enabled: boolean }): Promise<HookRecordView> =>
      ipcRenderer.invoke(IPC.hooksSetEnabled, input),
    hooksDelete: (input: { id: string }): Promise<HookRecordView> =>
      ipcRenderer.invoke(IPC.hooksDelete, input),
    hooksCheck: (input: { command: string }): Promise<HookCheckView> =>
      ipcRenderer.invoke(IPC.hooksCheck, input),
    goalsList: (): Promise<GoalRecordView[]> => ipcRenderer.invoke(IPC.goalsList),
    goalsCreate: (input: GoalCreateInput): Promise<GoalRecordView> =>
      ipcRenderer.invoke(IPC.goalsCreate, input),
    goalsGet: (input: { id: string }): Promise<GoalRecordView | null> =>
      ipcRenderer.invoke(IPC.goalsGet, input),
    desk: {
      get: () => ipcRenderer.invoke(IPC.deskGet),
      save: (input) => ipcRenderer.invoke(IPC.deskSave, input),
      close: (input) => ipcRenderer.invoke(IPC.deskClose, input),
      remove: (input) => ipcRenderer.invoke(IPC.deskRemove, input),
      chased: (input) => ipcRenderer.invoke(IPC.deskChased, input),
      settings: (input) => ipcRenderer.invoke(IPC.deskSettings, input),
      openFile: () => ipcRenderer.invoke(IPC.deskOpenFile),
      importFile: (input) => ipcRenderer.invoke(IPC.deskImportFile, input),
      proof: () => ipcRenderer.invoke(IPC.deskProof),
      finishLine: (input) => ipcRenderer.invoke(IPC.deskFinishLine, input),
      signoff: (input) => ipcRenderer.invoke(IPC.deskSignoff, input)
    } satisfies DeskApi,
    computerHandoff: {
      status: (input?: { scope?: string }): Promise<ComputerHandoffView> =>
        ipcRenderer.invoke(IPC.computerHandoffStatus, input ?? {}),
      request: (input: { reason: string; scope?: string; requestedBy?: string; ttlMs?: number }): Promise<ComputerHandoffView> =>
        ipcRenderer.invoke(IPC.computerHandoffRequest, input),
      take: (input?: { scope?: string; by?: string }): Promise<ComputerHandoffView> =>
        ipcRenderer.invoke(IPC.computerHandoffTake, input ?? {}),
      release: (input?: { scope?: string; reason?: string }): Promise<ComputerHandoffView> =>
        ipcRenderer.invoke(IPC.computerHandoffRelease, input ?? {})
    },
    proactiveLoop: {
      overview: (): Promise<ProactiveLoopOverviewView> =>
        ipcRenderer.invoke(IPC.proactiveLoopOverview),
      setPaused: (input: { paused: boolean }): Promise<{ paused: boolean }> =>
        ipcRenderer.invoke(IPC.proactiveLoopPause, input),
      beat: (input: { coworkerId: string }): Promise<ProactiveLoopHeartbeatView> =>
        ipcRenderer.invoke(IPC.proactiveLoopBeat, input),
      watches: {
        list: (input?: { coworkerId?: string }): Promise<ProactiveLoopWatchView[]> =>
          ipcRenderer.invoke(IPC.proactiveLoopWatchesList, input ?? {}),
        create: (input: ProactiveLoopWatchCreateInput): Promise<ProactiveLoopWatchView> =>
          ipcRenderer.invoke(IPC.proactiveLoopWatchesCreate, input),
        setEnabled: (input: { watchId: string; enabled: boolean }): Promise<ProactiveLoopWatchView> =>
          ipcRenderer.invoke(IPC.proactiveLoopWatchesSetEnabled, input)
      },
      initiatives: {
        list: (input?: {
          status?: ProactiveLoopInitiativeStatus
          coworkerId?: string
        }): Promise<ProactiveLoopInitiativeView[]> =>
          ipcRenderer.invoke(IPC.proactiveLoopInitiativesList, input ?? {}),
        dispatch: (input: {
          initiativeId: string
          runId: string
          estimatedCostMicros: number
        }): Promise<ProactiveLoopInitiativeView> =>
          ipcRenderer.invoke(IPC.proactiveLoopInitiativesDispatch, input),
        settle: (input: {
          initiativeId: string
          outcome: string
        }): Promise<ProactiveLoopInitiativeView> =>
          ipcRenderer.invoke(IPC.proactiveLoopInitiativesSettle, input)
      },
      nudges: {
        list: (input?: { ownerId?: string }): Promise<ProactiveLoopNudgeView[]> =>
          ipcRenderer.invoke(IPC.proactiveLoopNudgesList, input ?? {}),
        resolve: (input: {
          nudgeId: string
          resolution: 'delivered' | 'cancelled' | 'superseded'
        }): Promise<ProactiveLoopNudgeView> =>
          ipcRenderer.invoke(IPC.proactiveLoopNudgesResolve, input)
      },
      cadence: {
        install: (input: {
          definitions: ProactiveLoopCadenceView[]
        }): Promise<{ installed: number }> =>
          ipcRenderer.invoke(IPC.proactiveLoopCadenceInstall, input),
        pass: (): Promise<string[]> => ipcRenderer.invoke(IPC.proactiveLoopCadencePass)
      }
    },
    company: {
      charter: (): Promise<CompanyCharterView> => ipcRenderer.invoke(IPC.companyCharter),
      departments: (): Promise<CompanyDepartmentView[]> =>
        ipcRenderer.invoke(IPC.companyDepartments),
      operatingSystem: (): Promise<CompanyOperatingSystemView> =>
        ipcRenderer.invoke(IPC.companyOperatingSystem),
      roster: (): Promise<CompanyPositionView[]> => ipcRenderer.invoke(IPC.companyRoster),
      bootstrapStatus: (): Promise<CompanyBootstrapStatusView> =>
        ipcRenderer.invoke(IPC.companyBootstrapStatus),
      bootstrapRun: (): Promise<{ assignments: Record<string, string>; seatCount: number }> =>
        ipcRenderer.invoke(IPC.companyBootstrapRun),
      dismantle: (): Promise<{ retired: number }> => ipcRenderer.invoke(IPC.companyDismantle)
    },
    harness: {
      status: (): Promise<HarnessStatusView> => ipcRenderer.invoke(IPC.harnessStatus),
      verifyReceipts: (): Promise<HarnessReceiptVerifyView> =>
        ipcRenderer.invoke(IPC.harnessReceiptsVerify)
    }
  },
  /* RECOVERR: durable-execution recovery. Fixed doors only - ids and bounded
     text in, typed views out; no store path or arbitrary channel crosses. */
  recoverr: {
    status: () => ipcRenderer.invoke(IPC.recoverrStatus),
    list: () => ipcRenderer.invoke(IPC.recoverrList),
    recover: (input) => ipcRenderer.invoke(IPC.recoverrRecover, input),
    suspend: (input) => ipcRenderer.invoke(IPC.recoverrSuspend, input),
    resume: (input) => ipcRenderer.invoke(IPC.recoverrResume, input),
    cancel: (input) => ipcRenderer.invoke(IPC.recoverrCancel, input)
  },
  permissionsRulesList: () => ipcRenderer.invoke(IPC.permissionsRulesList),
  permissionsRulesAdd: (input: { tool: string; pattern: string; action: 'allow' | 'ask' | 'deny' }) =>
    ipcRenderer.invoke(IPC.permissionsRulesAdd, input),
  permissionsRulesRemove: (id: string) => ipcRenderer.invoke(IPC.permissionsRulesRemove, id),
  horizonMissionCreate: (input: unknown) => ipcRenderer.invoke(IPC.horizonMissionCreate, input),
  horizonMissionList: () => ipcRenderer.invoke(IPC.horizonMissionList),
  horizonMissionGet: (id: string) => ipcRenderer.invoke(IPC.horizonMissionGet, id),
  horizonMissionCancel: (id: string) => ipcRenderer.invoke(IPC.horizonMissionCancel, id),
  horizonMissionResume: (id: string) => ipcRenderer.invoke(IPC.horizonMissionResume, id),

  marketplaceCatalog: () => ipcRenderer.invoke(IPC.marketplaceCatalog),
  marketplaceInstall: (slug: string, config?: Record<string, string>) =>
    ipcRenderer.invoke(IPC.marketplaceInstall, slug, config),
  marketplaceUninstall: (slug: string) => ipcRenderer.invoke(IPC.marketplaceUninstall, slug),

  /* Ready-made agents: the catalog is main-process data; install hires one
     teammate through the registry singleton. Fixed methods, one per channel. */
  marketplaceAgents: {
    list: (): Promise<MarketplaceAgentView[]> => ipcRenderer.invoke(IPC.marketplaceAgentsList),
    install: (id: string): Promise<MarketplaceAgentInstallResult> =>
      ipcRenderer.invoke(IPC.marketplaceAgentsInstall, id)
  },

  autonomousScheduleRoutine: (input: unknown) => ipcRenderer.invoke(IPC.autonomousScheduleRoutine, input),
  autonomousListRoutines: () => ipcRenderer.invoke(IPC.autonomousListRoutines),
  autonomousCancelRoutine: (id: string) => ipcRenderer.invoke(IPC.autonomousCancelRoutine, id),

  browserView: {
    state: (taskId: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewState, taskId),
    create: (taskId: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewCreate, taskId),
    navigate: (taskId: string, url: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewNavigate, taskId, url),
    back: (taskId: string): Promise<BrowserViewState> => ipcRenderer.invoke(IPC.browserViewBack, taskId),
    forward: (taskId: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewForward, taskId),
    reload: (taskId: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewReload, taskId),
    close: (taskId: string): Promise<BrowserViewState> =>
      ipcRenderer.invoke(IPC.browserViewClose, taskId),
    setBounds: (taskId: string, bounds: BrowserViewBounds | null): Promise<void> =>
      ipcRenderer.invoke(IPC.browserViewSetBounds, { taskId, bounds }),
    show: (taskId: string): Promise<void> => ipcRenderer.invoke(IPC.browserShow, taskId),
    tabsList: (scope: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabsList, { taskId: scope }),
    tabCreate: (scope: string, url?: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabCreate, { taskId: scope, url }),
    tabClose: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabClose, { taskId: scope, tabId }),
    tabActivate: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabActivate, { taskId: scope, tabId }),
    tabSetBounds: (scope: string, tabId: string, bounds: BrowserViewBounds | null): Promise<void> =>
      ipcRenderer.invoke(IPC.browserTabSetBounds, { taskId: scope, tabId, bounds }),
    tabNavigate: (scope: string, tabId: string, url: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabNavigate, { taskId: scope, tabId, url }),
    tabBack: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabBack, { taskId: scope, tabId }),
    tabForward: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabForward, { taskId: scope, tabId }),
    tabReload: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabReload, { taskId: scope, tabId }),
    tabStop: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabStop, { taskId: scope, tabId }),
    tabFind: (scope: string, tabId: string, text: string, forward = true): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabFind, { taskId: scope, tabId, text, forward }),
    tabZoom: (scope: string, tabId: string, level: number): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabZoom, { taskId: scope, tabId, level }),
    tabDuplicate: (scope: string, tabId: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabDuplicate, { taskId: scope, tabId }),
    tabReopen: (scope: string): Promise<BrowserTabsState> =>
      ipcRenderer.invoke(IPC.browserTabReopen, { taskId: scope }),
    tabPrint: (scope: string, tabId: string): Promise<{ path: string; filename: string }> =>
      ipcRenderer.invoke(IPC.browserTabPrint, { taskId: scope, tabId }),
    browsingClear: (scope?: string): Promise<void> =>
      ipcRenderer.invoke(IPC.browserBrowsingClear, { taskId: scope }),
    historyList: (): Promise<BrowserHistoryEntry[]> => ipcRenderer.invoke(IPC.browserHistoryList),
    historyClear: (): Promise<void> => ipcRenderer.invoke(IPC.browserHistoryClear),
    signIns: (input: { keep?: boolean; forget?: 'personal' | 'work' }): Promise<{ keep: boolean }> =>
      ipcRenderer.invoke(IPC.browserSignIns, input),
    importDetect: (): Promise<DetectedBrowser[]> => ipcRenderer.invoke(IPC.browserImportDetect),
    importBookmarks: (input: {
      browserId: 'edge' | 'chrome'
      profileDir: string
    }): Promise<ImportedBookmark[]> => ipcRenderer.invoke(IPC.browserImportBookmarks, input),
    importHistory: (input: {
      browserId: 'edge' | 'chrome'
      profileDir: string
      limit?: number
      sites?: string[]
    }): Promise<number> => ipcRenderer.invoke(IPC.browserImportHistory, input),
    importSignIns: (input: BrowserSignInImportRequest): Promise<BrowserSignInImportResult> =>
      ipcRenderer.invoke(IPC.browserImportSignIns, input),
    importSites: (input: BrowserProfileSource): Promise<string[]> =>
      ipcRenderer.invoke(IPC.browserImportSites, input),
    downloadsList: (): Promise<BrowserDownloadEntry[]> => ipcRenderer.invoke(IPC.browserDownloadsList),
    downloadReveal: (id: string): Promise<boolean> =>
      ipcRenderer.invoke(IPC.browserDownloadReveal, { id })
  },

  terminal: {
    create: (input: { taskId: string; cols?: number; rows?: number; title?: string }): Promise<TerminalSessionInfo> =>
      ipcRenderer.invoke(IPC.terminalCreate, input),
    list: (taskId: string): Promise<TerminalSessionInfo[]> =>
      ipcRenderer.invoke(IPC.terminalList, taskId),
    buffer: (sessionId: string): Promise<string> =>
      ipcRenderer.invoke(IPC.terminalBuffer, sessionId),
    write: (sessionId: string, data: string): Promise<void> =>
      ipcRenderer.invoke(IPC.terminalWrite, sessionId, data),
    resize: (sessionId: string, cols: number, rows: number): Promise<void> =>
      ipcRenderer.invoke(IPC.terminalResize, sessionId, cols, rows),
    stop: (sessionId: string): Promise<void> => ipcRenderer.invoke(IPC.terminalStop, sessionId),
    remove: (sessionId: string): Promise<void> => ipcRenderer.invoke(IPC.terminalRemove, sessionId),
    onData: (cb: (event: TerminalDataEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: TerminalDataEvent): void => cb(payload)
      ipcRenderer.on(IPC.eventTerminal, listener)
      return () => ipcRenderer.removeListener(IPC.eventTerminal, listener)
    }
  },

  librarySnapshot: () => ipcRenderer.invoke(IPC.librarySnapshot),
  libraryCreateCollection: (name: string) => ipcRenderer.invoke(IPC.libraryCollectionCreate, name),
  libraryCreatePage: (input: LibraryPageInput) => ipcRenderer.invoke(IPC.libraryPageCreate, input),
  libraryUpdatePage: (id: string, patch: LibraryPagePatch) =>
    ipcRenderer.invoke(IPC.libraryPageUpdate, id, patch),
  libraryDeletePage: (id: string) => ipcRenderer.invoke(IPC.libraryPageDelete, id),
  onLibraryChanged: (cb: () => void) => {
    const listener = (): void => cb()
    ipcRenderer.on(IPC.eventLibrary, listener)
    return () => ipcRenderer.removeListener(IPC.eventLibrary, listener)
  },

  tableGetState: () => ipcRenderer.invoke(IPC.tableGetState),
  tableHost: (input: TableHostInput) => ipcRenderer.invoke(IPC.tableHost, input),
  tableJoin: (input: TableJoinInput) => ipcRenderer.invoke(IPC.tableJoin, input),
  tableSetGoal: (input: TableGoalInput) => ipcRenderer.invoke(IPC.tableSetGoal, input),
  tablePropose: (input: TableProposalInput) => ipcRenderer.invoke(IPC.tablePropose, input),
  tableTurnKey: (proposalId: string) => ipcRenderer.invoke(IPC.tableTurnKey, proposalId),
  tableWithdraw: (proposalId: string) => ipcRenderer.invoke(IPC.tableWithdraw, proposalId),
  tablePublish: (proposalId: string) => ipcRenderer.invoke(IPC.tablePublish, proposalId),
  tableMarkDone: (proposalId: string) => ipcRenderer.invoke(IPC.tableMarkDone, proposalId),
  tableLeave: () => ipcRenderer.invoke(IPC.tableLeave),

  onTaskEvent: (cb: (event: TaskEvent) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: TaskEvent): void => cb(payload)
    ipcRenderer.on(IPC.eventTask, listener)
    return () => ipcRenderer.removeListener(IPC.eventTask, listener)
  },
  onApprovalRequest: (cb: (request: ApprovalRequest) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: ApprovalRequest): void =>
      cb(payload)
    ipcRenderer.on(IPC.eventApproval, listener)
    return () => ipcRenderer.removeListener(IPC.eventApproval, listener)
  },

  auditSummary: () => ipcRenderer.invoke(AUDIT_IPC.summary),
  auditEvents: (query?: AuditEventQuery) => ipcRenderer.invoke(AUDIT_IPC.events, query),
  auditExport: () => ipcRenderer.invoke(AUDIT_IPC.export),
  auditVerify: () => ipcRenderer.invoke(AUDIT_IPC.verify),
  inspectDlp: (text: string, categories?: SensitiveDataCategory[]) =>
    ipcRenderer.invoke(GOVERNANCE_IPC.inspect, text, categories),
  rsiralsSnapshot: () => ipcRenderer.invoke(RSIRALS_IPC.snapshot),
  enterpriseControl: {
    snapshot: () => ipcRenderer.invoke(COWORK_CONTROL_IPC.snapshot),
    mutate: (mutation: EnterpriseControlMutation) =>
      ipcRenderer.invoke(COWORK_CONTROL_IPC.mutate, mutation),
    authorize: (request: EnterpriseAuthorization) =>
      ipcRenderer.invoke(COWORK_CONTROL_IPC.authorize, request),
    revision: (revision: number) => ipcRenderer.invoke(COWORK_CONTROL_IPC.revision, revision)
  },

  /* â”€â”€ Nomos: the governance gate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  governanceSummary: () => ipcRenderer.invoke(NOMOS_IPC.summary),
  governanceRecent: (limit?: number) => ipcRenderer.invoke(NOMOS_IPC.recent, limit),
  governanceEngageKill: (reason: string) => ipcRenderer.invoke(NOMOS_IPC.kill, { reason }),
  /* F-00: explicit re-authentication before a release. This is the operator's
   * fresh confirming gesture; the main process mints and holds the single-use
   * authorization that the release step then consumes. */
  governanceAuthorizeKillRelease: (password?: string) =>
    ipcRenderer.invoke(IPC.nomosAuthorizeKillRelease, password ? { password } : {}),
  governanceReleaseKill: () => ipcRenderer.invoke(NOMOS_IPC.release),
  /* Replay a candidate rule against the actions already recorded, so a policy
   * can be judged before it is published. The simulator existed with no door:
   * a handler on a channel nothing called is not a capability. */
  governanceSimulate: (input: PolicySimulateInput) =>
    ipcRenderer.invoke(IPC.policySimulate, input),

  /* â”€â”€ Sphragis: the signed receipt chain â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  receiptSummary: () => ipcRenderer.invoke(SPHRAGIS_IPC.summary),
  receiptRecent: (limit?: number) => ipcRenderer.invoke(SPHRAGIS_IPC.recent, limit),
  receiptVerify: () => ipcRenderer.invoke(SPHRAGIS_IPC.verify),

  /* â”€â”€ Missions: the durable missions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  missionList: () => ipcRenderer.invoke(MISSIONS_IPC.list),
  missionGet: (missionId: string) => ipcRenderer.invoke(MISSIONS_IPC.get, missionId),
  missionApprove: (input: {
    missionId: string
    approve: boolean
    by: string
    note?: string
  }) => ipcRenderer.invoke(MISSIONS_IPC.approve, input),
  missionCancel: (missionId: string) => ipcRenderer.invoke(MISSIONS_IPC.cancel, missionId),
  missionResume: (missionId: string) => ipcRenderer.invoke(MISSIONS_IPC.resume, missionId),
  missionReconcile: (missionId: string, resolution?: 'done' | 'failed') =>
    ipcRenderer.invoke(MISSIONS_IPC.reconcile, { missionId, resolution }),
  missionStartRepoScan: (root: string) => ipcRenderer.invoke(MISSIONS_IPC.startRepoScan, { root }),

  /* â”€â”€ Team Playbooks & Proof of Work â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  teamPlaybookList: () => ipcRenderer.invoke(IPC.teamPlaybookList),
  teamPlaybookDelete: (id: string) => ipcRenderer.invoke(IPC.teamPlaybookDelete, id),
  teamPlaybookSnapshot: (input: unknown) => ipcRenderer.invoke(IPC.teamPlaybookSnapshot, input),
  teamPlaybookInstantiate: (input: unknown) => ipcRenderer.invoke(IPC.teamPlaybookInstantiate, input),

  proofOfWorkList: (teamSessionId?: string) => ipcRenderer.invoke(IPC.proofOfWorkList, teamSessionId),
  proofOfWorkExportCertificate: (input: unknown) => ipcRenderer.invoke(IPC.proofOfWorkExportCertificate, input),

  /* â”€â”€ Diabaterion: Agent Passport System â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  passportList: () => ipcRenderer.invoke(IPC.passportList),
  passportVerify: (passportId: string) => ipcRenderer.invoke(IPC.passportVerify, passportId),

  /* â”€â”€ Harmonia: Executive Decision Card Feed (Open-Tandem Model) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  harmoniaList: (status?: HarmoniaDecisionStatus) => ipcRenderer.invoke(IPC.harmoniaList, status),
  harmoniaCreate: (input: HarmoniaDecisionInput) => ipcRenderer.invoke(IPC.harmoniaCreate, input),
  harmoniaDecide: (input: { cardId: string; decision: 'accept' | 'reject'; comment?: string }) =>
    ipcRenderer.invoke(IPC.harmoniaDecide, input),

  /* â”€â”€ ROOK: Unified Dual-Engine & Digital Worker â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  rookStatus: () => ipcRenderer.invoke(IPC.rookStatus),
  rookSetPermission: (mode: 'plan' | 'build' | 'yolo') => ipcRenderer.invoke(IPC.rookSetPermission, mode),
  rookListChangeRequests: () => ipcRenderer.invoke(IPC.rookListChangeRequests),
  rookReviewChangeRequest: (id: string, decision: 'approved' | 'rejected') =>
    ipcRenderer.invoke(IPC.rookReviewChangeRequest, id, decision),
  rookApplyChangeRequest: (id: string) => ipcRenderer.invoke(IPC.rookApplyChangeRequest, id),
  rookListDeliverables: () => ipcRenderer.invoke(IPC.rookListDeliverables),


  /* â”€â”€ Promey: Proactive Executive Tandem Substrate â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  promeyStatus: () => ipcRenderer.invoke(IPC.promeyStatus),
  promeyGenerateBrief: (userName?: string, workspaceName?: string) =>
    ipcRenderer.invoke(IPC.promeyGenerateBrief, userName, workspaceName),
  promeyListTriage: () => ipcRenderer.invoke(IPC.promeyListTriage),
  promeyIngestTriage: (item: unknown) => ipcRenderer.invoke(IPC.promeyIngestTriage, item),
  promeyResolveTriage: (id: string, note?: string) =>
    ipcRenderer.invoke(IPC.promeyResolveTriage, id, note),
  promeyListApprovals: () => ipcRenderer.invoke(IPC.promeyListApprovals),
  promeySubmitApproval: (id: string, decision: unknown, note?: string) =>
    ipcRenderer.invoke(IPC.promeySubmitApproval, id, decision, note),

  /* â”€â”€ Work engine: Skill catalogue â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€ */
  coworkSearchSkills: (query: string) => ipcRenderer.invoke(IPC.coworkSearchSkills, query),

  /* Personal engine: the typed engine bridge. */
  cothink: createCoThinkBridge(),

  /* Personal engine handoff capsules. */
  cothinkHandoffs: () => ipcRenderer.invoke(IPC.cothinkHandoffs),
  cothinkContinue: (handoffId: string) => ipcRenderer.invoke(IPC.cothinkContinue, handoffId),
  cothinkLaunch: () => ipcRenderer.invoke(IPC.cothinkLaunch),

  /* Common sub-agent layer (one runner shared by both modes). */
  subagentsList: (taskId?: string): Promise<SubagentRun[]> =>
    ipcRenderer.invoke(IPC.subagentsList, taskId),
  subagentCancel: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.subagentCancel, id),
  subagentsSwitchboard: (): Promise<SubagentSwitchboardView> =>
    ipcRenderer.invoke(IPC.subagentsSwitchboard),
  ephemeralSubagentsList: (
    filter?: EphemeralSubagentListFilter
  ): Promise<EphemeralSubagentSnapshot> => ipcRenderer.invoke(IPC.ephemeralSubagentsList, filter),
  ephemeralSubagentTrigger: (
    input: EphemeralSubagentTriggerInput
  ): Promise<EphemeralSubagentRun> => ipcRenderer.invoke(IPC.ephemeralSubagentTrigger, input),
  ephemeralSubagentCancel: (id: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.ephemeralSubagentCancel, id),

  backend: {
    settings: () => ipcRenderer.invoke(IPC.backendSettingsGet),
    saveSettings: (patch: Partial<BackendSettingsPublic>) =>
      ipcRenderer.invoke(IPC.backendSettingsSave, patch),
    credits: () => ipcRenderer.invoke(IPC.backendCredits),
    themes: () => ipcRenderer.invoke(IPC.backendThemes),
    modes: () => ipcRenderer.invoke(IPC.backendModes),
    providers: () => ipcRenderer.invoke(IPC.backendProviders),
    tiers: () => ipcRenderer.invoke(IPC.backendTiers),
    listMemories: () => ipcRenderer.invoke(IPC.backendMemoryList),
    addMemory: (input: { text: string; scope?: string; tags?: string[] }) =>
      ipcRenderer.invoke(IPC.backendMemoryAdd, input),
    removeMemory: (id: string) => ipcRenderer.invoke(IPC.backendMemoryRemove, id),
    importMemories: (text: string) => ipcRenderer.invoke(IPC.backendMemoryImport, text),
    usage: () => ipcRenderer.invoke(IPC.backendUsageSummary),
    startGateway: () => ipcRenderer.invoke(IPC.backendGatewayStart),
    stopGateway: () => ipcRenderer.invoke(IPC.backendGatewayStop),
    gatewayStatus: () => ipcRenderer.invoke(IPC.backendGatewayStatus),
    gatewayToken: () => ipcRenderer.invoke(IPC.backendGatewayToken),
    subscriptionStatus: () => ipcRenderer.invoke(IPC.backendSubscriptionAccountStatus),
    subscriptionModels: () => ipcRenderer.invoke(IPC.backendSubscriptionAccountModels),
    workStatus: () => ipcRenderer.invoke(IPC.backendWorkStatus),
    workBeginSignIn: (clientId?: string) =>
      ipcRenderer.invoke(IPC.backendWorkBeginSignIn, clientId),
    workCompleteSignIn: () => ipcRenderer.invoke(IPC.backendWorkCompleteSignIn),
    workDisconnect: () => ipcRenderer.invoke(IPC.backendWorkDisconnect),
    workFiles: () => ipcRenderer.invoke(IPC.backendWorkFiles),
    workMail: () => ipcRenderer.invoke(IPC.backendWorkMail),
    computerStatus: () => ipcRenderer.invoke(IPC.backendComputerStatus),
    groundedActionsStatus: () => ipcRenderer.invoke(IPC.backendGroundedActionsStatus),
    marketplaceSearch: (query: string) => ipcRenderer.invoke(IPC.backendMarketplaceSearch, query),
    marketplaceInstall: (id: string) => ipcRenderer.invoke(IPC.backendMarketplaceInstall, id),
    registrySearch: (query: string) => ipcRenderer.invoke(IPC.backendRegistrySearch, query),
    externalAgentStatus: () => ipcRenderer.invoke(IPC.backendExternalAgentStatus),
    answerPermission: (id: string, allowed: boolean) =>
      ipcRenderer.invoke(IPC.backendPermissionAnswer, id, allowed),
    onEvent: (cb: (event: BackendEvent) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: BackendEvent): void =>
        cb(payload)
      ipcRenderer.on(IPC.eventBackend, listener)
      return () => ipcRenderer.removeListener(IPC.eventBackend, listener)
    }
  },
  os: {
    getState: () => ipcRenderer.invoke(IPC.osGetState, {}),
    switchVault: (vault: 'personal' | 'work') => ipcRenderer.invoke(IPC.osSwitchVault, vault),
    checkMismatch: (text: string) => ipcRenderer.invoke(IPC.osCheckMismatch, text),
    setAirgap: (enabled: boolean) => ipcRenderer.invoke(IPC.osSetAirgap, enabled),
    unlearnSource: (input: { vault: 'personal' | 'work'; sourceId: string }) =>
      ipcRenderer.invoke(IPC.osUnlearnSource, input),
    listMemory: (vault?: 'personal' | 'work') => ipcRenderer.invoke(IPC.osListMemory, vault),
    lockFact: (input: { factId: string; locked: boolean }) => ipcRenderer.invoke(IPC.osLockFact, input),
    promoteQuarantine: (factId: string) => ipcRenderer.invoke(IPC.osPromoteQuarantine, factId),
    exportAudit: (input: { vault?: 'personal' | 'work'; format: 'otlp' | 'cef' | 'eu_ai_act' }) =>
      ipcRenderer.invoke(IPC.osExportAudit, input),
    listLedger: (vault?: 'personal' | 'work') => ipcRenderer.invoke(IPC.osListLedger, vault),
    listWorkflows: (vault?: 'personal' | 'work') => ipcRenderer.invoke(IPC.osListWorkflows, vault),
    listCowCommits: (vault?: 'personal' | 'work') => ipcRenderer.invoke(IPC.osListCowCommits, vault),
    rollbackCow: (commitId: string) => ipcRenderer.invoke(IPC.osRollbackCow, commitId),
    lockWork: () => ipcRenderer.invoke(IPC.osLockWork, {}),
    unlockWork: (passcode?: string) => ipcRenderer.invoke(IPC.osUnlockWork, passcode ? { passcode } : {}),
    wipeWorkVault: () => ipcRenderer.invoke(IPC.osWipeWorkVault, { confirm: 'WIPE_WORK_VAULT' }),
  },
  controlPlane: {
    status: () => ipcRenderer.invoke(IPC.controlPlaneStatus),
    openInstallation: (input: { id?: string; name: string; ownerPrincipalId?: string }) =>
      ipcRenderer.invoke(IPC.controlPlaneOpenInstallation, input),
    listNamespaces: (installationId: string, principalId: string) =>
      ipcRenderer.invoke(IPC.controlPlaneListNamespaces, { installationId, principalId }),
    createNamespace: (input: {
      installationId: string
      principalId: string
      name: string
      description?: string
    }) => ipcRenderer.invoke(IPC.controlPlaneCreateNamespace, input),
    listAgents: (installationId: string, namespaceId: string, principalId: string) =>
      ipcRenderer.invoke(IPC.controlPlaneListAgents, { installationId, namespaceId, principalId }),
    defineAgent: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      name: string
      spec: Record<string, unknown>
    }) => ipcRenderer.invoke(IPC.controlPlaneDefineAgent, input),
    deployRevision: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      agentId: string
      revisionId: string
      driver?: string
    }) => ipcRenderer.invoke(IPC.controlPlaneDeployRevision, input),
    rollbackRevision: (input: {
      installationId: string
      namespaceId: string
      principalId: string
      agentId: string
      targetRevisionId: string
    }) => ipcRenderer.invoke(IPC.controlPlaneRollbackRevision, input),
    listAudit: (installationId: string, namespaceId: string, principalId: string, limit?: number) =>
      ipcRenderer.invoke(IPC.controlPlaneListAudit, { installationId, namespaceId, principalId, limit }),
    onEvent: (cb: (event: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, payload: unknown): void => cb(payload)
      ipcRenderer.on(IPC.eventAgui, listener)
      return () => ipcRenderer.removeListener(IPC.eventAgui, listener)
    }
  },
  triggers: {
    status: () => ipcRenderer.invoke(IPC.triggerRuntimeStatus),
    reload: () => ipcRenderer.invoke(IPC.triggerRuntimeReload),
    dispatchEvent: (input: {
      triggerId: string
      kind?: 'app' | 'connector'
      app?: string
      connector?: string
      event?: string
      payload?: Record<string, unknown>
    }) => ipcRenderer.invoke(IPC.triggerRuntimeDispatchEvent, input)
  },
  /* Coworkers: the real registry bridge behind the Agents page. Main resolves
     the Engine and records its toolbelt and approval posture; both replies are
     secret-free views. */
  teammate: {
    create: (input: TeammateCreateInput): Promise<TeammateCoworkerView> =>
      ipcRenderer.invoke(IPC.teammateCreate, input),
    update: (input: TeammateUpdateInput): Promise<TeammateCoworkerView> =>
      ipcRenderer.invoke(IPC.teammateUpdate, input),
    delete: (input: { id: string }): Promise<boolean> =>
      ipcRenderer.invoke(IPC.teammateDelete, input)
  },
  workforce: {
    snapshot: () => ipcRenderer.invoke(IPC.workforceSnapshot),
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
    }) => ipcRenderer.invoke(IPC.workforceSpawn, input),
    bindModel: (specialistId: string, binding: { providerId: string; modelId: string; endpointUrl?: string }) =>
      ipcRenderer.invoke(IPC.workforceBindModel, { specialistId, binding }),
    decompose: (input: {
      goal: string
      compartment: 'work' | 'personal' | 'shared'
      budgetCents: number
      subtasks?: Array<{ title: string; ownerSpecialistId?: string }>
    }) => ipcRenderer.invoke(IPC.workforceDecompose, input),
    updateTask: (taskId: string, state: 'queued' | 'active' | 'blocked' | 'done', addSpentCents?: number) =>
      ipcRenderer.invoke(IPC.workforceUpdateTask, { taskId, state, addSpentCents }),
    relay: (input: {
      fromSpecialistId: string
      toSpecialistId: string
      missionId: string
      summary: string
    }) => ipcRenderer.invoke(IPC.workforceRelay, input),
    killCompartment: (compartment: 'work' | 'personal', paused: boolean) =>
      ipcRenderer.invoke(IPC.workforceKillCompartment, { compartment, paused }),
    morningBrief: () => ipcRenderer.invoke(IPC.workforceMorningBrief)
  },
  appAdapters: {
    list: () => ipcRenderer.invoke(IPC.appAdaptersList),
    probeAll: () => ipcRenderer.invoke(IPC.appAdaptersList, { deep: true }),
    probe: (adapterId: string) => ipcRenderer.invoke(IPC.appAdaptersProbe, { adapterId }),
    execute: (input: { adapterId: string; operation: string; workspace: string; params?: Record<string, unknown> }) =>
      ipcRenderer.invoke(IPC.appAdaptersExecute, input),
    history: (filter?: { adapterId?: string; workspace?: string; limit?: number }) =>
      ipcRenderer.invoke(IPC.appAdaptersHistory, filter ?? {}),
    resources: {
      open: (input: { adapterId: string; workspace: string; path: string }) =>
        ipcRenderer.invoke(IPC.appAdaptersResourceOpen, input),
      stage: (draftId: string, content: string) =>
        ipcRenderer.invoke(IPC.appAdaptersResourceStage, { draftId, content }),
      commit: (draftId: string) => ipcRenderer.invoke(IPC.appAdaptersResourceCommit, { draftId }),
      discard: (draftId: string) => ipcRenderer.invoke(IPC.appAdaptersResourceDiscard, { draftId }),
      list: (filter?: { adapterId?: string; state?: AdapterDraftState }) =>
        ipcRenderer.invoke(IPC.appAdaptersResourceList, filter ?? {}),
      get: (draftId: string) => ipcRenderer.invoke(IPC.appAdaptersResourceGet, { draftId })
    },
    bundles: {
      create: (input: { name: string; workspace: string; paths: string[] }) =>
        ipcRenderer.invoke(IPC.appAdaptersBundleCreate, input),
      list: () => ipcRenderer.invoke(IPC.appAdaptersBundleList),
      get: (bundleId: string) => ipcRenderer.invoke(IPC.appAdaptersBundleGet, { bundleId }),
      check: (bundleId: string) => ipcRenderer.invoke(IPC.appAdaptersBundleCheck, { bundleId }),
      delete: (bundleId: string) => ipcRenderer.invoke(IPC.appAdaptersBundleDelete, { bundleId })
    },
    instances: {
      create: (input: { adapterId: string; workspace: string; label?: string; path?: string }) =>
        ipcRenderer.invoke(IPC.appAdaptersInstanceCreate, input),
      list: (filter?: { state?: 'open' | 'closed' }) =>
        ipcRenderer.invoke(IPC.appAdaptersInstanceList, filter ?? {}),
      get: (instanceId: string) => ipcRenderer.invoke(IPC.appAdaptersInstanceGet, { instanceId }),
      activate: (instanceId: string) =>
        ipcRenderer.invoke(IPC.appAdaptersInstanceActivate, { instanceId }),
      close: (instanceId: string) => ipcRenderer.invoke(IPC.appAdaptersInstanceClose, { instanceId }),
      stage: (instanceId: string, content: string) =>
        ipcRenderer.invoke(IPC.appAdaptersInstanceStage, { instanceId, content }),
      commit: (instanceId: string) => ipcRenderer.invoke(IPC.appAdaptersInstanceCommit, { instanceId })
    },
    mcp: {
      list: () => ipcRenderer.invoke(IPC.appAdaptersMcpList),
      restart: (serverId: string) => ipcRenderer.invoke(IPC.appAdaptersMcpRestart, { serverId }),
      call: (input: { serverId: string; tool: string; workspace: string; args?: Record<string, unknown> }) =>
        ipcRenderer.invoke(IPC.appAdaptersMcpCall, input)
    }
  },
  checkForUpdates: () => ipcRenderer.invoke(IPC.appUpdateCheck),
  openExternal: (url: string) => ipcRenderer.invoke(IPC.appOpenExternal, { url }),

  /* Sovereign plane: one fixed method per sovereign channel, each naming
     its declared IPC constant. Errors are flattened into a serializable
     envelope because Error objects do not survive the context bridge. */
  sovereign: {
    'durable.journal': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableJournal, payload ?? {})),
    'durable.runView': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableRunView, payload ?? {})),
    'durable.saga': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableSaga, payload ?? {})),
    'durable.undo': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableUndo, payload ?? {})),
    'durable.suspensions': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableSuspensions, payload ?? {})),
    'durable.resume': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableResume, payload ?? {})),
    'durable.graphs': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableGraphs, payload ?? {})),
    'durable.graphSave': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableGraphSave, payload ?? {})),
    'durable.graphRun': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableGraphRun, payload ?? {})),
    'durable.graphState': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableGraphState, payload ?? {})),
    'durable.loops': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableLoops, payload ?? {})),
    'durable.grammarCheck': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableGrammarCheck, payload ?? {})),
    'durable.idempotency': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignDurableIdempotency, payload ?? {})),
    'a11y.snapshot': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11ySnapshot, payload ?? {})),
    'a11y.tree': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yTree, payload ?? {})),
    'a11y.plan': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yPlan, payload ?? {})),
    'a11y.execute': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yExecute, payload ?? {})),
    'a11y.batches': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yBatches, payload ?? {})),
    'a11y.vision': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yVision, payload ?? {})),
    'a11y.bridges': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignA11yBridges, payload ?? {})),
    'sandbox.wasmCheck': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSandboxWasmCheck, payload ?? {})),
    'sandbox.runs': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSandboxRuns, payload ?? {})),
    'sandbox.grants': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSandboxGrants, payload ?? {})),
    'sandbox.proxyGrants': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSandboxProxyGrants, payload ?? {})),
    'sandbox.proxyRevoke': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSandboxProxyRevoke, payload ?? {})),
    'kernel.rings': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelRings, payload ?? {})),
    'kernel.ringSave': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelRingSave, payload ?? {})),
    'kernel.traces': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelTraces, payload ?? {})),
    'kernel.escalations': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelEscalations, payload ?? {})),
    'kernel.votes': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelVotes, payload ?? {})),
    'kernel.vote': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignKernelVote, payload ?? {})),
    'memory.facts': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryFacts, payload ?? {})),
    'memory.factSave': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryFactSave, payload ?? {})),
    'memory.notes': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryNotes, payload ?? {})),
    'memory.noteSave': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryNoteSave, payload ?? {})),
    'memory.search': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemorySearch, payload ?? {})),
    'memory.graph': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryGraph, payload ?? {})),
    'memory.lessons': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryLessons, payload ?? {})),
    'memory.procedures': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryProcedures, payload ?? {})),
    'memory.layers': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignMemoryLayers, payload ?? {})),
    'skills.list': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsList, payload ?? {})),
    'skills.get': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsGet, payload ?? {})),
    'skills.install': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsInstall, payload ?? {})),
    'skills.uninstall': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsUninstall, payload ?? {})),
    'skills.runs': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsRuns, payload ?? {})),
    'skills.synthesis': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsSynthesis, payload ?? {})),
    'skills.synthesisDecide': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignSkillsSynthesisDecide, payload ?? {})),
    'router.status': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignRouterStatus, payload ?? {})),
    'router.decide': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignRouterDecide, payload ?? {})),
    'router.prefixStats': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignRouterPrefixStats, payload ?? {})),
    'router.breakers': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignRouterBreakers, payload ?? {})),
    'router.breakerOpen': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignRouterBreakerOpen, payload ?? {})),
    'finops.outcomes': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFinopsOutcomes, payload ?? {})),
    'finops.summary': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFinopsSummary, payload ?? {})),
    'fleet.nodes': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetNodes, payload ?? {})),
    'fleet.shadow': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetShadow, payload ?? {})),
    'fleet.locks': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetLocks, payload ?? {})),
    'fleet.lockAcquire': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetLockAcquire, payload ?? {})),
    'fleet.lockRelease': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetLockRelease, payload ?? {})),
    'fleet.redTeam': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetRedTeam, payload ?? {})),
    'fleet.redTeamRun': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetRedTeamRun, payload ?? {})),
    'fleet.serverState': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetServerState, payload ?? {})),
    'fleet.serverToggle': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignFleetServerToggle, payload ?? {})),
    'launcher.submit': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignLauncherSubmit, payload ?? {})),
    'launcher.history': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignLauncherHistory, payload ?? {})),
    'hud.state': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignHudState, payload ?? {})),
    'hud.control': (payload?: unknown) =>
      sealed(ipcRenderer.invoke(IPC.sovereignHudControl, payload ?? {}))
  },

  /* Engines: what each engine allows, answered by the same core the backend
     enforces with (see main/engines). The UI can never offer more than this. */
  engines: {
    list: (): Promise<EngineSummaryView[]> => ipcRenderer.invoke(IPC.engineList),
    effectiveTools: (input: {
      engineId: EngineId
      enabledTools?: string[]
    }): Promise<EngineEffectiveToolsView> => ipcRenderer.invoke(IPC.engineEffectiveTools, input),
    checkSettings: (input: {
      engineId: EngineId
      patch: Record<string, unknown>
    }): Promise<EnginePolicyCheckView> => ipcRenderer.invoke(IPC.engineCheckSettings, input),
    checkModel: (input: {
      engineId: EngineId
      model?: string | null
      facts?: { id: string; freeTier?: boolean; cloud?: boolean }
    }): Promise<EnginePolicyCheckView> => ipcRenderer.invoke(IPC.engineCheckModel, input),
    scopeGet: (): Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }> =>
      ipcRenderer.invoke(IPC.engineScopeGet),
    scopeSet: (input: {
      group: string
      scope: 'personal' | 'work' | 'shared'
    }): Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }> =>
      ipcRenderer.invoke(IPC.engineScopeSet, input),
    scopeSeed: (input: {
      group: string
      engineId: EngineId
      value: unknown
    }): Promise<{ scopes: Record<string, string>; shared: Record<string, unknown> }> =>
      ipcRenderer.invoke(IPC.engineScopeSeed, input)
  },

  engine: {
    getSpec: (input: { engineId: EngineId }): Promise<EngineSpec> =>
      ipcRenderer.invoke(IPC.engineGetSpec, input),
    listMemory: (input) => ipcRenderer.invoke(IPC.engineListMemory, input),
    writeMemory: (input) => ipcRenderer.invoke(IPC.engineWriteMemory, input),
    deleteMemory: (input) => ipcRenderer.invoke(IPC.engineDeleteMemory, input),
    searchMemory: (input) => ipcRenderer.invoke(IPC.engineSearchMemory, input),
    memoryStats: (input) => ipcRenderer.invoke(IPC.engineMemoryStats, input)
  },

  durable: {
    telemetry: () => ipcRenderer.invoke(IPC.durableTelemetry),
    listRuns: (input) => ipcRenderer.invoke(IPC.durableListRuns, input ?? {}),
    approve: (input) => ipcRenderer.invoke(IPC.durableApprove, input),
    reject: (input) => ipcRenderer.invoke(IPC.durableReject, input),
    pauseRun: (input) => ipcRenderer.invoke(IPC.durablePauseRun, input),
    cancelRun: (input) => ipcRenderer.invoke(IPC.durableCancelRun, input),
    freezeSchedule: (input) => ipcRenderer.invoke(IPC.durableFreezeSchedule, input),
    haltMutations: (input) => ipcRenderer.invoke(IPC.durableHaltMutations, input),
    resumeMutations: () => ipcRenderer.invoke(IPC.durableResumeMutations)
  },

  proactive: {
    status: () => ipcRenderer.invoke(IPC.proactiveStatus),
    setMode: (input) => ipcRenderer.invoke(IPC.proactiveSetMode, input),
    listProposals: (input) => ipcRenderer.invoke(IPC.proactiveListProposals, input ?? {}),
    acceptProposal: (input) => ipcRenderer.invoke(IPC.proactiveAcceptProposal, input),
    dismissProposal: (input) => ipcRenderer.invoke(IPC.proactiveDismissProposal, input),
    listSpawns: (input) => ipcRenderer.invoke(IPC.proactiveListSpawns, input ?? {}),
    pause: () => ipcRenderer.invoke(IPC.proactivePause),
    resume: () => ipcRenderer.invoke(IPC.proactiveResume)
  },

  /* Proceeder: the voice/screen loop. Status is secret-free by construction
     (see services/proceeder.ts); frame bytes never cross the bridge. */
  proceeder: {
    run: (input) => ipcRenderer.invoke(IPC.proceederRun, input),
    stop: () => ipcRenderer.invoke(IPC.proceederStop),
    status: () => ipcRenderer.invoke(IPC.proceederStatus),
    observe: (input) => ipcRenderer.invoke(IPC.proceederObserve, input ?? {}),
    setMode: (mode) => ipcRenderer.invoke(IPC.proceederSetMode, { mode }),
    transcribe: async (audioBase64, mimeType) => {
      const result = await ipcRenderer.invoke(IPC.proceederTranscribe, { audioBase64, mimeType })
      return result?.text ?? ''
    },
    speak: (text) => ipcRenderer.invoke(IPC.proceederSpeak, { text }),
    getSettings: () => ipcRenderer.invoke(IPC.proceederGetSettings),
    setSettings: (patch) => ipcRenderer.invoke(IPC.proceederSetSettings, patch),
    getJournal: (limit) =>
      ipcRenderer.invoke(IPC.proceederGetJournal, limit ? { limit } : {}),
    answerConfirm: (id, approved) =>
      ipcRenderer.invoke(IPC.proceederAnswerConfirm, { id, approved }),
    onEvent: (cb) => {
      const listener = (_event: unknown, payload: unknown) => cb(payload);
      ipcRenderer.on(IPC.proceederEvent, listener);
      return () => ipcRenderer.removeListener(IPC.proceederEvent, listener);
    },
    onConfirm: (cb) => {
      const listener = (_event: unknown, request: unknown) => cb(request);
      ipcRenderer.on(IPC.proceederConfirm, listener);
      return () => ipcRenderer.removeListener(IPC.proceederConfirm, listener);
    },
    browserSearch: (req) => ipcRenderer.invoke(IPC.proceederBrowserSearch, req),
    browserOpen: (url, interactive) =>
      ipcRenderer.invoke(IPC.proceederBrowserOpen, { url, interactive }),
    browserAct: (req) => ipcRenderer.invoke(IPC.proceederBrowserAct, req),
    browserVerifyAuth: (marker) =>
      ipcRenderer.invoke(IPC.proceederBrowserVerifyAuth, { marker })
  },

  /* Security shell bridge - one fixed method per channel. Frame trust,
     per-channel budgets, the unlock gate and both payload schemas are enforced
     by the shell's registry in main (src/main/ipc.ts), never here. */
  securityShell: {
    unlock: (passphrase) => ipcRenderer.invoke(IPC.securityShellUnlock, { passphrase }),
    lock: (reason) => ipcRenderer.invoke(IPC.securityShellLock, reason ? { reason } : {}),
    status: () => ipcRenderer.invoke(IPC.securityShellStatus, {}),
    activity: () => ipcRenderer.invoke(IPC.securityShellActivity, {}),
    vaultHas: (key) => ipcRenderer.invoke(IPC.securityShellVaultHas, { key }),
    vaultList: () => ipcRenderer.invoke(IPC.securityShellVaultList, {}),
    vaultSet: (key, secret) => ipcRenderer.invoke(IPC.securityShellVaultSet, { key, secret }),
    vaultDelete: (key) => ipcRenderer.invoke(IPC.securityShellVaultDelete, { key }),
    ipcManifest: () => ipcRenderer.invoke(IPC.securityShellIpcManifest, {}),
    bootAudit: (input) => ipcRenderer.invoke(IPC.securityShellBootAudit, input),
    auditTail: (input) => ipcRenderer.invoke(IPC.securityShellAuditTail, input ?? {}),
    policyCheck: (input) => ipcRenderer.invoke(IPC.securityShellPolicyCheck, input),
    onLockChanged: (listener) => {
      const handler = (
        _event: Electron.IpcRendererEvent,
        payload: SecurityShellLockChangedEvent
      ): void => listener(payload)
      ipcRenderer.on(IPC.securityShellLockChanged, handler)
      return () => ipcRenderer.removeListener(IPC.securityShellLockChanged, handler)
    }
  }
}

contextBridge.exposeInMainWorld('selfimpulse', api)


