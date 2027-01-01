import { join } from 'node:path'
import type { ModelMessage, ToolSpec } from './core/types'
import { runImpulseTurn } from './impulse'
import type { Provider, ProviderToolSpec, WireMessage } from './provider'
import type { BackendStore } from './store'
import { ToolRuntime, isIntegrationToolName, type ToolPermissions } from './tools'

/**
 * Agent runtime: a tool-calling loop on top of the provider with per-run token
 * accounting.
 */

export interface RunnerUsage {
  prompt: number
  completion: number
  total: number
  calls: number
}

export interface RunnerIntegrations {
  marketplace?: { context?: () => string }
  connectors?: {
    connected: boolean
    toolDefinitions(input: { limit?: number }): Promise<ProviderToolSpec[]>
    execute(input: { tool: string; args: Record<string, unknown> }): Promise<unknown>
  }
  computer?: {
    enabled: boolean
    invoke(name: string, args: Record<string, unknown>): Promise<unknown>
    definitions?(): ProviderToolSpec[]
  }
  uitars?: {
    enabled: boolean
    run(input: { instruction: string; maxSteps?: number }): Promise<unknown>
  }
  mcp?: {
    listTools(): Promise<
      Array<{
        id?: string
        name?: string
        description?: string
        serverName?: string
        schema?: Record<string, unknown>
        error?: string
      }>
    >
    callTool(id: string, args: Record<string, unknown>): Promise<unknown>
  }
  permissions?: {
    ask(request: {
      tool?: string
      args?: unknown
      session?: unknown
    }): Promise<{ allowed: boolean; reason?: string }>
  }
  work?: {
    connected(): boolean
    tools(): ProviderToolSpec[]
    run(name: string, args: Record<string, unknown>): Promise<unknown>
  }
  externalAgent?: { agent(prompt: string): Promise<unknown> }
}

export interface RunnerSettings {
  systemPrompt: string
  permissions: ToolPermissions
  sandbox: boolean
  memoryEnabled: boolean
  maxIterations: number
  maxOutputTokens: number
  temperature: number
  tier: string
  tierConfig: Record<string, Partial<ToolSpec> & { thinking?: boolean; effort?: string | null }>
  [key: string]: unknown
}

export interface RunnerSession {
  id: string
  title: string
}

export interface RunnerOptions {
  provider: Provider
  store: BackendStore
  emit: (event: string, payload: unknown) => void
  settings: RunnerSettings
  workspace: string
  integrations?: RunnerIntegrations
}

export interface RunResult {
  text: string
  usage: RunnerUsage
  apiCallCount?: number
  toolCalls?: number
  stopReason?: string
  review?: { memory: boolean; skills: boolean }
  stopped?: boolean
}

export interface ResolvedAgent {
  id: string
  name: string
  prompt: string
  tools: string[] | null
  readOnly?: boolean
}

/** One teammate registry row, narrowed to the identity the runner needs. */
interface SelectedTeammate {
  id: string
  name: string
  instructions: string
}

/**
 * Ids that name the app's own default agent rather than a specific coworker:
 * the local primary the session surfaces send (`agent-local`) and the backend
 * orchestrator ids. A run carrying one of these displays the registry's
 * primary teammate, so that is the coworker its prompt speaks as.
 */
const DEFAULT_AGENT_IDS = new Set(['agent-local', 'knight', 'selfimpulse', 'impulse'])

/**
 * Where one dispatched tool call runs: the session it belongs to, the agent that
 * asked for it, and the tool runtime holding the permission rules. All optional
 * so a caller with no turn context (a test, a one-shot call) still goes through
 * the same gated router.
 */
export interface DispatchContext {
  session?: RunnerSession
  agentId?: string
  runtime?: ToolRuntime
}

export class AgentRunner {
  private readonly provider: Provider
  private readonly store: BackendStore
  private readonly emit: (event: string, payload: unknown) => void
  settings: RunnerSettings
  workspace: string
  private readonly integrations: RunnerIntegrations
  /** session id -> abort controller, so a running turn can be stopped. */
  private readonly aborts = new Map<string, AbortController>()
  /** Monotonic count of dispatched tool calls; used to decide whether a
   *  failed ImpulseCore turn may safely fall back to the legacy loop. */
  private toolDispatchCount = 0

