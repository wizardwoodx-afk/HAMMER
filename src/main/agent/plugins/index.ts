/**
 * Plugin kernel barrel.
 *
 * Dormant by design: runtime.ts does not import this module in this slice.
 * See docs/plugin-kernel.md for the integration plan.
 */
export { PluginKernel, type KernelState } from './kernel'
export { HookBus, foldPolicyVerdicts, type HookBusOptions, type HookRegistration } from './events'
export { PluginKernelError, errorMessage, type PluginKernelErrorCode } from './errors'
export {
  AUDIT_TRAIL_CAPABILITY,
  PANEL_REGISTRY_CAPABILITY,
  SECURITY_POLICY_CAPABILITY,
  TOOL_REGISTRY_CAPABILITY,
  InMemoryAuditTrail,
  PanelContributionRegistry,
  ToolContributionRegistry,
  type AuditEntry,
  type AuditTrail,
  type PluginPanelRegistry,
  type PluginToolRegistry,
  type SecurityPolicyDescriptor,
  type SettingsPanelDescriptor
} from './seams'
export { HookOrder } from './types'
export type {
  Disposer,
  HookOptions,
  KernelEventMap,
  KernelLogger,
  LoadReport,
  Plugin,
  PluginContext,
  PluginKernelOptions,
  PluginManifest,
  PluginRecord,
  PluginState,
  PolicyDecision,
  PolicyFinding,
  PolicyRequest,
  PolicyVerdict,
  ToolCall,
  ToolDecision,
  ToolDecisionAdjustment,
  ToolResultView
} from './types'
export { builtinPlugins } from './builtin'
