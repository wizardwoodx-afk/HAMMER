import { describe, expect, it } from 'vitest'
import { request as httpRequest } from 'node:http'
import type {
  ApiEngineStatus,
  ApiInsightDismissReason,
  ApiMemorySearchResult,
  ApiSkillInvokeInput,
  ApiTaskCreateInput,
  ApiTaskDetail,
  ApiTaskList,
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
import { collectBody, parseAs, rawRequest } from './testClient'
import { createLocalApiServer, hostIsLoopback, resolveRoute, type LocalApiHost } from './server'
import { SessionToken } from './sessionToken'
import { collectingLogger } from './log'

/* ── fixtures ─────────────────────────────────────────────────────────────── */

const taskSummary: TaskSummary = {
  id: 'task_1',
  title: 'Sort the invoices',
  objective: 'Put every invoice folder in order',
  status: 'running',
  mode: 'cowork',
  createdAt: '2026-11-03T10:00:00.000Z',
  updatedAt: '2026-11-03T10:05:00.000Z',
  artifactsCount: 0
}

const taskDetail: ApiTaskDetail = {
  id: 'task_1',
  title: 'Sort the invoices',
  objective: 'Put every invoice folder in order',
  status: 'running',
  mode: 'cowork',
  createdAt: '2026-11-03T10:00:00.000Z',
  updatedAt: '2026-11-03T10:05:00.000Z',
  plan: { done: 1, total: 3 }
}

const skill: SkillDetail = {
  id: 'si-doc-artifact-delivery-verification',
  name: 'Check the artifact before saying it is done',
  description: 'Open what the run produced before reporting it finished.',
  source: 'bundled',
  files: 1,
  content: 'Look at the real file. Then say what it holds.'
}

const insight: ProactiveInsight = {
  id: 'ins_1',
  title: 'Scratch files are piling up',
  description: 'The folder holds forty throwaway files from three runs.',
  severity: 'suggestion',
  timestamp: '2026-11-03T09:00:00.000Z',
  workspacePath: 'C:/work/notes',
  workspaceLabel: 'notes',
  fingerprint: 'fp_1',
  status: 'open',
  firstSeenAt: '2026-11-03T09:00:00.000Z',
  lastSeenAt: '2026-11-03T09:00:00.000Z'
}

const note: BackendMemoryNote = {
  id: 'mem_1',
  text: 'The build gate wants zero TypeScript errors.',
  scope: 'global',
  tags: ['gates'],
  source: 'user',
  createdAt: 1_730_000_000_000
}

const theme: BackendThemeStyle = {
  id: 'moonlight',
  label: 'Moonlight',
  builtin: true,
  note: 'The default look.',
  accent: '#57AEDD',
  swatches: [{ name: 'accent', hex: '#57AEDD' }],
  modes: ['dark', 'light']
}

type Failure = BackendApiResponse<never> & { ok: false }
type Ok<T> = BackendApiResponse<T> & { ok: true; data: T }

function failureBody(text: string): Failure['error'] {
  return parseAs<Failure>(text).error
}

interface HostCalls {
  created: ApiTaskCreateInput[]
  messages: Array<{ id: string; text: string }>
  stopped: string[]
  resumed: string[]
  invoked: Array<{ id: string; instruction?: string }>
  acted: string[]
  dismissed: Array<{ id: string; reason: string }>
  memory: Array<{ query: string; limit: number }>
}

function makeHost(overrides: Partial<LocalApiHost> = {}): { host: LocalApiHost; calls: HostCalls } {
  const calls: HostCalls = {
    created: [],
    messages: [],
    stopped: [],
    resumed: [],
    invoked: [],
    acted: [],
    dismissed: [],
    memory: []
  }
  const host: LocalApiHost = {
    engineStatus: (): ApiEngineStatus => ({
      wired: true,
      providerId: 'main',
      model: 'a-model',
      tools: ['read_file'],
      reason: null
    }),
    listTasks: (): TaskSummary[] => [taskSummary],
    getTask: (id): ApiTaskDetail | null => (id === 'task_1' ? taskDetail : null),
    createTask: async (input: ApiTaskCreateInput): Promise<ApiTaskDetail> => {
      calls.created.push(input)
      return { ...taskDetail, id: 'task_new', objective: input.objective }
    },
    sendTaskMessage: async (id: string, text: string): Promise<void> => {
      calls.messages.push({ id, text })
    },
    stopTask: async (id: string): Promise<void> => {
      calls.stopped.push(id)
    },
    resumeTask: async (id: string): Promise<void> => {
      calls.resumed.push(id)
    },
    listSkills: (): SkillSummary[] => [skill],
    getSkill: (id): SkillDetail | null => (id === skill.id ? skill : null),
    invokeSkill: async (id: string, input: ApiSkillInvokeInput): Promise<ApiTaskDetail> => {
      calls.invoked.push({ id, instruction: input.instruction })
      return { ...taskDetail, id: 'task_skill' }
    },
    searchMemory: (query: string, limit: number): BackendMemoryNote[] => {
      calls.memory.push({ query, limit })
      return [note]
    },
    listInsights: (): ProactiveInsight[] => [insight],
    actOnInsight: async (id: string): Promise<ProactiveInsight | null> => {
      if (id !== insight.id) return null
      calls.acted.push(id)
      return { ...insight, status: 'acted', taskId: 'task_x' }
    },
    dismissInsight: async (
      id: string,
      reason: ApiInsightDismissReason
    ): Promise<ProactiveInsight | null> => {
      if (id !== insight.id) return null
      calls.dismissed.push({ id, reason })
      return { ...insight, status: 'dismissed' }
    },
    themes: (): BackendThemeStyle[] => [theme],
    ...overrides
  }
  return { host, calls }
}

interface RunningApi {
  address: LocalApiAddress
  token: SessionToken
  calls: HostCalls
  logger: ReturnType<typeof collectingLogger>
  stop: () => Promise<void>
}

/** A running server with a fake host; every test stops it in `finally`. */
async function startApi(
  options: {
    hostOverrides?: Partial<LocalApiHost>
    rateLimit?: { windowMs?: number; max?: number }
    readRateLimit?: { windowMs?: number; max?: number }
    maxBodyBytes?: number
  } = {}
): Promise<RunningApi> {
  const { host, calls } = makeHost(options.hostOverrides)
  const token = new SessionToken()
  const logger = collectingLogger()
  const server = createLocalApiServer({
    host,
    token,
    logger,
    ...(options.rateLimit ? { writeRateLimit: options.rateLimit } : {}),
    ...(options.readRateLimit ? { readRateLimit: options.readRateLimit } : {}),
    ...(options.maxBodyBytes ? { maxBodyBytes: options.maxBodyBytes } : {})
  })
  const address = await server.start()
  return { address, token, calls, logger, stop: () => server.stop() }
}

/* ── the route table, without sockets ─────────────────────────────────────── */

describe('resolveRoute', () => {
  it('knows every documented door', () => {
    expect(resolveRoute('GET', '/v1')).toEqual({ key: 'index' })
    expect(resolveRoute('GET', '/v1/health')).toEqual({ key: 'health' })
    expect(resolveRoute('GET', '/v1/engine')).toEqual({ key: 'engine' })
    expect(resolveRoute('GET', '/v1/tasks')).toEqual({ key: 'tasks.list' })
    expect(resolveRoute('POST', '/v1/tasks')).toEqual({ key: 'tasks.create' })
    expect(resolveRoute('GET', '/v1/tasks/task_1')).toEqual({ key: 'task.get', id: 'task_1' })
    expect(resolveRoute('POST', '/v1/tasks/task_1/messages')).toEqual({ key: 'task.message', id: 'task_1' })
    expect(resolveRoute('POST', '/v1/tasks/task_1/stop')).toEqual({ key: 'task.stop', id: 'task_1' })
    expect(resolveRoute('POST', '/v1/tasks/task_1/resume')).toEqual({ key: 'task.resume', id: 'task_1' })
    expect(resolveRoute('GET', '/v1/skills')).toEqual({ key: 'skills.list' })
    expect(resolveRoute('GET', '/v1/skills/si-doc-artifact-delivery-verification')).toEqual({
      key: 'skill.get',
      id: 'si-doc-artifact-delivery-verification'
    })
    expect(resolveRoute('POST', '/v1/skills/si-doc-artifact-delivery-verification/invoke')).toEqual({
      key: 'skill.invoke',
      id: 'si-doc-artifact-delivery-verification'
    })
    expect(resolveRoute('GET', '/v1/memory/search')).toEqual({ key: 'memory.search' })
    expect(resolveRoute('GET', '/v1/proactive/insights')).toEqual({ key: 'insights.list' })
    expect(resolveRoute('POST', '/v1/proactive/insights/ins_1/act')).toEqual({ key: 'insight.act', id: 'ins_1' })
    expect(resolveRoute('POST', '/v1/proactive/insights/ins_1/dismiss')).toEqual({
      key: 'insight.dismiss',
      id: 'ins_1'
    })
    expect(resolveRoute('GET', '/v1/themes')).toEqual({ key: 'themes.list' })
  })

  it('rejects other versions, extra segments and unknown paths', () => {
    expect(resolveRoute('GET', '/v2/tasks')).toBeNull()
    expect(resolveRoute('GET', '/tasks')).toBeNull()
    expect(resolveRoute('GET', '/v1/nope')).toBeNull()
    expect(resolveRoute('GET', '/v1/tasks/task_1/extra/steps')).toBeNull()
    expect(resolveRoute('POST', '/v1/health')).toBeNull()
    expect(resolveRoute('POST', '/v1/engine')).toBeNull()
  })
})

describe('hostIsLoopback', () => {
  it('accepts literal loopback addresses with or without a port', () => {
    expect(hostIsLoopback('127.0.0.1:54321')).toBe(true)
    expect(hostIsLoopback('[::1]:80')).toBe(true)
  })
  it('refuses DNS names — including localhost — and the empty header', () => {
    // F-18: `localhost` is a rebinding-controlled DNS name, not an address.
    expect(hostIsLoopback('localhost')).toBe(false)
    expect(hostIsLoopback('LOCALHOST:5173')).toBe(false)
    expect(hostIsLoopback('evil.example')).toBe(false)
    expect(hostIsLoopback('127.0.0.1.evil.example')).toBe(false)
    expect(hostIsLoopback('')).toBe(false)
  })
})

/* ── auth ─────────────────────────────────────────────────────────────────── */

describe('auth', () => {
  it('refuses requests with no token', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({ port: api.address.port, path: '/v1/tasks' })
      expect(res.status).toBe(401)
      expect(failureBody(res.body).code).toBe('unauthorized')
    } finally {
      await api.stop()
    }
  })

  it('refuses a wrong token', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        path: '/v1/tasks',
        token: 'not-the-token'
      })
      expect(res.status).toBe(401)
    } finally {
      await api.stop()
    }
  })

  it('refuses a non-loopback Host header even with the right token', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        path: '/v1/tasks',
        token: api.token.value,
        headers: { Host: 'rebound.example' }
      })
      expect(res.status).toBe(403)
      expect(failureBody(res.body).code).toBe('forbidden_host')
    } finally {
      await api.stop()
    }
  })

  it('lets health answer without a token, and it proves nothing but life', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({ port: api.address.port, path: '/v1/health' })
      expect(res.status).toBe(200)
      expect(parseAs<Ok<{ alive: boolean; version: string }>>(res.body).data).toEqual({
        alive: true,
        version: BACKEND_API_VERSION
      })
    } finally {
      await api.stop()
    }
  })

  it('logs denials without ever recording the token', async () => {
    const api = await startApi()
    try {
      await rawRequest({ port: api.address.port, path: '/v1/tasks' })
      const denial = api.logger.lines.find((line) => line.event === 'denied')
      expect(denial).toBeDefined()
      expect(JSON.stringify(api.logger.lines)).not.toContain(api.token.value)
    } finally {
      await api.stop()
    }
  })
})