  constructor(options: RunnerOptions) {
    this.provider = options.provider
    this.store = options.store
    this.emit = options.emit
    this.settings = options.settings
    this.workspace = options.workspace
    this.integrations = options.integrations ?? {}
  }

  stop(sessionId: string): void {
    const controller = this.aborts.get(sessionId)
    if (controller) controller.abort()
  }

  async run(input: {
    session: RunnerSession
    agentId?: string
    userMessage: string
    opts?: { isolate?: boolean; history?: unknown[] }
  }): Promise<RunResult> {
    const opts = input.opts ?? {}
    const controller = new AbortController()
    this.aborts.set(input.session.id, controller)

    const agent = await this.resolveRunAgent(input.agentId)

    const runtime = this.makeRuntime(input.session.id)

    /* Release THIS run's abort entry (never a newer run's): the legacy
     * loop's finally below only covers the fallback path — the ImpulseCore
     * return used to skip it entirely, leaking one entry per session and
     * letting a second run's stop() be overwritten/deleted wrongly. */
    const releaseAbort = (): void => {
      if (this.aborts.get(input.session.id) === controller) {
        this.aborts.delete(input.session.id)
      }
    }

    // The ImpulseCore core is the default engine; the legacy loop stays as a fallback.
    const dispatchCountBeforeCore = this.toolDispatchCount
    try {
      const result = await this.runWithImpulseCore({
        session: input.session,
        agent,
        runtime,
        userMessage: input.userMessage,
        opts,
        controller
      })
      releaseAbort()
      return result
    } catch (error) {
      if (this.toolDispatchCount > dispatchCountBeforeCore) {
        /* Tools already ran in this turn. Falling back would re-execute the
         * whole turn from the original user message — duplicating real
         * side effects with no compensation. Fail the turn instead. */
        releaseAbort()
        this.emit('agent:error', {
          sessionId: input.session.id,
          agentId: agent.id,
          error: `ImpulseCore core failed after tool calls had already run; not falling back (would duplicate side effects): ${error}`
        })
        return {
          text: '',
          usage: { prompt: 0, completion: 0, total: 0, calls: 0 },
          stopReason: 'error'
        }
      }
      this.emit('agent:error', {
        sessionId: input.session.id,
        agentId: agent.id,
        error: `ImpulseCore core failed, falling back: ${error}`
      })
    }

    const messages: WireMessage[] = []
    const system = this.buildSystemPrompt(agent)
    if (system) messages.push({ role: 'system', content: system })

    if (!opts.isolate) {
      const history = this.store.messages
        .all()
        .filter((message) => message.sessionId === input.session.id)
      for (const message of history) {
        if (message.role === 'user' || message.role === 'assistant') {
          messages.push({ role: message.role, content: message.content })
        }
      }
    }
    if (input.userMessage) messages.push({ role: 'user', content: input.userMessage })

    const toolSet = await this.buildToolSet(agent, runtime)
    const tools = [
      ...toolSet.roleTools,
      ...toolSet.connectorsTools,
      ...toolSet.computerTools,
      ...toolSet.groundedActionsTools,
      ...toolSet.workTools,
      ...toolSet.mcpTools,
      ...toolSet.externalAgentTools
    ]

    const usage: RunnerUsage = { prompt: 0, completion: 0, total: 0, calls: 0 }
    const maxIterations = this.settings.maxIterations || 12
    let finalText = ''

    try {
      for (let iteration = 0; iteration < maxIterations; iteration++) {
        let text = ''
        const pendingCalls = new Map<
          number,
          { index: number; id: string; name: string; args: string }
        >()

        for await (const event of this.provider.stream(messages, {
          tools,
          temperature: this.settings.temperature,
          maxTokens: Math.min(this.settings.maxOutputTokens || 4096, 8192),
          signal: controller.signal
        })) {
          if (event.type === 'text') {
            text += event.delta
            this.emit('agent:delta', {
              sessionId: input.session.id,
              agentId: agent.id,
              delta: event.delta
            })
          } else if (event.type === 'tool_delta') {
            const record = pendingCalls.get(event.index) ?? {
              index: event.index,
              id: '',
              name: '',
              args: ''
            }
            record.args += event.args
            pendingCalls.set(event.index, record)
          } else if (event.type === 'tool_call') {
            pendingCalls.set(event.index, {
              index: event.index,
              id: event.id,
              name: event.name,
              args: event.args
            })
          } else if (event.type === 'usage' && event.usage) {
            usage.prompt += event.usage.prompt_tokens || 0
            usage.completion += event.usage.completion_tokens || 0
            usage.total += event.usage.total_tokens || 0
            usage.calls += 1
          }
        }

        if (text.trim()) {
          messages.push({ role: 'assistant', content: text })
          finalText = text
        }

        if (pendingCalls.size === 0) break

        const calls = [...pendingCalls.values()].filter((call) => call.name)
        /* One fallback id per call, shared by the assistant row and the tool
         * result: two different fallbacks would orphan a result from its call. */
        const callIds = calls.map((call, index) => call.id || `call_${index}`)
        messages.push({
          role: 'assistant',
          content: text || null,
          tool_calls: calls.map((call, index) => ({
            id: callIds[index],
            type: 'function' as const,
            function: { name: call.name, arguments: call.args || '{}' }
          }))
        })

        for (const [index, call] of calls.entries()) {
          let args: Record<string, unknown> = {}
          try {
            args = JSON.parse(call.args || '{}') as Record<string, unknown>
          } catch {
            args = {}
          }
          this.emit('agent:status', {
            sessionId: input.session.id,
            agentId: agent.id,
            status: 'tool',
            tool: call.name
          })

          // One router for both engines, so the integration gate below is the
          // only place a connector, a desktop click, a grounded run or an MCP
          // tool can be reached from.
          const result = await this.dispatch(call.name, args, {
            session: input.session,
            agentId: agent.id,
            runtime
          })

          if (result?.finished) {
            finalText = (result.summary as string) || finalText
          }

          messages.push({
            role: 'tool',
            tool_call_id: callIds[index],
            content: JSON.stringify(result).slice(0, 12000)
          })

          if (result?.finished) {
            this.emit('agent:done', {
              sessionId: input.session.id,
              agentId: agent.id,
              usage,
              summary: finalText
            })
            this.recordUsage(input.session, agent, usage)
            return { text: finalText, usage }
          }
        }
      }

      this.emit('agent:done', {
        sessionId: input.session.id,
        agentId: agent.id,
        usage,
        summary: finalText
      })
      this.recordUsage(input.session, agent, usage)
      return { text: finalText, usage }
    } catch (error) {
      if (controller.signal.aborted) {
        this.emit('agent:stopped', { sessionId: input.session.id, agentId: agent.id })
        return { text: finalText, usage, stopped: true }
      }
      const message = error instanceof Error ? error.message : String(error)
      this.emit('agent:error', {
        sessionId: input.session.id,
        agentId: agent.id,
        error: message
      })
      throw error
    } finally {
      /* Conditional: only delete if the entry is still this run's
       * controller (a concurrent run for the same session owns it now). */
      if (this.aborts.get(input.session.id) === controller) {
        this.aborts.delete(input.session.id)
      }
    }
  }

