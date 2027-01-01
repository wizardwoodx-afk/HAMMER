/**
 * Connection lifecycle state machine.
 *
 * Handles initiation, one-time handshake completion, refresh-token rotation,
 * expiry sweeps, revocation and connection selection. Every credential is
 * sealed through the injected secret store before any record is written, and
 * the returned projections contain no secret material.
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  COMPOSIO_CONNECTION_STATUSES,
  COMPOSIO_EXECUTION_MODES,
  domainError,
  err,
  ok,
  type ComposioConnectionStatus,
  type ConnectionHandshake,
  type ConnectionState,
  type ConnectionView,
  type InitiateConnectionInput,
  type ResolvedConnection,
  type Result,
} from './types'
import type { SecretStore } from './secretCrypto'

/** Access lifetime granted by a local token exchange. */
const ACCESS_TOKEN_TTL_MS = 3_600_000
/** Proactive refresh window before an access token expires. */
const REFRESH_MARGIN_MS = 5 * 60_000
const DEFAULT_REDIRECT_URI = 'https://auth.local/oauth/callback'
const OAUTH_CLIENT_ID = 'local-client'
const MAX_LABEL_CHARS = 160

const CONTEXTS = {
  handshake: 'connection.handshake.v1',
  credential: 'connection.credential.v1',
  refresh: 'connection.refresh.v1',
} as const

const SECRET_KINDS = ['handshake', 'credential', 'refresh'] as const

function secretPath(id: string, kind: (typeof SECRET_KINDS)[number]): string {
  return `conn.${id}.${kind}`
}

/** Minimal persistence port for connection records. */
export interface ConnectionStore {
  get(id: string): ConnectionState | undefined
  list(): ReadonlyArray<ConnectionState>
  put(state: ConnectionState): void
  remove(id: string): void
}

/** Create an in-memory connection store; callers may substitute their own. */
export function createConnectionStore(): ConnectionStore {
  const rows = new Map<string, ConnectionState>()
  return {
    get: (id) => rows.get(id),
    list: () => [...rows.values()],
    put: (state) => {
      rows.set(state.id, state)
    },
    remove: (id) => {
      rows.delete(id)
    },
  }
}

/** Collaborators required by the lifecycle operations. */
export interface ConnectionDeps {
  readonly clock: () => number
  readonly ids: () => string
  readonly secrets: SecretStore
  readonly connections: ConnectionStore
}

/** True when the value is a declared connection status. */
export function isValidStatus(value: string): value is ComposioConnectionStatus {
  return (COMPOSIO_CONNECTION_STATUSES as readonly string[]).includes(value)
}

/** True when the value is a declared execution mode. */
export function isValidMode(value: string): boolean {
  return (COMPOSIO_EXECUTION_MODES as readonly string[]).includes(value)
}

/** Legal status edges; a self-transition is always treated as idempotent. */
const ALLOWED_TRANSITIONS: Readonly<
  Record<ComposioConnectionStatus, ReadonlyArray<ComposioConnectionStatus>>
> = {
  initiating: ['pending', 'active', 'revoked', 'error'],
  pending: ['active', 'revoked', 'error'],
  active: ['expired', 'revoked', 'error'],
  expired: ['active', 'revoked', 'error'],
  revoked: [],
  error: ['active', 'expired', 'revoked'],
}

/** Reject a status edge that the lifecycle does not permit. */
export function assertTransition(
  from: ComposioConnectionStatus,
  to: ComposioConnectionStatus,
): Result<{ from: ComposioConnectionStatus; to: ComposioConnectionStatus }> {
  if (from === to || ALLOWED_TRANSITIONS[from].includes(to)) return ok({ from, to })
  return err(
    domainError('CONFLICT', `Connection status '${from}' cannot transition to '${to}'.`, {
      details: { from, to },
    }),
  )
}

function iso(timestamp: number | null): string | null {
  return timestamp === null ? null : new Date(timestamp).toISOString()
}