/* ── validation at the boundary ───────────────────────────────────────────── */

describe('validation', () => {
  it('names the missing field when the objective is absent', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: JSON.stringify({ title: 'No ask' })
      })
      expect(res.status).toBe(400)
      const error = failureBody(res.body)
      expect(error.code).toBe('invalid_request')
      expect(error.fields?.objective).toBe('is required')
      expect(api.calls.created).toHaveLength(0)
    } finally {
      await api.stop()
    }
  })

  it('rejects unknown fields instead of quietly dropping them', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: JSON.stringify({ objective: 'Do the thing', permisionMode: 'skip' })
      })
      expect(res.status).toBe(400)
      expect(failureBody(res.body).fields?.permisionMode).toBe('is not a known field')
      expect(api.calls.created).toHaveLength(0)
    } finally {
      await api.stop()
    }
  })

  it('rejects bodies that are not JSON objects', async () => {
    const api = await startApi()
    try {
      const asArray = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: JSON.stringify(['objective'])
      })
      expect(asArray.status).toBe(400)
      const broken = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: '{objective'
      })
      expect(broken.status).toBe(400)
      expect(failureBody(broken.body).message).toBe('The request body is not valid JSON.')
    } finally {
      await api.stop()
    }
  })

  it('refuses a wrong content type before reading anything', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        contentType: 'text/plain',
        body: 'objective'
      })
      expect(res.status).toBe(400)
      expect(failureBody(res.body).message).toBe('The request body must be JSON.')
    } finally {
      await api.stop()
    }
  })

  it('cuts an oversized body at the cap', async () => {
    const api = await startApi({ maxBodyBytes: 64 })
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: JSON.stringify({ objective: 'x'.repeat(200) })
      })
      expect(res.status).toBe(413)
      expect(failureBody(res.body).code).toBe('too_large')
    } finally {
      await api.stop()
    }
  })

  it('refuses ids that are not plain id segments', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        path: '/v1/tasks/..%2F..%2Fwindows',
        token: api.token.value
      })
      expect(res.status).toBe(404)
    } finally {
      await api.stop()
    }
  })

  it('rejects a bad query limit rather than coercing surprises', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        path: '/v1/memory/search?q=gate&limit=900',
        token: api.token.value
      })
      expect(res.status).toBe(400)
      expect(failureBody(res.body).fields?.limit).toBeDefined()
    } finally {
      await api.stop()
    }
  })

  it('rejects an unknown dismiss reason', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/proactive/insights/ins_1/dismiss',
        token: api.token.value,
        body: JSON.stringify({ reason: 'make_it_go_away' })
      })
      expect(res.status).toBe(400)
      expect(failureBody(res.body).fields?.reason).toBeDefined()
    } finally {
      await api.stop()
    }
  })
})