  /** The tool runtime for one turn: the settings' rules, sandbox, and a real ask. */
  private makeRuntime(sessionId: string): ToolRuntime {
    return new ToolRuntime({
      workspace: this.workspace,
      permissions: this.settings.permissions,
      sandbox: this.settings.sandbox !== false,
      // "ask" really asks: the renderer is prompted, and an unanswered prompt
      // is a refusal rather than a silent yes.
      onAsk: async (name: string) => {
        const answer = await this.integrations.permissions?.ask({
          tool: name,
          args: { __session: sessionId }
        })
        return Boolean(answer?.allowed)
      }
    })
  }

  /**
   * The integration gate. `mcp_*`, `connectors_*`, `computer_*` and
   * `grounded_actions` perform a real external action — a desktop click, a write
   * through somebody's account, a call on an MCP server — and none of them is in
   * the workspace the sandbox confines, so an unlisted name is refused here rather
   * than run. The rules are the tool runtime's, which means a `deny`, an `allow`
   * and an `ask` (answered, or unanswered and therefore a no) all behave exactly
   * as they do for `run_command`.
   *
   * Returns the tool-shaped refusal when the call must not run, or `undefined`
   * when the name is not on the integration surface or the rules allow it.
   */
  private async guardIntegration(
    name: string,
    args: Record<string, unknown>,
    runtime: ToolRuntime,
    sessionId: string,
    agentId: string
  ): Promise<Record<string, unknown> | undefined> {
    if (!isIntegrationToolName(name)) return undefined
    if (await runtime.allowed(name)) return undefined
    const result: Record<string, unknown> = {
      ok: false,
      error: `Tool "${name}" is blocked by the permission rules.`
    }
    // The same channel every other tool call is audited on, with the outcome the
    // governance vocabulary already uses for a refusal.
    this.emit('agent:tool', {
      sessionId,
      agentId,
      tool: name,
      args,
      result,
      outcome: 'denied'
    })
    return result
  }

