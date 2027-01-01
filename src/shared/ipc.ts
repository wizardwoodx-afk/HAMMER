import { MARKETPLACE_AGENT_CHANNELS } from './marketplaceAgents'

/**
 * RECOVERR - durable-execution recovery. Declared before IPC so the catalog
 * below can spread the values; every channel is registered through the
 * validated boundary (see main/ipc.ts) and exposed as one fixed preload
 * method each.
 */
export const RECOVERR_IPC = {
  status: 'recoverr:status',
  list: 'recoverr:list',
  recover: 'recoverr:recover',
  suspend: 'recoverr:suspend',
  resume: 'recoverr:resume',
  cancel: 'recoverr:cancel'
} as const

export const IPC = {
  appInfo: 'app:info',
  /** Open a validated external URL (https public host, or a plain mailto:) in the system browser/mail client. */
  appOpenExternal: 'app:open-external',
  windowControl: 'window:control',
  windowState: 'window:state',
  /** Read-only status of the ported, feature-flagged OS core library. */
  osCoreStatus: 'os-core:status',
  /** Read-only discovery of the code merged from the SelfImpulse platform bundle. */
  zipStatus: 'zip:status',
  /** Product-activated voice classifier from the merged Home engine. */
  zipVoiceScore: 'zip:voice-score',
  /** Product-activated structured-text detector from the merged Work engine. */
  zipDetectShape: 'zip:detect-shape',
  /** Product-activated path containment check from the merged Work engine. */
  zipPathWithin: 'zip:path-within',
  settingsGet: 'settings:get',
  settingsSave: 'settings:save',
  providerTest: 'provider:test',
  providerFetchModels: 'provider:fetch-models',
  securityPosture: 'security:posture',
  /** Agent isolation: a read-only readiness probe and the fixed elevated setup. */
  vmStatus: 'vm:status',
  vmEnable: 'vm:enable',
  /** F-00: the explicit re-authentication confirmation that mints a fresh,
   *  single-use authorization before a kill-switch release is accepted. */
  nomosAuthorizeKillRelease: 'nomos:authorize-kill-release',
  engineStatus: 'engine:status',
  cothinkHandoffs: 'cothink:handoffs',
  cothinkContinue: 'cothink:continue',
  cothinkLaunch: 'cothink:launch',
  /** One validated, read-only door onto the in-process capability engines. */
  cothinkCapabilities: 'cothink:capabilities',

  // Common sub-agent layer (one runner shared by Home and Work)
  subagentsList: 'subagents:list',
  subagentCancel: 'subagents:cancel',
  /** Read-only switchboard view: run/call lifecycle metadata, no content. */
  subagentsSwitchboard: 'subagents:switchboard',
  /** Event-triggered ephemeral sub-agents: inspect active/recent runs, trigger test event, cancel. */
  ephemeralSubagentsList: 'subagents:ephemeral:list',
  ephemeralSubagentTrigger: 'subagents:ephemeral:trigger',
  ephemeralSubagentCancel: 'subagents:ephemeral:cancel',

  tasksList: 'tasks:list',
  tasksArchived: 'tasks:archived',
  taskCreate: 'task:create',
  taskGet: 'task:get',
  taskDelete: 'task:delete',
  taskSend: 'task:send',
  taskSteer: 'task:steer',
  taskSteerCancel: 'task:steer-cancel',
  taskStop: 'task:stop',
  taskResume: 'task:resume',
  taskUpdate: 'task:update',
  taskSetPinned: 'task:set-pinned',
  taskSetArchived: 'task:set-archived',
  taskSetLabels: 'task:set-labels',
  taskBranch: 'task:branch',
  taskExport: 'task:export',
  taskCompact: 'task:compact',
  taskReact: 'task:react',
  taskFeedback: 'task:feedback',
  /** The profile's personal reaction set: read once, saved whole. */
  reactionSetGet: 'reaction-set:get',
  reactionSetSave: 'reaction-set:save',
  taskEditMessage: 'task:edit-message',
  taskDeleteMessage: 'task:delete-message',
  taskRetry: 'task:retry',
  taskAddFolder: 'task:add-folder',
  taskRemoveFolder: 'task:remove-folder',
  taskSetFolderExpiry: 'task:set-folder-expiry',
  taskChangesList: 'task:changes-list',
  taskRevert: 'task:revert',
  taskRedo: 'task:redo',
  taskTurnRedo: 'task:turn-redo',
  /** Read-only context composition for the running session's Context pane. */
  contextBreakdown: 'context:breakdown',
  fsListDirectory: 'fs:list-directory',
  fsReadFile: 'fs:read-file',
  pickFolder: 'dialog:pick-folder',
  pickFiles: 'dialog:pick-files',
  filesFromDrop: 'files:from-drop',
  filesFromClipboard: 'files:from-clipboard',
  screenCapture: 'screen:capture',

  approvalRespond: 'approval:respond',
  artifactOpen: 'artifact:open',
  artifactReveal: 'artifact:reveal',

  scheduleList: 'schedule:list',
  scheduleCreate: 'schedule:create',
  scheduleUpdate: 'schedule:update',
  scheduleDelete: 'schedule:delete',
  scheduleRun: 'schedule:run',

  mcpList: 'mcp:list',
  mcpUpsert: 'mcp:upsert',
  mcpRemove: 'mcp:remove',
  mcpRestart: 'mcp:restart',
  mcpReaPreset: 'mcp:rea-preset',
  mcpComposioPreset: 'mcp:composio-preset',
  mcpMarketSearch: 'mcp:market:search',
  mcpMarketRead: 'mcp:market:read',
  mcpMarketInstall: 'mcp:market:install',

  // Composio connector service: connect with an API key, read status, disconnect
  composioStatus: 'composio:status',
  composioConnect: 'composio:connect',
  composioDisconnect: 'composio:disconnect',
  // The connected-account surface behind the service's own MCP session
  composioAccounts: 'composio:accounts',
  composioToolkits: 'composio:toolkits',
  composioToolkitActions: 'composio:toolkitActions',
  composioToolkitAuthConfigs: 'composio:toolkitAuthConfigs',
  composioInitiateConnection: 'composio:initiateConnection',
  composioConnectionStatus: 'composio:connectionStatus',
  composioSetAccountEnabled: 'composio:setAccountEnabled',
  composioRemoveAccount: 'composio:removeAccount',

  browserShow: 'browser:show',
  browserViewState: 'browser:view-state',
  browserViewCreate: 'browser:view-create',
  browserViewNavigate: 'browser:view-navigate',
  browserViewBack: 'browser:view-back',
  browserViewForward: 'browser:view-forward',
  browserViewReload: 'browser:view-reload',
  browserViewClose: 'browser:view-close',
  browserViewSetBounds: 'browser:view-set-bounds',
  browserTabsList: 'browser:tabs-list',
  browserTabCreate: 'browser:tab-create',
  browserTabClose: 'browser:tab-close',
  browserTabActivate: 'browser:tab-activate',
  browserTabSetBounds: 'browser:tab-set-bounds',
  browserTabNavigate: 'browser:tab-navigate',
  browserTabBack: 'browser:tab-back',
  browserTabForward: 'browser:tab-forward',
  browserTabReload: 'browser:tab-reload',
  browserTabStop: 'browser:tab-stop',
  browserTabFind: 'browser:tab-find',
  browserTabZoom: 'browser:tab-zoom',
  browserTabDuplicate: 'browser:tab-duplicate',
  browserTabReopen: 'browser:tab-reopen',
  browserTabPrint: 'browser:tab-print',
  browserBrowsingClear: 'browser:browsing-clear',
  browserHistoryList: 'browser:history-list',
  /** Stay signed in across chats: read it, change it, or sign a space out. */
  browserSignIns: 'browser:sign-ins',
  browserImportDetect: 'browser:import-detect',
  browserImportBookmarks: 'browser:import-bookmarks',
  browserImportHistory: 'browser:import-history',
  /** Decrypt another browser's saved cookies in main and write them to the
   *  logins profile of one built-in browser scope. The reply is secret-free. */
  browserImportSignIns: 'browser:import-signins',
  /** Hosts a source profile knows about, for the "Only sites I choose" list. */
  browserImportSites: 'browser:import-sites',
  browserHistoryClear: 'browser:history-clear',
  browserDownloadsList: 'browser:downloads-list',
  browserDownloadReveal: 'browser:download-reveal',

  terminalCreate: 'terminal:create',
  terminalList: 'terminal:list',
  terminalWrite: 'terminal:write',
  terminalStop: 'terminal:stop',
  terminalRemove: 'terminal:remove',
  terminalResize: 'terminal:resize',
  terminalBuffer: 'terminal:buffer',

  librarySnapshot: 'library:snapshot',
  libraryCollectionCreate: 'library:collection-create',
  libraryPageCreate: 'library:page-create',
  libraryPageUpdate: 'library:page-update',
  libraryPageDelete: 'library:page-delete',

  agentToolsList: 'agent:tools-list',
  skillsList: 'skills:list',
  skillsRead: 'skills:read',
  skillsCreate: 'skills:create',
  skillsRemove: 'skills:remove',
  skillsImportWorkspace: 'skills:import-workspace',
  skillsHubList: 'skills:hub-list',
  skillsHubInstall: 'skills:hub-install',

  knowledgeList: 'knowledge:list',
  knowledgeDecide: 'knowledge:decide',

  marketspaceList: 'marketspace:list',
  marketspaceRead: 'marketspace:read',
  marketspaceInstall: 'marketspace:install',
  marketspaceCreate: 'marketspace:create',
  marketspaceRemove: 'marketspace:remove',
  marketspaceApply: 'marketspace:apply',

  memoryList: 'memory:list',
  memoryAdd: 'memory:add',
  attendantStated: 'attendant:stated',
  attendantList: 'attendant:list',
  attendantRemove: 'attendant:remove',
  attendantCorrect: 'attendant:correct',
  attendantClearStale: 'attendant:clear-stale',
  attendantSetRecording: 'attendant:set-recording',
  handsOffStart: 'handsOff:start',
  handsOffState: 'handsOff:state',
  handsOffAmend: 'handsOff:amend',
  memoryRemove: 'memory:remove',
  memoryImport: 'memory:import',
  memorySyncWorkspace: 'memory:sync-workspace',

  usageSummary: 'usage:summary',

  authStatus: 'auth:status',
  authConnect: 'auth:connect',
  authDisconnect: 'auth:disconnect',

  anydocsScrape: 'anydocs:scrape',
  anydocsCrawl: 'anydocs:crawl',
  anydocsMap: 'anydocs:map',
  anydocsStatus: 'anydocs:status',
  /** Write-only web-fetch key: stored in the OS vault, never returned to the renderer. */
  anydocsSetApiKey: 'anydocs:set-api-key',

  /** Hidden search browser: honest status + text-only search/read results. */
  searchBrowserStatus: 'search-browser:status',
  searchBrowserSearch: 'search-browser:search',
  searchBrowserRead: 'search-browser:read',
  /** Robust web search: always-on carrier chain with an honest carrier + note. */
  webSearch: 'web:search',
  /** Trigram session search over local transcripts (backend palette recall). */
  searchQuery: 'search:query',

  connectorsState: 'connectors:state',
  connectorsSave: 'connectors:save',
  connectorsConnect: 'connectors:connect',
  connectorsDisconnect: 'connectors:disconnect',

  channelState: 'channels:state',
  channelUpsert: 'channels:upsert',
  channelRemove: 'channels:remove',
  channelRestart: 'channels:restart',
  /** F-07: boolean-only webhook token verification; the secret never crosses IPC. */
  channelTestWebhook: 'channels:testWebhook',
  /** Operator-only redemption of a pending sender pairing code. */
  channelApprovePairing: 'channels:approvePairing',
  /** Dismiss a pending pairing request without approving it. */
  channelRejectPairing: 'channels:rejectPairing',
  /** Bounded decision tail for the channels surface (no message text). */
  channelAuditTrail: 'channels:auditTrail',
  /** Operator test send on a channel that has a real outbound transport. */
  channelSendTest: 'channels:sendTest',

  tableGetState: 'table:get-state',
  tableHost: 'table:host',
  tableJoin: 'table:join',
  tableSetGoal: 'table:set-goal',
  tablePropose: 'table:propose',
  tableTurnKey: 'table:turn-key',
  tableWithdraw: 'table:withdraw',
  tablePublish: 'table:publish',
  tableMarkDone: 'table:mark-done',
  tableLeave: 'table:leave',

  backendSettingsGet: 'backend:settings:get',
  backendSettingsSave: 'backend:settings:save',
  backendCredits: 'backend:credits',
  backendThemes: 'backend:themes',
  backendModes: 'backend:modes',
  backendProviders: 'backend:providers',
  backendTiers: 'backend:tiers',
  backendMemoryList: 'backend:memory:list',
  backendMemoryAdd: 'backend:memory:add',
  backendMemoryRemove: 'backend:memory:remove',
  backendMemoryImport: 'backend:memory:import',
  backendUsageSummary: 'backend:usage:summary',
  backendGatewayStart: 'backend:gateway:start',
  backendGatewayStop: 'backend:gateway:stop',
  backendGatewayStatus: 'backend:gateway:status',
  backendGatewayToken: 'backend:gateway:token',
  backendSubscriptionAccountStatus: 'backend:subscription:status',
  backendSubscriptionAccountModels: 'backend:subscription:models',
  backendWorkStatus: 'backend:work:status',
  backendWorkBeginSignIn: 'backend:work:begin-signin',
  backendWorkCompleteSignIn: 'backend:work:complete-signin',
  backendWorkDisconnect: 'backend:work:disconnect',
  backendWorkFiles: 'backend:work:files',
  backendWorkMail: 'backend:work:mail',
  backendComputerStatus: 'backend:computer:status',
  backendGroundedActionsStatus: 'backend:grounded-actions:status',
  backendMarketplaceSearch: 'backend:marketplace:search',
  backendMarketplaceInstall: 'backend:marketplace:install',
  backendRegistrySearch: 'backend:registry:search',
  backendExternalAgentStatus: 'backend:externalAgent:status',
  backendPermissionAnswer: 'backend:permission:answer',

  teamPlaybookList: 'team-playbook:list',
  teamPlaybookDelete: 'team-playbook:delete',
  teamPlaybookSnapshot: 'team-playbook:snapshot',
  teamPlaybookInstantiate: 'team-playbook:instantiate',

  proofOfWorkList: 'proof-of-work:list',
  proofOfWorkExportCertificate: 'proof-of-work:export-certificate',

  passportList: 'passport:list',
  passportVerify: 'passport:verify',

  harmoniaList: 'harmonia:list',
  harmoniaCreate: 'harmonia:create',
  harmoniaDecide: 'harmonia:decide',

  rookStatus: 'rook:status',
  rookSetPermission: 'rook:set-permission',
  rookListChangeRequests: 'rook:cr:list',
  rookReviewChangeRequest: 'rook:cr:review',
  rookApplyChangeRequest: 'rook:cr:apply',
  rookListDeliverables: 'rook:deliverables:list',



  promeyStatus: 'promey:status',
  promeyGenerateBrief: 'promey:brief:generate',
  promeyListTriage: 'promey:triage:list',
  promeyIngestTriage: 'promey:triage:ingest',
  promeyResolveTriage: 'promey:triage:resolve',
  promeyListApprovals: 'promey:approvals:list',
  promeySubmitApproval: 'promey:approvals:decide',

  coworkSearchSkills: 'cowork:skills:search',

  contextSpineStatus: 'context-spine:status',
  contextSpineSearch: 'context-spine:search',
  contextSpineVerify: 'context-spine:verify',
  contextSpineIndexAll: 'context-spine:index-all',

  egressGatewayStatus: 'egress-gateway:status',
  egressGatewayToggle: 'egress-gateway:toggle',
  egressGatewayReceipts: 'egress-gateway:receipts',

  vaultListLogins: 'vault:list-logins',
  vaultSaveLogin: 'vault:save-login',
  vaultDeleteLogin: 'vault:delete-login',
  vaultListApiKeys: 'vault:list-api-keys',
  vaultSaveApiKey: 'vault:save-api-key',
  vaultDeleteApiKey: 'vault:delete-api-key',

  workDiscoveryScan: 'work-discovery:scan',
  workDiscoveryList: 'work-discovery:list',
  workDiscoveryDecide: 'work-discovery:decide',

  proactiveList: 'proactive:list',
  proactiveRefresh: 'proactive:refresh',
  proactiveDismiss: 'proactive:dismiss',
  proactiveRestore: 'proactive:restore',
  proactiveAct: 'proactive:act',
  proactiveSetConfig: 'proactive:config:set',
  proactiveSetLevel: 'proactive:level:set',
  proactiveQuietSet: 'proactive:quiet:set',
  proactiveBudgetSet: 'proactive:budget:set',
  proactivePending: 'proactive:pending',
  proactiveLog: 'proactive:log',
  proactiveActiveSelfState: 'proactive:activeself:state',
  proactiveActiveSelfSlowTide: 'proactive:activeself:slowTide',

  // Proactive loop: the standing-watch engine (watches, initiatives, nudges,
  // heartbeat, cadence) over the shared agent-systems wiring.
  proactiveLoopOverview: 'proactive-loop:overview',
  proactiveLoopPause: 'proactive-loop:pause',
  proactiveLoopBeat: 'proactive-loop:beat',
  proactiveLoopWatchesList: 'proactive-loop:watches:list',
  proactiveLoopWatchesCreate: 'proactive-loop:watches:create',
  proactiveLoopWatchesSetEnabled: 'proactive-loop:watches:set-enabled',
  proactiveLoopInitiativesList: 'proactive-loop:initiatives:list',
  proactiveLoopInitiativesDispatch: 'proactive-loop:initiatives:dispatch',
  proactiveLoopInitiativesSettle: 'proactive-loop:initiatives:settle',
  proactiveLoopNudgesList: 'proactive-loop:nudges:list',
  proactiveLoopNudgesResolve: 'proactive-loop:nudges:resolve',
  proactiveLoopCadenceInstall: 'proactive-loop:cadence:install',
  proactiveLoopCadencePass: 'proactive-loop:cadence:pass',

  // Company: charter, departments, operating system, roster and the
  // bootstrap/dismantle lifecycle over the teammate + goal registries.
  companyCharter: 'company:charter',
  companyDepartments: 'company:departments',
  companyOperatingSystem: 'company:operating-system',
  companyRoster: 'company:roster',
  companyBootstrapStatus: 'company:bootstrap-status',
  companyBootstrapRun: 'company:bootstrap-run',
  companyDismantle: 'company:dismantle',

  // Harness kernel: the seven-wall gate's status and receipt-chain check.
  harnessStatus: 'harness:status',
  harnessReceiptsVerify: 'harness:receipts:verify',

  pqStatus: 'security:pq:status',

  // Security shell (src/main/securityShell): one unlock state over the
  // credential vault and secured memory, its schema-validated channel
  // registry, and the lock-state push. Names are the plan's literal channels.
  securityShellUnlock: 'security-shell:unlock',
  securityShellLock: 'security-shell:lock',
  securityShellStatus: 'security-shell:status',
  securityShellActivity: 'security-shell:activity',
  securityShellVaultHas: 'security-shell:vault:has',
  securityShellVaultList: 'security-shell:vault:list',
  securityShellVaultSet: 'security-shell:vault:set',
  securityShellVaultDelete: 'security-shell:vault:delete',
  securityShellIpcManifest: 'security-shell:ipc:manifest',
  securityShellBootAudit: 'security-shell:boot:audit',
  securityShellAuditTail: 'security-shell:audit:tail',
  securityShellPolicyCheck: 'security-shell:policy:check',
  securityShellLockChanged: 'security-shell:lock:changed',

  memoryEngineSnapshot: 'memory-engine:snapshot',
  memoryEngineRecall: 'memory-engine:recall',
  memoryEngineForget: 'memory-engine:forget',
  memoryEngineWipe: 'memory-engine:wipe',
  memoryEngineRemember: 'memory-engine:remember',
  memoryEngineReflect: 'memory-engine:reflect',
  memoryEngineBuildModel: 'memory-engine:build-model',
  memoryEngineAddFact: 'memory-engine:add-fact',
  memoryEngineUpdateFact: 'memory-engine:update-fact',

  // Secured Memory: the password-locked credential vault (secret-free views)
  secureMemoryStatus: 'secure-memory:status',
  secureMemoryInit: 'secure-memory:init',
  secureMemoryUnlock: 'secure-memory:unlock',
  secureMemoryLock: 'secure-memory:lock',
  secureMemoryList: 'secure-memory:list',
  secureMemoryAdd: 'secure-memory:add',
  secureMemoryUpdate: 'secure-memory:update',
  secureMemoryDelete: 'secure-memory:delete',

  // Agent Systems: secret-free status snapshot (teammates, credential refs,
  // tool trust, open denials/approvals/handoffs, routine count)
  agentSystemsStatus: 'agent-systems:status',
  // RECOVERR: durable-execution recovery over the step journal, Run Control,
  // effect outbox and task leases. Reads are cheap scans; actions refuse a
  // terminal, corrupt or unknown-version run with a typed error.
  recoverrStatus: RECOVERR_IPC.status,
  recoverrList: RECOVERR_IPC.list,
  recoverrRecover: RECOVERR_IPC.recover,
  recoverrSuspend: RECOVERR_IPC.suspend,
  recoverrResume: RECOVERR_IPC.resume,
  recoverrCancel: RECOVERR_IPC.cancel,
  enterpriseRunPause: 'enterprise:run-pause',
  enterpriseRunResume: 'enterprise:run-resume',
  enterpriseBudgetSet: 'enterprise:budget-set',
  enterpriseIncidentResolve: 'enterprise:incident-resolve',
  enterpriseGrantRevoke: 'enterprise:grant-revoke',
  enterpriseComputeProbe: 'enterprise:compute-probe',
  computerHandoffStatus: 'computer-handoff:status',
  computerHandoffRequest: 'computer-handoff:request',
  computerHandoffTake: 'computer-handoff:take',
  computerHandoffRelease: 'computer-handoff:release',
  teammateHandoffCreate: 'teammate:handoff-create',
  teammateHandoffsList: 'teammate:handoffs-list',
  // Coworkers: the real registry bridge behind the Agents page. Creation
  // records the Engine's toolbelt and approval posture; update never moves it.
  teammateCreate: 'teammate:create',
  teammateUpdate: 'teammate:update',
  teammateDelete: 'teammate:delete',
  hooksList: 'hooks:list',
  hooksCreate: 'hooks:create',
  hooksSetEnabled: 'hooks:set-enabled',
  hooksDelete: 'hooks:delete',
  hooksCheck: 'hooks:check',
  goalsList: 'goals:list',
  goalsCreate: 'goals:create',
  goalsGet: 'goals:get',
  deskGet: 'desk:get',
  deskSave: 'desk:save',
  deskClose: 'desk:close',
  deskRemove: 'desk:remove',
  deskChased: 'desk:chased',
  deskSettings: 'desk:settings',
  deskOpenFile: 'desk:open-file',
  deskImportFile: 'desk:import-file',
  deskProof: 'desk:proof',
  deskFinishLine: 'desk:finish-line',
  deskSignoff: 'desk:signoff',

  permissionsRulesList: 'permissions:rules:list',
  permissionsRulesAdd: 'permissions:rules:add',
  permissionsRulesRemove: 'permissions:rules:remove',
  horizonMissionCreate: 'horizon:mission:create',
  horizonMissionList: 'horizon:mission:list',
  horizonMissionGet: 'horizon:mission:get',
  horizonMissionCancel: 'horizon:mission:cancel',
  horizonMissionResume: 'horizon:mission:resume',

  policySimulate: 'policy:simulate',

  marketplaceCatalog: 'marketplace:catalog',
  marketplaceInstall: 'marketplace:install',
  marketplaceUninstall: 'marketplace:uninstall',

  // Ready-made agents marketplace (catalog lives in the main process; see
  // shared/marketplaceAgents.ts for the typed bridge).
  marketplaceAgentsList: MARKETPLACE_AGENT_CHANNELS.list,
  marketplaceAgentsInstall: MARKETPLACE_AGENT_CHANNELS.install,

  autonomousScheduleRoutine: 'autonomous:schedule-routine',
  autonomousListRoutines: 'autonomous:list-routines',
  autonomousCancelRoutine: 'autonomous:cancel-routine',

  eventTask: 'event:task',
  eventWindow: 'event:window',
  eventTerminal: 'event:terminal',
  eventLibrary: 'event:library',
  eventApproval: 'event:approval',
eventBackend: 'event:backend',
  eventAgui: 'event:agui',

  // Work mode (SI-MODE/1)
  coworkListCases: 'cowork-mode:list-cases',
  coworkGetCase: 'cowork-mode:get-case',
  coworkCreateCase: 'cowork-mode:create-case',
  coworkStartCase: 'cowork-mode:start-case',
  coworkCancelCase: 'cowork-mode:cancel-case',
  coworkVerifyCase: 'cowork-mode:verify-case',
  coworkRecordEvidence: 'cowork-mode:record-evidence',
  coworkBuildPassport: 'cowork-mode:build-passport',
  coworkCompile: 'cowork-mode:compile',
  coworkListWorkflows: 'cowork-mode:list-workflows',
  coworkActivateWorkflow: 'cowork-mode:activate-workflow',
  coworkRehearse: 'cowork-mode:rehearse',

  // Cowork Engine
  coworkStatus: 'cowork:status',  coworkRun: 'cowork:run',
  coworkCancel: 'cowork:cancel',
  coworkShutdown: 'cowork:shutdown',
  coworkChannelStatus: 'cowork:channel:status',
  coworkChannelManifests: 'cowork:channel:manifests',
  coworkChannelConfigure: 'cowork:channel:configure',
  coworkChannelDisconnect: 'cowork:channel:disconnect',

  // Read-only analytics over the Work engine modules
  engineKnowledgeSearch: 'engine:knowledge:search',
  engineEvaluationRuns: 'engine:evaluation:runs',
  engineOpsReport: 'engine:ops:report',
  engineWorkflowList: 'engine:workflow:list',
  engineReliabilityHealth: 'engine:reliability:health',
  engineMissionProgress: 'engine:mission:progress',

  // Work agent engine (the supplied agent runtime)
  coworkAgentState: 'cowork-agent:state',
  coworkAgentTrace: 'cowork-agent:trace',
  coworkRunSubscribe: 'cowork:run-subscribe',
  eventCoworkRun: 'cowork:run-event',
  coworkAgentApprovePlan: 'cowork-agent:approve-plan',
  coworkAgentRejectPlan: 'cowork-agent:reject-plan',
  coworkAgentRespondPermission: 'cowork-agent:respond-permission',
  coworkAgentHealth: 'cowork-agent:health',
  coworkAgentEnterprise: 'cowork-agent:enterprise',
  coworkAgentEnterprisePacks: 'cowork-agent:enterprise-packs',
  coworkAgentApplyEnterprisePack: 'cowork-agent:apply-enterprise-pack',
  coworkAgentExportEvidence: 'cowork-agent:export-evidence',

  // Dual-Vault Zero-Trust OS Control Plane
  osGetState: 'os:get-state',
  osSwitchVault: 'os:switch-vault',
  osCheckMismatch: 'os:check-mismatch',
  osSetAirgap: 'os:set-airgap',
  osUnlearnSource: 'os:unlearn-source',
  osListMemory: 'os:list-memory',
  osLockFact: 'os:lock-fact',
  osPromoteQuarantine: 'os:promote-quarantine',
  osExportAudit: 'os:export-audit',
  osListLedger: 'os:list-ledger',
  osListWorkflows: 'os:list-workflows',
  osListCowCommits: 'os:list-cow-commits',
  osRollbackCow: 'os:rollback-cow',
  osLockWork: 'os:lock-work',
  osUnlockWork: 'os:unlock-work',
  osWipeWorkVault: 'os:wipe-work-vault',

  // Enterprise Control Plane
  controlPlaneStatus: 'control-plane:status',
  controlPlaneOpenInstallation: 'control-plane:open-installation',
  controlPlaneListNamespaces: 'control-plane:list-namespaces',
  controlPlaneCreateNamespace: 'control-plane:create-namespace',
  controlPlaneListAgents: 'control-plane:list-agents',
  controlPlaneDefineAgent: 'control-plane:define-agent',
  controlPlaneDeployRevision: 'control-plane:deploy-revision',
  controlPlaneRollbackRevision: 'control-plane:rollback-revision',
  controlPlaneListAudit: 'control-plane:list-audit',

  // Triggers
  triggerRuntimeStatus: 'triggers:status',
  triggerRuntimeDispatchEvent: 'triggers:dispatch-event',
  triggerRuntimeReload: 'triggers:reload',

  // Specialist Workforce
  workforceSnapshot: 'workforce:snapshot',
  workforceSpawn: 'workforce:spawn',
  workforceBindModel: 'workforce:bind-model',
  workforceDecompose: 'workforce:decompose',
  workforceUpdateTask: 'workforce:update-task',
  workforceRelay: 'workforce:relay',
  workforceKillCompartment: 'workforce:kill-compartment',
  workforceMorningBrief: 'workforce:morning-brief',

  // Application adapters (registry of local app runtimes)
  appAdaptersList: 'app-adapters:list',
  appAdaptersProbe: 'app-adapters:probe',
  appAdaptersExecute: 'app-adapters:execute',
  appAdaptersHistory: 'app-adapters:history',
  appAdaptersResourceOpen: 'app-adapters:resource-open',
  appAdaptersResourceStage: 'app-adapters:resource-stage',
  appAdaptersResourceCommit: 'app-adapters:resource-commit',
  appAdaptersResourceDiscard: 'app-adapters:resource-discard',
  appAdaptersResourceList: 'app-adapters:resource-list',
  appAdaptersResourceGet: 'app-adapters:resource-get',
  appAdaptersBundleCreate: 'app-adapters:bundle-create',
  appAdaptersBundleList: 'app-adapters:bundle-list',
  appAdaptersBundleGet: 'app-adapters:bundle-get',
  appAdaptersBundleCheck: 'app-adapters:bundle-check',
  appAdaptersBundleDelete: 'app-adapters:bundle-delete',
  appAdaptersInstanceCreate: 'app-adapters:instance-create',
  appAdaptersInstanceList: 'app-adapters:instance-list',
  appAdaptersInstanceGet: 'app-adapters:instance-get',
  appAdaptersInstanceActivate: 'app-adapters:instance-activate',
  appAdaptersInstanceClose: 'app-adapters:instance-close',
  appAdaptersInstanceStage: 'app-adapters:instance-stage',
  appAdaptersInstanceCommit: 'app-adapters:instance-commit',
  appAdaptersMcpList: 'app-adapters:mcp-list',
  appAdaptersMcpRestart: 'app-adapters:mcp-restart',
  appAdaptersMcpCall: 'app-adapters:mcp-call',

  // Updates (H3)
  appUpdateCheck: 'app:update-check',

  // Proceeder: voice + screen computer-use loop (service-owned, secret-free status)
  proceederRun: 'proceeder:run',
  proceederStop: 'proceeder:stop',
  proceederStatus: 'proceeder:status',
  proceederObserve: 'proceeder:observe',
  proceederSetMode: 'proceeder:set-mode',
  proceederTranscribe: 'proceeder:transcribe',
  proceederSpeak: 'proceeder:speak',
  proceederGetSettings: 'proceeder:get-settings',
  proceederSetSettings: 'proceeder:set-settings',
  proceederGetJournal: 'proceeder:get-journal',
  proceederAnswerConfirm: 'proceeder:answer-confirm',
  /** main -> renderer push: one pending confirmation for the visible card */
  proceederConfirm: 'proceeder:confirm',
  /** main -> renderer push: live secret-free run events (state/step/done/error) */
  proceederEvent: 'proceeder:event',

  // Proceeder browser tiers (headless search/read + headed interactive)
  proceederBrowserSearch: 'proceeder:browser-search',
  proceederBrowserOpen: 'proceeder:browser-open',
  proceederBrowserAct: 'proceeder:browser-act',
  proceederBrowserVerifyAuth: 'proceeder:browser-verify-auth',

  // The sovereign plane (see src/shared/sovereign.ts for the payload map).
  // Values are the exact wire strings; channels are namespaced by subsystem.
  sovereignDurableJournal: 'durable.journal',
  sovereignDurableRunView: 'durable.runView',
  sovereignDurableSaga: 'durable.saga',
  sovereignDurableUndo: 'durable.undo',
  sovereignDurableSuspensions: 'durable.suspensions',
  sovereignDurableResume: 'durable.resume',
  sovereignDurableGraphs: 'durable.graphs',
  sovereignDurableGraphSave: 'durable.graphSave',
  sovereignDurableGraphRun: 'durable.graphRun',
  sovereignDurableGraphState: 'durable.graphState',
  sovereignDurableLoops: 'durable.loops',
  sovereignDurableGrammarCheck: 'durable.grammarCheck',
  sovereignDurableIdempotency: 'durable.idempotency',
  sovereignA11ySnapshot: 'a11y.snapshot',
  sovereignA11yTree: 'a11y.tree',
  sovereignA11yPlan: 'a11y.plan',
  sovereignA11yExecute: 'a11y.execute',
  sovereignA11yBatches: 'a11y.batches',
  sovereignA11yVision: 'a11y.vision',
  sovereignA11yBridges: 'a11y.bridges',
  sovereignSandboxWasmCheck: 'sandbox.wasmCheck',
  sovereignSandboxRuns: 'sandbox.runs',
  sovereignSandboxGrants: 'sandbox.grants',
  sovereignSandboxProxyGrants: 'sandbox.proxyGrants',
  sovereignSandboxProxyRevoke: 'sandbox.proxyRevoke',
  sovereignKernelRings: 'kernel.rings',
  sovereignKernelRingSave: 'kernel.ringSave',
  sovereignKernelTraces: 'kernel.traces',
  sovereignKernelEscalations: 'kernel.escalations',
  sovereignKernelVotes: 'kernel.votes',
  sovereignKernelVote: 'kernel.vote',
  sovereignMemoryFacts: 'memory.facts',
  sovereignMemoryFactSave: 'memory.factSave',
  sovereignMemoryNotes: 'memory.notes',
  sovereignMemoryNoteSave: 'memory.noteSave',
  sovereignMemorySearch: 'memory.search',
  sovereignMemoryGraph: 'memory.graph',
  sovereignMemoryLessons: 'memory.lessons',
  sovereignMemoryProcedures: 'memory.procedures',
  sovereignMemoryLayers: 'memory.layers',
  sovereignSkillsList: 'skills.list',
  sovereignSkillsGet: 'skills.get',
  sovereignSkillsInstall: 'skills.install',
  sovereignSkillsUninstall: 'skills.uninstall',
  sovereignSkillsRuns: 'skills.runs',
  sovereignSkillsSynthesis: 'skills.synthesis',
  sovereignSkillsSynthesisDecide: 'skills.synthesisDecide',
  sovereignRouterStatus: 'router.status',
  sovereignRouterDecide: 'router.decide',
  sovereignRouterPrefixStats: 'router.prefixStats',
  sovereignRouterBreakers: 'router.breakers',
  sovereignRouterBreakerOpen: 'router.breakerOpen',
  sovereignFinopsOutcomes: 'finops.outcomes',
  sovereignFinopsSummary: 'finops.summary',
  sovereignFleetNodes: 'fleet.nodes',
  sovereignFleetShadow: 'fleet.shadow',
  sovereignFleetLocks: 'fleet.locks',
  sovereignFleetLockAcquire: 'fleet.lockAcquire',
  sovereignFleetLockRelease: 'fleet.lockRelease',
  sovereignFleetRedTeam: 'fleet.redTeam',
  sovereignFleetRedTeamRun: 'fleet.redTeamRun',
  sovereignFleetServerState: 'fleet.serverState',
  sovereignFleetServerToggle: 'fleet.serverToggle',
  sovereignLauncherSubmit: 'launcher.submit',
  sovereignLauncherHistory: 'launcher.history',
  sovereignHudState: 'hud.state',
  sovereignHudControl: 'hud.control',

  // Engines: the declarative capability profiles coworker run under.
  engineList: 'engine.list',
  engineEffectiveTools: 'engine.effectiveTools',
  engineCheckSettings: 'engine.checkSettings',
  engineCheckModel: 'engine.checkModel',
  engineScopeGet: 'engine.scope.get',
  engineScopeSet: 'engine.scope.set',
  engineScopeSeed: 'engine.scope.seed',

  // Authoritative EngineSpec & isolated PersonalSpace/WorkSpace memory layer bridges
  engineGetSpec: 'engine.getSpec',
  engineListMemory: 'engine.listMemory',
  engineWriteMemory: 'engine.writeMemory',
  engineDeleteMemory: 'engine.deleteMemory',
  engineSearchMemory: 'engine.searchMemory',
  engineMemoryStats: 'engine.memoryStats',

  // Durable execution runtime telemetry, run views, approvals, and kill-switches
  durableTelemetry: 'durable.telemetry',
  durableListRuns: 'durable.listRuns',
  durableApprove: 'durable.approve',
  durableReject: 'durable.reject',
  durablePauseRun: 'durable.pauseRun',
  durableCancelRun: 'durable.cancelRun',
  durableFreezeSchedule: 'durable.freezeSchedule',
  durableHaltMutations: 'durable.haltMutations',
  durableResumeMutations: 'durable.resumeMutations',

  // Proactive mode & event-based sub-agent spawning swarm bridges
  proactiveStatus: 'proactive.status',
  proactiveSetMode: 'proactive.setMode',
  proactiveListProposals: 'proactive.listProposals',
  proactiveAcceptProposal: 'proactive.acceptProposal',
  proactiveDismissProposal: 'proactive.dismissProposal',
  proactiveListSpawns: 'proactive.listSpawns',
  proactivePause: 'proactive.pause',
  proactiveResume: 'proactive.resume',
} as const