/** Map a stored record to a secret-free view. */
export function getConnectionView(state: ConnectionState): ConnectionView {
  return {
    id: state.id,
    toolkitSlug: state.toolkitSlug,
    toolkitName: state.toolkitName,
    status: state.status,
    principalLabel: state.principalLabel,
    authMode: state.authMode,
    scopes: [...state.scopes],
    expiresAt: iso(state.expiresAt),
    lastRefreshAt: iso(state.lastRefreshAt),
    rotationCount: state.rotationCount,
    connectedAt: iso(state.connectedAt),
    errorText: state.errorText,
  }
}

function commit(
  deps: ConnectionDeps,
  state: ConnectionState,
  nextStatus: ComposioConnectionStatus,
  patch: Partial<ConnectionState>,
): Result<ConnectionView> {
  const checked = assertTransition(state.status, nextStatus)
  if (!checked.ok) return checked
  const next: ConnectionState = { ...state, ...patch, status: nextStatus }
  deps.connections.put(next)
  return ok(getConnectionView(next))
}

function fetch(deps: ConnectionDeps, id: string): Result<ConnectionState> {
  const state = deps.connections.get(id)
  if (state === undefined) {
    return err(domainError('NOT_FOUND', `Connection '${id}' was not found.`, { details: { id } }))
  }
  return ok(state)
}

/** Generate an RFC-style PKCE verifier and its S256 challenge. */
export function generatePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url')
  return { verifier, challenge }
}

interface HandshakeSecret {
  readonly state: string
  readonly codeChallenge?: string
  readonly redirectUri: string
  readonly createdAt: number
}

interface RefreshSecret {
  readonly refreshToken: string
  readonly rotatedAt: number
  readonly rotation: number
}

function parseSecret(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { ...(parsed as Record<string, unknown>) }
    }
  } catch {
    // A corrupt payload is treated as empty; authentication already succeeded.
  }
  return {}
}

function isOAuthScheme(scheme: string): boolean {
  return scheme === 'oauth2_pkce' || scheme === 'oauth2'
}

/**
 * Start a connection. Browser-based schemes produce a pending handshake; other
 * schemes that need a credential seal it immediately and become active.
 */