  /**
   * Runs one tool call. Both engines route through here — the legacy loop and the
   * ImpulseCore tool port — so there is a single dispatch point to gate, and a
   * tool name cannot reach an integration by taking the other path.
   */
  async dispatch(
    name: string,
    args: Record<string, unknown> = {},
    ctx: DispatchContext = {}
  ): Promise<Record<string, unknown>> {
    this.toolDispatchCount++
    const session = ctx.session ?? { id: 'backend', title: name }
    const agentId = ctx.agentId ?? 'selfimpulse'
    const runtime = ctx.runtime ?? this.makeRuntime(session.id)
    const emit = (payload: Record<string, unknown>): void =>
      this.emit('agent:tool', { sessionId: session.id, agentId, ...payload })

    const blocked = await this.guardIntegration(name, args, runtime, session.id, agentId)
    if (blocked) return blocked

    if (name.startsWith('connectors_')) {
      const result = await this.runConnectors(name.replace(/^connectors_/, ''), args)
      return (result ?? {}) as Record<string, unknown>
    }
    if (name.startsWith('computer_')) {
      const result = await this.integrations.computer?.invoke(name, args)
      return (result ?? {}) as Record<string, unknown>
    }
    if (name === 'grounded_actions') {
      const res = (await this.integrations.uitars?.run({
        instruction: args.instruction as string,
        maxSteps: args.maxSteps as number | undefined
      })) as { steps?: unknown[]; summary?: string } | undefined
      emit({
        tool: 'grounded_actions',
        args,
        result: { ok: true, steps: (res?.steps || []).length, summary: res?.summary }
      })
      return (res ?? {}) as Record<string, unknown>
    }
    if (name.startsWith('work_')) {
      const result = await this.integrations.work?.run(name, args)
      emit({ tool: name, args, result })
      return (result ?? {}) as Record<string, unknown>
    }
    if (name.startsWith('mcp_')) {
      const result = await this.runMcpTool(name.replace(/^mcp_/, ''), args)
      emit({ tool: name, args, result })
      return (result ?? {}) as Record<string, unknown>
    }
    if (name === 'externalAgent_agent') {
      const result = await this.integrations.externalAgent?.agent(args.prompt as string)
      emit({ tool: name, args, result })
      return (result ?? {}) as Record<string, unknown>
    }
    const result = await runtime.invoke(name, args)
    emit({ tool: name, args, result })
    return result as unknown as Record<string, unknown>
  }

