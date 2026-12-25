/**
 * The browser channel layer.
 *
 * Two channels, hard-separated, one decision point:
 *
 *   search       the anonymous browser (hidden search browser) — every web search,
 *                including the stealth passes, on its own profile and port.
 *   credentials  the person's own browser (ego lite) — anything that uses their
 *                logins, on a profile the search channel may never be pointed at.
 *
 * Callers get `assignChannel` (classify + record + write the pane's file),
 * `engineStatuses` (honest detection), and the two engines' own entry points.
 * Intent-driven automation sits underneath as the automation layer
 * (`engines/automation.ts`), always launched against a channel's profile.
 */

export {
  browsersRoot,
  searchBrowserRuntimeDir,
  channelProfileDir,
  channelScratchDir,
  egoLiteDownloadDir,
  assertChannelSeparation
} from './dirs'
export {
  ACCOUNT_HOSTS,
  classifyBrowserTask,
  classifyWebSearch,
  isAccountHost,
  type ChannelDecision
} from './classify'
export {
  assignChannel,
  channelSnapshot,
  engineStatuses,
  forgetScope,
  forgetTask,
  invalidateEngineStatusCache,
  recordFor,
  recordExistsOnDisk,
  writeRecordToWorkspace,
  type AssignChannelInput
} from './registry'
export {
  SEARCH_BROWSER_PORT,
  searchBrowserRead,
  searchBrowserSearch,
  searchBrowserStatus,
  closeSearchBrowser,
  installSearchBrowserRuntime,
  searchBrowserContext,
  searchBrowserLive,
  searchBrowserOwner,
  type BrowserSearchResult
} from './engines/searchBrowser'
export {
  EGOLITE_HOME,
  EGOLITE_SKILL_INSTALL,
  EGOLITE_WINDOWS_INSTALLER_URL,
  downloadEgoLiteInstaller,
  egoLiteInstallerPath,
  egoLiteStatus,
  egoSkillGuide,
  launchEgoLiteInstaller,
  probeEgoRuntime,
  runEgo,
  runEgoScript,
  type EgoRunRequest,
  type EgoRunResult
} from './engines/egoLite'
export {
  automationStatus,
  channelContext,
  closeStagehandSessions,
  configureStagehandModel,
  installPlaywrightBrowsers,
  stagehandSession,
  type StagehandModelConfig,
  type StagehandSession
} from './engines/automation'
