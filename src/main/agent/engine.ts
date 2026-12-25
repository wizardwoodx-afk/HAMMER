import {
  DEFAULT_MOONWRIGHT_CONFIG,
  IterationBudget,
  buildMemoryReviewPrompt,
  buildSkillReviewPrompt,
  evaluateStopGates,
  finalizeHeldAnswer,
  memoryNudgeMessage,
  shouldNudgeMemory,
  shouldNudgeSkill,
  skillNudgeMessage
} from '../backend/core/index'
import type {
  ImpulseConfig,
  ModelMessage,
  ModelResponse,
  ToolCall,
  ToolResult,
  TurnResult
} from '../backend/core/types'
import { makePorts } from '../backend/adapter'
import {
  COMPACTION_SYSTEM,
  DEFAULT_CONTEXT_TOKEN_BUDGET,
  estimateTokens,
  outboundContext,
  planCompaction,
  renderTranscript
} from './compaction'
import {
  applyArchivePlan,
  computeContextLimits,
  planToolResultArchiving,
  type ArchiveHandle
} from './contextBudget'
import type { Provider, ProviderToolSpec } from '../backend/provider'
import type { BackendStore } from '../backend/store'
import { Annotation, END, START, StateGraph } from '../selfimpulse/roi/runtime/index.js'
import type { DurableContext } from '../selfimpulse/durable/index'
import { createStep, executeStep } from '../selfimpulse/workflow/index'
import {
  OutputRepetitionGuard,
  REPETITIVE_OUTPUT_MESSAGE
} from '../selfimpulse/impulseRuntime/index'
import type { AgentTool } from './tools/types'
import type { AnswerCheck, ChatMessage, PermissionMode, TaskMode } from '@shared/types'
import { engineForMode, type EngineId } from '@shared/engines'
import { SelfImpulseHarness } from './harness/index'
import { nudgeFor, OutcomeRecord, type SentBook } from './harness/outcome'
import { normalizeAgentError } from './userErrors'

/**
 * SELF-ΡΟΗ powers the control flow; SelfImpulse owns every policy and side effect.
 *
 * A turn is a small state graph: prepare → model → tools/answer. The existing
 * provider, approval, artifact, task, memory, and skill ports are used directly,
 * so there is still one transcript and one tool runtime. Sub-agents enter
 * through the same graph, and adjacent delegation calls execute concurrently.
 * Ordinary tools stay ordered, which also keeps approval prompts sequential.
 */

export interface ToolOutcome {
  content: string
  isError?: boolean
  mutatedPaths?: string[]
}

export interface EngineInput {
  provider: Provider
  tools: AgentTool[]
  systemPrompt: string
  history: ModelMessage[]
  userMessage: string
  /** The engine this turn runs under: the authority for the harness's reach. */
  engineId?: EngineId
  /** Compatibility spelling. Ignored when `engineId` is present. */
  mode?: TaskMode
  permissionMode?: PermissionMode
  folders?: string[]
  context?: string
  memoryStore: BackendStore['memories']
  skillsDir: string
  config: Partial<ImpulseConfig>
  /** Provider tokens reserved for history before compaction kicks in. */
  contextTokenBudget?: number
  /** The model's total context window, when the runtime knows it. With no
   *  explicit contextTokenBudget this derives the compaction budget through
   *  computeContextLimits instead of the flat default. */
  contextWindow?: number
  durable?: DurableContext
  /** Synchronous egress boundary invoked immediately before every provider call. */
  protectModelMessages?: (messages: ModelMessage[]) => ModelMessage[]
  /** Archive folded turns verbatim (retrieval record) when compaction folds.
   *  Returns the record's path for the summary pointer, or undefined when
   *  archiving is unavailable — compaction proceeds either way. */
  archiveFolded?: (info: { turnId: string; folded: ModelMessage[] }) => string | undefined
  signal: AbortSignal
  onText: (delta: string) => void
  onTool: (
    callId: string,
    name: string,
    args: Record<string, unknown>,
    thoughtSignature?: string
  ) => Promise<ToolOutcome>
  /** New user steering drained between model iterations, never during a tool call. */
  drainUserMessages?: () => ModelMessage[]
  /** Settle the current drained batch after model success or host/provider failure. */
  commitUserMessages?: () => void
  restoreUserMessages?: () => void
  emit: (event: string, payload: unknown) => void
  /** What already went out, across chats, so nothing goes out twice. */
  sentBook?: SentBook
  /** The finished answer held against what the tools returned. */
  onAnswerCheck?: (check: AnswerCheck) => void
}

type Usage = TurnResult['usage']
type StopReason = TurnResult['stopReason']
type Ports = ReturnType<typeof makePorts>

/** Same tool failing this many times in a row ends the run. */
const CIRCUIT_REPEAT_FAILURES = 4
/** Below this many calls the overall failure rate says nothing. */
const CIRCUIT_MIN_CALLS = 12