  /**
   * The tool set for a turn: the role's own tools, plus the live Connectors
   * tools, the opt-in computer-use tools and the Grounded Actions capability.
   */
  async buildToolSet(
    agent: ResolvedAgent,
    runtime: ToolRuntime
  ): Promise<{
    roleTools: ProviderToolSpec[]
    connectorsTools: ProviderToolSpec[]
    computerTools: ProviderToolSpec[]
    groundedActionsTools: ProviderToolSpec[]
    workTools: ProviderToolSpec[]
    mcpTools: ProviderToolSpec[]
    externalAgentTools: ProviderToolSpec[]
  }> {
    const roleTools = runtime.definitions().filter((definition) => {
      if (!agent.tools) return true
      const name = definition.function.name
      if (name === 'finish') return true
      return agent.tools.includes(name)
    })
    // Connectors tools are real, live tools from the user's own Connectors account.
    const connectorsTools = await this.connectorsToolDefinitions()
    // Computer use is opt-in and only offered when the user switched it on.
    const computerTools = this.integrations.computer?.definitions?.() ?? []
    // Work Files (the surface SubscriptionAccount 365 reasons over) — only when connected.
    const workTools = this.integrations.work?.connected() ? this.integrations.work.tools() : []
    // MCP connectors (the GitHub MCP Server, Microsoft Learn, …) expose their own tools.
    const mcpTools = await this.mcpToolDefinitions()
    // ExternalAgent: hand a task to a running ExternalAgent gateway.
    const externalAgentTools: ProviderToolSpec[] = this.integrations.externalAgent
      ? [
          {
            type: 'function',
            function: {
              name: 'externalAgent_agent',
              description:
                'Run a task on a running ExternalAgent gateway — the self-hosted agent that also answers on ' +
                'your chat app and the rest. Use it for work that belongs in that session.',
              parameters: {
                type: 'object',
                properties: {
                  prompt: { type: 'string', description: 'The task for the ExternalAgent agent' }
                },
                required: ['prompt']
              }
            }
          }
        ]
      : []
    // Grounded Actions is a capability, not a separate app: when configured, the agent
    // can hand a GUI task to the grounded action model.
    const groundedActionsTools: ProviderToolSpec[] = this.integrations.uitars?.enabled
      ? [
          {
            type: 'function',
            function: {
              name: 'grounded_actions',
              description:
                'Hand a desktop task to the Grounded Actions GUI agent. It looks at the screen, ' +
                'grounds the target and clicks, types, scrolls or drags until the task is done.',
              parameters: {
                type: 'object',
                properties: {
                  instruction: {
                    type: 'string',
                    description: 'What to do on the screen, in plain language'
                  },
                  maxSteps: { type: 'number', description: 'Maximum steps to take (default 12)' }
                },
                required: ['instruction']
              }
            }
          }
        ]
      : []
    return {
      roleTools,
      connectorsTools,
      computerTools,
      groundedActionsTools,
      workTools,
      mcpTools,
      externalAgentTools
    }
  }

  /**
   * The tools of every connected MCP server, as callable model functions.
   */
  async mcpToolDefinitions(): Promise<ProviderToolSpec[]> {
    const mcp = this.integrations.mcp
    if (!mcp) return []
    let tools: Awaited<ReturnType<NonNullable<RunnerIntegrations['mcp']>['listTools']>>
    try {
      tools = await mcp.listTools()
    } catch {
      return []
    }
    return tools
      .filter((tool) => tool.name && !tool.error)
      .map((tool) => ({
        type: 'function' as const,
        function: {
          name: `mcp_${String(tool.name).replace(/[^a-zA-Z0-9_]/g, '_')}`,
          description: `[${tool.serverName || 'MCP'}] ${tool.description || tool.name}`,
          parameters:
            tool.schema && Object.keys(tool.schema).length
              ? tool.schema
              : { type: 'object', properties: {} }
        }
      }))
  }

