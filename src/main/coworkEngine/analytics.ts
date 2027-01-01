// Read-only analytics surface over the Work engine modules.
//
// Each capability calls a real engine function and returns a plain view. Ports
// that the engine leaves unbound stay unbound here: the module's own explicit
// error is returned rather than substituting invented data. Where the engine
// ships a genuine in-memory port it is bound once, so callers share one store.

import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type {
  EngineErrorView,
  EngineEvalRunView,
  EngineKnowledgeHitView,
  EngineMissionProgressView,
  EngineOpsReportView,
  EngineReliabilityHealthView,
  EngineResult,
  EngineWorkflowListView
} from '@shared/types'
import { reports } from './engine/evaluation'
import { retrieval } from './engine/knowledge'
import { systemReport } from './engine/ops'
import {
  bindInMemoryReliability,
  backpressure,
  deadLetter,
  watchdog
} from './engine/reliability'
import { createOrchestrator, type DigestPort, type OrchestratorStore } from './engine/orchestrator'
import {
  createInMemoryWorkflowStore,
  setWorkflowStore,
  workflows
} from './engine/workflows'
import { createInMemoryPersistence } from './storage/persistencePorts'

function errorView(error: { code: string; message: string }): EngineErrorView {
  return { code: error.code, message: error.message }
}

// The evaluation store is a real in-memory port supplied by the persistence
// layer; it is not a fabricated result set.
const evalStore = createInMemoryPersistence().evalRuns

let bindingsReady = false

function ensureBindings(): void {
  if (bindingsReady) return
  bindingsReady = true
  setWorkflowStore(createInMemoryWorkflowStore())
  bindInMemoryReliability()
}

const digest: DigestPort = {
  hash(text) {
    return createHash('sha256').update(text, 'utf8').digest('hex')
  },
  equals(left, right) {
    const a = Buffer.from(left, 'utf8')
    const b = Buffer.from(right, 'utf8')
    return a.length === b.length && timingSafeEqual(a, b)
  }
}

/**
 * Empty in-memory mission store. No mission is created through this read-only
 * surface, so a progress request resolves to the module's own NOT_FOUND error
 * instead of a made-up report.
 */
function createEmptyMissionStore(): OrchestratorStore {
  const missions = new Map<string, Parameters<OrchestratorStore['createMission']>[0]>()
  const tasks = new Map<string, Parameters<OrchestratorStore['createTask']>[0]>()
  const reflections = new Map<string, Parameters<OrchestratorStore['createReflection']>[0]>()
  const mandates = new Map<string, Parameters<OrchestratorStore['saveMandate']>[0]>()
  const tickets = new Map<string, Parameters<OrchestratorStore['saveTicket']>[0]>()
  return {
    async createMission(record) {
      missions.set(record.id, { ...record })
      return { ...record }
    },
    async getMission(id) {
      const found = missions.get(id)
      return found === undefined ? null : { ...found }
    },
    async listMissions(filter) {
      let rows = [...missions.values()]
      if (filter.status !== undefined) rows = rows.filter((row) => row.status === filter.status)
      if (filter.limit !== undefined) rows = rows.slice(0, filter.limit)
      return rows.map((row) => ({ ...row }))
    },
    async updateMission(id, patch) {
      const current = missions.get(id)
      if (current === undefined) throw new Error(`mission ${id} not found`)
      const next = { ...current, ...patch }
      missions.set(id, next)
      return { ...next }
    },
    async createTask(record) {
      tasks.set(record.id, { ...record })
      return { ...record }
    },
    async getTask(id) {
      const found = tasks.get(id)
      return found === undefined ? null : { ...found }
    },
    async listTasks(missionId) {
      return [...tasks.values()]
        .filter((row) => row.missionId === missionId)
        .map((row) => ({ ...row }))
    },
    async updateTask(id, patch) {
      const current = tasks.get(id)
      if (current === undefined) throw new Error(`task ${id} not found`)
      const next = { ...current, ...patch }
      tasks.set(id, next)
      return { ...next }
    },
    async createReflection(record) {
      reflections.set(record.id, { ...record })
      return { ...record }
    },
    async listReflections(missionId) {
      return [...reflections.values()]
        .filter((row) => row.missionId === missionId)
        .map((row) => ({ ...row }))
    },
    async getMandate(id) {
      const found = mandates.get(id)
      return found === undefined ? null : { ...found }
    },
    async listMandates(missionId) {
      return [...mandates.values()]
        .filter((row) => row.missionId === missionId)
        .map((row) => ({ ...row }))
    },
    async saveMandate(record) {
      mandates.set(record.id, { ...record })
      return { ...record }
    },
    async getTicket(id) {
      const found = tickets.get(id)
      return found === undefined ? null : { ...found }
    },
    async listTickets() {
      return [...tickets.values()].map((row) => ({ ...row }))
    },
    async saveTicket(record) {
      tickets.set(record.id, { ...record })
      return { ...record }
    }
  }
}

const orchestrator = createOrchestrator({
  store: createEmptyMissionStore(),
  clock: () => new Date().toISOString(),
  newId: (prefix) => `${prefix}_${randomUUID()}`,
  digest
})