export function initiate(
  input: InitiateConnectionInput,
  deps: ConnectionDeps,
): Result<ConnectionHandshake> {
  if (!isValidMode(input.authMode)) {
    return err(domainError('INVALID_INPUT', 'Execution mode is not recognized.', { details: { field: 'authMode' } }))
  }
  if (typeof input.principalLabel !== 'string' || input.principalLabel.trim().length === 0) {
    return err(domainError('INVALID_INPUT', 'Principal label must be a non-empty string.', { details: { field: 'principalLabel' } }))
  }
  if (input.toolkit === undefined || input.toolkit.slug.length === 0) {
    return err(domainError('INVALID_INPUT', 'Toolkit metadata is required.', { details: { field: 'toolkit' } }))
  }

  const allowedScopes = new Set(input.toolkit.scopes)
  const scopes = input.requestedScopes !== undefined ? [...input.requestedScopes] : [...input.toolkit.scopes]
  const unknownScopes = scopes.filter((scope) => !allowedScopes.has(scope))
  if (unknownScopes.length > 0) {
    return err(
      domainError('RISK_POLICY_VIOLATION', `Requested scopes are not granted: ${unknownScopes.join(', ')}.`, {
        details: { toolkit: input.toolkit.slug, scopes: unknownScopes.join(',') },
      }),
    )
  }

  const now = deps.clock()
  const id = deps.ids()
  const principalLabel = input.principalLabel.trim().slice(0, MAX_LABEL_CHARS)
  const base: ConnectionState = {
    id,
    toolkitSlug: input.toolkit.slug,
    toolkitName: input.toolkit.name,
    status: 'initiating',
    principalLabel,
    authMode: input.authMode,
    authScheme: input.toolkit.authScheme,
    scopes,
    expiresAt: null,
    lastRefreshAt: null,
    rotationCount: 0,
    connectedAt: null,
    revokedAt: null,
    errorText: '',
    meta: {},
  }

  if (input.authMode === 'simulated') {
    const committed = commit(deps, base, 'active', {
      connectedAt: now,
      meta: { scheme: input.toolkit.authScheme, sandbox: true },
    })
    if (!committed.ok) return committed
    return ok({
      connectionId: id,
      status: 'active',
      authorizeUrl: null,
      hasVerifier: false,
      nextStep: 'Sandbox connection is active; actions use the local executor.',
      scopes,
    })
  }

  if (isOAuthScheme(input.toolkit.authScheme)) {
    const redirectUri = input.redirectUri ?? DEFAULT_REDIRECT_URI
    const state = deps.ids()
    const withPkce = input.toolkit.authScheme === 'oauth2_pkce'
    const pkce = withPkce ? generatePkce() : null
    const handshake: HandshakeSecret = {
      state,
      redirectUri,
      createdAt: now,
      ...(pkce !== null ? { codeChallenge: pkce.challenge } : {}),
    }
    const sealed = deps.secrets.store({
      keyPath: secretPath(id, 'handshake'),
      secret: JSON.stringify(handshake),
      context: CONTEXTS.handshake,
      updatedAt: now,
    })
    if (!sealed.ok) return sealed

    const query = new URLSearchParams({
      client_id: OAUTH_CLIENT_ID,
      response_type: 'code',
      redirect_uri: redirectUri,
      state,
      ...(scopes.length > 0 ? { scope: scopes.join(' ') } : {}),
      ...(pkce !== null
        ? { code_challenge: pkce.challenge, code_challenge_method: 'S256' }
        : {}),
    })
    const committed = commit(deps, base, 'pending', {
      meta: {
        scheme: input.toolkit.authScheme,
        redirectUri,
        exchange: 'pending',
        ...(pkce !== null ? { codeChallenge: pkce.challenge } : {}),
      },
    })
    if (!committed.ok) return committed
    return ok({
      connectionId: id,
      status: 'pending',
      authorizeUrl: `https://auth.local/authorize?${query.toString()}`,
      hasVerifier: withPkce,
      nextStep: 'Open the authorize URL, then complete the connection with the returned code.',
      scopes,
    })
  }

  if (input.toolkit.authScheme === 'none' || input.toolkit.authScheme === 'composio_managed') {
    const committed = commit(deps, base, 'active', {
      connectedAt: now,
      meta: { scheme: input.toolkit.authScheme, managed: true },
    })
    if (!committed.ok) return committed
    return ok({
      connectionId: id,
      status: 'active',
      authorizeUrl: null,
      hasVerifier: false,
      nextStep: 'This toolkit needs no stored credential; the connection is active.',
      scopes,
    })
  }

  if (typeof input.credentialSecret !== 'string' || input.credentialSecret.length === 0) {
    return err(
      domainError('INVALID_INPUT', 'A credential secret is required for this toolkit.', {
        details: { toolkit: input.toolkit.slug, scheme: input.toolkit.authScheme },
      }),
    )
  }
  const stored = deps.secrets.store({
    keyPath: secretPath(id, 'credential'),
    secret: input.credentialSecret,
    context: CONTEXTS.credential,
    updatedAt: now,
  })
  if (!stored.ok) return stored
  const committed = commit(deps, base, 'active', {
    connectedAt: now,
    meta: { scheme: input.toolkit.authScheme },
  })
  if (!committed.ok) return committed
  return ok({
    connectionId: id,
    status: 'active',
    authorizeUrl: null,
    hasVerifier: false,
    nextStep: 'Credential stored; the connection is active.',
    scopes,
  })
}

/**
 * Complete a pending handshake. The one-time handshake secret is consumed,
 * then a rotating refresh secret is sealed and the record becomes active.
 */