/**
 * Engine channels, grouped for their registrar (`src/main/engines/ipc.ts`).
 * Values are the same wire strings as the `engine*` entries above.
 */
export const ENGINE_IPC = {
  list: IPC.engineList,
  effectiveTools: IPC.engineEffectiveTools,
  checkSettings: IPC.engineCheckSettings,
  scopeGet: IPC.engineScopeGet,
  scopeSet: IPC.engineScopeSet,
  scopeSeed: IPC.engineScopeSeed,
  checkModel: IPC.engineCheckModel,
} as const

export type IpcChannel = (typeof IPC)[keyof typeof IPC]

// ---------------------------------------------------------------------------
// Browser profile import (preload ↔ renderer contract)
// ---------------------------------------------------------------------------

/** One source profile of another browser on this computer. */
export interface BrowserProfileSource {
  browserId: 'edge' | 'chrome'
  /** Profile directory name, e.g. 'Default' or 'Profile 1'. */
  profileDir: string
}

/**
 * One sign-in import run. `scope` is the built-in browser scope whose logins
 * profile receives the cookies; `sites` omitted = every site, a list = only
 * those hosts and their subdomains.
 */
export interface BrowserSignInImportRequest extends BrowserProfileSource {
  scope: string
  sites?: string[]
}

/** Secret-free outcome: counts and site hosts, never a cookie name or value. */
export interface BrowserSignInImportResult {
  imported: number
  failed: number
  /** Rows the source encrypted in a way this app cannot read. */
  skipped: number
  /** Distinct hosts that received at least one sign-in. */
  hosts: string[]
  /** False when the profile's OS-sealed key could not be recovered. */
  keyAvailable: boolean
}