/* ── verbs and unknown routes ─────────────────────────────────────────────── */

describe('routing responses', () => {
  it('answers 405 on a known path with the wrong verb and 404 on nothing', async () => {
    const api = await startApi()
    try {
      const wrongVerb = await rawRequest({
        port: api.address.port,
        path: '/v1/tasks/task_1/stop',
        token: api.token.value
      })
      expect(wrongVerb.status).toBe(405)
      expect(failureBody(wrongVerb.body).code).toBe('method_not_allowed')

      const stray = await rawRequest({ port: api.address.port, path: '/v1/whatever', token: api.token.value })
      expect(stray.status).toBe(404)

      const otherVersion = await rawRequest({ port: api.address.port, path: '/v2/tasks', token: api.token.value })
      expect(otherVersion.status).toBe(404)
    } finally {
      await api.stop()
    }
  })

  it('rate-limits writes as one lane', async () => {
    const api = await startApi({ rateLimit: { windowMs: 60_000, max: 2 } })
    try {
      const stop = {
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks/task_1/stop',
        token: api.token.value,
        body: JSON.stringify({})
      }
      const first = await rawRequest(stop)
      const second = await rawRequest({ ...stop, path: '/v1/tasks/task_1/resume' })
      const third = await rawRequest(stop)
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect(third.status).toBe(429)
      expect(failureBody(third.body).code).toBe('rate_limited')
    } finally {
      await api.stop()
    }
  })

  it('rate-limits reads as their own lane', async () => {
    // F-18: GET was unbounded before; a low ceiling must 429 without ever
    // touching the write lane or the token check order.
    const api = await startApi({ readRateLimit: { windowMs: 60_000, max: 2 } })
    try {
      const read = { port: api.address.port, path: '/v1/tasks', token: api.token.value }
      const first = await rawRequest(read)
      const second = await rawRequest({ ...read, path: '/v1/skills' })
      const third = await rawRequest({ ...read, path: '/v1/engine' })
      expect(first.status).toBe(200)
      expect(second.status).toBe(200)
      expect(third.status).toBe(429)
      expect(failureBody(third.body).code).toBe('rate_limited')
      // Reads and writes are independent: the write lane still has its budget.
      const write = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks/task_1/stop',
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(write.status).toBe(200)
    } finally {
      await api.stop()
    }
  })

  it('answers the surface index only to a bearer', async () => {
    const api = await startApi()
    try {
      const anonymous = await rawRequest({ port: api.address.port, path: '/v1' })
      expect(anonymous.status).toBe(401)
      const indexed = await rawRequest({ port: api.address.port, path: '/v1', token: api.token.value })
      expect(indexed.status).toBe(200)
      const data = parseAs<Ok<{ version: string; routes: string[] }>>(indexed.body).data
      expect(data.version).toBe('v1')
      expect(data.routes).toContain('POST /v1/tasks')
    } finally {
      await api.stop()
    }
  })
})

