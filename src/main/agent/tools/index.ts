import type { TaskMode } from '@shared/types'
import { engineForMode, type EngineId } from '@shared/engines'
import type { AgentTool } from './types'
import { gateToolsForEngine } from './modeGate'
import { fileTools } from './files'
import { patchTools } from './patch'
import { shellTools } from './shell'
import { verifyTools } from './verify'
import { webTools } from './web'
import { planTools } from './plan'
import { messageReactionTools } from './messageReaction'
import { askUserTools } from './askUser'
import { documentTools } from './documents'
import { docsReadTools, docsTools } from './docsTools'
import { browserTools } from './browser'
import { memoryTools } from './memory'
import { secureMemoryTools } from './secureMemory'
import { scheduleTools } from './schedule'
import { appAdapterTools } from './appAdapters'
import { researchTools } from './researchTools'
import { attendantTools } from './attendantTools'
import { studioTools } from './studio'
import { libraryTools } from './library'
import { marketspaceTools, marketspaceReadTools } from './marketspace'
import { codingTools } from './codingTools'
import { archiveTools, listArchiveTool } from './archive'
import { creativeStudioTools } from './creativeStudio'
import { opendesignTools } from './opendesignTools'
import { craftAppTools } from '../../craftApps/agentTools'
import { coworkTools, coworkQuarantineCheckTool, coworkPerceiveDomTool } from './coworkTools'
import { proceederTools } from './proceederTools'
import { browserTools as proceederBrowserTools } from './proceederBrowserTools'
import { 
  rookTools, 
  rookVisualGroundTool, 
  rookPermissionModeTool,
  rookSynthesizeResearchTool,
  rookAskClarificationTool
} from './rookTools'
import { 
  rsiralsTools, 
  rsiralsQueryBeliefTool, 
  rsiralsEvaluateRiskTool, 
  rsiralsSimulateActionTool,
  rsiralsEvaluateOutputTool,
  rsiralsSemanticSearchTool,
  rsiralsDualLedgerStatusTool
} from './rsiralsTools'
import { 
  promeyTools, 
  promeyGenerateBriefTool, 
  promeyTriageStreamTool, 
  promeyRequestApprovalTool, 
  promeyScanDlpTool 
} from './promeyTools'
import { deskTools } from './deskTools'
import {
  erpnextTools,
  erpnextQueryTool,
  erpnextGetDocTool,
  erpnextCreateDocTool,
  erpnextRunReportTool
} from './erpnextTools'
import { contextSpineTools } from './contextSpineTools'
import {
  anydocsTools,
  firecrawlScrapeDocsTool,
  firecrawlCrawlDocsTool,
  firecrawlMapDocsTool
} from './anydocsTools'
import {
  skillTools,
  listSkillsTool,
  readSkillTool,
  autoSaveSkillTool
} from './skillTools'
import {
  credentialVaultTools,
  vaultListLoginsTool,
  browserOpenAuthenticatedTool,
  browserParallelActTool
} from './credentialVaultTools'
import {
  workDiscoveryTools,
  workDiscoveryScanTool
} from './workDiscoveryTools'
import {
  marketplaceTools,
  marketplaceListPluginsTool,
  marketplaceInstalledListTool
} from './marketplaceTools'
import {
  autonomousTools,
  autonomousListRoutinesTool
} from './autonomousTools'
import { subagentTools } from './subagentTool'
import { subagentSwitchboardTools } from './subagentSwitchboardTools'
import { teammateTools, teammateRoutineTools } from './teammateTools'
import {
  goalGraphTools,
  runJournalTools,
  wakeQueueTools,
  toolTrustTools,
  credentialProxyTools,
  agentIamTools
} from './workforceTools'
import { guardianTools } from './guardianTools'
import { coworkOrchestratorTools } from './coworkOrchestratorTools'
import { outcomeVerifyTools } from './outcomeVerifyTools'
import { skillLearningTools } from './skillLearningTools'
import { externalAdaptersTools } from './externalAdaptersTools'
import { computeDriversTools } from './computeDriversTools'
import { effectOutboxTools } from './effectOutboxTools'
import { mandateTools } from './mandateTools'
import { vaultFileTools, vaultConversationTools } from './vaultTools'
import {
  requestCapabilityTool,
  filterToolsByCapabilities,
  type CapabilityGroupId
} from './toolCatalog'
import { pluginTools } from '../plugins/host'
import { effectiveToolsForEngine, type EffectiveToolsReport } from '../../engines/effective-tools'

export interface ToolAssemblyOptions {
  tier?: 'core' | 'all'
  activeGroups?: CapabilityGroupId[]
  /** The coworker's own tool or pack list; omitted means everything the engine allows. */
  enabledTools?: string[]
}

/**
 * The belt each engine ships. This is assembly content, not capability truth:
 * which of it a task may actually reach is decided afterwards by the engine's
 * pack policy and runtime capabilities in one computation.
 */