// ---------------------------------------------------------------------------
// Security shell bridge contract (preload ↔ renderer)
// ---------------------------------------------------------------------------

/**
 * Shapes the security-shell bridge answers with. They mirror the registry's
 * zod response schemas in `src/main/securityShell/ipcPlan.ts`; the renderer
 * contract lives here so the preload and its ambient declaration share one
 * definition instead of drifting copies.
 */
export interface SecurityShellLockChangedEvent {
  locked: boolean
  /** One of the shell's lock reasons; null while unlocked. */
  reason: string | null
  /** Wall-clock milliseconds when the state changed. */
  at: number
}

export interface SecurityShellServiceStatusView {
  name: string
  unlocked: boolean
  lockCapability: 'full' | 'gate-only'
}

export interface SecurityShellStatusView {
  locked: boolean
  lockedReason: string | null
  services: SecurityShellServiceStatusView[]
  auditHead: number
}

export interface SecurityShellAuditEventView {
  seq: number
  at: number
  type: string
  detail?: string
  reason?: string
}

export interface SecurityShellIpcManifestEntryView {
  channel: string
  direction: 'renderer->main' | 'main->renderer'
  requiresUnlock: boolean
  ratePerMinute: number | null
  description: string
}

export interface SecurityShellBootAuditInput {
  webPreferences?: Record<string, unknown>
  csp?: string
  fuses?: Record<string, boolean>
}