  /**
   * Runs a turn with the TypeScript ImpulseCore core.
   */
  async runWithImpulseCore(input: {
    session: RunnerSession
    agent: ResolvedAgent
    runtime: ToolRuntime
    userMessage: string
    opts: { isolate?: boolean }
    controller: AbortController
  }): Promise<RunResult> {
    const { session, agent, runtime, userMessage, opts, controller } = input
    const toolSet = await this.buildToolSet(agent, runtime)
    const extraTools: ProviderToolSpec[] = [
      ...toolSet.connectorsTools,
      ...toolSet.computerTools,
      ...toolSet.groundedActionsTools,
      ...toolSet.workTools,
      ...toolSet.mcpTools,
      ...toolSet.externalAgentTools
    ]

    const history: ModelMessage[] = opts.isolate
      ? []
      : this.store.messages
          .all()
          .filter(
            (message) =>
              message.sessionId === session.id &&
              (message.role === 'user' || message.role === 'assistant')
          )
          .map((message) => ({
            role: message.role as ModelMessage['role'],
            content: message.content
          }))

    const emit = (event: string, payload: unknown): void =>
      this.emit(event, {
        sessionId: session.id,
        agentId: agent.id,
        ...(payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {})
      })

    // The core's tool port goes through the same gated router the legacy loop
    // uses: no dispatch path reaches an integration without clearing the gate.
    const runTool = async (name: string, args: Record<string, unknown>): Promise<unknown> =>
      this.dispatch(name, args, {
        session,
        agentId: agent.id,
        runtime
      })

    const result = await runImpulseTurn({
      provider: this.provider,
      runtime,
      memoryStore: this.store.memories,
      skillsDir: join(this.workspace, '.agents', 'skills'),
      emit,
      messages: history,
      userMessage,
      systemPrompt: this.buildSystemPrompt(agent),
      extraTools,
      runTool,
      config: {
        maxIterations: (this.settings.maxIterations as number) || 500,
        skillNudgeInterval: (this.settings.skillNudgeInterval as number) ?? 10,
        memoryNudgeInterval: (this.settings.memoryNudgeInterval as number) ?? 15,
        backgroundReview: this.settings.backgroundReview !== false,
        temperature: this.settings.temperature,
        maxOutputTokens: this.settings.maxOutputTokens
      },
      signal: controller.signal
    })

    return {
      text: result.finalResponse ?? '',
      usage: {
        prompt: result.usage.prompt,
        completion: result.usage.completion,
        total: result.usage.total,
        calls: result.apiCallCount
      },
      apiCallCount: result.apiCallCount,
      toolCalls: result.toolCalls,
      stopReason: result.stopReason,
      review: result.review
    }
  }