const ENGINE_BELTS: Record<EngineId, (options?: ToolAssemblyOptions) => AgentTool[]> = {
  personal: personalBelt,
  work: workBelt
}

/** One engine's assembled belt, before its own pack policy is applied. */
export function engineToolRegistry(engineId: EngineId, options?: ToolAssemblyOptions): AgentTool[] {
  return ENGINE_BELTS[engineId](options)
}

/** One engine's belt plus the honest refusal reasons, from one computation. */
export interface EngineToolsReport {
  engineId: EngineId
  tools: AgentTool[]
  refused: EffectiveToolsReport['refused']
}

/**
 * The one computation every caller uses:
 *
 *   registry ∩ engine.allowedPacks ∩ coworker.enabledTools, then the engine's
 *   runtime capabilities (workspace, shell, …) gate what survives.
 *
 * Dispatch (`runtime.collectTools`), the engine IPC listing and the
 * compatibility `getBuiltinTools(mode)` door all end here, so they cannot
 * disagree about a task's belt.
 */
export function engineToolsReport(engineId: EngineId, options?: ToolAssemblyOptions): EngineToolsReport {
  const report = effectiveToolsForEngine(
    engineId,
    engineToolRegistry(engineId, options),
    options?.enabledTools
  )
  return {
    engineId,
    tools: gateToolsForEngine(
      report.tools.map((entry) => entry.tool),
      engineId
    ),
    refused: report.refused
  }
}

/** The tool objects an engine lets a task reach. */
export function getBuiltinToolsForEngine(engineId: EngineId, options?: ToolAssemblyOptions): AgentTool[] {
  return engineToolsReport(engineId, options).tools
}

/**
 * Compatibility door. A task mode is only a spelling for an engine now:
 * `chat` is the personal engine and `cowork` the work engine.
 */
export function getBuiltinTools(mode: TaskMode, options?: ToolAssemblyOptions): AgentTool[] {
  return getBuiltinToolsForEngine(engineForMode(mode), options)
}

function personalBelt(options?: ToolAssemblyOptions): AgentTool[] {
    const readOnlyFiles = fileTools.filter((tool) =>
      ['list_files', 'read_file', 'search_files'].includes(tool.name)
    )
    /* A Library page is the user's own data, so Chat never saves one directly.
     * Chat may list, read, and hand a draft to review_library_page, which is
     * the only Library write that reaches Chat: with approval 'always' and
     * allowAlways false, the human sees the rendered draft and decides. */
    const gatedLibrary = libraryTools.filter((tool) =>
      ['list_library_pages', 'read_library_page', 'review_library_page'].includes(tool.name)
    )
    /* Chat can read, create, and convert documents: those tools only write
     * artifacts inside the task workspace, never the user's own files. The
     * per-format docs reads join them; docs writes take exact paths in
     * granted folders, so like write_file they stay Cowork-only. */
    const readOnlyCoding = codingTools.filter((tool) =>
      ['read_file_chunk', 'outline_symbols'].includes(tool.name)
    )
    const chatList = [
      ...readOnlyFiles,
      ...documentTools,
      ...docsReadTools,
      ...craftAppTools,
      /* The personal engine owns creative output (photos pack on, work off):
       * studio and design tools live here, not on the work belt. */
      ...studioTools,
      ...creativeStudioTools,
      ...opendesignTools,
      ...readOnlyCoding,
      listArchiveTool,
      ...webTools,
      ...browserTools,
      ...planTools,
      ...messageReactionTools,
      ...askUserTools,
      ...memoryTools,
      ...secureMemoryTools,
      ...teammateTools,
      ...teammateRoutineTools,
      ...goalGraphTools,
      ...runJournalTools,
      ...wakeQueueTools,
      ...toolTrustTools,
      ...credentialProxyTools,
      ...agentIamTools,
      ...guardianTools,
      ...coworkOrchestratorTools,
      ...outcomeVerifyTools,
      ...skillLearningTools,
      ...externalAdaptersTools,
      ...computeDriversTools,
      ...effectOutboxTools,
      ...mandateTools,
      ...vaultConversationTools,
      ...vaultFileTools,
      ...scheduleTools,
      ...appAdapterTools,
      ...researchTools,
    ...attendantTools,
      ...marketspaceReadTools,
      ...gatedLibrary,
      coworkQuarantineCheckTool,
      coworkPerceiveDomTool,
      ...proceederTools.filter((tool) =>
        ['proceeder_observe', 'proceeder_status', 'proceeder_stop'].includes(tool.name)
      ),
      ...proceederBrowserTools.filter((tool) =>
        ['proceeder_browser_search', 'proceeder_browser_open'].includes(tool.name)
      ),
      rookVisualGroundTool,
      rookPermissionModeTool,
      rookSynthesizeResearchTool,
      rookAskClarificationTool,
      rsiralsQueryBeliefTool,
      rsiralsEvaluateRiskTool,
      rsiralsSimulateActionTool,
      rsiralsEvaluateOutputTool,
      rsiralsSemanticSearchTool,
      rsiralsDualLedgerStatusTool,
      promeyGenerateBriefTool,
      promeyTriageStreamTool,
      promeyRequestApprovalTool,
      promeyScanDlpTool,
      ...deskTools,
      erpnextQueryTool,
      erpnextGetDocTool,
      erpnextCreateDocTool,
      erpnextRunReportTool,
      firecrawlScrapeDocsTool,
      firecrawlCrawlDocsTool,
      firecrawlMapDocsTool,
      listSkillsTool,
      readSkillTool,
      autoSaveSkillTool,
      vaultListLoginsTool,
      browserOpenAuthenticatedTool,
      browserParallelActTool,
      workDiscoveryScanTool,
      marketplaceListPluginsTool,
      marketplaceInstalledListTool,
      autonomousListRoutinesTool,
      ...subagentTools,
      ...subagentSwitchboardTools,
      ...pluginTools(),
      requestCapabilityTool
    ]
    if (options?.tier === 'core') {
      return filterToolsByCapabilities(chatList, ['core', ...(options.activeGroups ?? [])])
    }
    return chatList
}

