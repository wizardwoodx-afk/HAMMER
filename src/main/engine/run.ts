import type { ToolOutcome } from '../agent/engine'
import type { TurnResult } from '../backend/core/types'
import type { PermissionMode } from '@shared/types'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EngineClient, EngineEvent } from './client'
import { engineProviderId } from './config'

/** What a single turn hands the engine; the engine owns everything else. */
export interface EngineTurnInput {
  systemPrompt: string
  userMessage: string
  /** Skills and memory index, injected ahead of the user message. */
  context?: string
  signal: AbortSignal
  onText: (delta: string) => void
}

export interface EngineStepUpdate {
  id: string
  tool: string
  status: 'running' | 'ok' | 'error'
  detail?: string
  output?: string
  error?: string
}

export interface EngineTurnHost {
  taskId: string
  title: string
  workspace: string
  permissionMode: PermissionMode
  model: { providerId: string; model: string }
  /** Existing engine session for this task, persisted by the caller. */
  sessionId?: string
  onSession(sessionId: string): void
  executeTool(name: string, args: Record<string, unknown>, callId: string): Promise<ToolOutcome>
  onThinking(delta: string): void
  onStep(step: EngineStepUpdate): void
  permission(input: { action: string; resources: string[] }): Promise<'once' | 'always' | 'reject'>
}

export class EngineUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EngineUnavailableError'
  }
}

/** Tools the engine reaches through the bridge already ran in our runtime. */
const BRIDGE_PREFIX = 'selfimpulse_'

/**
 * A turn with no engine event for this long is presumed dead (crashed or
 * wedged engine, killed child): settle it as failed instead of leaving the
 * task "running" forever. Any event for the turn's session counts as progress.
 */
const ENGINE_IDLE_TIMEOUT_MS = 30 * 60 * 1000

function toText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    return value
      .map((item) => (item && typeof item === 'object' && 'text' in item ? String((item as { text: unknown }).text) : ''))
      .join('')
  }
  return ''
}

/**
 * Runs one SelfImpulse turn on the execution engine.
 *
 * The engine owns the session, the model/tool loop, compaction and retries.
 * Tools reach it through the MCP bridge and still execute in this process
 * through SelfImpulse's governed runtime.
 */
