// Stable, machine-readable failures for the plugin contract. Every failed
// operation returns one of these codes so callers can branch without matching
// on human-readable text.

export const PLUGIN_ERROR_CODES = Object.freeze({
  manifestInvalid: 'plugin.manifest_invalid',
  bundleCorrupted: 'plugin.bundle_corrupted',
  graphInvalid: 'plugin.graph_invalid',
  versionConflict: 'plugin.version_conflict',
  duplicateTool: 'plugin.duplicate_tool',
  entryMissing: 'plugin.entry_missing',
  engineIncompatible: 'plugin.engine_incompatible',

  permissionDenied: 'plugin.permission_denied',
  permissionMissing: 'plugin.permission_missing',
  permissionExpired: 'plugin.permission_expired',
  grantNotFound: 'plugin.grant_not_found',
  namespaceEscape: 'plugin.namespace_escape',
  urlNotAllowed: 'plugin.url_not_allowed',
  toolNotWhitelisted: 'plugin.tool_not_whitelisted',
  topicNotAllowed: 'plugin.topic_not_allowed',
  secretNotListed: 'plugin.secret_not_listed',
  delayTooLong: 'plugin.delay_too_long',

  stepBudgetExceeded: 'plugin.step_budget_exceeded',
  wallClockExceeded: 'plugin.wall_clock_exceeded',
  outputTooLarge: 'plugin.output_too_large',
  inputTooLarge: 'plugin.input_too_large',
  graphTooDeep: 'plugin.graph_too_deep',
  graphTooLarge: 'plugin.graph_too_large',
  requestQuotaExceeded: 'plugin.request_quota_exceeded',

  unknownNode: 'plugin.unknown_node',
  unknownRef: 'plugin.unknown_ref',
  nodeFailed: 'plugin.node_failed',
  paramInvalid: 'plugin.param_invalid',
  typeMismatch: 'plugin.type_mismatch',
  httpFailed: 'plugin.http_failed',
  storageFailed: 'plugin.storage_failed',
  toolFailed: 'plugin.tool_failed',

  pluginNotFound: 'plugin.not_found',
  pluginQuarantined: 'plugin.quarantined',
  pluginNotActive: 'plugin.not_active',
  invalidStateTransition: 'plugin.invalid_state_transition',

  toolUnknown: 'plugin.tool_unknown',
  toolDisabled: 'plugin.tool_disabled',
  argsInvalid: 'plugin.args_invalid',

  storeFailure: 'plugin.store_failure',
  notExecutable: 'plugin.not_executable'
} as const);

export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[keyof typeof PLUGIN_ERROR_CODES];

export interface PluginFailure {
  readonly code: string;
  readonly message: string;
}

export function pluginError(code: string, message: string): PluginFailure {
  return { code, message };
}

export { ok, err } from '../shared/result';
export type { Result, Ok, Err } from '../shared/result';
