/**
 * Connector fleet health.
 *
 * A single place that answers "how are all my connections doing?" - counts by
 * status and kind, which accounts are stale (connected but silent too long),
 * which are erroring, and an ordered attention list. Pure over
 * `ConnectorAccount` records - the same accounts and the same `now` always
 * produce the same fleet view.
 */

import type { ConnectorAccount } from '@co-think/contracts'
import type { ConnectorKind } from './catalog.js'

export type ConnectorStatus = ConnectorAccount['status']

export const CONNECTOR_KINDS: readonly ConnectorKind[] = [
  'calendar',
  'files',
  'tasks',
  'mail',
  'notes',
  'custom'
]

export const CONNECTOR_STATUSES: readonly ConnectorStatus[] = [
  'connected',
  'disconnected',
  'needs-auth',
  'error'
]

const DAY_MS = 86_400_000

export interface FleetCounts {
  readonly total: number
  readonly connected: number
  readonly disconnected: number
  readonly needsAuth: number
  readonly error: number
}

export interface FleetAttentionItem {
  readonly account: ConnectorAccount
  readonly reason: string
  readonly severity: 'error' | 'stale' | 'auth'
}

export interface ConnectorFleet {
  readonly total: number
  readonly counts: FleetCounts
  readonly byKind: Readonly<Record<ConnectorKind, number>>
  /** Connected accounts whose last successful sync is older than the stale window. */
  readonly stale: readonly ConnectorAccount[]
  /** Accounts in the error state. */
  readonly errored: readonly ConnectorAccount[]
  /** Accounts needing re-authentication. */
  readonly needsAuth: readonly ConnectorAccount[]
  /** Erroring + auth + stale accounts, most severe first. */
  readonly attention: readonly FleetAttentionItem[]
  /** Connected accounts with a recent successful sync. */
  readonly healthy: number
  readonly summary: string
}

export interface FleetOptions {
  /** How long a silent connection is considered stale. Default 7 days. */
  readonly staleAfterMs?: number
}

const DEFAULT_STALE_MS = 7 * DAY_MS

function countByKind(accounts: readonly ConnectorAccount[]): Record<ConnectorKind, number> {
  const out: Record<ConnectorKind, number> = {
    calendar: 0,
    files: 0,
    tasks: 0,
    mail: 0,
    notes: 0,
    custom: 0
  }
  for (const account of accounts) {
    out[account.kind] += 1
  }
  return out
}

function isStale(account: ConnectorAccount, nowMs: number, staleMs: number): boolean {
  if (account.status !== 'connected') return false
  if (account.lastSyncAt === null) return false
  const last = Date.parse(account.lastSyncAt)
  if (!Number.isFinite(last) || !Number.isFinite(nowMs)) return false
  return nowMs - last > staleMs
}

/**
 * Build the fleet view. Resolved (disconnected) accounts are counted but never
 * flagged as attention - they are intentionally off. Attention is ordered by
 * severity (error, then auth, then stale) so the surface shows the worst first.
 */
export function fleetHealth(
  accounts: readonly ConnectorAccount[],
  now: string,
  options: FleetOptions = {}
): ConnectorFleet {
  const nowMs = Date.parse(now)
  const staleMs = options.staleAfterMs ?? DEFAULT_STALE_MS

  let connected = 0
  let disconnected = 0
  let needsAuthCount = 0
  let errorCount = 0
  for (const account of accounts) {
    switch (account.status) {
      case 'connected':
        connected += 1
        break
      case 'disconnected':
        disconnected += 1
        break
      case 'needs-auth':
        needsAuthCount += 1
        break
      case 'error':
        errorCount += 1
        break
    }
  }
  const counts: FleetCounts = {
    total: accounts.length,
    connected,
    disconnected,
    needsAuth: needsAuthCount,
    error: errorCount
  }

  const errored = accounts.filter((account) => account.status === 'error')
  const needsAuth = accounts.filter((account) => account.status === 'needs-auth')
  const stale = accounts.filter((account) => isStale(account, Number.isFinite(nowMs) ? nowMs : Date.now(), staleMs))

  const attention: FleetAttentionItem[] = []
  for (const account of errored) {
    attention.push({
      account,
      severity: 'error',
      reason: account.lastError !== null ? account.lastError : 'The connection is in an error state.'
    })
  }
  for (const account of needsAuth) {
    attention.push({
      account,
      severity: 'auth',
      reason: 'The connection needs to be re-authenticated.'
    })
  }
  for (const account of stale) {
    attention.push({
      account,
      severity: 'stale',
      reason: 'The connection is connected but has not synced recently.'
    })
  }

  const healthy = counts.connected - stale.length

  const summary =
    accounts.length === 0
      ? 'No connectors configured.'
      : `${counts.connected} connected · ${attention.length} need attention · ${counts.disconnected} disconnected`

  return {
    total: counts.total,
    counts,
    byKind: countByKind(accounts),
    stale,
    errored,
    needsAuth,
    attention,
    healthy,
    summary
  }
}

/** Just the attention items, most severe first (convenience for a badge). */
export function fleetAttention(
  accounts: readonly ConnectorAccount[],
  now: string,
  options: FleetOptions = {}
): readonly FleetAttentionItem[] {
  return fleetHealth(accounts, now, options).attention
}

/** The single account that most needs attention, or null when all is well. */
export function worstConnector(
  accounts: readonly ConnectorAccount[],
  now: string,
  options: FleetOptions = {}
): ConnectorAccount | null {
  return fleetHealth(accounts, now, options).attention[0]?.account ?? null
}

/** Whether any connector needs attention (error, auth, or stale). */
export function fleetHasProblems(
  accounts: readonly ConnectorAccount[],
  now: string,
  options: FleetOptions = {}
): boolean {
  return fleetHealth(accounts, now, options).attention.length > 0
}

/** Milliseconds since the last successful sync, or null when never synced. */
export function sinceLastSync(account: ConnectorAccount, now: string): number | null {
  if (account.lastSyncAt === null) return null
  const last = Date.parse(account.lastSyncAt)
  const nowMs = Date.parse(now)
  if (!Number.isFinite(last) || !Number.isFinite(nowMs)) return null
  return nowMs - last
}