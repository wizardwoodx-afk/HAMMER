import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { RateLimiter } from '../security'
import type {
  ApiEngineStatus,
  ApiMemorySearchResult,
  ApiSkillInvokeInput,
  ApiTaskCreateInput,
  ApiTaskDetail,
  ApiTaskList,
  ApiTaskMessageInput,
  BackendApiErrorCode,
  BackendApiResponse,
  LocalApiAddress
} from '@shared/backendApi'
import { BACKEND_API_VERSION } from '@shared/backendApi'
import type {
  BackendMemoryNote,
  BackendThemeStyle,
  ProactiveInsight,
  SkillDetail,
  SkillSummary,
  TaskSummary
} from '@shared/types'
import { bearerFrom, type SessionToken } from './sessionToken'
import { silentLogger, type ApiLogger } from './log'
import {
  CreateTaskBodySchema,
  IdSchema,
  InsightDismissBodySchema,
  MemorySearchQuerySchema,
  SkillInvokeBodySchema,
  TaskMessageBodySchema,
  parseJsonBody,
  parseQuery,
  parseWith,
  type CreateTaskBody,
  type InsightDismissBody
} from './validate'

/**
 * The local backend API server.
 *
 * Loopback-only HTTP over node:http — no dependency, and it refuses to bind to
 * anything but 127.0.0.1/::1. It is the one versioned door through which the
 * app's own capabilities (tasks, skills, memory, proactive findings, engine
 * readiness, themes) are reachable, so agents and surfaces drive the app
 * through the same facades instead of each inventing a seam.
 *
 * Guard rails, in order, for every request:
 *   1. Host header must name loopback — blocks DNS rebinding from a remote page;
 *   2. the per-session bearer token must match, in constant time
 *      (only /v1/health answers without it, and it proves nothing but life);
 *   3. bodies are capped, JSON-only, and validated by strict schemas;
 *   4. reads and writes each have a fixed-window rate limiter;
 *   5. failures map to coded errors — internal messages are logged, never echoed.
 */

/** Everything the API can drive. The app wires it from its real facades;
 *  tests hand in fakes. Returning null means "no such thing" — a 404, not a
 *  stack. Throwing means an unexpected failure — a coded 500, logged in full. */
export interface LocalApiHost {
  engineStatus(): ApiEngineStatus | Promise<ApiEngineStatus>
  listTasks(): TaskSummary[] | Promise<TaskSummary[]>
  getTask(id: string): ApiTaskDetail | null | Promise<ApiTaskDetail | null>
  createTask(input: ApiTaskCreateInput): ApiTaskDetail | Promise<ApiTaskDetail>
  sendTaskMessage(id: string, text: string): void | Promise<void>
  stopTask(id: string): void | Promise<void>
  resumeTask(id: string): void | Promise<void>
  listSkills(): SkillSummary[] | Promise<SkillSummary[]>
  getSkill(id: string): SkillDetail | null | Promise<SkillDetail | null>
  invokeSkill(id: string, input: ApiSkillInvokeInput): ApiTaskDetail | null | Promise<ApiTaskDetail | null>
  searchMemory(query: string, limit: number): BackendMemoryNote[] | Promise<BackendMemoryNote[]>
  listInsights(): ProactiveInsight[] | Promise<ProactiveInsight[]>
  actOnInsight(id: string): ProactiveInsight | null | Promise<ProactiveInsight | null>
  dismissInsight(
    id: string,
    reason: NonNullable<InsightDismissBody['reason']>
  ): ProactiveInsight | null | Promise<ProactiveInsight | null>
  themes(): BackendThemeStyle[]
}

export interface LocalApiOptions {
  host: LocalApiHost
  token: SessionToken
  logger?: ApiLogger
  /** 0 asks the OS for a free port — the default; the chosen port is reported back. */
  port?: number
  /** Loopback interface to bind. Any wider bind is refused at construction. */
  bind?: '127.0.0.1' | '::1'
  maxBodyBytes?: number
  writeRateLimit?: { windowMs?: number; max?: number }
  /** F-18: GET requests were previously unbounded; they get their own lane. */
  readRateLimit?: { windowMs?: number; max?: number }
}