export interface SecurityShellBootAuditFindingView {
  code: string
  severity: 'info' | 'warn' | 'error'
  detail: string
}

export interface SecurityShellBootAuditView {
  ok: boolean
  findings: SecurityShellBootAuditFindingView[]
}

/**
 * The security-shell half of the preload bridge: one fixed method per
 * channel, never a caller that takes a channel name, so the renderer can only
 * reach the doors named here.
 */
export interface SecurityShellBridge {
  unlock(passphrase: string): Promise<{ ok: true; unlockedAt: number }>
  lock(
    reason?: 'user' | 'idle-timeout' | 'window-hidden' | 'system-sleep' | 'policy'
  ): Promise<{ ok: true; at: number }>
  status(): Promise<SecurityShellStatusView>
  activity(): Promise<{ ok: true }>
  vaultHas(key: string): Promise<{ has: boolean }>
  vaultList(): Promise<{ entries: Array<{ key: string; updatedAt: string }> }>
  vaultSet(key: string, secret: string): Promise<{ ok: true }>
  vaultDelete(key: string): Promise<{ removed: boolean }>
  ipcManifest(): Promise<{ channels: SecurityShellIpcManifestEntryView[] }>
  bootAudit(input: SecurityShellBootAuditInput): Promise<SecurityShellBootAuditView>
  auditTail(input?: {
    fromSeq?: number
    limit?: number
  }): Promise<{ events: SecurityShellAuditEventView[]; head: number }>
  policyCheck(input: {
    action: string
    resource: string
  }): Promise<{ effect: 'allow' | 'deny'; ruleId: string | null }>
  onLockChanged(listener: (event: SecurityShellLockChangedEvent) => void): () => void
}


