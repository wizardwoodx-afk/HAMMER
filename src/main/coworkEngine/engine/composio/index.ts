/**
 * Public surface for the integration lifecycle modules.
 */

export {
  assertTransition,
  complete,
  connectionLifecycle,
  createConnectionStore,
  ensureFresh,
  generatePkce,
  getConnectionView,
  initiate,
  isValidMode,
  isValidStatus,
  refresh,
  resolveActive,
  revoke,
} from './connectionLifecycle'
export type { ConnectionDeps, ConnectionStore } from './connectionLifecycle'

export { createSecretStore } from './secretCrypto'
export type { SecretStore, SecretView } from './secretCrypto'

export { redactArgs, redactRecord, redactString, redaction } from './redact'

export { FIREWALL_RULES, firewall, scan, scanText } from './firewall'
export type { FirewallRuleMeta, FirewallSeverity, TextScanResult } from './firewall'

export {
  backoffMs,
  createEventStore,
  createTriggerStore,
  drainEvents,
  fireTrigger,
  isValidEventType,
  isValidStatus as isValidTriggerStatus,
  isValidEventStatus,
  matchTriggers,
  matchesFilter,
  pauseTrigger,
  processEvent,
  removeTrigger,
  resumeTrigger,
  toView as triggerToView,
  triggers,
} from './triggers'
export type { EventStore, MissionHook, TriggerDeps, TriggerStore } from './triggers'

export { clampDays, createMeter, healthSnapshot, summarize, usage } from './usage'
export type { MeterSink } from './usage'

export type {
  ConnectionHandshake,
  ConnectionState,
  ConnectionView,
  CreateTriggerInput,
  ExecutionRecord,
  FirewallScan,
  HealthCounts,
  HealthSnapshot,
  InitiateConnectionInput,
  ResolvedConnection,
  Result,
  TelemetryRecord,
  ToolkitMeta,
  TriggerEventInput,
  TriggerEventState,
  TriggerFilter,
  TriggerState,
  TriggerView,
  UsageSummary,
} from './types'
