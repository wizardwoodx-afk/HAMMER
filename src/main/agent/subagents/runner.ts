import type {
  ChatMessage,
  SubagentPermissionSnapshot,
  SubagentResult,
  SubagentRun,
  SubagentStaffRole,
  SubagentTurn,
  TaskMode
} from '@shared/types'
import { sendTaskEvent } from '../../emitter'
import { store } from '../../store'
import { newId, nowIso, truncate } from '../../util'
import { taskWorkspace } from '../../paths'
import { engineForMode, modeForEngine, type EngineId } from '@shared/engines'
import { taskEngineId } from '../../engines/taskEngine'
import { engineWorkspaceRoots, workspaceSubjectsFromTasks } from '../../engines/workspace'
import { lifecycleHooks } from '../../services/lifecycleHooks'
import { streamCompletion } from '../providers'
import { Provider, resolveConfig } from '../../backend/provider'
import { directiveLedger } from '../../security/contentGuard'
import { captainActionIds, executeGovernedTool } from '../governed'
import type { AgentTool, ToolContext } from '../tools/types'
import type { ProviderToolCall, ProviderToolSpec, CompletionResult } from '../types'
import { SubagentRegistry } from './registry'
import { isMarkdownAgentId } from '../markdown'
import {
  getEnterpriseRoleDefinition,
  getRole,
  modeToolCategories,
  resolveToolCategories,
  type SubagentRoleDefinition
} from './roles'
import {
  HandoffGuardError,
  HandoffLedger,
  parseHandoff,
  parseReport
} from './guards'
import {
  inheritPermissions,
  narrowPermissionMode,
  type ParentPermissionSnapshot,
  type SubagentPermissionGrant
} from './permissions'

/** Default ceiling for one sub-agent provider call. */
export const DEFAULT_SUBAGENT_TIMEOUT_MS = 60_000
/** Turns kept for a resumed run: its founding instruction plus the newest turns. */
export const MAX_CONTEXT_TURNS = 12
/** Characters of a run's own transcript kept across resumes. */
export const MAX_CONTEXT_CHARS = 24_000

export interface RunSubagentInput {
  taskId: string
  role: SubagentStaffRole
  /**
   * A markdown-defined enterprise role id (see `src/main/agent/markdown`).
   * When set, its spec supplies the system prompt and tool scope; `role` is
   * still a valid app-staff id for the typed handoff contract.
   */
  markdownRole?: string
  /** A self-contained instruction. The parent conversation is NOT carried over. */
  instruction: string
  /** The engine the parent runs under; the compatibility mode is derived from it. */
  engineId?: EngineId
  /** Compatibility override. Ignored when `engineId` is present. */
  mode?: TaskMode
  timeoutMs?: number
  /** How deep this handoff sits in its delegation chain; 0 is the main agent's. */
  depth?: number
  /** The run that issued this handoff, when there is one. */
  parentRunId?: string | null
  /**
   * An extra ceiling on the tools this run may use, enforced by the grant
   * filter (never only stated in the prompt). Narrowing only: a run can never
   * get a tool outside its role, mode, inherited permission or this list.
   * Absent means no extra narrowing; an empty list means no tools.
   */
  allowedTools?: string[]
  /**
   * Whether this run may use the sub-agent switchboard's own tools
   * (`subagent_spawn` / `subagent_call` / `subagent_answer` /
   * `subagent_settle`). Off by default: a leaf run never delegates. A
   * coworker acting in its own right turns it on, and even
   * then the tools stay attenuated by `allowedTools`, by the parent's grant,
   * and by the switchboard's own depth/fan-out fences.
   */
  canDelegate?: boolean
  /**
   * The switchboard run this worker belongs to, when the switchboard hired
   * it. A spawn from this run is recorded as a child of it, so the depth
   * fence applies; absent means the run acts as a root in its own lane.
   */
  delegationParentRunId?: string | null
  /**
   * The parent's already-approved reach. Optional: when omitted the runner
   * derives it from the task. It is a ceiling, never a source of new access.
   */
  permissions?: ParentPermissionSnapshot
}

export interface ResumeSubagentInput {
  /** The run to continue. Its id, role and task stay the same. */
  runId: string
  /** The follow-up instruction. The run's own earlier turns are the context. */
  instruction: string
  /** The engine the parent runs under; the compatibility mode is derived from it. */
  engineId?: EngineId
  mode?: TaskMode
  timeoutMs?: number
  /** The parent's current reach; a resume can only narrow what it inherits. */
  permissions?: ParentPermissionSnapshot
}

export interface SubagentModelTarget {
  kind: 'anthropic' | 'openai' | 'compatible'
  apiKey: string
  baseUrl?: string
  model: string
}

export type SubagentRunErrorCode = 'run/unknown' | 'run/busy' | 'run/no-result'

/** A refusal about a run's lifecycle (unknown id, busy run), not about a handoff. */
export class SubagentRunError extends Error {
  readonly code: SubagentRunErrorCode

  constructor(code: SubagentRunErrorCode, message: string) {
    super(message)
    this.name = 'SubagentRunError'
    this.code = code
  }
}

/**
 * Resolve the same provider/model the main task uses. This is the one model
 * path for both modes: a sub-agent never brings its own client or credentials.
 *
 * The stored provider is the first choice, exactly as before. When the stored
 * settings cannot carry a call by themselves (no provider record, or no key
 * for a provider that needs one), the backend's own provider resolution
 * decides instead - the same function the main turn uses - so a session that
 * runs on an environment-configured provider can also run its sub-agents.
 * A stored key still only travels to the endpoint it was stored for.
 */
