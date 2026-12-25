/**
 * Shared shapes for the integration lifecycle modules.
 *
 * This file is an adapter layer only: it re-exports the engine Result and wire
 * error contracts, pulls the integration enums from the shared constants, and
 * declares the plain data records passed between the local modules. No runtime
 * service, persistence client or network dependency lives here.
 */

import type { Ok, Err } from '../shared/result'
import { err as baseErr } from '../shared/result'
import type { DomainError } from '../shared/wireErrors'

export type { Ok, Err } from '../shared/result'
export { ok, attempt, attemptSync, mapResult, unwrap } from '../shared/result'

/**
 * Result with the wire `DomainError` as its default error channel. Every
 * integration-lifecycle operation fails with a structured domain error, so
 * callers can rely on `error.code` without narrowing an `Error`.
 */
export type Result<T, E = DomainError> = Ok<T> | Err<E>

/** Wrap a domain failure in the Err branch, keeping the DomainError channel. */
export function err(error: DomainError): Err<DomainError> {
  return baseErr(error)
}

export { domainError, Errors, isDomainError, toDomainError } from '../shared/wireErrors'
export type { DomainError, ErrorCode } from '../shared/wireErrors'

export {
  COMPOSIO_AUTH_SCHEMES,
  COMPOSIO_CONNECTION_STATUSES,
  COMPOSIO_EXECUTION_MODES,
  COMPOSIO_EXECUTION_STATUSES,
  COMPOSIO_FAMILIES,
  COMPOSIO_TRIGGER_EVENT_STATUSES,
  COMPOSIO_TRIGGER_STATUSES,
  FIREWALL_VERDICTS,
  RETRY_BASE_DELAY_MS,
  RETRY_MAX_DELAY_MS,
  TELEMETRY_KINDS,
} from '../shared/domainConstants'
export type {
  ComposioAuthScheme,
  ComposioConnectionStatus,
  ComposioExecutionMode,
  ComposioExecutionStatus,
  ComposioFamily,
  ComposioTriggerEventStatus,
  ComposioTriggerStatus,
  FirewallVerdict,
  RiskTier,
  TelemetryKind,
} from '../shared/domainConstants'

import type {
  ComposioAuthScheme,
  ComposioConnectionStatus,
  ComposioExecutionMode,
  ComposioTriggerEventStatus,
  ComposioTriggerStatus,
  FirewallVerdict,
  TelemetryKind,
} from '../shared/domainConstants'

/** Descriptive metadata supplied by the caller instead of a static catalog. */
export interface ToolkitMeta {
  readonly slug: string
  readonly name: string
  readonly authScheme: ComposioAuthScheme
  readonly scopes: ReadonlyArray<string>
  readonly isInstant: boolean
}

/** Mutable connection record. Secret material is never part of this shape. */
export interface ConnectionState {
  readonly id: string
  readonly toolkitSlug: string
  readonly toolkitName: string
  readonly status: ComposioConnectionStatus
  readonly principalLabel: string
  readonly authMode: ComposioExecutionMode
  readonly authScheme: ComposioAuthScheme
  readonly scopes: ReadonlyArray<string>
  readonly expiresAt: number | null
  readonly lastRefreshAt: number | null
  readonly rotationCount: number
  readonly connectedAt: number | null
  readonly revokedAt: number | null
  readonly errorText: string
  readonly meta: Readonly<Record<string, unknown>>
}

/** Secret-free projection returned to callers. */
export interface ConnectionView {
  readonly id: string
  readonly toolkitSlug: string
  readonly toolkitName: string
  readonly status: ComposioConnectionStatus
  readonly principalLabel: string
  readonly authMode: ComposioExecutionMode
  readonly scopes: ReadonlyArray<string>
  readonly expiresAt: string | null
  readonly lastRefreshAt: string | null
  readonly rotationCount: number
  readonly connectedAt: string | null
  readonly errorText: string
}

/** Identity and credential access mode handed to the executor. */
export interface ResolvedConnection {
  readonly connectionId: string
  readonly authMode: ComposioExecutionMode
  readonly principalLabel: string
}

/** Start-of-life request for a connection. */
export interface InitiateConnectionInput {
  readonly toolkit: ToolkitMeta
  readonly principalLabel: string
  readonly requestedScopes?: ReadonlyArray<string>
  readonly authMode: ComposioExecutionMode
  readonly credentialSecret?: string
  readonly redirectUri?: string
}