const OPS_SECTION_NAMES = [
  'identity',
  'data',
  'health',
  'budgets',
  'models',
  'slos',
  'security',
  'composio',
  'reliability',
  'memory',
  'missions',
  'knowledge',
  'workflows',
  'evaluation'
] as const

export const coworkAnalytics = {
  async knowledgeSearch(input: {
    workspaceId: string
    query: string
    limit?: number
    mode?: 'hybrid' | 'lexical' | 'vector' | 'graph'
  }): Promise<EngineResult<EngineKnowledgeHitView[]>> {
    ensureBindings()
    const result = await retrieval.search(input.workspaceId, input.query, {
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.mode !== undefined ? { mode: input.mode } : {})
    })
    if (!result.ok) return { ok: false, error: errorView(result.error) }
    return {
      ok: true,
      value: result.value.map((hit): EngineKnowledgeHitView => ({
        chunkId: hit.chunkId,
        documentId: hit.documentId,
        documentTitle: hit.documentTitle,
        seq: hit.seq,
        score: hit.score,
        lexicalScore: hit.lexicalScore,
        vectorScore: hit.vectorScore,
        matchedTerms: [...hit.matchedTerms]
      }))
    }
  },

  async evaluationRuns(input: { limit?: number }): Promise<EngineResult<EngineEvalRunView[]>> {
    const result = await reports.trend(evalStore, input.limit ?? 10)
    if (!result.ok) return { ok: false, error: errorView(result.error) }
    return {
      ok: true,
      value: result.value.map((point): EngineEvalRunView => ({
        runId: point.runId,
        name: point.name,
        avgScore: point.avgScore,
        passCount: point.passCount,
        total: point.total,
        createdAt: point.createdAt
      }))
    }
  },

  async opsReport(): Promise<EngineOpsReportView> {
    const result = await systemReport.generate()
    const sections = OPS_SECTION_NAMES.map((name) => ({ name, status: result.ok ? result.value[name].status : 'unavailable' as const }))
    const empty = { pass: 0, warn: 0, fail: 0 }
    if (!result.ok) {
      return { generatedAt: '', overall: 'unavailable', summary: empty, sections }
    }
    const health = result.value.health
    if (health.status === 'unavailable') {
      return { generatedAt: result.value.generatedAt, overall: 'unavailable', summary: empty, sections }
    }
    return {
      generatedAt: result.value.generatedAt,
      overall: health.value.overall,
      summary: health.value.summary,
      sections
    }
  },

  async workflowList(input: { limit?: number }): Promise<EngineResult<EngineWorkflowListView>> {
    ensureBindings()
    const [defs, runs] = await Promise.all([
      workflows.listDefs(true),
      workflows.listRuns({ limit: input.limit ?? 20 })
    ])
    if (!defs.ok) return { ok: false, error: errorView(defs.error) }
    if (!runs.ok) return { ok: false, error: errorView(runs.error) }
    return {
      ok: true,
      value: {
        definitions: defs.value.map((def) => ({
          id: def.id,
          slug: def.slug,
          version: def.version,
          name: def.name,
          description: def.description,
          isActive: def.isActive,
          entry: def.entry,
          stepCount: def.stepCount,
          createdAt: def.createdAt
        })),
        runs: runs.value.map((run) => ({
          id: run.id,
          defSlug: run.defSlug,
          defVersion: run.defVersion,
          status: run.status,
          currentStepId: run.currentStepId,
          startedAt: run.startedAt,
          finishedAt: run.finishedAt
        }))
      }
    }
  },

  async reliabilityHealth(input: { limit?: number }): Promise<EngineReliabilityHealthView> {
    ensureBindings()
    const queues = backpressure.depthSnapshot()
    const stats = await deadLetter.stats()
    const recent = await watchdog.listRecent(Math.min(input.limit ?? 20, 50), undefined)
    const queueViews: EngineReliabilityHealthView['queues'] = {}
    for (const [name, snapshot] of Object.entries(queues)) {
      queueViews[name] = {
        depth: snapshot.depth,
        maxDepth: snapshot.maxDepth,
        utilization: snapshot.utilization
      }
    }
    return {
      queues: queueViews,
      deadLetters: stats.ok
        ? {
            pending: stats.value.pending,
            resolved: stats.value.resolved,
            discarded: stats.value.discarded,
            oldestPendingAgeMs: stats.value.oldestPendingAgeMs
          }
        : null,
      recentWatchdogCount: recent.ok ? recent.value.length : null
    }
  },

  async missionProgress(input: {
    missionId: string
  }): Promise<EngineResult<EngineMissionProgressView>> {
    ensureBindings()
    const result = await orchestrator.missions.progressReport(input.missionId)
    if (!result.ok) return { ok: false, error: errorView(result.error) }
    const report = result.value
    return {
      ok: true,
      value: {
        missionId: report.missionId,
        status: report.status,
        progress: report.progress,
        taskCounts: { ...report.taskCounts },
        blockedCount: report.blockedTasks.length,
        overdueCount: report.overdueTasks.length,
        riskFlags: [...report.riskFlags],
        etaDays: report.etaDays,
        generatedAt: report.generatedAt
      }
    }
  }
}
