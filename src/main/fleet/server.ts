/**
 * SelfImpulse — the self-hosted fleet control-plane server.
 *
 * A small, real HTTP server (node:http) bound to localhost by default:
 * enrollment, heartbeats, lock acquisition/renewal/release and red-team
 * history for the desktop nodes of one fleet. Every authenticated route
 * requires the caller's node id + enrollment secret; unknown routes and
 * bad payloads fail closed with structured JSON errors.
 *
 * The server is deliberately tiny: the control plane coordinates, it
 * never executes agent work — all execution stays on the desktop nodes.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { SelfImpulseError } from '@shared/sovereign'
import { isSelfImpulseError, isId } from '../sovereign-support/contracts'
import { nowIso } from '../sovereign-support/fs-utils'
import type { FleetRegistry } from './registry'
import type { FleetLockService } from './locks'
import type { RedTeamRunner } from './redteam'

// ---------------------------------------------------------------------------
// Request plumbing
// ---------------------------------------------------------------------------

/** One parsed request. */
interface ParsedRequest {
  method: string
  path: string
  query: URLSearchParams
  body: Record<string, unknown>
}

/** The response envelope: a discriminated JSON payload. */
export interface ControlPlaneResponse {
  status: number
  body: Record<string, unknown>
}

/** Read the request body as JSON, capped at 256 KiB. */
async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 256 * 1024) {
      throw new SelfImpulseError('INVALID_INPUT', 'control-plane request body exceeds 256 KiB')
    }
    chunks.push(chunk as Buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim().length === 0) return {}
  try {
    const parsed: unknown = JSON.parse(text)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('not an object')
    }
    return parsed as Record<string, unknown>
  } catch {
    throw new SelfImpulseError('INVALID_INPUT', 'control-plane request body must be a JSON object')
  }
}

/** Constant-time string compare for auth material. */
function safeEqual(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'control-plane-auth').update(a)
  const hb = createHmac('sha256', 'control-plane-auth').update(b)
  return timingSafeEqual(ha.digest(), hb.digest())
}

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

export interface ControlPlaneOptions {
  /** Bind address (default 127.0.0.1 — the control plane never binds wild by default). */
  host?: string
  /** Bind port; 0 picks a free port. */
  port?: number
  registry: FleetRegistry
  locks: FleetLockService
  redteam: RedTeamRunner
  /** Extra token for the local dashboard (HMAC-authed routes). */
  dashboardToken?: string
}

/** Live server handle. */
export interface ControlPlaneHandle {
  server: Server
  port: number
  host: string
  close(): Promise<void>
}

/** The control-plane server constructor (kept as a class for state). */
export class ControlPlaneServer {
  private readonly registry: FleetRegistry
  private readonly locks: FleetLockService
  private readonly redteam: RedTeamRunner
  private readonly dashboardToken: string
  private handle: ControlPlaneHandle | null = null

  constructor(private readonly options: ControlPlaneOptions) {
    this.registry = options.registry
    this.locks = options.locks
    this.redteam = options.redteam
    this.dashboardToken = options.dashboardToken ?? randomBytes(24).toString('hex')
  }

