/**
 * CoWorkAgentService — the supplied Work engine running as Work mode.
 *
 * One engine composition per selected provider/model profile (the engine's
 * routing table is built from its model names, while SelfImpulse lets each
 * task pick a model). All profiles share one durable store, so run history is
 * unified across model switches.
 *
 * The service is the only place where engine events become task state:
 * plans become the task plan, tool steps become step rows, permission
 * questions stay engine-native until answered, and the final answer becomes
 * the assistant turn. The renderer never receives raw engine internals.
 */

import { promises as fs } from 'node:fs'
import { basename, join, relative } from 'node:path'
import type { Task } from '@shared/types'
import { engineDisplayName, resolvedEngineId } from '@shared/engines'
import type {
  CoWorkAgentHealth,
  CoWorkAgentRunStatus,
  CoWorkPermissionView,
  CoWorkPlanEdit,
  CoWorkPlanStepView,
  CoWorkRunView,
  CoWorkTraceEvent,
  CoworkRunLiveEvent
} from '@shared/coworkEngine'
import { store } from '../store'
import { getPaths, ensureTaskWorkspace, taskWorkspace } from '../paths'
import { newId, nowIso } from '../util'
import { sendTaskEvent } from '../emitter'
import {
  createCoWork,
  type CoWorkApi,
  type EnterpriseConfig,
  type PermissionRequest,
  type RunConfigInput,
  type RunHandle
} from './engine/runtime'
import type { EventEnvelope } from './engine/events/schema'
import type { RunRecord } from './engine/storage/ports'
import { FileCoWorkStorage } from './storage'
import { nodeHost } from './nodeHost'
import { SelfImpulseLlmTransport, type CoWorkModel } from './modelTransport'
import { coWorkWebSearch, coWorkPageReader } from './web'
import { COWORK_VIRTUAL_ROOT, virtualTaskWorkspace, toRealWorkspacePath } from './workspacePaths'
import { artifactKindForPath, mimeForPath } from '../services/documents'
import { classifySensitiveAction } from '../agent/governed'
import { resolveEngineRuntime } from '../agent/engineRuntime'
import { craftEngineTools } from '../craftApps/engineTools'
import { installCraftSkill } from '../craftApps/skill'

interface EngineProfile {
  key: string
  model: CoWorkModel
  engine: CoWorkApi
}

interface PlanPayload {
  plan?: {
    goal?: string
    assumptions?: string[]
    openQuestions?: string[]
    steps?: Array<{
      id?: string
      title?: string
      action?: string
      status?: string
      riskLevel?: string
      rationale?: string
    }>
  }
}