/* ── happy paths ──────────────────────────────────────────────────────────── */

describe('capability doors', () => {
  it('creates a task through the app pipeline and reports it', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks',
        token: api.token.value,
        body: JSON.stringify({ objective: 'Sort the invoices', folders: ['C:/work'] })
      })
      expect(res.status).toBe(201)
      const data = parseAs<Ok<ApiTaskDetail>>(res.body).data
      expect(data.id).toBe('task_new')
      expect(api.calls.created).toEqual([{ objective: 'Sort the invoices', folders: ['C:/work'] }])
    } finally {
      await api.stop()
    }
  })

  it('lists and reads tasks, and says not-found honestly', async () => {
    const api = await startApi()
    try {
      const list = await rawRequest({ port: api.address.port, path: '/v1/tasks', token: api.token.value })
      expect(parseAs<Ok<ApiTaskList>>(list.body).data.tasks[0].id).toBe('task_1')
      const one = await rawRequest({ port: api.address.port, path: '/v1/tasks/task_1', token: api.token.value })
      expect(parseAs<Ok<ApiTaskDetail>>(one.body).data.plan).toEqual({ done: 1, total: 3 })
      const gone = await rawRequest({ port: api.address.port, path: '/v1/tasks/task_zzz', token: api.token.value })
      expect(gone.status).toBe(404)
      expect(failureBody(gone.body).message).toBe('No task with that id.')
    } finally {
      await api.stop()
    }
  })

  it('sends a message and stops and resumes a task', async () => {
    const api = await startApi()
    try {
      const sent = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks/task_1/messages',
        token: api.token.value,
        body: JSON.stringify({ text: 'Start with the July folder.' })
      })
      expect(sent.status).toBe(200)
      expect(api.calls.messages).toEqual([{ id: 'task_1', text: 'Start with the July folder.' }])
      const stopped = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks/task_1/stop',
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(stopped.status).toBe(200)
      expect(api.calls.stopped).toEqual(['task_1'])
      const resumed = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/tasks/task_1/resume',
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(resumed.status).toBe(200)
      expect(api.calls.resumed).toEqual(['task_1'])
    } finally {
      await api.stop()
    }
  })

  it('lists skills, reads one, and invokes it into a task', async () => {
    const api = await startApi()
    try {
      const list = await rawRequest({ port: api.address.port, path: '/v1/skills', token: api.token.value })
      expect(parseAs<Ok<{ skills: SkillSummary[] }>>(list.body).data.skills[0].id).toBe(skill.id)
      const one = await rawRequest({ port: api.address.port, path: `/v1/skills/${skill.id}`, token: api.token.value })
      expect(parseAs<Ok<SkillDetail>>(one.body).data.name).toBe(skill.name)
      const invoke = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: `/v1/skills/${skill.id}/invoke`,
        token: api.token.value,
        body: JSON.stringify({ instruction: 'Check the report before sending.' })
      })
      expect(invoke.status).toBe(202)
      expect(api.calls.invoked).toEqual([{ id: skill.id, instruction: 'Check the report before sending.' }])
      const missing = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/skills/skill_nope/invoke',
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(missing.status).toBe(404)
      expect(failureBody(missing.body).code).toBe('not_found')
      expect(failureBody(missing.body).message).toBe('No skill with that id.')
    } finally {
      await api.stop()
    }
  })

  it('answers 404 when a skill disappears between lookup and invoke', async () => {
    const api = await startApi({
      hostOverrides: {
        invokeSkill: async () => null
      }
    })
    try {
      const res = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: `/v1/skills/${skill.id}/invoke`,
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(res.status).toBe(404)
      expect(failureBody(res.body).code).toBe('not_found')
      expect(failureBody(res.body).message).toBe('No skill with that id.')
    } finally {
      await api.stop()
    }
  })

  it('searches memory with sane defaults', async () => {
    const api = await startApi()
    try {
      const res = await rawRequest({
        port: api.address.port,
        path: '/v1/memory/search?q=gate',
        token: api.token.value
      })
      expect(res.status).toBe(200)
      const data = parseAs<Ok<ApiMemorySearchResult>>(res.body).data
      expect(data.query).toBe('gate')
      expect(data.notes[0].id).toBe(note.id)
      expect(api.calls.memory).toEqual([{ query: 'gate', limit: 10 }])
    } finally {
      await api.stop()
    }
  })

  it('shows, acts on, and dismisses proactive findings', async () => {
    const api = await startApi()
    try {
      const list = await rawRequest({
        port: api.address.port,
        path: '/v1/proactive/insights',
        token: api.token.value
      })
      expect(parseAs<Ok<{ insights: ProactiveInsight[] }>>(list.body).data.insights[0].id).toBe(insight.id)
      const act = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: `/v1/proactive/insights/${insight.id}/act`,
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(act.status).toBe(200)
      expect(parseAs<Ok<ProactiveInsight>>(act.body).data.status).toBe('acted')
      const dismiss = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: `/v1/proactive/insights/${insight.id}/dismiss`,
        token: api.token.value,
        body: JSON.stringify({ reason: 'later' })
      })
      expect(dismiss.status).toBe(200)
      expect(api.calls.dismissed).toEqual([{ id: insight.id, reason: 'later' }])
      const gone = await rawRequest({
        port: api.address.port,
        method: 'POST',
        path: '/v1/proactive/insights/ins_zzz/act',
        token: api.token.value,
        body: JSON.stringify({})
      })
      expect(gone.status).toBe(404)
      expect(failureBody(gone.body).message).toBe('No finding with that id.')
    } finally {
      await api.stop()
    }
  })

  it('reports engine readiness and the theme catalogue', async () => {
    const api = await startApi()
    try {
      const engine = await rawRequest({ port: api.address.port, path: '/v1/engine', token: api.token.value })
      expect(parseAs<Ok<ApiEngineStatus>>(engine.body).data.wired).toBe(true)
      const themes = await rawRequest({ port: api.address.port, path: '/v1/themes', token: api.token.value })
      expect(parseAs<Ok<{ themes: BackendThemeStyle[] }>>(themes.body).data.themes[0].id).toBe(theme.id)
    } finally {
      await api.stop()
    }
  })

  it('says plainly when the engine is not ready — the reason is the contract', async () => {
    const api = await startApi({
      hostOverrides: {
        engineStatus: () => ({
          wired: false,
          providerId: null,
          model: null,
          tools: ['read_file'],
          reason: 'No model key is saved yet. Add one and the work starts.'
        })
      }
    })
    try {
      const engine = await rawRequest({ port: api.address.port, path: '/v1/engine', token: api.token.value })
      expect(parseAs<Ok<ApiEngineStatus>>(engine.body).data).toEqual({
        wired: false,
        providerId: null,
        model: null,
        tools: ['read_file'],
        reason: 'No model key is saved yet. Add one and the work starts.'
      })
    } finally {
      await api.stop()
    }
  })
})