/** Hard cap on one provider call with no completion. Reasoning models can
 *  think for minutes before the first token, but a call that produces no
 *  response at all inside this window is hung, not thinking (observed live:
 *  a turn sat silent for 20+ minutes). The derived abort signal below ends
 *  the call honestly instead of parking the task in `running` forever;
 *  the user can still stop sooner with the normal Stop action. */
export const MODEL_CALL_TIMEOUT_MS = 15 * 60_000
const CIRCUIT_FAILURE_RATE = 0.5

const CaptainState = Annotation.Root({
  turnId: Annotation<string>(),
  messages: Annotation<ModelMessage[]>({
    reducer: (left, right) => left.concat(right),
    default: () => []
  }),
  modelResponse: Annotation<ModelResponse | null>({
    reducer: (_left, right) => right,
    default: () => null
  }),
  apiCallCount: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  finalResponse: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null
  }),
  pendingVerificationResponse: Annotation<string | null>({
    reducer: (_left, right) => right,
    default: () => null
  }),
  pendingVerificationResponsePreviewed: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false
  }),
  mutatedPaths: Annotation<string[]>({
    reducer: (left, right) => [...new Set([...left, ...right])],
    default: () => []
  }),
  iterationsSinceSkill: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  iterationsSinceMemory: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  skillUsedThisTurn: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false
  }),
  memoryWrittenThisTurn: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false
  }),
  stopGateNudges: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  /** The answer critic runs once per turn. A second pass would only cost. */
  answerCritiqued: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false
  }),
  budgetGraceCall: Annotation<boolean>({
    reducer: (_left, right) => right,
    default: () => false
  }),
  toolCalls: Annotation<number>({
    reducer: (left, right) => left + right,
    default: () => 0
  }),
  usage: Annotation<Usage>({
    reducer: (left, right) => ({
      prompt: left.prompt + right.prompt,
      completion: left.completion + right.completion,
      total: left.total + right.total
    }),
    default: () => ({ prompt: 0, completion: 0, total: 0 })
  }),
  stopReason: Annotation<StopReason | null>({
    reducer: (_left, right) => right,
    default: () => null
  }),
  /** Notes covering every turn folded away by compaction. Replaced whole on
   *  each pass, because each pass is shown the previous notes. */
  contextSummary: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => ''
  }),
  /** Transcript index the summary already covers. The tail starts here. */
  compactedThrough: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 1
  }),
  /** Prompt tokens the provider reported for the previous call, if any. */
  lastPromptTokens: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  /** Failed tool calls in a row against the same tool name. */
  repeatFailures: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  }),
  lastFailedTool: Annotation<string>({
    reducer: (_left, right) => right,
    default: () => ''
  }),
  failedToolCalls: Annotation<number>({
    reducer: (_left, right) => right,
    default: () => 0
  })
})

type CaptainTurnState = typeof CaptainState.State

interface CompletedToolCall {
  call: ToolCall
  result: ToolResult
}

/** SelfImpulse's tool schema, as the provider's function spec. */
export function toolToWireSpec(tool: AgentTool): ProviderToolSpec {
  const { $schema: _schema, ...parameters } = tool.inputSchema
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters
    }
  }
}

export function toolsToWireSpecs(tools: AgentTool[]): ProviderToolSpec[] {
  return tools.map(toolToWireSpec)
}

/**
 * Reactions are the local profile's wordless verdict on a message. They are
 * attributed in the marker because an unattributed emoji inside an assistant
 * row reads as something the model itself wrote. Both the person and the agent
 * can react now, so each emoji is attributed to its recorded author (older rows
 * without authors default to the user).
 */
function withReactionMarker(message: ChatMessage): string {
  const content = message.content ?? ''
  const reactions = message.reactions ?? []
  if (!reactions.length) return content
  const who = message.role === 'user' ? 'their own message' : 'this reply'
  const authors = message.reactionAuthors ?? {}
  const byUser = reactions.filter((reaction) => (authors[reaction] ?? 'user') === 'user')
  const byAgent = reactions.filter((reaction) => authors[reaction] === 'agent')
  const parts: string[] = []
  if (byUser.length) parts.push(`The user reacted to ${who} with: ${byUser.join(' ')}`)
  if (byAgent.length) parts.push(`The agent reacted with: ${byAgent.join(' ')}`)
  return `${content}\n\n[${parts.join(' · ')}]`.trim()
}

/**
 * Convert persisted chat rows without losing the tool half of a transcript.
 *
 * Reactions are stored on the row but never become a message of their own, so
 * this is the only place they can reach the model. Without the marker here the
 * picker is decoration: the user says "no" with a 👎 and the next turn reads
 * nothing but their words.
 */