interface RunEventPayload {
  to?: string
  from?: string
  reason?: string
  stepId?: string
  tool?: string
  status?: string
  error?: string
  answer?: string
  message?: string
  code?: string
  questionId?: string
  riskLevel?: string
  consequence?: string
  options?: string[]
  choice?: string
  model?: string
  provider?: string
  task?: string
  outputTokens?: number
  inputTokens?: number
  cachedInputTokens?: number
  depth?: string
  score?: number
  tokens?: { input?: number; output?: number; cached?: number }
  steps?: { total?: number; done?: number; failed?: number; skipped?: number }
  durationMs?: number
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function numberOf(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function payloadOf(event: EventEnvelope): RunEventPayload {
  return event.payload && typeof event.payload === 'object' ? (event.payload as RunEventPayload) : {}
}

function taskStatusFor(status: CoWorkAgentRunStatus): Task['status'] {
  switch (status) {
    case 'queued':
    case 'planning':
    case 'executing':
    case 'compacting':
    case 'verifying':
      return 'running'
    case 'awaiting_plan_approval':
    case 'awaiting_permission':
      return 'waiting'
    case 'paused':
    case 'interrupted':
      return 'paused'
    case 'completed':
      return 'done'
    case 'failed':
      return 'error'
    default:
      return 'running'
  }
}

const MUTATING_OR_EXEC_TOOL_RE =
  /shell|bash|exec|cmd|command|run_command|write|edit|patch|create|append|mkdir|rename|move|delete|remove|rm\b|unlink|send|email|mail|post|publish|share|upload|install|deploy|push/i

function sideEffectForTool(tool: string): 'read' | 'write' | 'execute' | 'network' | 'none' {
  if (/shell|bash|exec|cmd|command|run_command/i.test(tool)) return 'execute'
  if (/write|edit|patch|create|append|mkdir|rename|move|delete|remove|\brm\b|unlink|install|deploy|push/i.test(tool)) {
    return 'write'
  }
  if (/send|email|mail|post|publish|share|upload|http|fetch|web/i.test(tool)) return 'network'
  return 'read'
}

function isMutatingOrHighRiskPermission(
  tool: string,
  risk: string,
  consequence: string
): boolean {
  if (risk === 'high' || risk === 'critical') return true
  const sideEffect = sideEffectForTool(tool)
  if (sideEffect === 'execute' || sideEffect === 'write') return true
  if (MUTATING_OR_EXEC_TOOL_RE.test(tool)) return true
  if (classifySensitiveAction({ tool, args: {}, sideEffect }) !== null) return true
  if (consequence && /\b(delete|remove|overwrite|write|modify|execute|run command|shell|send|publish|share)\b/i.test(consequence)) {
    return true
  }
  return false
}

function isUsable(provider: {
  enabled: boolean
  hasKey?: boolean
  kind: string
  baseUrl?: string
}): boolean {
  if (!provider.enabled) return false
  if (provider.hasKey) return true
  return provider.kind === 'compatible' && /^(http:\/\/)?(127\.0\.0\.1|localhost|\[::1\])/i.test(provider.baseUrl ?? '')
}

function planStepItem(step: { id?: string; title?: string; status?: string }): {
  id: string
  text: string
  status: 'pending' | 'active' | 'done'
} {
  return {
    id: step.id ?? newId('step'),
    text: step.title ?? 'Step',
    status: step.status === 'running' ? 'active' : step.status === 'done' ? 'done' : 'pending'
  }
}

/**
 * Per-task live run-event fan-out. Transport-agnostic: the service
 * publishes mirrored engine events here; IPC subscribes and forwards to
 * renderer windows. A throwing listener never breaks the mirror.
 */
export class RunEventHub {
  private readonly listeners = new Map<string, Set<(view: CoworkRunLiveEvent) => void>>()

  subscribe(taskId: string, listener: (view: CoworkRunLiveEvent) => void): () => void {
    let set = this.listeners.get(taskId)
    if (!set) {
      set = new Set()
      this.listeners.set(taskId, set)
    }
    set.add(listener)
    return () => {
      set.delete(listener)
      if (!set.size) this.listeners.delete(taskId)
    }
  }

  hasListeners(taskId: string): boolean {
    return (this.listeners.get(taskId)?.size ?? 0) > 0
  }

  publish(view: CoworkRunLiveEvent): void {
    const set = this.listeners.get(view.taskId)
    if (!set?.size) return
    for (const listener of set) {
      try {
        listener(view)
      } catch {
        /* A failing trace view never breaks the mirror. */
      }
    }
  }
}

class CoWorkAgentService {
  private storage!: FileCoWorkStorage
  private readonly engines = new Map<string, EngineProfile>()
  private readonly activeRuns = new Map<string, RunHandle>()
  private readonly subscriptions = new Map<string, () => void>()
  /** Live run-event fan-out (trace views) — the stream half of the
   * dashboard pattern: engine events publish here as they mirror. */
  private readonly runEventHub = new RunEventHub()
  private readonly seenEvents = new Map<string, Set<number>>()
  private readonly queues = new Map<string, Promise<void>>()
  /** Per-task start/resume chain: submit and resume are check-then-act across
   *  awaits, so two of them must never interleave. */
  private readonly taskOps = new Map<string, Promise<void>>()
  private readonly runStartedAt = new Map<string, string>()
  private readonly currentRunIds = new Map<string, string>()
  /** taskId → engine cache key of the engine serving its live run. */
  private readonly runEngines = new Map<string, string>()
  private management: CoWorkApi | null = null
  private workspaceRoot = ''
  private tasksRoot = ''
  private skillsRoot = ''

  async init(): Promise<void> {
    this.tasksRoot = join(getPaths().cowork, 'agent')
    this.workspaceRoot = join(this.tasksRoot, 'workspace')
    this.skillsRoot = join(this.tasksRoot, 'skills')
    this.storage = new FileCoWorkStorage(this.tasksRoot)
    await fs.mkdir(this.workspaceRoot, { recursive: true })
    await installCraftSkill(this.skillsRoot)
  }

  /**
   * Resolve the model a Work task should run with. The rule is the same one
   * the composer shows: an explicit task provider/model first, then the
   * profile default, then the first provider that genuinely has a credential
   * or a loopback endpoint.
   */
  resolveModel(task: Task): CoWorkModel {
    const settings = store.getPublicSettings()
    const candidates: string[] = []
    if (task.providerId) candidates.push(task.providerId)
    if (settings.defaultProviderId && !candidates.includes(settings.defaultProviderId)) {
      candidates.push(settings.defaultProviderId)
    }
    for (const provider of settings.providers) {
      if (!candidates.includes(provider.id) && isUsable(provider)) candidates.push(provider.id)
    }

    for (const providerId of candidates) {
      const stored = store.getProvider(providerId)
      if (!stored || !stored.enabled) continue
      const apiKey = store.getProviderSecret(stored.id) ?? ''
      if (stored.kind !== 'compatible' && !apiKey) continue
      const model =
        (task.providerId === stored.id && task.model?.trim()) ||
        (stored.id === settings.defaultProviderId && settings.defaultModel?.trim()) ||
        stored.models[0]
      if (!model?.trim()) continue
      return {
        providerId: stored.id,
        model: model.trim(),
        kind: stored.kind,
        baseUrl: stored.baseUrl,
        apiKey
      }
    }

    throw new Error(
      'No model is configured for Work. Open the model control in the composer and connect a provider, then send the instruction again.'
    )
  }

  /**
   * Drop cached engines whose provider settings changed (rotated key, new base
   * URL, disabled provider). Engines capture their model snapshot at creation,
   * so a stale cache would keep calling the old endpoint with the old key.
   */
  private invalidateStaleEngines(providers: ReturnType<typeof store.getPublicSettings>['providers']): void {
    for (const [key, profile] of this.engines) {
      const current = providers.find((provider) => provider.id === profile.model.providerId)
      const stored = current ? store.getProvider(current.id) : undefined
      const apiKey = stored ? (store.getProviderSecret(stored.id) ?? '') : ''
      const changed =
        !stored ||
        !stored.enabled ||
        stored.baseUrl !== profile.model.baseUrl ||
        stored.kind !== profile.model.kind ||
        apiKey !== profile.model.apiKey
      if (!changed) continue
      this.engines.delete(key)
      /* A live run's engine must outlive its cache entry or its stream would be
       * cut mid-run; close only when nothing is running on it. */
      const inUse = [...this.runEngines.entries()].some(([taskId, engineKey]) =>
        engineKey === key && this.activeRuns.has(taskId)
      )
      if (!inUse) void profile.engine.close().catch(() => undefined)
    }
  }

  private engineFor(model: CoWorkModel): CoWorkApi {
    this.invalidateStaleEngines(store.getPublicSettings().providers)
    const key = `${model.providerId}::${model.model}`
    const existing = this.engines.get(key)
    if (existing) return existing.engine

    const hostname = (() => {
      try {
        return model.baseUrl ? new URL(model.baseUrl).hostname : ''
      } catch {
        return ''
      }
    })()
    const allowedHosts = [
      'api.anthropic.com',
      'api.openai.com',
      'api.deepseek.com',
      'generativelanguage.googleapis.com',
      ...(hostname ? [hostname] : [])
    ]
    const transport = new SelfImpulseLlmTransport(() => model)
    const engine = createCoWork({
      host: nodeHost,
      storage: this.storage,
      llmTransports: [transport],
      webSearch: coWorkWebSearch,
      pageReader: coWorkPageReader,
      extraTools: craftEngineTools,
      config: {
        defaultWorkspaceRoot: COWORK_VIRTUAL_ROOT,
        orgSkillsDir: this.skillsRoot,
        principal: {
          id: 'local:user',
          label: store.getPublicSettings().agentName || 'SelfImpulse',
          roles: ['operator'],
          scopes: ['fs:workspace', 'repo:read', 'repo:write']
        },
        modelNames: { big: model.model, small: model.model },
        budgets: { maxCostUsd: 5, maxTokens: 400_000, warnAtRatio: 0.8 },
        egress: { allowedHosts, allowLocalNetwork: true },
        enterprise: this.enterpriseSettings()
      }
    })
    this.engines.set(key, { key, model, engine })
    return engine
  }

  private enterpriseSettings(): EnterpriseConfig {
    return {
      orgId: 'selfimpulse-local',
      orgName: 'SelfImpulse workspace',
      workspaceId: 'local',
      dataClassification: 'internal',
      quotas: {
        // Local single-user workspace: background review runs and mission
        // steps share the cap with interactive sessions, so 4 starved real
        // work under normal background load (observed live). 8 keeps a
        // runaway bound while leaving room for reviews + steps + the user.
        maxConcurrentRuns: 8,
        dailyCostUsd: 25,
        dailyTokens: 2_000_000,
        retentionDays: 90
      },
      approverRoles: ['owner', 'operator', 'admin']
    }
  }

  /**
   * A model-independent engine used for organisation management: policy packs,
   * readiness, usage and evidence export never need a provider credential.
   */
  private managementEngine(): CoWorkApi {
    if (this.management) return this.management
    this.management = createCoWork({
      host: nodeHost,
      storage: this.storage,
      llmTransports: [],
      webSearch: coWorkWebSearch,
      pageReader: coWorkPageReader,
      extraTools: craftEngineTools,
      config: {
        defaultWorkspaceRoot: COWORK_VIRTUAL_ROOT,
        orgSkillsDir: this.skillsRoot,
        principal: {
          id: 'local:user',
          label: 'SelfImpulse',
          roles: ['owner', 'operator'],
          scopes: ['fs:workspace', 'repo:read', 'repo:write', 'mcp:write']
        },
        modelNames: { big: 'unconfigured', small: 'unconfigured' },
        budgets: { maxCostUsd: 5, maxTokens: 400_000, warnAtRatio: 0.8 },
        egress: {
          allowedHosts: ['api.anthropic.com', 'api.openai.com', 'api.deepseek.com', 'generativelanguage.googleapis.com'],
          allowLocalNetwork: true
        },
        enterprise: this.enterpriseSettings()
      }
    })
    return this.management
  }

  enterpriseSnapshot() {
    return this.managementEngine().enterpriseSnapshot(this.activeRuns.size)
  }

  enterprisePacks() {
    return this.managementEngine().listEnterprisePacks()
  }

  applyEnterprisePack(packId: string) {
    return this.managementEngine().applyEnterprisePack(packId)
  }

  async exportEvidence(runId: string) {
    const result = await this.managementEngine().exportEvidence(runId)
    return { ...result, realPath: toRealWorkspacePath(result.path) }
  }

  private latestRecord(taskId: string): Promise<RunRecord | null> {
    return this.storage.runs
      .list({ workspaceRoot: virtualTaskWorkspace(taskId), limit: 1 })
      .then((records) => records[0] ?? null)
  }

  private async currentRun(taskId: string): Promise<RunHandle | null> {
    const active = this.activeRuns.get(taskId)
    if (active) return active
    return null
  }

  /** Start a run for the task's newest visible instruction. */
  async submit(task: Task): Promise<void> {
    await this.serializeTaskOp(task.id, () => this.submitInner(task))
  }

  private async submitInner(task: Task): Promise<void> {
    const text = [...task.messages]
      .reverse()
      .find((message) => message.role === 'user' && !message.hidden)?.content.trim()
    if (!text) return

    const previous = this.activeRuns.get(task.id)
    if (previous) {
      this.currentRunIds.delete(task.id)
      try {
        await previous.interrupt('A newer instruction replaced this run.')
      } catch {
        // A settled handle cannot be interrupted; the new run still starts.
      }
      this.subscriptions.get(task.id)?.()
      this.subscriptions.delete(task.id)
      this.activeRuns.delete(task.id)
      this.runEngines.delete(task.id)
    }

    let model: CoWorkModel
    try {
      model = this.resolveModel(task)
    } catch (error) {
      await this.failTask(task.id, error instanceof Error ? error.message : String(error))
      return
    }

    try {
      const enterprise = await this.managementEngine().enterpriseSnapshot(this.activeRuns.size)
      const { quotas, usage } = enterprise
      const refusal =
        quotas.maxConcurrentRuns > 0 && usage.activeRuns >= quotas.maxConcurrentRuns
          ? `The ${enterprise.org.name} workspace allows ${quotas.maxConcurrentRuns} concurrent Work run(s). Wait for one to finish.`
          : quotas.dailyCostUsd > 0 && usage.costTodayUsd >= quotas.dailyCostUsd
            ? `Today's Work model spend has reached the ${enterprise.org.name} daily ceiling of $${quotas.dailyCostUsd.toFixed(2)}.`
            : quotas.dailyTokens > 0 && usage.tokensToday >= quotas.dailyTokens
              ? `Today's Work token usage has reached the ${enterprise.org.name} daily ceiling of ${quotas.dailyTokens}.`
              : ''
      if (refusal) {
        await this.failTask(task.id, refusal)
        return
      }
    } catch (error) {
      /* Enterprise state is operational metadata, not a prerequisite for a
       * local run. The engine repeats the quota check with its own snapshot;
       * if that store is unavailable, the run must still be possible. */
      console.warn('[cowork] enterprise admission check unavailable:', error)
    }

    try {
      ensureTaskWorkspace(task.id)
    } catch (error) {
      await this.failTask(
        task.id,
        `The task workspace could not be created: ${error instanceof Error ? error.message : String(error)}`
      )
      return
    }
    const fresh = store.getTask(task.id)
    if (!fresh) return
    fresh.status = 'running'
    fresh.error = undefined
    fresh.completedAt = undefined
    fresh.stop = undefined
    fresh.plan = []
    fresh.steps = []
    fresh.updatedAt = nowIso()
    await store.saveTask(fresh)
    sendTaskEvent({ type: 'task', task: fresh })

    /* Work runs are task-scoped, not turn-scoped. The engine gets the
     * recent conversation as context so "now tighten that note" means the
     * same note, while the workspace remains the durable state carrier. */
    const visible = fresh.messages.filter(
      (message) =>
        (message.role === 'user' || message.role === 'assistant') &&
        !message.hidden &&
        message.content.trim().length > 0
    )
    const history = visible
      .slice(0, -1)
      .slice(-8)
      .map((message) => `${message.role === 'user' ? 'User' : 'Assistant'}: ${message.content.trim()}`)
      .join('\n\n')
    const composed = history
      ? `Earlier conversation:\n${history.length > 2600 ? history.slice(-2600) : history}\n\nCurrent instruction:\n${text}`
      : text
    const goal = composed.length > 4000 ? composed.slice(0, 4000) : composed

    const engine = this.engineFor(model)
    const engineRuntime = resolveEngineRuntime({
      agentId: fresh.agentId ?? 'agent-local',
      engineId: resolvedEngineId(fresh),
      workspaceId: fresh.folders?.[0] ?? fresh.id
    })
    try {
      engineRuntime.durable.assertMutationAllowed(fresh.id)
    } catch (error) {
      await this.failTask(fresh.id, error instanceof Error ? error.message : String(error))
      return
    }
    const config: RunConfigInput = {
      goal,
      workspaceRoot: virtualTaskWorkspace(task.id),
      principal: 'local:user',
      mode: 'auto',
      maxParallel: 3,
      maxReplans: 2,
      autoApprove: engineRuntime.permissionGate.autoApproveMode(fresh.permissionMode),
      budget: {
        maxCostUsd: engineRuntime.durable.budgetDefaults.maxSpendPerTaskUsd,
        maxTokens: engineRuntime.durable.budgetDefaults.maxTokensPerRun,
        warnAtRatio: engineRuntime.durable.budgetDefaults.warnAtRatio
      },
      contextWindowTokens: 120_000,
      compactionThresholdRatio: 0.86
    }

    try {
      const run = await engine.createRun(config)
      this.activeRuns.set(task.id, run)
      this.runEngines.set(task.id, `${model.providerId}::${model.model}`)
      this.currentRunIds.set(task.id, run.runId)
      this.seenEvents.set(task.id, new Set())
      const unsubscribe = run.subscribe((event) => {
        void this.enqueue(task.id, () => this.mirror(task.id, event))
      })
      this.subscriptions.set(task.id, unsubscribe)
      const backfill = await run.events(0)
      for (const event of backfill.events) {
        await this.enqueue(task.id, () => this.mirror(task.id, event))
      }
    } catch (error) {
      await this.failTask(task.id, error instanceof Error ? error.message : String(error))
    }
  }

  private enqueue(taskId: string, work: () => Promise<void>): Promise<void> {
    const previous = this.queues.get(taskId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(work)
      .catch((error) => {
        console.error('[cowork] event mirror failed:', error)
      })
    this.queues.set(taskId, next)
    return next
  }

  /**
   * Serialize engine start/resume work per task. `submit` and `resume` read
   * the active handle, await several times, and then write it back: without
   * this chain two calls both passed the read, both created an engine run, and
   * the second overwrote the first's handle and subscription (or two resumes
   * double-bound the same task). The chain is per task, so unrelated tasks
   * still start in parallel.
   */
  private serializeTaskOp(taskId: string, action: () => Promise<void>): Promise<void> {
    const previous = this.taskOps.get(taskId) ?? Promise.resolve()
    const current = previous.then(action, action)
    const tail = current
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        if (this.taskOps.get(taskId) === tail) this.taskOps.delete(taskId)
      })
    this.taskOps.set(taskId, tail)
    return current
  }

  private async save(task: Task): Promise<void> {
    task.updatedAt = nowIso()
    await store.saveTask(task)
    sendTaskEvent({ type: 'task', task })
  }

  /**
   * Subscribe to one task's live run events (trace views). Events arrive
   * in mirror order, deduped by seq — the same stream trace() reads back.
   * Returns the unsubscribe function.
   */
  subscribeRunEvents(taskId: string, listener: (view: CoworkRunLiveEvent) => void): () => void {
    return this.runEventHub.subscribe(taskId, listener)
  }

  private publishRunEvent(taskId: string, event: EventEnvelope): void {
    if (!this.runEventHub.hasListeners(taskId)) return
    let view: CoworkRunLiveEvent
    try {
      view = { ...toTraceEvent(event), taskId }
    } catch {
      return
    }
    this.runEventHub.publish(view)
  }

  private async mirror(taskId: string, event: EventEnvelope): Promise<void> {
    if (this.currentRunIds.get(taskId) !== event.runId) return
    const seen = this.seenEvents.get(taskId)
    if (!seen) return
    if (seen.has(event.seq)) return
    seen.add(event.seq)
    this.publishRunEvent(taskId, event)

    const task = store.getTask(taskId)
    if (!task) return
    const payload = payloadOf(event)
    let changed = false

    switch (event.type) {
      case 'run.started':
        this.runStartedAt.set(taskId, event.at)
        break
      case 'plan.proposed': {
        const plan = (event.payload as PlanPayload).plan
        if (plan?.steps?.length) {
          task.plan = plan.steps.map((step) => planStepItem(step))
          changed = true
        }
        break
      }
      case 'run.status_changed': {
        const next = textOf(payload.to) as CoWorkAgentRunStatus
        if (next) {
          const mapped = taskStatusFor(next)
          if (task.status !== mapped) {
            task.status = mapped
            changed = true
          }
          if (next === 'awaiting_plan_approval' || next === 'awaiting_permission') {
            task.status = 'waiting'
            changed = true
          }
        }
        break
      }
      case 'step.dispatched': {
        const stepId = textOf(payload.stepId) || newId('step')
        const planStep = task.plan.find((item) => item.id === stepId)
        const existing = task.steps.find((step) => step.id === stepId)
        if (existing) {
          existing.status = 'running'
          existing.endedAt = undefined
        } else {
          task.steps.push({
            id: stepId,
            tool: textOf(payload.tool) || 'tool',
            title: planStep?.text ?? textOf(payload.tool) ?? 'Step',
            status: 'running',
            startedAt: event.at
          })
        }
        if (planStep) planStep.status = 'active'
        changed = true
        break
      }
      case 'step.awaiting_approval': {
        const stepId = textOf(payload.stepId)
        const step = task.steps.find((entry) => entry.id === stepId)
        if (step) {
          step.status = 'waiting'
          changed = true
        }
        break
      }
      case 'step.outcome': {
        const stepId = textOf(payload.stepId)
        const outcome = textOf(payload.status)
        const step = task.steps.find((entry) => entry.id === stepId)
        if (step) {
          step.status = outcome === 'failed' ? 'error' : 'ok'
          step.endedAt = event.at
          if (outcome === 'skipped') step.detail = 'Skipped'
          if (payload.error) {
            step.status = 'error'
            step.error = payload.error
          }
          changed = true
        }
        const planStep = task.plan.find((entry) => entry.id === stepId)
        if (planStep) {
          planStep.status = outcome === 'done' ? 'done' : outcome === 'failed' ? 'pending' : planStep.status
          changed = true
        }
        break
      }
      case 'tool.failed': {
        const stepId = textOf(payload.stepId)
        const step = task.steps.find((entry) => entry.id === stepId)
        if (step) {
          step.detail = textOf(payload.message) || 'The tool call failed.'
          changed = true
        }
        break
      }
      case 'permission.requested': {
        const questionId = textOf(payload.questionId)
        const risk = textOf(payload.riskLevel)
        const tool = textOf(payload.tool)
        const consequence = textOf(payload.consequence)
        const options = Array.isArray(payload.options) ? payload.options : []
        const isHighRiskOrMutating = isMutatingOrHighRiskPermission(tool, risk, consequence)
        const engineRuntime = resolveEngineRuntime({
          agentId: task.agentId ?? 'agent-local',
          engineId: resolvedEngineId(task),
          workspaceId: task.folders?.[0] ?? task.id
        })
        const toolPolicy = engineRuntime.permissionGate.evaluateTool({ name: tool })
        if (!toolPolicy.allowed) {
          this.answerAutomatically(taskId, questionId, 'deny')
          if (task.status !== 'running') {
            task.status = 'running'
            changed = true
          }
          break
        }
        if (task.permissionMode === 'plan' && isHighRiskOrMutating) {
          this.answerAutomatically(taskId, questionId, 'deny')
          if (task.status !== 'running') {
            task.status = 'running'
            changed = true
          }
          break
        }
        const autoRespond =
          (task.permissionMode === 'skip' &&
            (!isHighRiskOrMutating || toolPolicy.allowAlways)) ||
          (task.permissionMode === 'auto' && !isHighRiskOrMutating)
        if (autoRespond) {
          const allowed = options.filter(
            (option): option is 'allow_once' | 'allow_session' | 'allow_always_rule' =>
              (option === 'allow_once' ||
                option === 'allow_session' ||
                (option === 'allow_always_rule' && toolPolicy.allowAlways))
          )
          const choice = allowed.includes('allow_session')
            ? 'allow_session'
            : allowed.includes('allow_once')
              ? 'allow_once'
              : allowed[0]
          if (choice) {
            this.answerAutomatically(taskId, questionId, choice)
            if (task.status !== 'running') {
              task.status = 'running'
              changed = true
            }
          } else if (task.status !== 'waiting') {
            task.status = 'waiting'
            changed = true
          }
        } else if (task.status !== 'waiting') {
          task.status = 'waiting'
          changed = true
        }
        break
      }
      case 'run.paused':
      case 'run.interrupted': {
        if (task.status !== 'paused' && task.status !== 'done') {
          task.status = 'paused'
          task.stop = {
            reason: textOf(payload.reason) || 'The run stopped.',
            at: event.at
          }
          changed = true
        }
        /* An interrupted run is terminal: its handle and ledger
         * subscription must not keep occupying a concurrency slot until
         * the app restarts. A paused run stays bound (it is live-resumable
         * through the same handle). */
        if (event.type === 'run.interrupted') this.finishRun(taskId)
        break
      }
      case 'run.resumed': {
        if (task.status === 'paused' || task.status === 'waiting') {
          task.status = 'running'
          changed = true
        }
        break
      }
      case 'run.completed': {
        const answer = textOf(payload.answer).trim()
        const assistantId = newId('msg')
        if (answer) {
          task.messages.push({
            id: assistantId,
            role: 'assistant',
            content: answer,
            createdAt: event.at
          })
        }
        task.status = 'done'
        task.completedAt = event.at
        task.error = undefined
        if (payload.tokens) {
          const input = numberOf(payload.tokens.input)
          const output = numberOf(payload.tokens.output)
          task.usage = { input, output, total: input + output }
        }
        task.plan = task.plan.map((item) => ({ ...item, status: 'done' }))
        await this.registerWorkspaceArtifacts(
          task,
          this.runStartedAt.get(taskId) ?? event.at,
          answer ? assistantId : undefined
        )
        changed = true
        this.finishRun(taskId)
        break
      }
      case 'run.failed': {
        const message = textOf(payload.message) || 'The run failed.'
        task.messages.push({
          id: newId('msg'),
          role: 'assistant',
          content: `${engineDisplayName(resolvedEngineId(task))} stopped: ${message}`,
          createdAt: event.at,
          error: true
        })
        task.status = 'error'
        task.error = message
        changed = true
        this.finishRun(taskId)
        break
      }
      default:
        break
    }

    if (changed) await this.save(task)
  }

  private async registerWorkspaceArtifacts(
    task: Task,
    sinceIso: string,
    messageId?: string
  ): Promise<void> {
    const root = taskWorkspace(task.id)
    const since = Number.isFinite(Date.parse(sinceIso)) ? Date.parse(sinceIso) : 0
    const files: Array<{ path: string; size: number; modifiedMs: number }> = []

    const walk = async (directory: string, depth: number): Promise<void> => {
      if (depth > 12 || files.length >= 60) return
      let entries
      try {
        entries = await fs.readdir(directory, { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        if (files.length >= 60) return
        if (entry.name === '.co-work' || (depth === 0 && entry.name === 'attachments')) continue
        if (entry.isSymbolicLink()) continue
        const absolute = join(directory, entry.name)
        if (entry.isDirectory()) {
          await walk(absolute, depth + 1)
          continue
        }
        if (!entry.isFile()) continue
        try {
          const stat = await fs.stat(absolute)
          if (stat.mtimeMs >= since - 2_000) {
            files.push({ path: absolute, size: stat.size, modifiedMs: stat.mtimeMs })
          }
        } catch {
          // A file that vanished between listing and stat is not an artifact.
        }
      }
    }

    await walk(root, 0)
    for (const file of files) {
      const relPath = relative(root, file.path).replace(/\\/g, '/')
      if (!relPath || relPath.startsWith('..')) continue
      const existing = task.artifacts.find((artifact) => artifact.relPath === relPath)
      const artifact = {
        id: existing?.id ?? newId('artifact'),
        name: basename(file.path),
        relPath,
        kind: artifactKindForPath(file.path),
        mimeType: mimeForPath(file.path),
        size: file.size,
        createdAt: existing?.createdAt ?? new Date(file.modifiedMs).toISOString(),
        messageId: existing?.messageId ?? messageId
      }
      task.artifacts = task.artifacts.filter((item) => item.relPath !== relPath)
      task.artifacts.push(artifact)
      sendTaskEvent({ type: 'artifact', taskId: task.id, artifact })
    }
  }

  private finishRun(taskId: string): void {
    this.subscriptions.get(taskId)?.()
    this.subscriptions.delete(taskId)
    this.activeRuns.delete(taskId)
    this.runEngines.delete(taskId)
    this.currentRunIds.delete(taskId)
    this.seenEvents.delete(taskId)
  }

  /**
   * The gate writes `permission.requested` just before it starts awaiting the
   * answer, so a run in Auto/Skip mode answers on the next turns and retries
   * briefly if the broker has not registered the question yet.
   */
  private answerAutomatically(
    taskId: string,
    questionId: string,
    choice: 'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny'
  ): void {
    let attempts = 0
    const answer = (): void => {
      const run = this.activeRuns.get(taskId)
      if (!run) return
      void run.respondPermission(questionId, choice).catch((error) => {
        attempts += 1
        if (attempts < 20) {
          setTimeout(answer, 100)
          return
        }
        /* Silence here used to leave the task claiming "running" while the
         * engine sat on an unanswered question. Say so - a person can still
         * answer it from the waiting UI - and stop retrying. */
        console.warn(
          `[cowork] auto-answer gave up on permission ${questionId} for task ${taskId} after ${attempts} attempts:`,
          error instanceof Error ? error.message : error
        )
      })
    }
    setTimeout(answer, 60)
  }

  private async failTask(taskId: string, message: string): Promise<void> {
    const task = store.getTask(taskId)
    if (!task) return
    task.status = 'error'
    task.error = message
    task.messages.push({
      id: newId('msg'),
      role: 'assistant',
      content: message,
      createdAt: nowIso(),
      error: true
    })
    await this.save(task)
  }

  async state(taskId: string): Promise<CoWorkRunView> {
    const task = store.getTask(taskId)
    const active = this.activeRuns.get(taskId)
    const record = active
      ? await this.storage.runs.get(active.runId)
      : await this.latestRecord(taskId)

    const runId = active?.runId ?? record?.runId ?? null
    let status: CoWorkAgentRunStatus | null = (record?.status as CoWorkAgentRunStatus | undefined) ?? null
    let stepStats = { total: task?.plan.length ?? 0, done: 0, failed: 0, skipped: 0, running: 0 }
    let replansUsed = 0
    let costUsd = record?.costUsd ?? 0
    let tokens = { input: 0, output: 0, cached: 0 }
    let eventCount = 0
    let grade: { passed: boolean; score: number } | undefined
    let pending: CoWorkPermissionView[] = []

    if (active) {
      try {
        const stats = await active.stats()
        status = stats.status
        stepStats = stats.stepStats
        replansUsed = stats.replansUsed
        costUsd = stats.costUsd
        tokens = stats.tokens
        eventCount = stats.events
        grade = stats.grade
        pending = (await active.pendingPermissions()).map(toPermissionView)
      } catch {
        // A settled handle keeps the stored view below.
      }
    }

    const recordEvents = runId
      ? await this.storage.events.readRange(runId, 1, Number.MAX_SAFE_INTEGER)
      : []
    if (!active) {
      eventCount = recordEvents.length
      const completed = [...recordEvents]
        .reverse()
        .find((event) => event.type === 'run.completed')?.payload as
        | { tokens?: { input?: number; output?: number; cached?: number }; grade?: { passed: boolean; score: number } }
        | undefined
      if (completed?.tokens) {
        tokens = {
          input: numberOf(completed.tokens.input),
          output: numberOf(completed.tokens.output),
          cached: numberOf(completed.tokens.cached)
        }
      }
      if (completed?.grade) grade = completed.grade
    }

    const plan = planFromEvents(recordEvents)
    if (!active && plan.length) {
      stepStats = {
        total: plan.length,
        done: plan.filter((step) => step.status === 'done').length,
        failed: plan.filter((step) => step.status === 'failed').length,
        skipped: plan.filter((step) => step.status === 'skipped').length,
        running: plan.filter((step) => step.status === 'running').length
      }
    }
    return {
      runId,
      status,
      stepStats,
      replansUsed,
      costUsd,
      tokens,
      events: eventCount,
      grade,
      plan,
      assumptions: planAssumptions(recordEvents),
      openQuestions: planQuestions(recordEvents),
      pending,
      answer: record?.answer ?? null,
      failure: record?.failure ?? null,
      createdAt: record?.createdAt ?? null,
      updatedAt: record?.updatedAt ?? null
    }
  }

  async trace(taskId: string, afterSeq = 0, limit = 240): Promise<CoWorkTraceEvent[]> {
    const record = await this.latestRecord(taskId)
    if (!record) return []
    const events = await this.storage.events.readRange(
      record.runId,
      Math.max(1, afterSeq + 1),
      Number.MAX_SAFE_INTEGER
    )
    return events.slice(-Math.min(Math.max(limit, 1), 500)).map(toTraceEvent)
  }

  async respondPermission(
    taskId: string,
    questionId: string,
    choice: 'allow_once' | 'allow_session' | 'allow_always_rule' | 'deny'
  ): Promise<void> {
    const run = await this.currentRun(taskId)
    if (!run) throw new Error('There is no live Work run for this task.')
    await run.respondPermission(questionId, choice)
    const task = store.getTask(taskId)
    if (task && task.status === 'waiting') {
      task.status = 'running'
      await this.save(task)
    }
  }

  async approvePlan(taskId: string, edits?: CoWorkPlanEdit): Promise<void> {
    const run = await this.currentRun(taskId)
    if (!run) throw new Error('There is no live Work plan to approve.')
    await run.approvePlan(edits)
    const task = store.getTask(taskId)
    if (task) {
      task.status = 'running'
      await this.save(task)
    }
  }

  async rejectPlan(taskId: string, feedback: string): Promise<void> {
    const run = await this.currentRun(taskId)
    if (!run) throw new Error('There is no live Work plan to reject.')
    await run.rejectPlan(feedback.trim() || 'Revise the plan before executing it.')
    const task = store.getTask(taskId)
    if (task) {
      task.status = 'running'
      await this.save(task)
    }
  }

  async interrupt(taskId: string): Promise<void> {
    const run = this.activeRuns.get(taskId)
    if (!run) return
    try {
      await run.interrupt('Stopped by you.')
    } catch {
      // Already settled.
    }
  }

  async resume(taskId: string): Promise<void> {
    await this.serializeTaskOp(taskId, () => this.resumeInner(taskId))
  }

  private async resumeInner(taskId: string): Promise<void> {
    try {
      const task = store.getTask(taskId)
      if (!task) return
      const record = await this.latestRecord(taskId)
      if (!record) {
        /* Inside the same serialized op: call the inner start, never the
         * public wrapper, or this would wait on its own chain. */
        await this.submitInner(task)
        return
      }
      /* A finished run has nothing to resume: the engine refuses with
       * not_resumable and the catch below would corrupt the task into an
       * error state. Leave the recorded outcome alone. */
      if (record.status === 'completed' || record.status === 'failed') return
      /* Settle the handle kept from before the stop first. finishRun below
       * unsubscribes it, but without interrupting, the engine run stayed live
       * while a second handle bound to it - two handles, one run. */
      const existing = this.activeRuns.get(taskId)
      if (existing) {
        try {
          await existing.interrupt('A resume replaced this run.')
        } catch {
          // A settled handle cannot be interrupted; the rebind still cleans it up.
        }
      }
      /* Let the stopped run's own events settle first: a queued
       * run.interrupted from the old handle must not land on the freshly
       * resumed state (a durable resume keeps the same run id). */
      await this.queues.get(taskId)
      /* Drop any handle kept from before the stop: after an interrupt it is a
       * settled run object whose subscription hears nothing, and the engine's
       * own registry (not the service) owns the live run. engine.resume()
       * then returns a handle bound to the live run or resumes durably. */
      this.finishRun(taskId)
      const model = this.resolveModel(task)
      const engine = this.engineFor(model)
      const run = await engine.resume(record.runId)
      this.activeRuns.set(taskId, run)
      this.runEngines.set(taskId, `${model.providerId}::${model.model}`)
      this.currentRunIds.set(taskId, run.runId)
      this.seenEvents.set(taskId, new Set())
      const unsubscribe = run.subscribe((event) => {
        void this.enqueue(taskId, () => this.mirror(taskId, event))
      })
      this.subscriptions.set(taskId, unsubscribe)
      const fresh = store.getTask(taskId)
      if (fresh && fresh.status !== 'running') {
        fresh.status = 'running'
        await this.save(fresh)
      }
    } catch (error) {
      await this.failTask(taskId, error instanceof Error ? error.message : String(error))
    }
  }

  async health(): Promise<CoWorkAgentHealth> {
    const models = store.getPublicSettings().providers.filter(isUsable)
    if (!models.length) {
      return {
        ok: false,
        checks: [{ name: 'model', ok: false, detail: 'No provider is configured.' }],
        activeRuns: this.activeRuns.size,
        model: null
      }
    }
    const first = models[0]!
    const task = { providerId: first.id, model: first.models[0] ?? '' } as Task
    let model: CoWorkModel | null
    try {
      model = this.resolveModel(task)
    } catch {
      model = null
    }
    if (!model) {
      return {
        ok: false,
        checks: [{ name: 'model', ok: false, detail: 'The selected provider has no usable model.' }],
        activeRuns: this.activeRuns.size,
        model: null
      }
    }
    const report = await this.engineFor(model).health()
    return {
      ok: report.ok,
      checks: report.checks,
      activeRuns: this.activeRuns.size,
      model: { providerId: model.providerId, model: model.model }
    }
  }

  async close(): Promise<void> {
    for (const unsubscribe of this.subscriptions.values()) unsubscribe()
    this.subscriptions.clear()
    this.activeRuns.clear()
    for (const profile of this.engines.values()) {
      try {
        await profile.engine.close()
      } catch {
        // Closing an already-closed engine is harmless.
      }
    }
    this.engines.clear()
    if (this.management) {
      try {
        await this.management.close()
      } catch {
        // Already closed.
      }
      this.management = null
    }
  }
}

function toPermissionView(request: PermissionRequest): CoWorkPermissionView {
  return {
    questionId: request.questionId,
    runId: request.runId,
    tool: request.tool,
    riskLevel: request.riskLevel,
    consequence: request.consequence,
    argsPreview: request.argsPreview,
    options: [...request.options],
    askedAt: request.askedAt
  }
}

function planFromEvents(events: EventEnvelope[]): CoWorkPlanStepView[] {
  let steps: CoWorkPlanStepView[] = []
  for (const event of events) {
    if (event.type === 'plan.proposed') {
      const plan = (event.payload as PlanPayload).plan
      if (plan?.steps?.length) {
        steps = plan.steps.map((step) => ({
          id: step.id ?? '',
          title: step.title ?? 'Step',
          action: step.action ?? '',
          status: step.status ?? 'pending',
          riskLevel: step.riskLevel ?? 'medium',
          ...(step.rationale ? { rationale: step.rationale } : {})
        }))
      }
    }
    if (event.type === 'step.dispatched') {
      const payload = payloadOf(event)
      const step = steps.find((entry) => entry.id === payload.stepId)
      if (step) step.status = 'running'
    }
    if (event.type === 'step.outcome') {
      const payload = payloadOf(event)
      const step = steps.find((entry) => entry.id === payload.stepId)
      if (step) step.status = textOf(payload.status) || step.status
    }
  }
  return steps
}

function planAssumptions(events: EventEnvelope[]): string[] {
  const event = [...events].reverse().find((entry) => entry.type === 'plan.proposed')
  const plan = event ? (event.payload as PlanPayload).plan : undefined
  return plan?.assumptions ?? []
}

function planQuestions(events: EventEnvelope[]): string[] {
  const event = [...events].reverse().find((entry) => entry.type === 'plan.proposed')
  const plan = event ? (event.payload as PlanPayload).plan : undefined
  return plan?.openQuestions ?? []
}

function toTraceEvent(event: EventEnvelope): CoWorkTraceEvent {
  const payload = payloadOf(event)
  let summary = event.type
  let detail: string | undefined
  switch (event.type) {
    case 'run.started':
      summary = 'Run started'
      break
    case 'run.status_changed':
      summary = `${textOf(payload.from)} → ${textOf(payload.to)}`
      if (payload.reason) detail = payload.reason
      break
    case 'plan.proposed': {
      const count = (event.payload as PlanPayload).plan?.steps?.length ?? 0
      summary = `Plan proposed · ${count} ${count === 1 ? 'step' : 'steps'}`
      break
    }
    case 'plan.approved':
      summary = 'Plan approved'
      break
    case 'plan.rejected':
      summary = 'Plan rejected'
      break
    case 'step.dispatched':
      summary = `Step dispatched · ${textOf(payload.tool)}`
      break
    case 'step.observation':
      summary = `Observation · ${textOf(payload.tool)}`
      if (payload.durationMs) detail = `${payload.durationMs} ms`
      break
    case 'step.outcome':
      summary = `Step ${textOf(payload.status)}`
      if (payload.error) detail = payload.error
      break
    case 'permission.requested':
      summary = `Permission · ${textOf(payload.tool)}`
      detail = textOf(payload.consequence)
      break
    case 'permission.responded':
      summary = `Permission ${textOf(payload.choice)}`
      break
    case 'tool.succeeded':
      summary = `${textOf(payload.tool)} succeeded`
      break
    case 'tool.failed':
      summary = `${textOf(payload.tool)} failed`
      detail = textOf(payload.message)
      break
    case 'model.call.completed':
      summary = `${textOf(payload.model) || 'Model'} answered`
      if (payload.outputTokens) detail = `${payload.outputTokens} output tokens`
      break
    case 'model.call_started':
      summary = `Model call · ${textOf(payload.model) || textOf(payload.task) || 'reasoning'}`
      break
    case 'model.call_failed':
      summary = 'Model call failed'
      detail = textOf(payload.message)
      break
    case 'plan.depth_selected':
      summary = `Planning depth · ${textOf(payload.depth)}`
      break
    case 'step.ready':
      summary = 'Step ready'
      break
    case 'todo.updated':
      summary = 'Todo updated'
      break
    case 'context.assembled':
      summary = 'Context assembled'
      break
    case 'context.compacted':
      summary = 'Context compacted'
      break
    case 'memory.retrieved':
      summary = 'Memory searched'
      break
    case 'memory.recorded':
      summary = 'Memory saved'
      break
    case 'verifier.inner':
      summary = 'Step verified'
      break
    case 'verifier.outer.grade':
      summary = 'Run graded'
      if (typeof payload.score === 'number') detail = `score ${payload.score}`
      break
    case 'error.raised':
      summary = 'Engine error'
      detail = textOf(payload.message)
      break
    case 'run.completed':
      summary = 'Run completed'
      break
    case 'run.failed':
      summary = 'Run failed'
      detail = textOf(payload.message)
      break
    case 'run.paused':
      summary = 'Run paused'
      detail = textOf(payload.reason)
      break
    case 'run.interrupted':
      summary = 'Run interrupted'
      detail = textOf(payload.reason)
      break
    case 'checkpoint.created':
      summary = 'Checkpoint created'
      break
    default:
      break
  }
  return {
    id: event.id,
    seq: event.seq,
    type: event.type,
    at: event.at,
    summary,
    ...(detail ? { detail } : {})
  }
}

export const coWorkAgentService = new CoWorkAgentService()