type Route =
  | { key: 'index' }
  | { key: 'health' }
  | { key: 'engine' }
  | { key: 'tasks.list' }
  | { key: 'tasks.create' }
  | { key: 'task.get'; id: string }
  | { key: 'task.message'; id: string }
  | { key: 'task.stop'; id: string }
  | { key: 'task.resume'; id: string }
  | { key: 'skills.list' }
  | { key: 'skill.get'; id: string }
  | { key: 'skill.invoke'; id: string }
  | { key: 'memory.search' }
  | { key: 'insights.list' }
  | { key: 'insight.act'; id: string }
  | { key: 'insight.dismiss'; id: string }
  | { key: 'themes.list' }

const ROUTE_KEYS: string[] = [
  'GET /v1',
  'GET /v1/health',
  'GET /v1/engine',
  'GET /v1/tasks',
  'POST /v1/tasks',
  'GET /v1/tasks/:id',
  'POST /v1/tasks/:id/messages',
  'POST /v1/tasks/:id/stop',
  'POST /v1/tasks/:id/resume',
  'GET /v1/skills',
  'GET /v1/skills/:id',
  'POST /v1/skills/:id/invoke',
  'GET /v1/memory/search',
  'GET /v1/proactive/insights',
  'POST /v1/proactive/insights/:id/act',
  'POST /v1/proactive/insights/:id/dismiss',
  'GET /v1/themes'
]

/** Pure route resolution — exported so the table is testable without sockets. */
export function resolveRoute(method: string, pathname: string): Route | null {
  const parts = pathname.split('/').filter(Boolean)
  if (parts[0] !== BACKEND_API_VERSION) return null
  const [, head, second, third, fourth] = parts
  const isGet = method === 'GET'
  const isPost = method === 'POST'
  if (isGet && parts.length === 1) return { key: 'index' }
  if (isGet && parts.length === 2 && head === 'health') return { key: 'health' }
  if (isGet && parts.length === 2 && head === 'engine') return { key: 'engine' }
  if (isGet && parts.length === 2 && head === 'themes') return { key: 'themes.list' }
  if (head === 'tasks') {
    if (isGet && parts.length === 2) return { key: 'tasks.list' }
    if (isPost && parts.length === 2) return { key: 'tasks.create' }
    if (!second) return null
    if (isGet && parts.length === 3) return { key: 'task.get', id: second }
    if (isPost && parts.length === 4 && third === 'messages') return { key: 'task.message', id: second }
    if (isPost && parts.length === 4 && third === 'stop') return { key: 'task.stop', id: second }
    if (isPost && parts.length === 4 && third === 'resume') return { key: 'task.resume', id: second }
    return null
  }
  if (head === 'skills') {
    if (isGet && parts.length === 2) return { key: 'skills.list' }
    if (!second) return null
    if (isGet && parts.length === 3) return { key: 'skill.get', id: second }
    if (isPost && parts.length === 4 && third === 'invoke') return { key: 'skill.invoke', id: second }
    return null
  }
  if (head === 'memory') {
    if (isGet && second === 'search' && parts.length === 3) return { key: 'memory.search' }
    return null
  }
  if (head === 'proactive' && second === 'insights') {
    if (isGet && parts.length === 3) return { key: 'insights.list' }
    if (!third) return null
    if (isPost && parts.length === 5 && fourth === 'act') return { key: 'insight.act', id: third }
    if (isPost && parts.length === 5 && fourth === 'dismiss') return { key: 'insight.dismiss', id: third }
    return null
  }
  return null
}

/** A path segment that is not an id shape is a 404 before anything else —
 *  ids never carry traversal, spaces or punctuation surprises into a handler. */
function validIdSegment(id: string): boolean {
  return IdSchema.safeParse(id).success
}

function failure(
  code: BackendApiErrorCode,
  message: string,
  fields?: Record<string, string>
): BackendApiResponse<never> {
  return {
    ok: false,
    error: fields && Object.keys(fields).length > 0 ? { code, message, fields } : { code, message }
  }
}