export function toEngineHistory(messages: ChatMessage[]): ModelMessage[] {
  return messages
    .filter(
      (message) =>
        (message.role === 'user' || message.role === 'assistant' || message.role === 'tool') &&
        !(message.role === 'assistant' && !message.content?.trim() && !message.toolCalls?.length)
    )
    .map((message) => ({
      role: message.role as ModelMessage['role'],
      content: withReactionMarker(message),
      ...(message.toolCalls?.length
        ? {
            toolCalls: message.toolCalls.map((call) => ({
              id: call.id,
              name: call.name,
              args: (call.arguments ?? {}) as Record<string, unknown>,
              ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {})
            }))
          }
        : {}),
      ...(message.role === 'tool'
        ? {
            toolCallId: message.toolCallId,
            name: message.name,
            ...(message.error !== undefined ? { error: message.error } : {})
          }
        : {})
    }))
}

/**
 * Non-final exits are not successful task completions. The task runtime uses
 * this to persist an error instead of silently marking an exhausted run done.
 */
export function turnFailureMessage(result: TurnResult): string | null {
  switch (result.stopReason) {
    case 'error': {
      if (!result.error) return 'The model call failed before the turn completed.'
      const normalized = normalizeAgentError(result.error)
      return `${normalized.title}: ${normalized.message} ${normalized.recoveryHint}`
    }
    case 'max_iterations':
      return 'The agent reached its model iteration limit before producing a final answer.'
    case 'budget_exhausted':
    case 'circuit_open':
      return 'The agent exhausted its turn budget before producing a final answer.'
    case 'prelude_break':
      return 'The agent stopped before producing a final answer.'
    case 'final':
    case 'interrupted':
      return null
  }
}

/**
 * The prompt budget the turn plans against: an explicit budget wins, a known
 * model window derives one through computeContextLimits (the context-math
 * module), and the flat default covers the unknown case.
 */
export function effectiveContextBudget(input: {
  contextTokenBudget?: number
  contextWindow?: number
  outputCap: number
}): number {
  if (input.contextTokenBudget !== undefined) return input.contextTokenBudget
  if (input.contextWindow !== undefined) {
    return computeContextLimits({
      contextWindow: input.contextWindow,
      outputCap: input.outputCap
    }).compactionThreshold
  }
  return DEFAULT_CONTEXT_TOKEN_BUDGET
}

/**
 * Replace the oldest large tool results in the outbound view with receipts -
 * but only after `archive` preserved the originals verbatim somewhere and
 * returned where. No record, no replacement: a tool result is never lost
 * behind a handle nothing resolves. The returned messages keep every role and
 * tool-call id intact, so the provider still sees a valid transcript.
 */
export function archiveOutboundToolResults(
  outbound: ModelMessage[],
  options: {
    watermarkTokens: number
    archive: (folded: ModelMessage[]) => string | undefined
  }
): {
  messages: ModelMessage[]
  archived: ArchiveHandle[]
  tokensSaved: number
  recordPath?: string
} {
  const plan = planToolResultArchiving(outbound, {
    compactionThreshold: options.watermarkTokens
  })
  if (plan.entries.length === 0) {
    return { messages: outbound, archived: [], tokensSaved: 0 }
  }
  let recordPath: string | undefined
  try {
    recordPath = options.archive(plan.entries.map((entry) => outbound[entry.index]!))
  } catch {
    // Archiving is best-effort: a failed record means the view stays intact.
    recordPath = undefined
  }
  if (!recordPath) {
    return { messages: outbound, archived: [], tokensSaved: 0 }
  }
  const applied = applyArchivePlan(outbound, plan, {
    receiptSuffix: ` - full result in ${recordPath}`
  })
  return {
    messages: applied.items,
    archived: applied.handles,
    tokensSaved: plan.tokensSaved,
    recordPath
  }
}