function workBelt(options?: ToolAssemblyOptions): AgentTool[] {
  const coworkList = [
    ...fileTools,
    ...patchTools,
    ...codingTools,
    ...archiveTools,
    ...shellTools,
    ...verifyTools,
    ...webTools,
    ...planTools,
    ...messageReactionTools,
    ...askUserTools,
    ...documentTools,
    ...docsTools,
    ...craftAppTools,
    ...studioTools,
    ...creativeStudioTools,
    ...browserTools,
    ...memoryTools,
    ...secureMemoryTools,
    ...teammateTools,
    ...teammateRoutineTools,
    ...goalGraphTools,
    ...runJournalTools,
    ...wakeQueueTools,
    ...toolTrustTools,
    ...credentialProxyTools,
    ...agentIamTools,
    ...guardianTools,
    ...coworkOrchestratorTools,
    ...outcomeVerifyTools,
    ...skillLearningTools,
    ...externalAdaptersTools,
    ...computeDriversTools,
    ...effectOutboxTools,
    ...mandateTools,
    ...vaultConversationTools,
    ...vaultFileTools,
    ...scheduleTools,
    ...appAdapterTools,
    ...researchTools,
    ...attendantTools,
    ...skillTools,
    ...marketspaceTools,
    ...libraryTools,
    ...opendesignTools,
    ...coworkTools,
    ...proceederTools,
    ...proceederBrowserTools,
    ...rookTools,
    ...rsiralsTools,
    ...promeyTools,
    ...erpnextTools,
    ...deskTools,
    ...anydocsTools,
    ...contextSpineTools,
    ...credentialVaultTools,
    ...workDiscoveryTools,
    ...marketplaceTools,
    ...autonomousTools,
    ...subagentTools,
    ...subagentSwitchboardTools,
    ...pluginTools(),
    requestCapabilityTool
  ]
  if (options?.tier === 'core') {
    return filterToolsByCapabilities(coworkList, ['core', ...(options.activeGroups ?? [])])
  }
  return coworkList
}

export {
  requestCapabilityTool,
  filterToolsByCapabilities,
  CAPABILITY_GROUPS,
  type CapabilityGroupId
} from './toolCatalog'
export { creativeStudioTools } from './creativeStudio'
export { coworkTools } from './coworkTools'
export { proceederTools } from './proceederTools'
export { browserTools as proceederBrowserTools } from './proceederBrowserTools'
export { rookTools } from './rookTools'
export { rsiralsTools } from './rsiralsTools'
export { promeyTools } from './promeyTools'
export { erpnextTools } from './erpnextTools'
export { anydocsTools } from './anydocsTools'
export { skillTools } from './skillTools'
export { contextSpineTools } from './contextSpineTools'
export { credentialVaultTools } from './credentialVaultTools'
export { secureMemoryTools } from './secureMemory'
export { teammateTools, teammateRoutineTools } from './teammateTools'
export {
  goalGraphTools,
  runJournalTools,
  wakeQueueTools,
  toolTrustTools,
  credentialProxyTools,
  agentIamTools
} from './workforceTools'
export { guardianTools } from './guardianTools'
export { coworkOrchestratorTools } from './coworkOrchestratorTools'
export { outcomeVerifyTools } from './outcomeVerifyTools'
export { skillLearningTools } from './skillLearningTools'
export { externalAdaptersTools } from './externalAdaptersTools'
export { computeDriversTools } from './computeDriversTools'
export { effectOutboxTools } from './effectOutboxTools'
export { mandateTools } from './mandateTools'
export { vaultFileTools, vaultConversationTools } from './vaultTools'
export { workDiscoveryTools } from './workDiscoveryTools'
export { marketplaceTools } from './marketplaceTools'
export { autonomousTools } from './autonomousTools'
export type { AgentTool } from './types'