/** Handshake details returned from initiation. */
export interface ConnectionHandshake {
  readonly connectionId: string
  readonly status: ComposioConnectionStatus
  readonly authorizeUrl: string | null
  readonly hasVerifier: boolean
  readonly nextStep: string
  readonly scopes: ReadonlyArray<string>
}

/** One declarative payload predicate used to narrow trigger matches. */
export interface TriggerFilter {
  readonly field: string
  readonly op: 'eq' | 'neq' | 'contains' | 'in' | 'exists'
  readonly value?: string | number | boolean | ReadonlyArray<string | number | boolean>
}

/** Mutable trigger subscription record. */
export interface TriggerState {
  readonly id: string
  readonly toolkitSlug: string
  readonly eventType: string
  readonly name: string
  readonly description: string
  readonly status: ComposioTriggerStatus
  readonly missionId: string | null
  readonly connectionId: string | null
  readonly filters: ReadonlyArray<TriggerFilter>
  readonly fireCount: number
  readonly lastFiredAt: number | null
  readonly createdAt: number
}

/** Secret-free trigger projection. */
export interface TriggerView {
  readonly id: string
  readonly toolkitSlug: string
  readonly eventType: string
  readonly name: string
  readonly description: string
  readonly status: ComposioTriggerStatus
  readonly missionId: string | null
  readonly fireCount: number
  readonly lastFiredAt: string | null
  readonly connectionId: string | null
}

/** Request to create a trigger subscription. */
export interface CreateTriggerInput {
  readonly toolkitSlug: string
  readonly eventType: string
  readonly name: string
  readonly description?: string
  readonly missionId?: string
  readonly connectionId?: string
  readonly filters?: ReadonlyArray<TriggerFilter>
}

/** Inbound event to evaluate against subscriptions. */
export interface TriggerEventInput {
  readonly toolkitSlug: string
  readonly eventType: string
  readonly payload: Record<string, unknown>
}

/** Queued event record; both the raw and masked payload copies are retained. */
export interface TriggerEventState {
  readonly id: string
  readonly triggerId: string
  readonly rawPayload: Record<string, unknown>
  readonly redactedPayload: Record<string, unknown>
  readonly status: ComposioTriggerEventStatus
  readonly attemptCount: number
  readonly processAfter: number
  readonly createdAt: number
  readonly errorText: string
}

/** Firewall evidence attached to an execution result. */
export interface FirewallScan {
  readonly verdict: FirewallVerdict
  readonly findings: ReadonlyArray<string>
  readonly sanitized: Record<string, unknown>
  readonly notes: string
}

/** One ledger row used by the usage aggregation. */
export interface ExecutionRecord {
  readonly toolkitSlug: string
  readonly actionSlug: string
  readonly mode: string
  readonly status: string
  readonly durationMs: number
  readonly firewallVerdict: string
  readonly createdAt: number
}

/** Per-toolkit aggregate in a usage summary. */
export interface ToolkitUsageStat {
  readonly toolkitSlug: string
  readonly count: number
  readonly successRate: number
  readonly avgDurationMs: number
}

/** Aggregated usage over a trailing window. */
export interface UsageSummary {
  readonly totalExecutions: number
  readonly successRate: number
  readonly byToolkit: ReadonlyArray<ToolkitUsageStat>
  readonly byMode: Readonly<Record<string, number>>
  readonly topActions: ReadonlyArray<{ actionSlug: string; count: number }>
  readonly firewallInterceptions: number
}

/** Counts supplied by the caller for a point-in-time health report. */
export interface HealthCounts {
  readonly catalogToolkits: number
  readonly catalogActions: number
  readonly activeConnections: number
  readonly pendingConnections: number
  readonly revokedConnections: number
  readonly totalConnections: number
  readonly totalExecutions: number
  readonly executionsLast24h: number
  readonly pendingTriggerEvents: number
}

/** Point-in-time health report. */
export interface HealthSnapshot {
  readonly catalogToolkits: number
  readonly catalogActions: number
  readonly connections: {
    readonly active: number
    readonly pending: number
    readonly revoked: number
    readonly total: number
  }
  readonly executions: {
    readonly total: number
    readonly last24h: number
  }
  readonly pendingTriggerEvents: number
  readonly liveMode: boolean
}

/** One emitted telemetry observation. */
export interface TelemetryRecord {
  readonly source: string
  readonly executionId: string
  readonly kind: TelemetryKind
  readonly tokensOut: number
}