export function complete(
  id: string,
  code: string | undefined,
  deps: ConnectionDeps,
): Result<ConnectionView> {
  const fetched = fetch(deps, id)
  if (!fetched.ok) return fetched
  const state = fetched.value
  if (state.status === 'active') return ok(getConnectionView(state))
  if (state.status !== 'pending') {
    return err(
      domainError('INVALID_INPUT', `Connection '${id}' is '${state.status}'; only pending connections complete.`, {
        details: { id, status: state.status },
      }),
    )
  }

  const now = deps.clock()
  if (isOAuthScheme(state.authScheme)) {
    if (typeof code !== 'string' || code.trim().length === 0) {
      return err(domainError('INVALID_INPUT', 'An authorization code is required.', { details: { id } }))
    }
    const handshake = deps.secrets.retrieve(secretPath(id, 'handshake'), CONTEXTS.handshake)
    if (!handshake.ok) return handshake
    const details = parseSecret(handshake.value)
    if (typeof details.state !== 'string' || details.state.length === 0) {
      return err(domainError('VAULT_KEY_MISSING', 'Handshake state is incomplete.', { details: { id } }))
    }
    const removed = deps.secrets.remove(secretPath(id, 'handshake'))
    if (!removed.ok) return removed
  }

  const nextRotation = state.rotationCount + 1
  const refresh: RefreshSecret = {
    refreshToken: `rt_${randomBytes(24).toString('hex')}`,
    rotatedAt: now,
    rotation: nextRotation,
  }
  const stored = deps.secrets.store({
    keyPath: secretPath(id, 'refresh'),
    secret: JSON.stringify(refresh),
    context: CONTEXTS.refresh,
    updatedAt: now,
  })
  if (!stored.ok) return stored

  return commit(deps, state, 'active', {
    connectedAt: state.connectedAt ?? now,
    expiresAt: now + ACCESS_TOKEN_TTL_MS,
    lastRefreshAt: now,
    rotationCount: nextRotation,
    errorText: '',
    meta: { ...state.meta, exchange: 'local' },
  })
}

/**
 * Rotate the refresh secret when one exists; otherwise stamp a non-rotating
 * credential as fresh. Both paths leave the record active.
 */
export function refresh(id: string, deps: ConnectionDeps): Result<ConnectionView> {
  const fetched = fetch(deps, id)
  if (!fetched.ok) return fetched
  const state = fetched.value
  if (state.status === 'revoked') {
    return err(domainError('CONFLICT', `Connection '${id}' is revoked.`, { details: { id } }))
  }
  if (state.status === 'pending' || state.status === 'initiating') {
    return err(
      domainError('CONFLICT', `Connection '${id}' has not completed its handshake.`, {
        details: { id, status: state.status },
      }),
    )
  }

  const now = deps.clock()
  const path = secretPath(id, 'refresh')
  if (deps.secrets.has(path)) {
    const existing = deps.secrets.retrieve(path, CONTEXTS.refresh)
    if (!existing.ok) return existing
    const nextRotation = state.rotationCount + 1
    const rotated: RefreshSecret = {
      refreshToken: `rt_${randomBytes(24).toString('hex')}`,
      rotatedAt: now,
      rotation: nextRotation,
    }
    const stored = deps.secrets.store({
      keyPath: path,
      secret: JSON.stringify(rotated),
      context: CONTEXTS.refresh,
      updatedAt: now,
    })
    if (!stored.ok) return stored
    return commit(deps, state, 'active', {
      expiresAt: now + ACCESS_TOKEN_TTL_MS,
      lastRefreshAt: now,
      rotationCount: nextRotation,
      errorText: '',
    })
  }

  const expiresAt = state.expiresAt !== null && state.expiresAt <= now ? now + ACCESS_TOKEN_TTL_MS : state.expiresAt
  return commit(deps, state, 'active', { lastRefreshAt: now, expiresAt, errorText: '' })
}

/** Revoke a connection and wipe every secret it owns. */
export function revoke(id: string, deps: ConnectionDeps): Result<ConnectionView> {
  const fetched = fetch(deps, id)
  if (!fetched.ok) return fetched
  const state = fetched.value
  if (state.status === 'revoked') return ok(getConnectionView(state))
  const committed = commit(deps, state, 'revoked', { revokedAt: deps.clock(), errorText: '' })
  if (!committed.ok) return committed
  for (const kind of SECRET_KINDS) {
    deps.secrets.remove(secretPath(id, kind))
  }
  return committed
}