  /** Start listening; resolves with the bound host:port. */
  async start(): Promise<ControlPlaneHandle> {
    if (this.handle !== null) {
      throw new SelfImpulseError('CONFLICT', 'control-plane server is already running')
    }
    const host = this.options.host ?? '127.0.0.1'
    const port = this.options.port ?? 8787
    const server = createServer((req, res) => {
      void this.dispatch(req, res).catch((e: unknown) => {
        const status = isSelfImpulseError(e) ? errorStatus(e.code) : 500
        respond(res, status, {
          ok: false,
          error: { code: isSelfImpulseError(e) ? e.code : 'INTERNAL', message: String((e as Error)?.message ?? e) }
        })
      })
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, host, () => resolve())
    })
    const address = server.address()
    const boundPort = typeof address === 'object' && address !== null ? address.port : port
    this.handle = {
      server,
      port: boundPort,
      host,
      close: async (): Promise<void> => {
        await new Promise<void>((resolve, reject) => {
          server.close(() => resolve())
          server.once('error', reject)
        })
        this.handle = null
      }
    }
    return this.handle
  }

  /** Stop the server (idempotent). */
  async stop(): Promise<void> {
    if (this.handle === null) return
    await this.handle.close()
  }

  /** The dashboard token (shown once to the operator who starts the plane). */
  auth(): string {
    return this.dashboardToken
  }

  /** The dispatch table. */
  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://control-plane.local')
    const parsed: ParsedRequest = {
      method: req.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      body: await readJsonBody(req)
    }

    // Public route: the node enrolls with its label, then authenticates.
    if (parsed.method === 'POST' && parsed.path === '/enroll') {
      const label = nonEmpty(parsed.body.label)
      const platform = nonEmpty(parsed.body.platform)
      const version = nonEmpty(parsed.body.version)
      const enrollment = await this.registry.enroll(
        {
          label,
          platform: platform as NodeJS.Platform,
          version,
          activeAgents: numberOr(parsed.body.activeAgents, 0),
          runsToday: numberOr(parsed.body.runsToday, 0)
        }
      )
      respond(res, 201, {
        ok: true,
        node: enrollment.node,
        // The secret travels exactly once: at enrollment.
        secret: enrollment.secret
      })
      return
    }

    // Health route (no auth) — liveness only, zero data.
    if (parsed.method === 'GET' && parsed.path === '/health') {
      respond(res, 200, { ok: true, at: nowIso(), plane: 'selfimpulse-control' })
      return
    }

    // Everything else requires node auth (id + secret) or the dashboard token.
    const nodeId = String(parsed.body.nodeId ?? parsed.query.get('nodeId') ?? '')
    const secret = String(parsed.body.secret ?? parsed.query.get('secret') ?? '')
    const isDashboard = safeEqual(secret, this.dashboardToken)
    const isNode = isId(nodeId, 'fln') && (await this.registry.verifySecret(nodeId, secret))
    if (!isDashboard && !isNode) {
      respond(res, 401, { ok: false, error: { code: 'POLICY_DENIED', message: 'node auth or dashboard token required' } })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/heartbeat') {
      requireNode(isNode, nodeId)
      const node = await this.registry.heartbeat(nodeId, {
        activeAgents: numberOr(parsed.body.activeAgents, undefined),
        runsToday: numberOr(parsed.body.runsToday, undefined)
      })
      respond(res, 200, { ok: true, node })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/leave') {
      requireNode(isNode, nodeId)
      await this.registry.leave(nodeId)
      respond(res, 200, { ok: true })
      return
    }

    if (parsed.method === 'GET' && parsed.path === '/nodes') {
      respond(res, 200, { ok: true, nodes: await this.registry.list() })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/locks/acquire') {
      requireNode(isNode, nodeId)
      const key = nonEmpty(parsed.body.key)
      const leaseMs = numberOr(parsed.body.leaseMs, undefined)
      const { lock, reclaimed } = await this.locks.acquire(
        key,
        nodeId,
        typeof parsed.body.coworkerId === 'string' ? parsed.body.coworkerId : null,
        leaseMs !== undefined ? { leaseMs } : {}
      )
      respond(res, reclaimed ? 200 : 201, { ok: true, lock, reclaimed })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/locks/renew') {
      requireNode(isNode, nodeId)
      const key = nonEmpty(parsed.body.key)
      const leaseMs = numberOr(parsed.body.leaseMs, undefined)
      const lock = await this.locks.renew(key, nodeId, leaseMs !== undefined ? { leaseMs } : {})
      respond(res, 200, { ok: true, lock })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/locks/release') {
      requireNode(isNode, nodeId)
      const key = nonEmpty(parsed.body.key)
      await this.locks.release(key, nodeId)
      respond(res, 200, { ok: true })
      return
    }

    if (parsed.method === 'GET' && parsed.path === '/locks') {
      respond(res, 200, { ok: true, locks: await this.locks.live() })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/locks/guard') {
      const key = nonEmpty(parsed.body.key)
      const generation = numberOr(parsed.body.generation, -1)
      if (generation === undefined || !Number.isInteger(generation) || generation < 1) {
        throw new SelfImpulseError('INVALID_INPUT', 'locks/guard requires a positive integer generation')
      }
      await this.locks.guard(key, generation)
      respond(res, 200, { ok: true })
      return
    }

    if (parsed.method === 'POST' && parsed.path === '/redteam/run') {
      const target = nonEmpty(parsed.body.target)
      const report = await this.redteam.run(target)
      respond(res, 200, { ok: true, report })
      return
    }

    if (parsed.method === 'GET' && parsed.path === '/redteam/history') {
      const limit = numberOr(parsed.query.get('limit'), 25)
      respond(res, 200, { ok: true, reports: await this.redteam.history(limit) })
      return
    }

    respond(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `no route ${parsed.method} ${parsed.path}` } })
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function respond(res: ServerResponse, status: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store'
  })
  res.end(payload)
}

function errorStatus(code: string): number {
  switch (code) {
    case 'INVALID_INPUT':
      return 400
    case 'POLICY_DENIED':
      return 401
    case 'NOT_FOUND':
      return 404
    case 'CONFLICT':
      return 409
    default:
      return 500
  }
}

function requireNode(isNode: boolean, nodeId: string): void {
  if (!isNode) {
    throw new SelfImpulseError('POLICY_DENIED', `route requires node auth (got ${nodeId.length > 0 ? nodeId : 'none'})`)
  }
}

function nonEmpty(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new SelfImpulseError('INVALID_INPUT', 'expected a non-empty string field')
  }
  return value
}

function numberOr(value: unknown, fallback: number | undefined): number | undefined {
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  if (!Number.isFinite(n)) {
    throw new SelfImpulseError('INVALID_INPUT', 'expected a numeric field')
  }
  return n
}