export async function runEngineTurn(
  input: EngineTurnInput,
  host: EngineTurnHost,
  client: EngineClient
): Promise<TurnResult> {
  const interruptedBeforeExecution: TurnResult = {
    finalResponse: null,
    messages: [],
    apiCallCount: 0,
    usage: { prompt: 0, completion: 0, total: 0 },
    toolCalls: 0,
    stopReason: 'interrupted'
  }
  if (input.signal.aborted) return interruptedBeforeExecution

  const model = {
    providerID: engineProviderId(host.model.providerId),
    id: host.model.model
  }
  let sessionId = host.sessionId
  if (!sessionId) {
    const session = await client.createSession({
      title: host.title,
      model,
      directory: host.workspace
    })
    sessionId = session.id
    host.onSession(session.id)
  }
  if (input.signal.aborted) return interruptedBeforeExecution

  /* The engine keeps the system prompt as a session instruction, so nothing has
   * to be written into the user's workspace for the model to see it. Older
   * engines have no such route; they read the workspace's AGENTS.md instead. */
  let promptDelivered: boolean
  try {
    await client.putInstruction(sessionId, 'selfimpulse', input.systemPrompt)
    promptDelivered = true
  } catch {
    promptDelivered = false
  }
  if (input.signal.aborted) return interruptedBeforeExecution
  if (!promptDelivered) {
    try {
      writeFileSync(join(host.workspace, 'AGENTS.md'), input.systemPrompt, 'utf8')
    } catch {
      // A locked workspace is not a reason to skip the turn.
    }
  }

  let text = ''
  let ended = ''
  let toolCalls = 0
  let steps = 0
  let promptTokens = 0
  let completionTokens = 0
  let failure: string | undefined
  const nativeSteps = new Map<string, EngineStepUpdate>()
  /* The engine names a tool only when its input starts; the call event that
   * follows carries the id alone. Call ids are scoped to their session. */
  const toolNames = new Map<string, Map<string, string>>()

  let settleTurn: ((outcome: 'succeeded' | 'failed' | 'interrupted') => void) | undefined
  const done = new Promise<'succeeded' | 'failed' | 'interrupted'>((resolve) => {
    settleTurn = resolve
  })

  let idleTimer: NodeJS.Timeout | undefined
  const finish = (outcome: 'succeeded' | 'failed' | 'interrupted'): void => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = undefined
    }
    settleTurn?.(outcome)
    settleTurn = undefined
  }

  /* Watchdog: re-armed by every event of this turn, it settles a turn whose
   * engine went silent. Without it a dead engine (no events, no close) left
   * the turn awaiting `done` forever. */
  const armIdleWatchdog = (): void => {
    if (!settleTurn) return
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      idleTimer = undefined
      failure ??= 'The coding engine stopped responding; the turn was abandoned.'
      finish('failed')
    }, ENGINE_IDLE_TIMEOUT_MS)
  }

  const unsubscribe = client.onEvent((event: EngineEvent) => {
    if (event.type === 'client.closed') {
      /* The event feed is gone (engine child exited, supervisor stopped, or
       * the client was closed): no further event can settle this turn. */
      failure ??= 'The coding engine connection closed before the turn finished.'
      finish(input.signal.aborted ? 'interrupted' : 'failed')
      return
    }
    const data = (event.data ?? {}) as Record<string, unknown>
    const eventSession = typeof data.sessionID === 'string' ? data.sessionID : undefined
    if (!eventSession) return
    /* The event feed is global; only this turn's session matters here. Check
     * this before permissions, tool maps, or any host callback. */
    if (eventSession !== sessionId) return
    armIdleWatchdog()

    if (event.type === 'session.tool.input.started') {
      const id = typeof data.id === 'string' ? data.id : ''
      const name = typeof data.name === 'string' ? data.name : ''
      if (id && name) {
        let names = toolNames.get(eventSession)
        if (!names) toolNames.set(eventSession, (names = new Map()))
        names.set(id, name)
      }
      return
    }
    const toolId = typeof data.id === 'string' ? data.id : ''
    const toolName = toolNames.get(eventSession)?.get(toolId) ?? 'tool'
    if (event.type === 'permission.asked') {
      const action = String(data.action ?? 'tool')
      const resources = Array.isArray(data.resources) ? data.resources.map(String) : []
      const requestId = String(data.id ?? '')
      void host
        .permission({ action, resources })
        .then((decision) => client.replyPermission(eventSession, requestId, decision))
        .catch(() => client.replyPermission(eventSession, requestId, 'reject'))
      return
    }
    switch (event.type) {
      case 'session.text.delta':
        text += typeof data.delta === 'string' ? data.delta : ''
        input.onText(typeof data.delta === 'string' ? data.delta : '')
        break
      case 'session.text.ended':
        ended = typeof data.text === 'string' ? data.text : ended
        break
      case 'session.reasoning.delta':
        if (typeof data.delta === 'string') host.onThinking(data.delta)
        break
      case 'session.tool.called': {
        toolCalls += 1
        /* Bridged tools already ran in our runtime, which recorded them with a
         * title a person can read. The engine's copy would only repeat it. */
        if (toolName.startsWith(BRIDGE_PREFIX)) break
        const step: EngineStepUpdate = {
          id: toolId,
          tool: toolName,
          status: 'running'
        }
        nativeSteps.set(step.id, step)
        host.onStep(step)
        break
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const id = toolId
        const previous = nativeSteps.get(id)
        if (!previous) break
        const step: EngineStepUpdate = {
          ...previous,
          status: event.type === 'session.tool.success' ? 'ok' : 'error',
          output: toText(data.content),
          ...(event.type === 'session.tool.failed'
            ? { error: String((data.error as { message?: string } | undefined)?.message ?? 'Tool failed') }
            : {})
        }
        nativeSteps.set(id, step)
        host.onStep(step)
        break
      }
      case 'session.step.started':
        steps += 1
        break
      case 'session.step.ended':
      case 'session.step.failed': {
        /* The main turn's tokens arrive here; `usage.recorded` is emitted only
         * for title and compaction work. */
        const tokens = (data.tokens ?? {}) as {
          input?: number
          output?: number
          reasoning?: number
          cache?: { read?: number; write?: number }
        }
        const input = Number(tokens.input ?? 0) || 0
        const cacheRead = Number(tokens.cache?.read ?? 0) || 0
        const cacheWrite = Number(tokens.cache?.write ?? 0) || 0
        promptTokens += input + cacheRead + cacheWrite
        completionTokens += (Number(tokens.output ?? 0) || 0) + (Number(tokens.reasoning ?? 0) || 0)
        break
      }
      case 'session.execution.succeeded':
        finish('succeeded')
        break
      case 'session.execution.failed':
        failure = String((data.error as { message?: string } | undefined)?.message ?? 'The coding run failed.')
        finish('failed')
        break
      case 'session.execution.interrupted':
        finish('interrupted')
        break
      default:
        break
    }
  })

  const onAbort = (): void => {
    void client.interrupt(sessionId!).catch(() => undefined)
    /* The engine normally answers with session.execution.interrupted, but a
     * dead or wedged one never will: settle now instead of hanging the turn. */
    finish('interrupted')
  }
  input.signal.addEventListener('abort', onAbort, { once: true })

  try {
    if (input.signal.aborted) return interruptedBeforeExecution
    const contextBlock = input.context?.trim()
    const userText = contextBlock
      ? `<context>\n${contextBlock}\n</context>\n\n${input.userMessage}`
      : input.userMessage
    const toolsReady = await client.waitForTools(host.workspace)
    if (input.signal.aborted) return interruptedBeforeExecution
    /* Without the bridge the engine has no file, shell, browser or desktop
     * tools at all — it would answer as if they did not exist. Fail loudly so
     * the runtime falls back to the built-in loop, which holds them natively. */
    if (!toolsReady) {
      throw new EngineUnavailableError(
        "The coding engine could not reach this workspace's toolbox."
      )
    }
    await client.prompt(sessionId, userText)
    armIdleWatchdog()
    const outcome = await done
    if (input.signal.aborted && outcome !== 'succeeded') {
      return {
        finalResponse: text || null,
        messages: [{ role: 'assistant', content: text }],
        apiCallCount: Math.max(1, steps),
        usage: { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens },
        toolCalls,
        stopReason: 'interrupted'
      }
    }
    if (outcome === 'failed') {
      throw new Error(failure ?? 'The coding run failed.')
    }
    if (outcome === 'interrupted') {
      return {
        finalResponse: text || null,
        messages: [{ role: 'assistant', content: text }],
        apiCallCount: Math.max(1, steps),
        usage: { prompt: promptTokens, completion: completionTokens, total: promptTokens + completionTokens },
        toolCalls,
        stopReason: 'interrupted'
      }
    }
    return {
      finalResponse: ended || text || null,
      messages: [{ role: 'assistant', content: ended || text }],
      apiCallCount: Math.max(1, steps),
      usage: {
        prompt: promptTokens,
        completion: completionTokens,
        total: promptTokens + completionTokens
      },
      toolCalls,
      stopReason: 'final'
    }
  } finally {
    input.signal.removeEventListener('abort', onAbort)
    if (idleTimer) clearTimeout(idleTimer)
    unsubscribe()
  }
}