export function resolveSubagentModelTarget(taskId: string): SubagentModelTarget {
  const settings = store.getPublicSettings()
  const task = store.getTask(taskId)
  const providerId = task?.providerId || settings.defaultProviderId
  const stored = providerId ? store.getProvider(providerId) : undefined
  if (stored && !stored.enabled) {
    throw new Error(`The provider “${stored.name}” is disabled. Enable it in Settings.`)
  }
  const apiKey = stored ? store.getProviderSecret(stored.id) ?? '' : ''
  const model = task?.model || settings.defaultModel || stored?.models?.[0]

  /* The historical path: a stored provider with a model and a credential
   * (or a keyless local endpoint) resolves to itself. */
  if (stored && model && (apiKey || stored.kind === 'compatible')) {
    return {
      /* 'openai' demands a key downstream; a local server without one is
       * 'compatible', or every helper on it would be refused. */
      kind: stored.kind === 'anthropic' ? 'anthropic' : stored.baseUrl && apiKey ? 'openai' : 'compatible',
      apiKey,
      baseUrl: stored.baseUrl,
      model
    }
  }

  /* Otherwise ask the backend's one resolution. It knows the providers that
   * are configured outside the settings store (environment endpoints), which
   * the stored-only path above could never see. */
  const config = resolveConfig({
    ...(providerId ? { providerId } : {}),
    ...(stored?.baseUrl ? { baseUrl: stored.baseUrl } : {}),
    ...(apiKey ? { apiKey } : {}),
    ...(model ? { model } : {})
  })
  if (!config.model) throw new Error('Choose a model before delegating to a sub-agent.')
  const kind: SubagentModelTarget['kind'] =
    stored?.kind === 'anthropic' ? 'anthropic' : config.baseUrl ? 'openai' : 'compatible'
  if (!config.apiKey && kind !== 'compatible') {
    throw new Error(
      'Add an API key for this provider in Settings (or set the provider key in the environment) before delegating to a sub-agent.'
    )
  }
  return {
    kind,
    apiKey: config.apiKey,
    ...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
    model: config.model
  }
}

/**
 * The ordered provider targets for one sub-agent call: the resolved primary
 * first, then every other credentialed provider the main turn would fail over
 * to. Without this, a primary that answers "402 Insufficient credit balance"
 * kills every sub-agent instantly while the main agent keeps working on its
 * failover provider.
 *
 * The ordering is the backend `Provider`'s own `candidates()`, so the sub-agent
 * degrades through exactly the list the main turn does. Only endpoints that
 * carry a credential are failover targets; the primary keeps its historical
 * shape (a keyless local endpoint is still the primary).
 */
export function resolveSubagentModelTargets(taskId: string): SubagentModelTarget[] {
  const primary = resolveSubagentModelTarget(taskId)
  const targets: SubagentModelTarget[] = [primary]
  try {
    const settings = store.getPublicSettings()
    const task = store.getTask(taskId)
    const providerId = task?.providerId || settings.defaultProviderId
    const stored = providerId ? store.getProvider(providerId) : undefined
    const apiKey = stored ? store.getProviderSecret(stored.id) ?? '' : ''
    const provider = new Provider({
      ...(providerId ? { providerId } : {}),
      ...(stored?.baseUrl ? { baseUrl: stored.baseUrl } : {}),
      ...(apiKey ? { apiKey } : {}),
      model: primary.model
    })
    for (const candidate of provider.candidates()) {
      if (!candidate.baseUrl || !candidate.apiKey) continue
      const kind: SubagentModelTarget['kind'] =
        candidate.kind === 'anthropic' ? 'anthropic' : 'openai'
      const model = candidate.model || primary.model
      const duplicate = targets.some(
        (target) =>
          target.baseUrl === candidate.baseUrl &&
          target.model === model &&
          target.apiKey === candidate.apiKey
      )
      if (duplicate) continue
      targets.push({ kind, apiKey: candidate.apiKey, baseUrl: candidate.baseUrl, model })
    }
  } catch (error) {
    /* Failover is a resilience layer, never the reason a run cannot start:
       the primary target is already resolved and still used. */
    console.warn('[subagents] could not resolve provider failover candidates:', error)
  }
  return targets
}

/**
 * Turn a model's free-form answer into the compact report the main agent gets
 * back. Bounded by the role's token ceiling so a verbose answer cannot flood
 * the parent context.
 */
