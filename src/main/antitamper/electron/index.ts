/**
 * SelfImpulse anti-tamper - Electron hardening surface.
 *
 * Pure data and builders: the fuse plan and verifier, the CSP builder and
 * audit, the IPC allowlist guard, the webPreferences baseline and the
 * assembled hardening plan. Nothing here imports Electron, so the whole
 * posture is testable in plain Node and applicable by the host files that
 * actually create windows and register channels.
 */

export {
  PRODUCTION_FUSE_PLAN,
  FUSE_ALIASES,
  FUSES_PLAN_VERSION,
  resolveFuseName,
  verifyFusePlan,
  requireFusePlan,
  type FuseName,
  type FuseState,
  type FuseConfig,
  type FusePlanProblem,
  type FusePlanReport
} from './fuses'

export {
  buildContentSecurityPolicy,
  buildReportToGroups,
  normalizeHostSources,
  inspectCsp,
  CSP_BUILDER_VERSION,
  CSP_HEADER_NAMES,
  type CspOptions,
  type CspAudit,
  type CspProblem,
  type HostAllowlistResult
} from './csp'

export {
  IpcChannelRegistry,
  ChannelRateLimiter,
  guardIpcInvoke,
  createIpcBridge,
  IPC_GUARD_VERSION,
  type IpcChannelSpec,
  type IpcDirection,
  type IpcRateLimit,
  type IpcBridge,
  type GuardIpcOptions
} from './ipc'

export {
  hardenedWebPreferences,
  secureWebPreferences,
  checkWebPreferences,
  flaggedWebPreferenceKeys,
  WEB_PREFS_VERSION,
  type WebPreferencesBaseline,
  type WebPrefsProblem,
  type WebPrefsReport
} from './webPreferences'

export {
  buildHardeningPlan,
  summarizeHardeningPlan,
  HARDENING_PLAN_VERSION,
  type HardeningPlan,
  type HardeningPlanOptions,
  type HardeningCspSection,
  type HardeningIpcSection,
  type WiringInstruction
} from './hardeningPlan'