  /** Calls one MCP tool by its catalogue name. */
  async runMcpTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const mcp = this.integrations.mcp
    if (!mcp) return { ok: false, error: 'No MCP client' }
    try {
      const tools = await mcp.listTools()
      const found = tools.find((tool) => tool.name === name || tool.id?.endsWith(`:${name}`))
      if (!found || !found.id) return { ok: false, error: `No MCP tool named "${name}"` }
      const data = await mcp.callTool(found.id, args)
      return { ok: true, data }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /**
   * The identity one run answers as.
   *
   * A selected teammate is the speaker: the id the surface sent is resolved
   * against the teammate registry - or, when it names the app's own default
   * (absent, `agent-local`, an orchestrator id), the registry's primary
   * teammate, which is exactly the coworker the session header displays for
   * those ids. The registry is read lazily and fail-open (see
   * `primaryTeammate`); with no teammate to select the behaviour is the
   * original one verbatim: the orchestrator default for default ids, the
   * backend agent registry otherwise.
   */
  async resolveRunAgent(agentId?: string): Promise<ResolvedAgent> {
    const id = agentId?.trim()
    /* A default id names no specific coworker: the primary teammate is who
       the session surface displays for it, so the run speaks as them. */
    if (!id || DEFAULT_AGENT_IDS.has(id)) {
      const primary = await this.primaryTeammate()
      if (primary) {
        return {
          id: primary.id,
          name: primary.name,
          prompt: primary.instructions || this.settings.systemPrompt,
          tools: null
        }
      }
    }
    if (id === 'knight' || id === 'selfimpulse' || id === 'impulse') {
      return {
        id,
        name: 'SelfImpulse',
        prompt: this.settings.systemPrompt,
        tools: null
      }
    }
    return this.resolveAgent(id || 'selfimpulse')
  }

  /**
   * The owner's primary teammate, or null when none is set or the registry
   * cannot answer. The registry is imported lazily so the backend runner
   * never touches the services/Electron surface at construction, and every
   * failure is fail-open: an unavailable registry must never break a run.
   */
  private async primaryTeammate(): Promise<SelectedTeammate | null> {
    try {
      const { teammateService } = await import('../services/agentSystems')
      const teammate = await teammateService.primary()
      return teammate
        ? { id: teammate.id, name: teammate.name, instructions: teammate.instructions }
        : null
    } catch {
      return null
    }
  }

  /** One explicit teammate id, or null when the registry does not know it. */
  private async teammateById(id: string): Promise<SelectedTeammate | null> {
    try {
      const { teammateService } = await import('../services/agentSystems')
      const teammate = await teammateService.get(id)
      return teammate
        ? { id: teammate.id, name: teammate.name, instructions: teammate.instructions }
        : null
    } catch {
      return null
    }
  }

  async resolveAgent(id: string): Promise<ResolvedAgent> {
    const custom = this.store.agents.findById(id)
    if (custom) {
      return {
        id: custom.id,
        name: custom.name,
        prompt: custom.prompt,
        tools: custom.tools,
        readOnly: custom.readOnly as boolean | undefined
      }
    }
    /* A selected coworker outranks the app's own placeholder: the registry
       knows who this id is, so the run answers as them instead of falling
       through to the generic default. */
    const teammate = await this.teammateById(id)
    if (teammate) {
      return {
        id: teammate.id,
        name: teammate.name,
        prompt: teammate.instructions || this.settings.systemPrompt,
        tools: null
      }
    }
    return {
      id: 'selfimpulse',
      name: 'SelfImpulse',
      prompt: this.settings.systemPrompt,
      tools: null
    }
  }

  buildSystemPrompt(agent: ResolvedAgent): string {
    const base =
      agent.id === 'knight' || agent.id === 'selfimpulse' || agent.id === 'impulse'
        ? this.settings.systemPrompt
        : agent.prompt
    const tier = this.tier()
    const tierNote = tier.thinking
      ? `Think carefully before answering. Reasoning effort: ${tier.effort || 'high'}. Show your reasoning only if asked.`
      : 'Answer directly and concisely.'
    const memory = this.settings.memoryEnabled ? this.buildMemoryContext() : ''
    const skills = this.buildSkillContext()
    return [base, tierNote, memory, skills].filter(Boolean).join('\n\n')
  }

  buildSkillContext(): string {
    const ctx = this.integrations.marketplace?.context?.() || ''
    if (!ctx) return ''
    return `Installed skills:\n${ctx}`
  }

  /** Live tool definitions from the user's Connectors account (empty when not connected). */
  async connectorsToolDefinitions(): Promise<ProviderToolSpec[]> {
    const connectors = this.integrations.connectors
    if (!connectors || !connectors.connected) return []
    try {
      return await connectors.toolDefinitions({ limit: 40 })
    } catch {
      return []
    }
  }

  async runConnectors(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const connectors = this.integrations.connectors
    if (!connectors?.connected) return { ok: false, error: 'Connectors is not connected.' }
    try {
      const res = await connectors.execute({ tool, args })
      this.emit('agent:tool', {
        sessionId: null,
        agentId: 'selfimpulse',
        tool: `connectors.${tool}`,
        args,
        result: res
      })
      return res
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  /** The active model tier and its overrides. */
  tier(): {
    id: string
    name: string
    thinking: boolean
    effort: string | null
    visibility: boolean
    context: number
    multiplier: string
  } {
    const id = this.settings.tier || 'auto'
    const base = {
      id,
      name: id,
      thinking: false,
      effort: null as string | null,
      visibility: true,
      context: 200000,
      multiplier: '1x'
    }
    const cfg = (this.settings.tierConfig ?? {})[id] ?? {}
    return { ...base, ...cfg, id }
  }

  buildMemoryContext(): string {
    const memories = this.store.memories.all().slice(-12)
    if (!memories.length) return ''
    const lines = memories.map((memory) => `- [${memory.scope || 'global'}] ${memory.text}`)
    return `SelfImpulse memory (facts worth remembering):\n${lines.join('\n')}`
  }

  recordUsage(session: RunnerSession, agent: ResolvedAgent, usage: RunnerUsage): void {
    const day = new Date().toISOString().slice(0, 10)
    const entry = this.store.usage.find(
      (bucket) => bucket.day === day && bucket.agentId === agent.id
    )
    if (entry) {
      entry.prompt += usage.prompt
      entry.completion += usage.completion
      entry.total += usage.total
      entry.calls += usage.calls
      entry.sessions = ((entry.sessions as number) ?? 0) + 1
      this.store.usage.save()
    } else {
      this.store.usage.insert({
        id: `use_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
        day,
        agentId: agent.id,
        prompt: usage.prompt,
        completion: usage.completion,
        total: usage.total,
        calls: usage.calls,
        sessions: 1
      })
    }
    this.store.sessions.update(session.id, { usage: usage.total, updatedAt: Date.now() })
  }
}