export function formatCompactResult(text: string, maxTokens: number): SubagentResult {
  const maxChars = Math.max(240, maxTokens * 4)
  const summaryCap = Math.min(600, Math.max(160, Math.floor(maxChars / 3)))
  const findingCap = Math.min(260, Math.max(80, Math.floor(maxChars / 6)))
  const clean = (line: string): string => line.replace(/^[\s>*#\-\d.)]+/, '').trim()
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (!lines.length) return { summary: 'Sub-agent returned no content.', findings: [] }

  const summary = clip(clean(lines[0]), summaryCap) || 'Sub-agent returned no content.'
  const findings = lines
    .slice(1)
    .map(clean)
    .filter(Boolean)
    .slice(0, 8)
    .map((finding) => clip(finding, findingCap))
  return { summary, findings }
}

function clip(value: string, max: number): string {
  const trimmed = value.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1).trimEnd()}…`
}

/**
 * Keep a run's own context bounded across resumes: the founding instruction is
 * always kept, then the newest turns, newest first, until the turn or character
 * budget is full. The newest turn is always kept because it is the follow-up
 * this call must answer. Older middle turns are dropped, never the parent's.
 */
export function boundRunContext(
  turns: readonly SubagentTurn[],
  maxTurns: number = MAX_CONTEXT_TURNS,
  maxChars: number = MAX_CONTEXT_CHARS
): SubagentTurn[] {
  const all = turns.map((turn) => ({ ...turn }))
  if (all.length <= 1 || maxTurns <= 1) return all.slice(0, 1)
  const first = all[0]
  const rest = all.slice(1)
  const newestFirst: SubagentTurn[] = []
  let chars = first.content.length
  for (let index = rest.length - 1; index >= 0; index -= 1) {
    const turn = rest[index]
    const isNewest = newestFirst.length === 0
    if (!isNewest && (newestFirst.length >= maxTurns - 1 || chars + turn.content.length > maxChars)) {
      break
    }
    newestFirst.push(turn)
    chars += turn.content.length
  }
  return [first, ...newestFirst.reverse()]
}

/** The assistant half of a turn: the compact report as plain text. */
function reportText(result: SubagentResult): string {
  return [result.summary, ...result.findings.map((finding, index) => `${index + 1}. ${finding}`)].join(
    '\n'
  )
}

function stoppedResult(): SubagentResult {
  return { summary: 'Sub-agent stopped before it reported.', findings: [] }
}

function failedResult(): SubagentResult {
  return { summary: 'Sub-agent could not complete.', findings: [] }
}

interface PreparedRun {
  run: SubagentRun
  mode: TaskMode
  /** The engine this run executes under (the run's, never re-derived later). */
  engineId: EngineId
  /** The role definition actually used: app staff or a markdown enterprise spec. */
  roleDefinition: SubagentRoleDefinition
  timeoutMs?: number
  permissions: SubagentPermissionGrant
  /** Tool names the caller claimed the parent holds; empty = no explicit
   *  tool ceiling beyond categories (the common runtime path). */
  claimedGrantedTools: readonly string[]
  /** The mandate's tool ceiling, when one was given (empty = no tools). */
  allowedTools?: readonly string[]
  /** Whether the switchboard's own tools may be granted to this run. */
  canDelegate: boolean
  /** The switchboard run this worker belongs to, when one hired it. */
  delegationParentRunId?: string
  resumed: boolean
}

/** Normalizes a narrowing tool list, keeping "absent" distinct from "empty". */
function narrowedToolList(value: readonly string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined
  return [...new Set(value.map((tool) => String(tool ?? '').trim()).filter(Boolean))]
}

export interface ResolvedRunRole {
  handoffRole: SubagentStaffRole
  roleDefinition: SubagentRoleDefinition
  markdownRole?: string
}

/**
 * Resolve a handoff to the role definition that must actually run. A markdown
 * enterprise id is filed under the `research` staff role for the typed handoff
 * contract, but its spec supplies the prompt and tool scope; the run records
 * both so old rail consumers still see a valid app role.
 */
export function resolveRunRole(input: Pick<RunSubagentInput, 'role' | 'markdownRole'>): ResolvedRunRole {
  if (input.markdownRole) {
    if (!isMarkdownAgentId(input.markdownRole)) {
      throw new Error(`Unknown markdown agent role: ${input.markdownRole}`)
    }
    return {
      handoffRole: 'research',
      roleDefinition: getEnterpriseRoleDefinition(input.markdownRole)!,
      markdownRole: input.markdownRole
    }
  }
  const requested = input.role as string
  if (isMarkdownAgentId(requested)) {
    return {
      handoffRole: 'research',
      roleDefinition: getEnterpriseRoleDefinition(requested)!,
      markdownRole: requested
    }
  }
  return { handoffRole: input.role, roleDefinition: getRole(requested) }
}

/**
 * The common sub-agent runner. One instance is shared by Home and Work;
 * the parent task's mode only gates which tool categories *could* be used.
 *
 * Sub-agents are READ-ONLY by default: the runner grants only read-sideEffect
 * tools inside the inherited ceiling, and every call crosses
 * executeGovernedTool (Nomos + receipts; steers refuse — a leaf has no human
 * surface). No sub-agent can write, run shell, control a browser/computer,
 * enumerate the vault, or delegate further through the ordinary tool family.
 * The one exception is explicit: a run started with `canDelegate` (a coworker
 * acting in its own right) may also use the switchboard's four `subagent_*`
 * tools, still attenuated by its mandate, its parent grant and the
 * switchboard's engine/depth/fan-out fences.
 *
 * A run is durable and resumable: its own turns are persisted with it, and
 * `resume` continues the same run id from those turns only. `start` launches a
 * run in the background and returns its record; `run` is start + wait.
 */
export class SubagentRunner {
  private readonly pending = new Map<string, Promise<SubagentResult>>()

  constructor(
    private readonly registry: SubagentRegistry,
    private readonly ledger: HandoffLedger = new HandoffLedger()
  ) {}

  /** The ledger the caps are enforced against; exposed for inspection and tests. */
  get handoffLedger(): HandoffLedger {
    return this.ledger
  }

  /**
   * Start a run and return its record immediately; the provider call continues
   * in the background. Status and result appear on the registry under the same
   * id, and `cancel` aborts the underlying call. A refusal (bad handoff, depth,
   * spend) throws before any run is recorded or provider is called.
   */
  start(input: RunSubagentInput): SubagentRun {
    const prepared = this.prepareFresh(input)
    void this.launch(prepared)
    return { ...prepared.run }
  }

  /** Delegate one bounded, isolated job and wait for its compact report. */
  async run(input: RunSubagentInput): Promise<SubagentResult> {
    const run = this.start(input)
    return this.wait(run.id)
  }

  /**
   * Continue an existing run by id with a follow-up instruction. The run keeps
   * its id, role and task; the provider sees only the run's own bounded turns,
   * never the parent conversation. An unknown id is refused before any call.
   */
  async resume(input: ResumeSubagentInput): Promise<SubagentResult> {
    const existing = (await this.registry.load(input.runId)) ?? undefined
    if (!existing) {
      throw new SubagentRunError('run/unknown', `No sub-agent run “${input.runId}” to resume.`)
    }
    const live =
      existing.status === 'running' &&
      (this.pending.has(existing.id) || this.registry.hasController(existing.id))
    if (live) {
      throw new SubagentRunError('run/busy', `Sub-agent run “${input.runId}” is still running.`)
    }
    if (existing.status === 'running') {
      // A record left running by a crash: nothing in this process is executing
      // it, so it is closed honestly before the resume continues the same id.
      existing.status = 'failed'
      existing.endedAt = nowIso()
      existing.error = 'The app stopped before this run reported.'
      this.registry.update(existing.id, {
        status: 'failed',
        endedAt: existing.endedAt,
        error: existing.error
      })
    }

    // A resume is a new handoff from the main agent, so it passes the same
    // typed door and the same depth/cycle/spend guards. The run id is not a
    // parent run id: the main agent is asking, not the sub-agent itself.
    const handoff = parseHandoff({
      taskId: existing.taskId,
      role: existing.role,
      instruction: input.instruction,
      depth: 0,
      parentRunId: null
    })
    this.ledger.admit(handoff)

    /* The engine decides the run's reach; the mode is only the compatibility
     * spelling the rest of the runner still passes around. */
    const engineId =
      input.engineId ??
      (input.mode ? engineForMode(input.mode) : taskEngineId(store.getTask(existing.taskId)))
    const mode: TaskMode = modeForEngine(engineId)
    const resolved = resolveRunRole({
      role: existing.role,
      markdownRole: existing.markdownRole
    })
    const permissions = this.resolvePermissions(
      existing.taskId,
      resolved.roleDefinition,
      mode,
      input.permissions
    )
    const at = nowIso()
    // Legacy runs (recorded before turns were persisted) still resume: their
    // founding instruction and last report are reconstructed, nothing else.
    const priorTurns: SubagentTurn[] = existing.turns ?? [
      { role: 'user', content: existing.instruction, at: existing.startedAt },
      ...(existing.result
        ? [
            {
              role: 'assistant' as const,
              content: reportText(existing.result),
              at: existing.endedAt ?? existing.startedAt
            }
          ]
        : [])
    ]
    const turns = boundRunContext([
      ...priorTurns,
      { role: 'user', content: handoff.instruction, at }
    ])
    const run: SubagentRun = {
      ...existing,
      instruction: handoff.instruction,
      status: 'running',
      endedAt: undefined,
      result: undefined,
      error: undefined,
      turns,
      permissions: toSnapshot(permissions)
    }
    return this.launch({
      run,
      roleDefinition: resolved.roleDefinition,
      mode,
      engineId,
      timeoutMs: input.timeoutMs,
      permissions,
      claimedGrantedTools: input.permissions?.grantedTools ?? existing.permissions?.grantedTools ?? [],
      canDelegate: false,
      resumed: true
    })
  }

  /** Await a started run's report by id; works while it runs and after it ends. */
  async wait(runId: string): Promise<SubagentResult> {
    const pending = this.pending.get(runId)
    if (pending) {
      const result = await pending
      await this.registry.flush()
      return result
    }
    const run = this.registry.get(runId) ?? (await this.registry.load(runId))
    if (!run) throw new SubagentRunError('run/unknown', `No sub-agent run “${runId}”.`)
    if (run.result) return run.result
    throw new SubagentRunError(
      'run/no-result',
      `Sub-agent run “${runId}” has no report (status: ${run.status}).`
    )
  }

  /** The typed door for a fresh run: validate, admit, and build the record. */
  private prepareFresh(input: RunSubagentInput): PreparedRun {
    // The typed door: free text that does not satisfy the handoff contract is
    // refused here, before a run is recorded and before any provider call.
    const resolved = resolveRunRole(input)
    const handoff = parseHandoff({
      taskId: input.taskId,
      role: resolved.handoffRole,
      instruction: input.instruction,
      depth: input.depth ?? 0,
      parentRunId: input.parentRunId ?? null
    })

    // Depth, cycle and spend are enforced by the router, not by the prompt.
    this.ledger.admit(handoff)

    /* Same rule as a resume: engine first, mode derived. */
    const engineId =
      input.engineId ??
      (input.mode ? engineForMode(input.mode) : taskEngineId(store.getTask(input.taskId)))
    const mode: TaskMode = modeForEngine(engineId)
    const permissions = this.resolvePermissions(
      input.taskId,
      resolved.roleDefinition,
      mode,
      input.permissions
    )
    const at = nowIso()
    const run: SubagentRun = {
      id: newId('subagent'),
      taskId: input.taskId,
      role: resolved.handoffRole,
      instruction: handoff.instruction,
      status: 'running',
      startedAt: at,
      // Fresh, isolated context: the run's own transcript starts with the
      // instruction. No parent messages, attachments or tool history exist here.
      turns: [{ role: 'user', content: handoff.instruction, at }],
      permissions: toSnapshot(permissions),
      ...(resolved.markdownRole ? { markdownRole: resolved.markdownRole } : {})
    }
    return {
      run,
      roleDefinition: resolved.roleDefinition,
      mode,
      engineId,
      timeoutMs: input.timeoutMs,
      permissions,
      claimedGrantedTools: input.permissions?.grantedTools ?? [],
      allowedTools: narrowedToolList(input.allowedTools),
      canDelegate: input.canDelegate === true,
      ...(typeof input.delegationParentRunId === 'string' && input.delegationParentRunId.trim()
        ? { delegationParentRunId: input.delegationParentRunId.trim() }
        : {}),
      resumed: false
    }
  }

  /**
   * The permission ceiling for one run: the parent task's mode, permission
   * mode and folder reach, narrowed by anything the caller claims. A caller can
   * make the ceiling smaller; it cannot make it larger than the task's.
   */
  private resolvePermissions(
    taskId: string,
    role: SubagentRoleDefinition,
    mode: TaskMode,
    claimed?: ParentPermissionSnapshot
  ): SubagentPermissionGrant {
    const task = store.getTask(taskId)
    const modeCategories = modeToolCategories(mode)
    const claimedCategories = claimed?.categories ?? modeCategories
    const taskFolders = task?.folders ?? []
    const claimedFolders = claimed?.folders
    const folders = claimedFolders
      ? claimedFolders.filter((folder) => taskFolders.includes(folder))
      : taskFolders
    const parent: ParentPermissionSnapshot = {
      // The task's own mode is the truth; a claimed mode may only narrow it.
      permissionMode: narrowPermissionMode(task?.permissionMode ?? 'manual', claimed?.permissionMode),
      categories: claimedCategories.filter((category) => modeCategories.includes(category)),
      grantedTools: [...(claimed?.grantedTools ?? [])],
      approvedGrants: [...(claimed?.approvedGrants ?? [])],
      folders
    }
    return inheritPermissions(parent, {
      categories: resolveToolCategories(role.id, mode),
      // This slice requests no executable tools. The inherited set is recorded
      // as the ceiling a later governed-tool slice will filter against.
      tools: []
    })
  }

  /** Record the run, register its abort controller, and execute it. */
  private launch(prepared: PreparedRun): Promise<SubagentResult> {
    const { run } = prepared
    this.registry.add(run)
    // A snapshot: the registry mutates the stored run on update, and a local
    // event listener must see the start event as it was, not a later state.
    sendTaskEvent({ type: 'subagent', run: { ...run } })

    const controller = new AbortController()
    this.registry.registerController(run.id, controller)
    const promise = this.execute(prepared, controller)
    this.pending.set(run.id, promise)
    void promise.then(
      () => this.pending.delete(run.id),
      () => this.pending.delete(run.id)
    )
    return promise
  }

  private async execute(
    prepared: PreparedRun,
    controller: AbortController
  ): Promise<SubagentResult> {
    const { run, mode } = prepared
    /* SubagentStart hook point: the run record exists and execution is
     * about to begin (fresh and resumed runs both cross execute()). The
     * dispatch starts here but is awaited only before the report returns
     * below, so hook I/O can never delay this run's own timeout arm or
     * provider sequencing; the service still bounds every hook. */
    const subagentStartHooks = lifecycleHooks
      .runHooks('SubagentStart', {
        taskId: run.taskId,
        runId: run.id,
        role: run.role,
        text: truncate(run.instruction, 2000)
      })
      .catch((error) => {
        console.warn('[subagents] SubagentStart hooks unavailable; continuing:', error)
      })
    const role = prepared.roleDefinition
    const allowedCategories = resolveToolCategories(role.id, mode)
    const permissions = prepared.permissions

    const timeoutMs = Math.max(1000, prepared.timeoutMs ?? DEFAULT_SUBAGENT_TIMEOUT_MS)
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    let status: SubagentRun['status'] = 'completed'
    let result: SubagentResult | undefined
    let error: string | undefined

    try {
      /* Governed read-only tools: the inherited snapshot is the ceiling, the
       * role+mode categories filter it, and every call still crosses
       * executeGovernedTool (Nomos gate + receipts), with steers refused —
       * a sub-agent has no human surface, so a steered call is denied, never
       * silently approved. Writes, shell, browser/computer control, vault
       * enumeration, delegation and human-approval tools are never granted.
       *
       * Grant resolution runs inside the guarded region: an exception here
       * (engine boundary, registry, store) used to escape execute() and leave
       * the run record 'running' forever with no reason while the
       * switchboard settled it as a bare failure. Now it becomes the run's
       * recorded error like any other start failure. */
      const granted = await resolveSubagentTools({
        runId: run.id,
        taskId: run.taskId,
        engineId: prepared.engineId,
        mode,
        categories: permissions.categories,
        parentGrantedTools: prepared.claimedGrantedTools,
        folders: permissions.folders,
        allowedTools: prepared.allowedTools,
        canDelegate: prepared.canDelegate,
        ...(prepared.delegationParentRunId
          ? { delegationParentRunId: prepared.delegationParentRunId }
          : {})
      })
      const grantedTools: ProviderToolSpec[] = granted.specs
      if (granted.names.length > 0) {
        this.registry.update(run.id, {
          permissions: { ...toSnapshot(permissions), grantedTools: granted.names }
        })
      }

      const system = [
        role.systemPrompt,
        '',
        'Tool policy for this run:',
        `  role tier: ${role.tier}`,
        `  markdown role: ${prepared.run.markdownRole ?? 'none'}`,
        `  parent mode: ${mode}`,
        `  role categories allowed by mode: ${allowedCategories.length ? allowedCategories.join(', ') : 'none'}`,
        `  parent permission mode: ${permissions.permissionMode}`,
        `  inherited tool grants: ${permissions.grantedTools.length ? permissions.grantedTools.join(', ') : 'none recorded'}`,
        `  categories withheld by the parent: ${permissions.withheldCategories.length ? permissions.withheldCategories.join(', ') : 'none'}`,
        grantedTools.length
          ? `  tools granted (${prepared.canDelegate ? 'governed, switchboard delegation included' : 'read-only, governed'}): ${grantedTools.map((t) => t.name).join(', ')}`
          : '  tools granted: none (read-only run)',
        `  handoff delegation: ${
          this.ledger.policy.maxDepth === 0
            ? 'leaf (this run cannot start another)'
            : `bounded to depth ${this.ledger.policy.maxDepth} (the handoff guards still apply)`
        }`,
        ...(prepared.canDelegate
          ? [
              '  switchboard delegation: the subagent_* tools are granted under the switchboard fences (engine, mandate, depth, fan-out); the "never delegate" line above does not apply to them'
            ]
          : []),
        ...(prepared.resumed
          ? ['  continuation: this run was resumed by id; the earlier turns are your own']
          : [])
      ].join('\n')

      // The run's own bounded transcript, and nothing else: no parent messages,
      // no attachments, no tool history. A resumed run continues itself.
      const messages: ChatMessage[] = (run.turns ?? []).map((turn) => ({
        id: newId('msg'),
        role: turn.role,
        content: turn.content,
        createdAt: turn.at
      }))

      /* Every provider call may fail over: the primary target first, then the
       * other credentialed providers the main turn would use. A refusal that
       * produced no output and is the endpoint's own answer (out of credit,
       * rate limited, server fault) moves to the next target; anything else
       * - or a stream that already emitted text - ends the run with the real
       * error instead of duplicating output. */
      const targets = resolveSubagentModelTargets(run.taskId)
      let streamed = ''
      const complete = async (tools: ProviderToolSpec[]): Promise<CompletionResult> => {
        let lastError: unknown
        for (const target of targets) {
          let produced = false
          streamed = ''
          try {
            return await streamCompletion({
              kind: target.kind,
              apiKey: target.apiKey,
              baseUrl: target.baseUrl,
              model: target.model,
              system,
              messages,
              tools,
              signal: controller.signal,
              onText: (delta: string) => {
                produced = true
                /* Bounded accumulation: a runaway stream must not grow
                 * main-process memory without limit (the report only needs
                 * the tail). */
                streamed = (streamed + delta).slice(-1_000_000)
              }
            })
          } catch (error) {
            lastError = error
            if (produced || controller.signal.aborted || !Provider.retriable(error)) throw error
            console.warn(
              `[subagents] provider ${target.baseUrl ?? target.kind} refused (${error instanceof Error ? error.message : String(error)}); trying the next credentialed provider`
            )
          }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError ?? 'provider failed'))
      }

      /* Tool loop: the model may call granted read-only tools; each call
       * crosses the governed path (schema parse -> Nomos gate -> receipts),
       * results return as tool messages, and the loop ends on a text answer
       * or at the role's turn ceiling. A still-pending tool desire at the
       * ceiling gets error results and one final text-only completion, so
       * the run always ends with a report-shaped answer. */
      let completion = await complete(grantedTools)
      this.ledger.charge(run.taskId, completion.usage)
      let toolRounds = 0
      while (
        completion.toolCalls?.length &&
        granted.ctx &&
        toolRounds < role.maxTurns &&
        !timedOut &&
        !controller.signal.aborted
      ) {
        toolRounds++
        messages.push({
          id: newId('msg'),
          role: 'assistant',
          content: completion.text,
          createdAt: nowIso(),
          toolCalls: completion.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments }))
        })
        for (const call of completion.toolCalls) {
          const content = await executeSubagentToolCall(granted, call, controller.signal)
          messages.push({
            id: newId('msg'),
            role: 'tool',
            content: truncate(content, 30_000),
            createdAt: nowIso(),
            toolCallId: call.id,
            name: call.name
          })
          if (timedOut || controller.signal.aborted) break
        }
        completion = await complete(grantedTools)
        this.ledger.charge(run.taskId, completion.usage)
      }
      if (completion.toolCalls?.length && (granted.ctx || toolRounds >= role.maxTurns)) {
        messages.push({
          id: newId('msg'),
          role: 'assistant',
          content: completion.text,
          createdAt: nowIso(),
          toolCalls: completion.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments }))
        })
        for (const call of completion.toolCalls) {
          messages.push({
            id: newId('msg'),
            role: 'tool',
            content: 'Error: sub-agent tool budget exhausted for this run. Answer from what you already have.',
            createdAt: nowIso(),
            toolCallId: call.id,
            name: call.name,
            error: true
          })
        }
        completion = await complete([])
        this.ledger.charge(run.taskId, completion.usage)
      }

      const cancelled = this.registry.get(run.id)?.status === 'cancelled'
      if (cancelled || (!timedOut && controller.signal.aborted)) {
        status = 'cancelled'
        result = stoppedResult()
      } else if (timedOut) {
        status = 'failed'
        error = `Sub-agent timed out after ${timeoutMs}ms.`
        result = failedResult()
      } else {
        // The report crosses back as a typed contract, not as free text.
        // (Usage was charged per completion above; a breach there aborts
        // this run cleanly via the catch and leaves the ledger breached.)
        result = parseReport(formatCompactResult(completion.text || streamed, role.maxTokens))
      }
    } catch (caught) {
      const cancelled = this.registry.get(run.id)?.status === 'cancelled'
      if (cancelled || (!timedOut && controller.signal.aborted)) {
        status = 'cancelled'
        result = stoppedResult()
      } else if (timedOut) {
        status = 'failed'
        error = `Sub-agent timed out after ${timeoutMs}ms.`
        result = failedResult()
      } else if (caught instanceof HandoffGuardError) {
        status = 'failed'
        error = caught.message
        result = { summary: 'Delegation stopped by a handoff guard.', findings: [] }
      } else {
        status = 'failed'
        error = caught instanceof Error ? caught.message : String(caught)
        result = failedResult()
      }
    } finally {
      clearTimeout(timeout)
      this.registry.releaseController(run.id)
      /* The run's content-guard escalations die with the run: without this
       * the ledger accumulates an entry per finished run for the life of
       * the process. A resume is a fresh handoff and re-earns its own. */
      directiveLedger.clearRun(run.id)
      // A cancel() that landed mid-call wins over whatever the provider did.
      const finalStatus: SubagentRun['status'] =
        this.registry.get(run.id)?.status === 'cancelled' ? 'cancelled' : status
      // Only a completed run leaves an assistant turn to continue from; a
      // stopped or failed one has no report worth carrying into a resume.
      const assistantTurn: SubagentTurn | undefined =
        finalStatus === 'completed' && result
          ? { role: 'assistant', content: reportText(result), at: nowIso() }
          : undefined
      const updated = this.registry.update(run.id, {
        status: finalStatus,
        endedAt: nowIso(),
        ...(result ? { result } : {}),
        ...(error ? { error } : {}),
        ...(assistantTurn
          ? { turns: boundRunContext([...(run.turns ?? []), assistantTurn]) }
          : {})
      })
      if (updated) sendTaskEvent({ type: 'subagent', run: updated })
    }

    await subagentStartHooks
    return result ?? failedResult()
  }
}

/* ── Governed read-only tool granting for sub-agent runs ────────────────── */

interface SubagentGrantedTools {
  specs: ProviderToolSpec[]
  names: string[]
  byName: Map<string, AgentTool>
  ctx: ToolContext | null
}

/** Never granted to a sub-agent, whatever its categories: delegation itself,
 *  human-facing questions/approvals, plan control, and whole tool families
 *  with effects beyond reading (vault enumeration, browser/computer
 *  control, routine management).
 *
 *  The named exclusions are tools whose declared sideEffect understates
 *  them — they read as `none`/`read` but change shared state:
 *  `rook_permission_mode` switches the kernel-wide permission regime,
 *  `request_capability` activates capability groups on the PARENT task,
 *  `promey_stream_agent_ui` addresses the user directly (a leaf never
 *  does), `work_discovery_propose` creates a user-facing work card, and
 *  `rsirals_acquire_task` acquires a task charter in shared state. The
 *  `cowork_` family is the parent kernel's own machinery (passport
 *  issuance, speed-dial attestations), and `stage_` is the browser stage —
 *  the read halves were reachable only because the filter keys on
 *  sideEffect, and together with `browser_` they are browser control a
 *  leaf does not get. */
const SUBAGENT_TOOL_EXCLUDED_NAMES = new Set([
  'delegate_to_subagent',
  'update_plan',
  'exit_plan_mode',
  'ask_user',
  'rook_ask_clarification',
  'promey_request_approval',
  'rook_permission_mode',
  'request_capability',
  'promey_stream_agent_ui',
  'work_discovery_propose',
  'rsirals_acquire_task'
])
const SUBAGENT_TOOL_EXCLUDED_PREFIXES = [
  'vault_',
  'browser_',
  'computer_',
  'autonomous_',
  'cowork_',
  'stage_'
]

function isWebToolName(name: string): boolean {
  return name.startsWith('web_') || name.startsWith('firecrawl_')
}

/**
 * The tools the switchboard itself is made of. They are the one write-shaped
 * family a delegating run may use: the switchboard re-applies the mandate,
 * the engine boundary, the depth/fan-out fences and the governed path on
 * every call, so granting the door never grants an unbounded effect. A leaf
 * run (`canDelegate` false) never sees them.
 */
const SUBAGENT_DELEGATION_TOOL_NAMES = new Set([
  'subagent_spawn',
  'subagent_call',
  'subagent_answer',
  'subagent_settle'
])

/**
 * The toolset one run may use: read-only builtin tools whose side effect is
 * read/none, never approval-gated ('always' tools cannot be answered by an
 * unattended leaf), filtered by the role+mode categories, the inherited
 * permission ceiling, and the family exclusions above. A run explicitly
 * allowed to delegate may additionally use the switchboard's own four tools,
 * still inside the mandate and parent ceilings. The registry is loaded lazily
 * (tools/index imports the subagent tool, which imports this runner - a
 * static cycle); any registry failure degrades to no tools, which is the
 * pre-existing prompt-only behaviour, never an error path.
 */
async function resolveSubagentTools(input: {
  runId: string
  taskId: string
  /** The engine this run executes under (immutable, inherited). */
  engineId?: EngineId
  mode: TaskMode
  categories: readonly string[]
  parentGrantedTools: readonly string[]
  folders: readonly string[]
  /** The mandate's tool ceiling; undefined = no extra narrowing. */
  allowedTools?: readonly string[]
  /** Whether the switchboard's own tools may be granted. */
  canDelegate?: boolean
  /** The switchboard run this worker belongs to, when one hired it. */
  delegationParentRunId?: string
}): Promise<SubagentGrantedTools> {
  const empty: SubagentGrantedTools = { specs: [], names: [], byName: new Map(), ctx: null }
  if (!input.categories.includes('read')) return empty
  const task = store.getTask(input.taskId)
  if (!task) return empty

  let allTools: AgentTool[]
  try {
    const { getBuiltinToolsForEngine } = await import('../tools/index')
    /* The run's engine decides the belt; the task only supplies its id when a
     * caller did not name one. A work coworker without a linked task must not
     * silently inherit the personal belt. */
    allTools = getBuiltinToolsForEngine(input.engineId ?? taskEngineId(task))
  } catch {
    return empty
  }

  const parentCeiling =
    input.parentGrantedTools.length > 0 ? new Set(input.parentGrantedTools) : null
  /* The mandate's list is an attenuation, not a hint: a tool it does not name
   * is never offered, whatever the role, mode or parent would grant. An empty
   * list is a deliberate "no tools", distinct from an absent one. */
  const mandateCeiling =
    input.allowedTools === undefined ? null : new Set(input.allowedTools)
  const hasWeb = input.categories.includes('web')
  const granted = allTools.filter((tool) => {
    const isDelegation = SUBAGENT_DELEGATION_TOOL_NAMES.has(tool.name)
    if (isDelegation) {
      if (input.canDelegate !== true) return false
    } else if (tool.sideEffect !== 'read' && tool.sideEffect !== 'none') {
      return false
    }
    if (tool.approval === 'always') return false
    if (SUBAGENT_TOOL_EXCLUDED_NAMES.has(tool.name)) return false
    if (SUBAGENT_TOOL_EXCLUDED_PREFIXES.some((p) => tool.name.startsWith(p))) return false
    if (!hasWeb && isWebToolName(tool.name)) return false
    if (parentCeiling && !parentCeiling.has(tool.name)) return false
    if (mandateCeiling && !mandateCeiling.has(tool.name)) return false
    return true
  })
  if (granted.length === 0) return empty

  const workspace =
    (input.folders.length > 0 ? input.folders[0] : undefined) ?? task.folders?.[0] ?? taskWorkspace(input.taskId)
  /* Narrowing is real: when the grant names folders, those folders ARE the
     roots. Unioning the task's full folder list back in (the old behaviour)
     silently undid the narrowing the grant was supposed to enforce. The engine
     boundary then drops anything a coworker of the other engine holds. */
  const grantedFolders =
    input.folders.length > 0
      ? [...new Set(input.folders)]
      : [...new Set([...(task.folders ?? []), workspace])]
  const roots = engineWorkspaceRoots(
    { id: task.id, engineId: taskEngineId(task), grantedFolders },
    { workspace, coworkers: workspaceSubjectsFromTasks(store.listAllTasks()) }
  )
  const ctx: ToolContext = {
    task,
    workspace,
    roots,
    readRoots: roots,
    browserScope: `subagent-${input.runId}`,
    actor: 'subagent',
    allowShell: false,
    durableRunId: input.runId,
    /* The exact grant, so a tool that delegates (the switchboard) can hand out
     * no more than this run holds. */
    grantedTools: granted.map((tool) => tool.name),
    ...(input.delegationParentRunId
      ? { delegationParentRunId: input.delegationParentRunId }
      : {}),
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }

  return {
    specs: granted.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    })),
    names: granted.map((tool) => tool.name),
    byName: new Map(granted.map((tool) => [tool.name, tool])),
    ctx
  }
}

/**
 * One governed tool call for a sub-agent run: schema-parse, then the full
 * governed path (Nomos gate + receipts). Steers refuse (no onSteer handler
 * → governed default denies) because a leaf run has no human surface; the
 * denial returns as tool content the model can reason about.
 */
async function executeSubagentToolCall(
  granted: SubagentGrantedTools,
  call: ProviderToolCall,
  signal?: AbortSignal
): Promise<string> {
  /* Stop responsiveness between calls: the runner's loop only learns about
   * a cancel/timeout between tool rounds, so without this a batch queued
   * behind a long call would still dispatch after the run was stopped. The
   * check runs again after the pre-dispatch gates below, which await. */
  if (signal?.aborted) {
    return `Error: sub-agent run was stopped before "${call.name}" could run.`
  }
  const tool = granted.byName.get(call.name)
  if (!tool || !granted.ctx) {
    return `Error: tool "${call.name}" is not granted to this sub-agent run.`
  }
  let parsedArgs: unknown = call.arguments
  if (tool.schema) {
    const parsed = tool.schema.safeParse(call.arguments)
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`)
        .join('; ')
      return `Error: invalid arguments for ${tool.name}: ${issues}`
    }
    parsedArgs = parsed.data
  }
  const task = granted.ctx.task
  const runKey = `subagent:${granted.ctx.durableRunId ?? task.id}`

  /* Seam parity with the Captain dispatch path (agent/runtime.ts): a leaf
     run crosses the SAME pre-dispatch gates before the governed effect —
     Policy Gateway verdict (fail-closed, consumed against this run's own
     budget), Agent Authority kill switch + registered-agent check,
     sensitivity egress block for outbound shapes, and rewind
     classification for never-approval tools. Recording (step journal,
     flight timeline) wraps the effect observationally. A leaf has no
     human surface, so require_approval from any gate is a refusal
     returned as tool content, never a silent pass. */
  try {
    const systems = await import('../../services/agentSystems')
    const decision = systems.policyGateway.evaluate(
      { tool: tool.name, args: call.arguments, agentId: 'subagent', risk: tool.risk, sideEffect: tool.sideEffect },
      runKey
    )
    if (decision.verdict !== 'allow') {
      return `Error: Policy Gateway ${decision.verdict === 'deny' ? 'denied' : 'requires approval for'} ${tool.name}: ${decision.reason}. Sub-agents cannot escalate; choose a narrower approach.`
    }
    const kill = systems.agentAuthority.isKillSwitchActive()
    if (kill.active) {
      return `Error: the Agent Authority kill switch is active${kill.reason ? `: ${kill.reason}` : ''}; sub-agent tool "${tool.name}" refused.`
    }
    if (systems.agentAuthority.getIdentity('subagent')) {
      const auth = systems.agentAuthority.check({ agentId: 'subagent', tool: tool.name })
      if (auth.verdict !== 'allow') {
        return `Error: Agent Authority ${auth.verdict === 'deny' ? 'denied' : 'requires approval for'} ${tool.name}: ${auth.reason}.`
      }
    }
    if (/^(web_|browser_|fetch|send_|stage_|run_command)/.test(tool.name)) {
      const sensitivity = systems.sensitivityRouter.decide(JSON.stringify(call.arguments ?? ''), {
        localAvailable: true
      })
      if (
        sensitivity.tier === 'S3' &&
        (sensitivity.categories.includes('credential') || sensitivity.categories.includes('financial'))
      ) {
        return `Error: sensitivity routing blocked ${tool.name}: ${sensitivity.explanation}`
      }
    }
    const classification = systems.rewindGuard.classify({
      tool: tool.name,
      args: call.arguments,
      sideEffect: tool.sideEffect,
      risk: tool.risk
    })
    if (classification.gate === 'approve' && tool.approval === 'never' && tool.sideEffect !== 'none') {
      return `Error: rewind classification marks ${tool.name} irreversible and it never asks for approval, so a sub-agent cannot run it unchecked: ${classification.reason}`
    }
    try {
      systems.rewindGuard.record(task.id, {
        tool: tool.name,
        args: call.arguments,
        sideEffect: tool.sideEffect,
        risk: tool.risk
      })
      systems.flightRecorder.record({
        kind: 'tool',
        name: tool.name,
        taskId: task.id,
        runId: runKey,
        status: 'started',
        detail: `subagent rewind=${classification.reversibility} gate=${classification.gate}`
      })
    } catch {
      /* recording is observational; the gates above already decided */
    }
  } catch (error) {
    return `Error: sub-agent guard checks unavailable, refusing ${tool.name} (fail-closed): ${error instanceof Error ? error.message : String(error)}`
  }

  if (signal?.aborted) {
    return `Error: sub-agent run was stopped while "${tool.name}" was being checked; it did not run.`
  }

  const journalRunId = granted.ctx.durableRunId ?? task.id
  /* Shape a completed journal record's stored result back into the text
     this seam returns. complete() below stores { isError, content }
     (content sliced to 2000 chars); oversized results store a
     { truncated, preview } pair. Anything else cannot be faithfully
     replayed as tool content, so it yields null and execution proceeds. */
  const recordedContent = (result: unknown): { content: string; isError: boolean } | null => {
    if (typeof result === 'string') return { content: result, isError: false }
    if (result === null || typeof result !== 'object') return null
    const recorded = result as {
      content?: unknown
      isError?: unknown
      truncated?: unknown
      preview?: unknown
    }
    if (typeof recorded.content === 'string') {
      return { content: recorded.content, isError: Boolean(recorded.isError) }
    }
    if (recorded.truncated === true && typeof recorded.preview === 'string') {
      return { content: recorded.preview, isError: Boolean(recorded.isError) }
    }
    return null
  }
  let journalBegin: { status: string; result?: unknown } | null = null
  try {
    const systems = await import('../../services/agentSystems')
    /* The idempotency key is minted from the same raw arguments this
       journal begin records (hashStepInput canonicalizes key order), so an
       identical completed step in this task replays instead of re-running.
       This seam previously began with no key at all, so no completed
       record could ever match. */
    journalBegin =
      (await systems.stepJournal
        .begin(task.id, journalRunId, call.id, 'tool', tool.name, {
          idempotencyKey: systems.stepIdempotencyKey([
            task.id,
            tool.name,
            systems.hashStepInput(call.arguments)
          ]),
          input: call.arguments
        })
        .catch(() => undefined)) ?? null
  } catch {
    /* journal is observational */
  }
  /* Replay short-circuit: begin() returns the already-completed record
     (flipped to 'skipped', nothing appended) when this key completed
     earlier in the task. Only a completed record short-circuits — a
     started-but-not-completed record returns 'started' and execution
     proceeds, because the crashed attempt may not have run its effect.
     A journal failure leaves journalBegin null and likewise proceeds
     exactly as before. The recorded content returns as this tool call's
     result, and no second complete() is recorded for it. */
  const replayResult =
    journalBegin?.status === 'skipped' ? recordedContent(journalBegin.result) : null
  if (replayResult) {
    try {
      const systems = await import('../../services/agentSystems')
      systems.flightRecorder.record({
        kind: 'tool',
        name: tool.name,
        taskId: task.id,
        runId: runKey,
        status: replayResult.isError ? 'failed' : 'completed',
        detail: 'replayed completed step journal record'
      })
    } catch {
      /* recording is observational */
    }
    return replayResult.content
  }
  const result = await executeGovernedTool({
    tool,
    args: parsedArgs,
    rawArgs: call.arguments,
    ctx: { ...granted.ctx, callId: call.id },
    ids: { ...captainActionIds(task.id, granted.ctx.durableRunId ?? task.id), agentId: 'subagent' },
    permissionMode: task.permissionMode,
    agentRole: task.agentRole,
    governanceSettings: store.getPublicSettings().governance,
    workspaceRoots: granted.ctx.roots
  })
  try {
    const systems = await import('../../services/agentSystems')
    await systems.stepJournal
      .complete(task.id, journalRunId, call.id, {
        isError: result.isError,
        content: typeof result.content === 'string' ? result.content.slice(0, 2000) : undefined
      })
      .catch(() => undefined)
    systems.flightRecorder.record({
      kind: 'tool',
      name: tool.name,
      taskId: task.id,
      runId: runKey,
      status: result.isError ? 'failed' : 'completed'
    })
  } catch {
    /* recording is observational */
  }
  return result.content
}

function toSnapshot(grant: SubagentPermissionGrant): SubagentPermissionSnapshot {
  return {
    permissionMode: grant.permissionMode,
    categories: [...grant.categories],
    grantedTools: [...grant.grantedTools],
    inheritedGrants: grant.inheritedGrants.map((item) => ({ ...item })),
    folders: [...grant.folders],
    withheldCategories: [...grant.withheldCategories]
  }
}