export async function runEngineTurn(input: EngineInput): Promise<TurnResult> {
  const config: ImpulseConfig = { ...DEFAULT_MOONWRIGHT_CONFIG, ...input.config }
  const specs = toolsToWireSpecs(input.tools)
  const harness = new SelfImpulseHarness({
    userMessage: input.userMessage,
    engineId: input.engineId ?? engineForMode(input.mode),
    permissionMode: input.permissionMode ?? 'manual',
    folders: input.folders ?? [],
    availableTools: input.tools.map((tool) => tool.name)
  })
  input.emit('harness:state', harness.getState())
  const record = new OutcomeRecord({
    engineId: input.engineId ?? engineForMode(input.mode),
    asked: input.userMessage,
    history: input.history
      .slice(-24)
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n'),
    ...(input.sentBook ? { book: input.sentBook } : {})
  })
  let outputGuard = new OutputRepetitionGuard()
  const ports = makePorts({
    provider: input.provider,
    runtime: { definitions: () => specs },
    memoryStore: input.memoryStore,
    skillsDir: input.skillsDir,
    emit: input.emit,
    now: () => Date.now(),
    extraTools: [],
    // The graph's tool node owns call ids and executes input.onTool directly.
    // This port remains only for makePorts' provider/memory/skills assembly.
    runTool: async () => '',
    onText: (delta) => {
      if (outputGuard.feed(delta)) {
        const error = new Error(REPETITIVE_OUTPUT_MESSAGE)
        error.name = 'RepetitiveOutputError'
        input.emit('agent:repetition_guard', { message: REPETITIVE_OUTPUT_MESSAGE })
        throw error
      }
      input.onText(delta)
    }
  })
  const tools = ports.listTools()
  const budget = new IterationBudget(config.maxIterations)
  let steeringOpen = false
  const settleSteering = (outcome: 'commit' | 'restore'): void => {
    if (!steeringOpen) return
    steeringOpen = false
    if (outcome === 'commit') input.commitUserMessages?.()
    else input.restoreUserMessages?.()
  }

  /** Fold the oldest whole turns into notes before the provider refuses the
   *  request for being too long. Returns nothing when there is nothing worth
   *  folding, and never fails the turn: if the summariser call errors, the
   *  transcript goes out intact and the provider answers as it used to. */
  const compactTurn = async (
    state: CaptainTurnState
  ): Promise<{ contextSummary: string; compactedThrough: number } | null> => {
    const plan = planCompaction(state.messages, {
      budgetTokens: effectiveContextBudget({
        contextTokenBudget: input.contextTokenBudget,
        contextWindow: input.contextWindow,
        outputCap: config.maxOutputTokens
      }),
      foldedThrough: state.compactedThrough,
      measuredTokens: state.lastPromptTokens
    })
    if (!plan) return null
    const transcript = renderTranscript(plan.fold)
    if (!transcript.trim()) return null
    try {
      const response = await ports.callModel(
        [
          { role: 'system', content: COMPACTION_SYSTEM },
          {
            role: 'user',
            content: state.contextSummary
              ? `Earlier notes:\n${state.contextSummary}\n\nTranscript to fold into them:\n${transcript}`
              : `Transcript to summarise:\n${transcript}`
          }
        ],
        { tools: [], temperature: 0.2, maxTokens: 800, signal: input.signal }
      )
      let summary = (response.text ?? '').trim()
      if (!summary) return null
      /* Retrieval record: the folded turns are archived verbatim beside the
       * summary, and the summary carries the pointer — exact earlier detail
       * (an error string, a path, an id) is read back, never guessed. */
      try {
        const recordPath = input.archiveFolded?.({ turnId: state.turnId, folded: plan.fold })
        if (recordPath) {
          summary += `\n\nFull record of everything before this point: ${recordPath} (${plan.fold.length} messages, verbatim, one JSON header line per entry). Search it when you need an exact earlier detail instead of guessing.`
        }
      } catch {
        /* archiving is best-effort; the summary alone still compacts honestly */
      }
      ports.emit('agent:compaction', {
        turnId: state.turnId,
        foldedMessages: plan.fold.length,
        tokensBefore: estimateTokens(state.messages),
        tokensAfter: estimateTokens(plan.keep)
      })
      return { contextSummary: summary, compactedThrough: plan.cut }
    } catch (error) {
      if (input.signal.aborted) throw error
      ports.emit('agent:compaction_failed', {
        turnId: state.turnId,
        error: error instanceof Error ? error.message : String(error)
      })
      return null
    }
  }

  const prepare = async (state: CaptainTurnState) => {
    if (input.signal.aborted) return { stopReason: 'interrupted' as const }
    if (!budget.allows(state.apiCallCount, config.maxIterations, state.budgetGraceCall)) {
      return {
        stopReason: (budget.remaining === 0 ? 'budget_exhausted' : 'max_iterations') as StopReason
      }
    }

    const rate =
      state.toolCalls >= CIRCUIT_MIN_CALLS &&
      state.failedToolCalls / state.toolCalls >= CIRCUIT_FAILURE_RATE
    if (state.repeatFailures >= CIRCUIT_REPEAT_FAILURES || rate) {
      ports.emit('agent:circuit_open', {
        turnId: state.turnId,
        tool: state.lastFailedTool,
        repeatFailures: state.repeatFailures,
        failedCalls: state.failedToolCalls,
        totalCalls: state.toolCalls
      })
      return { stopReason: 'circuit_open' as const }
    }

    budget.consume()
    const messages: ModelMessage[] = input.drainUserMessages?.() ?? []
    steeringOpen = messages.length > 0
    let iterationsSinceSkill = state.iterationsSinceSkill + 1
    let iterationsSinceMemory = state.iterationsSinceMemory + 1

    if (
      config.skillNudgeInterval > 0 &&
      iterationsSinceSkill >= config.skillNudgeInterval &&
      !state.skillUsedThisTurn
    ) {
      const nudge = skillNudgeMessage()
      messages.push(nudge)
      iterationsSinceSkill = 0
      ports.emit('agent:nudge', {
        turnId: state.turnId,
        kind: 'skill',
        message: nudge.content
      })
    }
    if (
      config.memoryNudgeInterval > 0 &&
      iterationsSinceMemory >= config.memoryNudgeInterval &&
      !state.memoryWrittenThisTurn
    ) {
      const nudge = memoryNudgeMessage()
      messages.push(nudge)
      iterationsSinceMemory = 0
      ports.emit('agent:nudge', {
        turnId: state.turnId,
        kind: 'memory',
        message: nudge.content
      })
    }

    const compaction = await compactTurn(state)
    return {
      apiCallCount: state.apiCallCount + 1,
      iterationsSinceSkill,
      iterationsSinceMemory,
      modelResponse: null,
      messages,
      ...(compaction ?? {})
    }
  }

  const model = async (state: CaptainTurnState) => {
    ports.emit('agent:api_call', { turnId: state.turnId, call: state.apiCallCount })
    try {
      const stepId = `model:${state.apiCallCount}`
      /* The compacted view, not the raw transcript: the full history stays in
         state for the UI, the receipts and the post-turn review, while the
         provider sees the system prompt, the folded notes and the recent tail.
         Over the prompt budget, the oldest large tool results in that view are
         first preserved verbatim in the task's record file, then replaced by
         receipts naming it - cheaper context without losing the evidence. */
      let outbound = outboundContext(state.messages, state.contextSummary, state.compactedThrough)
      if (input.archiveFolded) {
        const archiveFolded = input.archiveFolded
        const archived = archiveOutboundToolResults(outbound, {
          watermarkTokens: effectiveContextBudget({
            contextTokenBudget: input.contextTokenBudget,
            contextWindow: input.contextWindow,
            outputCap: config.maxOutputTokens
          }),
          archive: (folded) => archiveFolded({ turnId: state.turnId, folded })
        })
        if (archived.archived.length > 0) {
          outbound = archived.messages
          ports.emit('agent:tool_results_archived', {
            turnId: state.turnId,
            count: archived.archived.length,
            tokensSaved: archived.tokensSaved,
            recordPath: archived.recordPath
          })
        }
      }
      const response = await executeStep(
        createStep<ModelMessage[], ModelResponse>({
          id: stepId,
          execute: async ({ input: messages }) => {
            outputGuard = new OutputRepetitionGuard()
            const protectedMessages = input.protectModelMessages?.(messages) ?? messages
            /* Derived signal: forwards the run's own abort, plus the hard
             * model-call timeout above. The listener/timer are always
             * released when the call settles. */
            const controller = new AbortController()
            const forwardAbort = () => controller.abort(input.signal.reason)
            if (input.signal.aborted) controller.abort(input.signal.reason)
            else input.signal.addEventListener('abort', forwardAbort, { once: true })
            const timer = setTimeout(() => {
              controller.abort(new Error(`The model produced no response within ${Math.round(MODEL_CALL_TIMEOUT_MS / 60_000)} minutes (call timed out).`))
            }, MODEL_CALL_TIMEOUT_MS)
            try {
              return await ports.callModel(protectedMessages, {
                tools,
                temperature: config.temperature,
                maxTokens: config.maxOutputTokens,
                signal: controller.signal
              })
            } finally {
              clearTimeout(timer)
              input.signal.removeEventListener('abort', forwardAbort)
            }
          }
        }),
        outbound,
        {
          durable: input.durable,
          signal: input.signal,
          runId: state.turnId,
          /* The journal outlives a turn (approvals resume through it), so the
           * step key must name the turn: `model:1` alone would replay the first
           * turn's answer for every later message in the task. */
          path: `turn:${state.turnId}:${stepId}`,
          validateOutput: () => {
            if (input.signal.aborted) {
              throw input.signal.reason ?? new DOMException('The turn was interrupted.', 'AbortError')
            }
          },
          onEvent: (event) =>
            ports.emit('agent:workflow_step', {
              ...event,
              turnId: state.turnId,
              kind: 'model',
              error:
                event.error instanceof Error
                  ? event.error.message
                  : event.error
                    ? String(event.error)
                    : undefined
            })
        }
      )
      settleSteering('commit')
      if (!response.text && !response.toolCalls.length) {
        ports.emit('agent:empty_response', { turnId: state.turnId })
      }
      return {
        modelResponse: response,
        lastPromptTokens: response.usage?.prompt ?? 0,
        usage: {
          prompt: response.usage?.prompt ?? 0,
          completion: response.usage?.completion ?? 0,
          total: response.usage?.total ?? 0
        }
      }
    } catch (error) {
      settleSteering('restore')
      ports.emit('agent:error', {
        turnId: state.turnId,
        error: error instanceof Error ? error.message : String(error)
      })
      // Provider failures must reach AgentRuntime's error path. Returning a
      // partial TurnResult here used to make failed tasks look successful.
      throw error
    }
  }

  const executeCall = async (turnId: string, call: ToolCall): Promise<CompletedToolCall> => {
    ports.emit('agent:tool', { turnId, tool: call.name, args: call.args, callId: call.id })
    if (!input.tools.some((tool) => tool.name === call.name)) {
      return {
        call,
        result: { ok: false, error: `Tool "${call.name}" is not granted to this turn; execution was refused.` }
      }
    }
    try {
      const outcome = await executeStep(
        createStep<Record<string, unknown>, ToolOutcome>({
          id: `tool:${call.id}`,
          execute: ({ input: args }) =>
            input.onTool(call.id, call.name, args, call.thoughtSignature)
        }),
        call.args,
        {
          durable: input.durable,
          signal: input.signal,
          runId: turnId,
          path: `turn:${turnId}:tool:${call.id}`,
          validateOutput: () => {
            if (input.signal.aborted) {
              throw input.signal.reason ?? new DOMException('The turn was interrupted.', 'AbortError')
            }
          },
          onEvent: (event) =>
            ports.emit('agent:workflow_step', {
              ...event,
              turnId,
              kind: 'tool',
              callId: call.id,
              tool: call.name,
              error:
                event.error instanceof Error
                  ? event.error.message
                  : event.error
                    ? String(event.error)
                    : undefined
            })
        }
      )
      return {
        call,
        result: {
          ok: !outcome.isError,
          output: outcome.content,
          ...(outcome.mutatedPaths?.length ? { mutatedPaths: outcome.mutatedPaths } : {})
        }
      }
    } catch (error) {
      return {
        call,
        result: { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  }

  const runTools = async (state: CaptainTurnState) => {
    const response = state.modelResponse
    if (!response) throw new Error('The tool node has no model response to execute.')

    const completed: CompletedToolCall[] = []
    for (const call of response.toolCalls) {
      const gate = harness.gateToolCall(call.name, call.args)
      /* Exactly one trajectory event per call, whatever the verdict: the
       * gate used to emit only for irreversible/second-order calls, then
       * AGAIN for refused ones — so the record both missed ordinary calls
       * and double-counted refused ones. */
      ports.emit('harness:gate', gate)
      /* Enforcement, not narration: a refused gate (intent drift, or the
         two-strike impasse halt) means this call does NOT execute. The
         refusal is fed back as the tool result so the model can change
         approach, and recorded as a failed outcome so the impasse/breaker
         accounting sees it. requiresApproval alone does not block here —
         the runtime's governance approval gate downstream owns the human
         prompt; this layer refuses only what the contract forbids. */
      if (!gate.driftAllowed) {
        const reason =
          gate.driftReason ?? gate.rationale ?? 'intent drift check refused this call'
        harness.recordToolOutcome(call.name, call.args, { isError: true })
        completed.push({
          call,
          result: { ok: false, error: `Harness gate refused ${call.name}: ${reason}. Do not retry unchanged; change approach or stop and report.` }
        })
        continue
      }
      /* Not a permission question: this same thing already went out, or the
       * last try may have. The reason goes back as the result, and does not
       * count towards the two-strike halt, because nothing failed. */
      const held = record.before(call.name, call.args)
      if (held) {
        ports.emit('harness:held', { tool: call.name, reason: held })
        completed.push({ call, result: { ok: false, error: `Held back: ${held}.` } })
        continue
      }
      // One call at a time keeps ordinary tool ordering in the built-in loop.
      const item = await executeCall(state.turnId, call)
      record.after(call.name, call.args, item.result)
      harness.recordToolOutcome(call.name, call.args, {
        isError: !item.result.ok,
        mutatedPaths: item.result.mutatedPaths
      })
      completed.push(item)
    }

    const messages: ModelMessage[] = [
      { role: 'assistant', content: response.text, toolCalls: response.toolCalls },
      ...completed.map(({ call, result }) => ({
        role: 'tool' as const,
        toolCallId: call.id,
        name: call.name,
        content:
          JSON.stringify(result.ok ? (result.output ?? '') : { error: result.error }) ?? '',
        error: !result.ok
      }))
    ]
    const mutatedPaths = completed.flatMap(({ result }) => result.mutatedPaths ?? [])
    const usedSkill = completed.some(
      ({ call }) => call.name === 'skill_manage' || call.name === 'skill_use'
    )
    const wroteMemory = completed.some(
      ({ call }) => call.name === 'memory_write' || call.name === 'memory_add'
    )

    /* The breaker reads two shapes of stuck: the same tool failing back to
     * back, and a run whose overall failure rate has climbed past useful. */
    const failed = completed.filter((item) => !item.result.ok)
    const streakTool = failed.length ? failed[failed.length - 1].call.name : ''
    const repeatFailures = failed.length
      ? streakTool === state.lastFailedTool
        ? state.repeatFailures + failed.length
        : failed.length
      : 0

    return {
      messages,
      toolCalls: completed.length,
      repeatFailures,
      lastFailedTool: streakTool,
      failedToolCalls: state.failedToolCalls + failed.length,
      mutatedPaths,
      skillUsedThisTurn: state.skillUsedThisTurn || usedSkill,
      memoryWrittenThisTurn: state.memoryWrittenThisTurn || wroteMemory,
      iterationsSinceSkill: usedSkill ? 0 : state.iterationsSinceSkill,
      iterationsSinceMemory: wroteMemory ? 0 : state.iterationsSinceMemory
    }
  }

  const answer = async (state: CaptainTurnState) => {
    const text = state.modelResponse?.text ?? ''
    const assistant: ModelMessage = { role: 'assistant', content: text }
    const outcome = await evaluateStopGates({
      mutatedPaths: state.mutatedPaths,
      finalResponse: text,
      messages: [...state.messages, assistant],
      nudges: state.stopGateNudges
    })

    if (outcome.continueTurn && outcome.nudge) {
      ports.emit('agent:stop_gate', {
        turnId: state.turnId,
        nudge: outcome.nudge,
        reason: outcome.nudge
      })
      return {
        messages: [
          assistant,
          {
            role: 'assistant' as const,
            content: outcome.pendingVerificationResponse,
            synthetic: true,
            name: 'interim_answer'
          },
          { role: 'user' as const, content: outcome.nudge, synthetic: true, name: 'stop_gate' }
        ],
        stopGateNudges: state.stopGateNudges + 1,
        pendingVerificationResponse: outcome.pendingVerificationResponse,
        finalResponse: null
      }
    }

    /* The answer critic + SelfImpulse Harness Cognitive Bias Audit:
     * a turn that touched the world gets one chance to check its own conclusion
     * and verify against Anchoring / Confirmation / Sunk Cost biases. */
    const biasAudit = harness.runBiasAudit()
    const didWork = state.mutatedPaths.length > 0 || state.toolCalls > 0
    const saysMore = nudgeFor(record.check(text)) !== null
    if (!state.answerCritiqued && (didWork || saysMore || !biasAudit.passed) && text.trim().length > 0) {
      if (!biasAudit.passed) {
        ports.emit('harness:bias_audit', biasAudit)
      }
      const asked = [...state.messages].reverse().find((message) => message.role === 'user' && !message.synthetic)
      const quoted = typeof asked?.content === 'string' && asked.content.trim() ? ` (“${asked.content.trim().slice(0, 300)}”)` : ''
      const biasNote = biasAudit.correctiveAction ? ` Harness bias check: ${biasAudit.correctiveAction}` : ''
      /* The exact points the record cannot back come first; the general
       * question stays for what only reading can judge. */
      const points = nudgeFor(record.check(text))
      const critic =
        `Before this answer is delivered, check it against what was asked${quoted}. ` +
        (points ? `${points} ` : '') +
        'Restate the request in one line, name anything you claimed without verifying it, ' +
        `then either verify it with a tool or drop the claim. Answer again only when every claim is backed.${biasNote}`
      ports.emit('agent:stop_gate', { turnId: state.turnId, nudge: critic, reason: 'answer critic' })
      return {
        messages: [
          assistant,
          { role: 'assistant' as const, content: text, synthetic: true, name: 'interim_answer' },
          { role: 'user' as const, content: critic, synthetic: true, name: 'answer_critic' }
        ],
        answerCritiqued: true,
        pendingVerificationResponse: text,
        finalResponse: null
      }
    }

    harness.setPhase('deliver_and_consolidate')
    ports.emit('harness:state', harness.getState())
    return {
      messages: [assistant],
      finalResponse: text,
      pendingVerificationResponse: null,
      stopReason: 'final' as const
    }
  }

  const graph = new StateGraph(CaptainState)
    .addNode('prepare', prepare)
    .addNode('model', model)
    .addNode('tools', runTools)
    .addNode('answer', answer)
    .addEdge(START, 'prepare')
    .addConditionalEdges('prepare', (state) => (state.stopReason ? END : 'model'))
    .addConditionalEdges('model', (state) => {
      if (state.modelResponse?.toolCalls.length) return 'tools'
      return state.modelResponse?.text ? 'answer' : 'prepare'
    })
    .addEdge('tools', 'prepare')
    .addConditionalEdges('answer', (state) =>
      state.stopReason === 'final' ? END : 'prepare'
    )
    .compile()

  const messages: ModelMessage[] = [{ role: 'system', content: input.systemPrompt }, ...input.history]
  if (input.context) {
    messages.push({ role: 'user', content: input.context, synthetic: true, name: 'context' })
  }
  const harnessConstraints = [harness.buildRuntimeConstraints(), record.finishLine()].filter(Boolean).join('\n')
  if (harnessConstraints) {
    messages.push({
      role: 'user',
      content: harnessConstraints,
      synthetic: true,
      name: 'harness_constraints'
    })
  }
  messages.push({ role: 'user', content: input.userMessage })
  const turnId = `turn_${ports.now().toString(36)}`

  let state: CaptainTurnState
  try {
    state = (await graph.invoke(
      { turnId, messages },
      {
        signal: input.signal,
        // Each model iteration can traverse prepare/model/tools or answer.
        recursionLimit: Math.max(100, config.maxIterations * 4 + 20)
      }
    )) as CaptainTurnState
  } catch (error) {
    settleSteering('restore')
    throw error
  }

  const stopReason = state.stopReason ?? 'error'
  // A held answer is a fallback for an exhausted/interrupted turn, not a
  // replacement for a later answer that already passed the gates.
  const finalResponse =
    stopReason === 'final' ? state.finalResponse : (finalizeHeldAnswer(state) ?? state.finalResponse)

  if (finalResponse) input.onAnswerCheck?.(record.check(finalResponse))

  const review = maybeStartBackgroundReview({
    input,
    config,
    ports,
    state,
    finalResponse,
    stopReason
  })
  const result: TurnResult = {
    finalResponse,
    messages: state.messages,
    apiCallCount: state.apiCallCount,
    usage: state.usage,
    toolCalls: state.toolCalls,
    stopReason,
    ...(stopReason === 'error' ? { error: 'The agent graph ended without a final answer.' } : {}),
    ...(review ? { review } : {})
  }
  ports.emit('agent:turn_done', {
    turnId: state.turnId,
    apiCallCount: state.apiCallCount,
    toolCalls: state.toolCalls,
    usage: state.usage,
    stopReason
  })
  return result
}

function maybeStartBackgroundReview(args: {
  input: EngineInput
  config: ImpulseConfig
  ports: Ports
  state: CaptainTurnState
  finalResponse: string | null
  stopReason: StopReason
}): TurnResult['review'] | undefined {
  const { input, config, ports, state, finalResponse, stopReason } = args
  if (
    !config.backgroundReview ||
    !finalResponse ||
    stopReason === 'error' ||
    stopReason === 'interrupted' ||
    input.signal.aborted
  ) {
    return undefined
  }

  const toolNames = new Set(input.tools.map((tool) => tool.name))
  const skills = shouldNudgeSkill({
    nudgeInterval: config.skillNudgeInterval,
    iterationsSinceSkill: state.iterationsSinceSkill,
    skillToolAvailable: toolNames.has('skill_manage')
  })
  const memory = shouldNudgeMemory({
    nudgeInterval: config.memoryNudgeInterval,
    iterationsSinceMemory: state.iterationsSinceMemory,
    /* The real tool is `remember`; a nudge keyed to any other name could
     * never fire and nothing would be persisted. */
    memoryToolAvailable: toolNames.has('remember')
  })
  if (!skills && !memory) return undefined

  const review = { memory, skills }
  ports.emit('agent:review', { turnId: state.turnId, ...review })
  // Review is deliberately detached from delivery, matching the existing
  // learning policy. It gets a filtered tool set and cannot start another review.
  void runBackgroundReview({ ...args, review })
  return review
}

async function runBackgroundReview(args: {
  input: EngineInput
  config: ImpulseConfig
  ports: Ports
  state: CaptainTurnState
  finalResponse: string | null
  review: { memory: boolean; skills: boolean }
}): Promise<void> {
  const { input, config, ports, state, finalResponse, review } = args
  try {
    const reviewTools = input.tools.filter(
      (tool) =>
        (review.skills && tool.name === 'skill_manage') ||
        (review.memory && tool.name.startsWith('memory_'))
    )
    if (!reviewTools.length) return

    const transcript = state.messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .map((message) => `${message.role}: ${message.content ?? ''}`)
      .join('\n')
      .slice(-6000)
    const instructions: string[] = []
    if (review.skills) {
      instructions.push(
        buildSkillReviewPrompt({
          taskSummary: finalResponse ?? '(no answer)',
          existingSkills: await ports.skills.list(),
          transcriptExcerpt: transcript
        })
      )
    }
    if (review.memory) {
      instructions.push(
        buildMemoryReviewPrompt({
          taskSummary: finalResponse ?? '(no answer)',
          existingMemories: await ports.memory.list(),
          transcriptExcerpt: transcript
        })
      )
    }

    const result = await runEngineTurn({
      ...input,
      // Review has a different prompt and must never reuse Captain's model keys.
      durable: undefined,
      tools: reviewTools,
      systemPrompt: [
        'You are the background reviewer for SelfImpulse. You never answer the user directly.',
        'Review the completed turn and, only when warranted, persist what was learned.'
      ].join('\n'),
      history: [],
      userMessage: instructions.join('\n\n'),
      context: undefined,
      config: {
        ...input.config,
        backgroundReview: false,
        maxIterations: config.reviewMaxIterations
      },
      onText: () => undefined
    })
    ports.emit('agent:review_done', {
      turnId: state.turnId,
      wrote: result.toolCalls,
      text: result.finalResponse
    })
  } catch (error) {
    ports.emit('agent:review_error', {
      turnId: state.turnId,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}
