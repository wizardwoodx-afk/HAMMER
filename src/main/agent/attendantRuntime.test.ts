/**
 * The runtime seam for the user model: `finish()` — the one place every natural
 * completion passes through, interactive or hands-off — must hand the finished
 * task to the attendant extraction, and the recording off-switch must stop it.
 * The engine turn is mocked the way handsOffRuntime.test.ts mocks it; here the
 * real store, real extraction and real attendant.json are what is under test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Task } from '@shared/types'

const h = vi.hoisted(() => ({
  paths: { root: '' },
  store: {
    getTask: vi.fn(),
    saveTask: vi.fn(async () => undefined),
    listTasks: vi.fn(() => []),
    getMemoryBehavior: vi.fn(() => ({ autoGenerate: true, global: true, project: true })),
    getPublicSettings: vi.fn(() => ({
      governance: {
        defaultRole: 'executor',
        custom: { capabilities: [], maxRisk: 'low', toolAllowlist: [], toolDenylist: [] },
        dlp: { mode: 'off', categories: [] }
      }
    }))
  },
  approvals: { request: vi.fn(), isAlwaysAllowed: vi.fn(() => false), cancelTask: vi.fn() },
  providerComplete: vi.fn(async () => '{"observations":[]}')
}))
vi.mock('../paths', () => ({
  ensureTaskWorkspace: () => 'C:/ws',
  getPaths: () => ({ ...h.paths, logs: 'C:/logs', durable: 'C:/durable' })
}))
vi.mock('../store', () => ({ store: h.store }))
vi.mock('../nomos', () => ({
  LOCAL_PRINCIPAL_ID: 'local-user',
  nomosGate: () => ({ recordOutcome: vi.fn(), recordApproval: vi.fn(), identities: { revokeAgent: vi.fn(), forgetAgent: vi.fn() } })
}))
vi.mock('../approvals', () => ({ approvals: h.approvals }))
vi.mock('../sphragis', () => ({ receiptService: () => ({}), requiresReceipt: () => false, digestOfValue: () => 'd' }))
vi.mock('../emitter', () => ({ sendTaskEvent: vi.fn(), toast: vi.fn() }))
vi.mock('../audit/runtime', () => ({ runtimeAudit: { record: vi.fn(async () => true) } }))
vi.mock('../coworkControl/runtime', () => ({ authorizeNativeTaskTool: vi.fn(async () => ({ allowed: true })) }))
vi.mock('./governed', () => ({ captainActionIds: () => ({}), governToolCall: vi.fn() }))
vi.mock('./providers', () => ({ providerError: (error: unknown) => String(error) }))
vi.mock('./prompt', () => ({ buildSystemPrompt: () => '' }))
vi.mock('./tools', () => ({ getBuiltinTools: () => [], getBuiltinToolsForEngine: () => [] }))
vi.mock('./engine', () => ({ runEngineTurn: vi.fn(), toEngineHistory: () => [], turnFailureMessage: () => null }))
vi.mock('../services/mcp', () => ({ mcpManager: { getAgentTools: () => [] } }))
vi.mock('../services/connectors', () => ({ connectorsManager: { getAgentTools: async () => [] } }))
/* `list` is part of the real service contract: auto-memory reads the ledger to
 * dedupe before it writes. A mock that only carries `promptIndex` makes
 * `processTask` throw a TypeError that the caller logs and swallows, so the
 * finished-task path silently stops covering anything. */
vi.mock('../services/memory', () => ({
  memoryService: { promptIndex: async () => '', list: async () => [], add: async () => [] }
}))
vi.mock('../services/skills', () => ({ skillService: { promptIndex: async () => '', readForTool: async () => '', autoPromptIndex: async () => '' } }))
vi.mock('../services/usage', () => ({ usageService: { record: vi.fn(async () => undefined), todayTotal: async () => 0 } }))
vi.mock('../services/documents', () => ({ artifactKindForPath: () => 'text', mimeForPath: () => 'text/plain' }))
vi.mock('../backend', () => ({ getBackend: () => ({ store: { memories: {} }, publicSettings: () => ({ computerUse: false }) }) }))
vi.mock('../backend/paths', () => ({ backendSkillsDir: () => '' }))
vi.mock('../backend/provider', () => ({
  // The model seam for the user-model review: one text-in/JSON-out completion.
  Provider: class {
    async complete(): Promise<string> {
      return h.providerComplete()
    }
  },
  resolveConfig: () => ({ providerId: 'default', model: 'review-model', apiKey: '', baseUrl: '' })
}))

import { agentRuntime } from './runtime'
import { attendantExtraction, MODEL_REVIEW_EVERY } from '../attendant'
import { attendantStore } from '../attendant/store'

interface RuntimeInternals {
  finish(task: Task, status: 'done' | 'paused', run: unknown): Promise<void>
  runs: Map<string, unknown>
}