/**
 * F-18: only literal loopback IP addresses are accepted as Host. `localhost`
 * is deliberately absent — it is a DNS name whose resolution can be rebinding-
 * controlled, so a remote page cannot be allowed to name it and pass the guard.
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', '[::1]'])

export function hostIsLoopback(rawHost: string): boolean {
  const host = rawHost.trim().toLowerCase()
  if (!host) return false
  // Strip one well-formed port: "127.0.0.1:54321" names the address; the rest
  // is the socket. Malformed values such as "127.0.0.1:80:90" are rejected.
  const address = host.startsWith('[') ? host.replace(/(\]:\d{1,5})$/, ']') : host.replace(/:\d{1,5}$/, '')
  return LOOPBACK_HOSTS.has(address ?? '')
}

const DEFAULT_MAX_BODY_BYTES = 256 * 1024

export interface LocalApiServer {
  readonly token: SessionToken
  readonly version: 'v1'
  start(): Promise<LocalApiAddress>
  stop(): Promise<void>
  address(): LocalApiAddress | null
}

interface HttpBody {
  status: number
  response: BackendApiResponse<never>
}

export function createLocalApiServer(options: LocalApiOptions): LocalApiServer {
  const bind = options.bind ?? '127.0.0.1'
  if (bind !== '127.0.0.1' && bind !== '::1') {
    // Belt on the type: a wider bind must not be constructible even from JS.
    throw new Error('The local API refuses to bind to anything but loopback.')
  }
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const logger = options.logger ?? silentLogger()
  const writes = new RateLimiter(options.writeRateLimit ?? { windowMs: 60_000, max: 60 })
  const reads = new RateLimiter(options.readRateLimit ?? { windowMs: 60_000, max: 120 })
  let server: Server | null = null

  const send = (res: ServerResponse, status: number, body: BackendApiResponse<unknown>): void => {
    if (res.headersSent || res.writableEnded) return
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Backend-Api': BACKEND_API_VERSION
    })
    res.end(JSON.stringify(body))
  }

  /** Reads a POST body under the size cap and parses it as a JSON object. */
  const readBody = async (req: IncomingMessage): Promise<{ value: unknown } | HttpBody> => {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array)
      size += buf.length
      if (size > maxBodyBytes) {
        return {
          status: 413,
          response: failure('too_large', `The request body is larger than ${maxBodyBytes} bytes.`)
        }
      }
      chunks.push(buf)
    }
    const parsed = parseJsonBody(Buffer.concat(chunks).toString('utf8'))
    if (!parsed.ok) return { status: 400, response: failure('invalid_request', parsed.message) }
    return { value: parsed.value }
  }

  const runRoute = async (
    route: Route,
    req: IncomingMessage,
    res: ServerResponse,
    search: URLSearchParams
  ): Promise<number> => {
    // 1. Host must name loopback. A page on the internet resolving its own
    //    domain to 127.0.0.1 is DNS rebinding, and this is the check that stops it.
    if (!hostIsLoopback(String(req.headers.host ?? ''))) {
      logger.warn('denied', { reason: 'host', route: route.key })
      send(res, 403, failure('forbidden_host', 'This service only answers loopback requests.'))
      return 403
    }
    // 2. Everything except health must carry the session token.
    if (route.key !== 'health') {
      const presented = bearerFrom(req.headers.authorization)
      if (!options.token.matches(presented)) {
        logger.warn('denied', { reason: 'token', route: route.key })
        send(res, 401, failure('unauthorized', 'A valid bearer token is required.'))
        return 401
      }
    }
    // 3. Reads and writes are rate-limited as separate lanes. A GET used to be
    //    free, so a local page could scrape every task/skill/insight at speed.
    if (req.method === 'GET' && !reads.check('reads')) {
      logger.warn('denied', { reason: 'rate', route: route.key })
      send(res, 429, failure('rate_limited', 'Too many requests this minute. Wait and try again.'))
      return 429
    }
    if (req.method === 'POST' && !writes.check('writes')) {
      logger.warn('denied', { reason: 'rate', route: route.key })
      send(res, 429, failure('rate_limited', 'Too many requests this minute. Wait and try again.'))
      return 429
    }
    // 4. POSTs must be JSON, read under the size cap.
    let bodyValue: unknown = {}
    if (req.method === 'POST') {
      const contentType = String(req.headers['content-type'] ?? '')
      if (!contentType.toLowerCase().startsWith('application/json')) {
        send(res, 400, failure('invalid_request', 'The request body must be JSON.'))
        return 400
      }
      const body = await readBody(req)
      if ('status' in body) {
        send(res, body.status, body.response)
        return body.status
      }
      bodyValue = body.value
    }

    const host = options.host
    const respondInvalid = (fields: Record<string, string>): number => {
      send(res, 400, failure('invalid_request', 'The request did not pass validation.', fields))
      return 400
    }
    const respondNotFound = (what: string): number => {
      send(res, 404, failure('not_found', `No ${what} with that id.`))
      return 404
    }

    switch (route.key) {
      case 'index':
        send(res, 200, { ok: true, data: { version: BACKEND_API_VERSION, routes: ROUTE_KEYS } })
        return 200
      case 'health':
        send(res, 200, { ok: true, data: { alive: true, version: BACKEND_API_VERSION } })
        return 200
      case 'engine':
        send(res, 200, { ok: true, data: await host.engineStatus() })
        return 200
      case 'tasks.list': {
        const data: ApiTaskList = { tasks: await host.listTasks() }
        send(res, 200, { ok: true, data })
        return 200
      }
      case 'tasks.create': {
        const parsed = parseWith(CreateTaskBodySchema, bodyValue)
        if (!parsed.ok) return respondInvalid(parsed.fields)
        const task = await host.createTask(toCreateTaskInput(parsed.value))
        send(res, 201, { ok: true, data: task })
        return 201
      }
      case 'task.get': {
        if (!validIdSegment(route.id)) return respondNotFound('task')
        const task = await host.getTask(route.id)
        if (!task) return respondNotFound('task')
        send(res, 200, { ok: true, data: task })
        return 200
      }
      case 'task.message': {
        if (!validIdSegment(route.id)) return respondNotFound('task')
        const parsed = parseWith(TaskMessageBodySchema, bodyValue)
        if (!parsed.ok) return respondInvalid(parsed.fields)
        if (!(await host.getTask(route.id))) return respondNotFound('task')
        const message: ApiTaskMessageInput = parsed.value
        await host.sendTaskMessage(route.id, message.text)
        send(res, 200, { ok: true, data: { started: true } })
        return 200
      }
      case 'task.stop':
      case 'task.resume': {
        if (!validIdSegment(route.id)) return respondNotFound('task')
        if (!(await host.getTask(route.id))) return respondNotFound('task')
        if (route.key === 'task.stop') await host.stopTask(route.id)
        else await host.resumeTask(route.id)
        send(res, 200, { ok: true, data: { done: true } })
        return 200
      }
      case 'skills.list':
        send(res, 200, { ok: true, data: { skills: await host.listSkills() } })
        return 200
      case 'skill.get': {
        if (!validIdSegment(route.id)) return respondNotFound('skill')
        const skill = await host.getSkill(route.id)
        if (!skill) return respondNotFound('skill')
        send(res, 200, { ok: true, data: skill })
        return 200
      }
      case 'skill.invoke': {
        if (!validIdSegment(route.id)) return respondNotFound('skill')
        const parsed = parseWith(SkillInvokeBodySchema, bodyValue)
        if (!parsed.ok) return respondInvalid(parsed.fields)
        const skill = await host.getSkill(route.id)
        if (!skill) return respondNotFound('skill')
        const task = await host.invokeSkill(route.id, parsed.value)
        if (!task) return respondNotFound('skill')
        send(res, 202, { ok: true, data: task })
        return 202
      }
      case 'memory.search': {
        const parsed = parseQuery(MemorySearchQuerySchema, search)
        if (!parsed.ok) return respondInvalid(parsed.fields)
        const query = parsed.value.q ?? ''
        const limit = parsed.value.limit ?? 10
        const data: ApiMemorySearchResult = { query, notes: await host.searchMemory(query, limit) }
        send(res, 200, { ok: true, data })
        return 200
      }
      case 'insights.list':
        send(res, 200, { ok: true, data: { insights: await host.listInsights() } })
        return 200
      case 'insight.act': {
        if (!validIdSegment(route.id)) return respondNotFound('finding')
        const insight = await host.actOnInsight(route.id)
        if (!insight) return respondNotFound('finding')
        send(res, 200, { ok: true, data: insight })
        return 200
      }
      case 'insight.dismiss': {
        if (!validIdSegment(route.id)) return respondNotFound('finding')
        const parsed = parseWith(InsightDismissBodySchema, bodyValue)
        if (!parsed.ok) return respondInvalid(parsed.fields)
        const reason: NonNullable<InsightDismissBody['reason']> = parsed.value.reason ?? 'not_useful'
        const insight = await host.dismissInsight(route.id, reason)
        if (!insight) return respondNotFound('finding')
        send(res, 200, { ok: true, data: insight })
        return 200
      }
      case 'themes.list':
        send(res, 200, { ok: true, data: { themes: host.themes() } })
        return 200
      default:
        return respondNotFound('route')
    }
  }

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    const started = Date.now()
    const method = req.method ?? 'GET'
    let route: Route | null = null
    let search: URLSearchParams
    try {
      const url = new URL(req.url ?? '/', `http://${bind}`)
      search = url.searchParams
      route = resolveRoute(method, url.pathname)
      if (!route) {
        // A known path under a different verb is 405; a stray verb on an
        // unknown path is 405 too — we do not confirm the path exists.
        const other = resolveRoute(method === 'GET' ? 'POST' : 'GET', url.pathname)
        const status = other ? 405 : method === 'GET' || method === 'POST' ? 404 : 405
        const body =
          status === 405
            ? failure('method_not_allowed', 'This service answers GET and POST only.')
            : failure('not_found', 'No such route on this service.')
        send(res, status, body)
        logger.info('request', { method, route: other ? other.key : 'unknown', status, ms: Date.now() - started })
        return
      }
    } catch {
      send(res, 400, failure('invalid_request', 'The request address could not be read.'))
      return
    }
    void runRoute(route, req, res, search)
      .then((status) => {
        logger.info('request', { method, route: route.key, status, ms: Date.now() - started })
      })
      .catch((error: unknown) => {
        logger.error('request-failed', {
          method,
          route: route.key,
          detail: error instanceof Error ? error.message : String(error)
        })
        send(res, 500, failure('internal', 'The request could not be completed.'))
      })
  }

  const api: LocalApiServer = {
    token: options.token,
    version: BACKEND_API_VERSION,
    address(): LocalApiAddress | null {
      if (!server) return null
      const info = server.address()
      if (!info || typeof info === 'string') return null
      const hostLabel = bind === '::1' ? '[::1]' : bind
      return { url: `http://${hostLabel}:${info.port}`, port: info.port, version: BACKEND_API_VERSION }
    },
    start(): Promise<LocalApiAddress> {
      const existing = api.address()
      if (existing) return Promise.resolve(existing)
      return new Promise<LocalApiAddress>((resolve, reject) => {
        const http = createServer((req, res) => handle(req, res))
        http.on('error', (error) => {
          logger.error('server-error', { detail: error instanceof Error ? error.message : String(error) })
          reject(error)
        })
        http.listen(options.port ?? 0, bind, () => {
          server = http
          const address = api.address()
          if (!address) {
            reject(new Error('The local API started without a usable address.'))
            return
          }
          logger.info('started', { port: address.port })
          resolve(address)
        })
      })
    },
    async stop(): Promise<void> {
      const http = server
      server = null
      if (!http) return
      await new Promise<void>((resolve) => {
        let settled = false
        const done = (): void => {
          if (settled) return
          settled = true
          resolve()
        }
        // Drop idle keep-alive sockets first so close() is not held hostage.
        http.closeAllConnections()
        http.close(done)
        // A stuck socket must not stall app shutdown.
        setTimeout(done, 1_000).unref()
      })
      logger.info('stopped', {})
    }
  }
  return api
}

/* ── shape helpers, so responses are stable and typed ───────────────────── */

function toCreateTaskInput(body: CreateTaskBody): ApiTaskCreateInput {
  const input: ApiTaskCreateInput = { objective: body.objective }
  if (body.title !== undefined) input.title = body.title
  if (body.mode !== undefined) input.mode = body.mode
  if (body.permissionMode !== undefined) input.permissionMode = body.permissionMode
  if (body.folders !== undefined) input.folders = body.folders
  if (body.run !== undefined) input.run = body.run
  return input
}