/* ── failures and shutdown ────────────────────────────────────────────────── */

describe('failure handling', () => {
  it('turns a host fault into a coded 500 and keeps the detail off the wire', async () => {
    const api = await startApi({
      hostOverrides: {
        listTasks: () => {
          throw new Error('the tasks folder is locked by C:\\Users\\secret')
        }
      }
    })
    try {
      const res = await rawRequest({ port: api.address.port, path: '/v1/tasks', token: api.token.value })
      expect(res.status).toBe(500)
      const error = failureBody(res.body)
      expect(error.code).toBe('internal')
      expect(error.message).toBe('The request could not be completed.')
      expect(res.body).not.toContain('secret')
      expect(api.logger.lines.some((line) => line.event === 'request-failed')).toBe(true)
    } finally {
      await api.stop()
    }
  })
})

describe('shutdown', () => {
  it('closes the port and tolerates being stopped twice', async () => {
    const api = await startApi()
    const { port } = api.address
    const before = await rawRequest({ port, path: '/v1/health' })
    expect(before.status).toBe(200)
    await api.stop()
    await api.stop()
    await expect(
      new Promise<void>((resolve, reject) => {
        const req = httpRequest({ host: '127.0.0.1', port, path: '/v1/health', method: 'GET' }, (res) => {
          void collectBody(res).then(() => reject(new Error('the server is still answering')))
        })
        req.on('error', reject)
        req.end()
      })
    ).rejects.toThrow(/ECONNREFUSED|ECONNRESET/)
  })

  it('reports its address before stop and nothing after', async () => {
    const token = new SessionToken()
    const { host } = makeHost()
    const server = createLocalApiServer({ host, token })
    expect(server.address()).toBeNull()
    const first = await server.start()
    expect(first.version).toBe('v1')
    expect(first.port).toBeGreaterThan(0)
    const again = await server.start()
    expect(again.port).toBe(first.port)
    await server.stop()
    expect(server.address()).toBeNull()
  })

  it('refuses a bind that is not loopback even when asked for it', () => {
    const token = new SessionToken()
    const { host } = makeHost()
    expect(() => createLocalApiServer({ host, token, bind: '0.0.0.0' as '127.0.0.1' })).toThrow(/loopback/)
  })
})