const internals = agentRuntime as unknown as RuntimeInternals

function makeTask(): Task {
  return {
    id: 't-attendant',
    title: 'Invoice reconciliation report',
    objective: 'Invoice reconciliation report',
    status: 'running',
    mode: 'cowork',
    permissionMode: 'skip',
    messages: [
      { id: 'm1', role: 'user', content: 'I am a nurse at the children’s hospital, so keep this short.', createdAt: new Date().toISOString() }
    ],
    steps: [],
    plan: [],
    artifacts: [],
    folders: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Task
}

function makeRun(task: Task) {
  return {
    taskId: task.id,
    controller: new AbortController(),
    stopped: false,
    superseded: false,
    branch: task.branch ?? 0,
    steering: { drain: () => [], commit: () => undefined, restore: () => undefined, hasItems: () => false },
    providerRetries: 0
  }
}

async function settle(ms = 150): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

let root: string
beforeEach(async () => {
  vi.clearAllMocks()
  attendantExtraction.finishedSinceReview = 0
  h.store.saveTask.mockResolvedValue(undefined)
  root = await fs.mkdtemp(join(tmpdir(), 'si-attendant-runtime-'))
  h.paths.root = root
  await attendantStore.clearAll()
})
afterEach(async () => {
  internals.runs.clear()
  await fs.rm(root, { recursive: true, force: true })
})

describe('attendant wiring in the run loop', () => {
  it('a finished task handed to finish() lands in the store with category, confidence and sightings', async () => {
    const task = makeTask()
    const run = makeRun(task)
    internals.runs.set(task.id, run)

    await internals.finish(task, 'done', run)
    await vi.waitFor(async () => {
      const profile = await attendantStore.get()
      if (profile.observations.length === 0) throw new Error('the finished task wrote nothing')
    })

    const profile = await attendantStore.get()
    const stated = profile.observations.find((obs) => obs.category === 'role')
    expect(stated).toBeDefined()
    expect(stated?.source).toBe('stated')
    expect(stated?.evidence).toEqual(['m1'])
    expect(stated?.sightings).toBe(1)
    expect(stated?.confidence).toBeGreaterThanOrEqual(0.55)
    const inferred = profile.observations.find((obs) => obs.category === 'domain')
    expect(inferred?.source).toBe('inferred')
    expect(inferred?.confidence).toBeLessThan(0.55)
    // The write is on disk, not just in the cached profile.
    const disk = JSON.parse(await fs.readFile(join(root, 'attendant.json'), 'utf8')) as { observations: unknown[] }
    expect(disk.observations).toHaveLength(profile.observations.length)
  })

  it('with recording switched off, finish() hands the task over and nothing is written', async () => {
    await attendantStore.setRecording(false)
    const task = makeTask()
    const run = makeRun(task)
    internals.runs.set(task.id, run)

    await internals.finish(task, 'done', run)
    await settle()

    expect((await attendantStore.get()).observations).toHaveLength(0)
    // Off also means the reviewer is never even called: no spend.
    expect(h.providerComplete).not.toHaveBeenCalled()
  })

  it('the every-third finished task runs a model review whose findings land as inferred', async () => {
    attendantExtraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
    h.providerComplete.mockResolvedValue(
      JSON.stringify({
        observations: [
          { category: 'preference', claim: 'They read answers as tables, not prose.', source: 'stated', evidence: ['t-attendant'] }
        ]
      })
    )
    const task = makeTask()
    const run = makeRun(task)
    internals.runs.set(task.id, run)

    await internals.finish(task, 'done', run)

    await vi.waitFor(async () => {
      const modelled = (await attendantStore.get()).observations.find((obs) => obs.claim.includes('tables'))
      if (!modelled) throw new Error('the model review wrote nothing')
      // The model claimed `stated`; only the person's own words can say that.
      expect(modelled.source).toBe('inferred')
      expect(modelled.sightings).toBe(1)
      expect(modelled.confidence).toBeLessThan(0.55)
    })
  })

  it('a throwing model call is warned about and never breaks task completion', async () => {
    attendantExtraction.finishedSinceReview = MODEL_REVIEW_EVERY - 1
    h.providerComplete.mockRejectedValue(new Error('provider offline'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const task = makeTask()
    const run = makeRun(task)
    internals.runs.set(task.id, run)

    await internals.finish(task, 'done', run)
    expect(task.status).toBe('done')

    await vi.waitFor(async () => {
      // Completion and the heuristic pass stand untouched behind the failed review.
      const profile = await attendantStore.get()
      if (!profile.observations.some((obs) => obs.category === 'role')) throw new Error('the stated pass never ran')
      if (!warn.mock.calls.some((call) => String(call[0]).includes('model review'))) throw new Error('the failure stayed silent')
    })
    warn.mockRestore()
  })
})