/** Refresh a connection whose access token expires inside the margin window. */
export function ensureFresh(id: string, deps: ConnectionDeps): Result<ConnectionView> {
  const fetched = fetch(deps, id)
  if (!fetched.ok) return fetched
  const state = fetched.value
  if (state.status !== 'active' && state.status !== 'expired') {
    return err(
      domainError('COMPOSIO_CONNECTION_INACTIVE', `Connection '${id}' cannot be refreshed from '${state.status}'.`, {
        details: { id, status: state.status },
      }),
    )
  }
  const needsRefresh = state.expiresAt !== null && state.expiresAt - deps.clock() < REFRESH_MARGIN_MS
  return needsRefresh ? refresh(id, deps) : ok(getConnectionView(state))
}

function toResolved(view: ConnectionView): ResolvedConnection {
  return {
    connectionId: view.id,
    authMode: view.authMode,
    principalLabel: view.principalLabel,
  }
}

function newestByTime(states: ReadonlyArray<ConnectionState>, field: 'connectedAt' | 'expiresAt'): ConnectionState | undefined {
  return [...states].sort((a, b) => (b[field] ?? -Infinity) - (a[field] ?? -Infinity))[0]
}

/**
 * Pick the connection the executor should use. An explicit id wins; otherwise
 * the newest active record wins, with an expired one revived as a last resort.
 */
export function resolveActive(
  toolkitSlug: string,
  preferredId: string | undefined,
  deps: ConnectionDeps,
): Result<ResolvedConnection> {
  const now = deps.clock()
  for (const state of deps.connections.list()) {
    if (state.toolkitSlug !== toolkitSlug || state.status !== 'active') continue
    if (state.expiresAt === null || state.expiresAt >= now) continue
    const swept = commit(deps, state, 'expired', {})
    if (!swept.ok) return swept
  }

  if (preferredId !== undefined && preferredId.length > 0) {
    const fetched = fetch(deps, preferredId)
    if (!fetched.ok) return fetched
    const state = fetched.value
    if (state.toolkitSlug !== toolkitSlug) {
      return err(
        domainError('INVALID_INPUT', `Connection '${preferredId}' belongs to another toolkit.`, {
          details: { id: preferredId, toolkitSlug },
        }),
      )
    }
    if (state.status === 'active' || state.status === 'expired') {
      const fresh = ensureFresh(preferredId, deps)
      return fresh.ok ? ok(toResolved(fresh.value)) : fresh
    }
    return err(
      domainError('COMPOSIO_CONNECTION_INACTIVE', `Connection '${preferredId}' is '${state.status}'.`, {
        details: { id: preferredId, status: state.status },
      }),
    )
  }

  const active = newestByTime(
    deps.connections.list().filter((s) => s.toolkitSlug === toolkitSlug && s.status === 'active'),
    'connectedAt',
  )
  if (active !== undefined) {
    const fresh = ensureFresh(active.id, deps)
    return fresh.ok ? ok(toResolved(fresh.value)) : fresh
  }

  const expired = newestByTime(
    deps.connections.list().filter((s) => s.toolkitSlug === toolkitSlug && s.status === 'expired'),
    'expiresAt',
  )
  if (expired !== undefined) {
    const revived = refresh(expired.id, deps)
    return revived.ok ? ok(toResolved(revived.value)) : revived
  }

  return err(
    domainError('COMPOSIO_CONNECTION_REQUIRED', `No usable connection for toolkit '${toolkitSlug}'.`, {
      details: { toolkitSlug },
    }),
  )
}

export const connectionLifecycle = {
  initiate,
  complete,
  refresh,
  revoke,
  ensureFresh,
  resolveActive,
  assertTransition,
  generatePkce,
  getConnectionView,
  isValidStatus,
  isValidMode,
  createConnectionStore,
} as const
