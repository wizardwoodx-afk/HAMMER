import { resolve } from 'node:path'
import { z } from 'zod'
import { withinCanonical } from '../../engines/boundary'
import { actionClassOf } from '../../engines/toolPacks'
import { taskEngineId } from '../../engines/taskEngine'
import { defineTool, type AgentTool, type ToolContext, type ToolResult } from './types'

/**
 * subagent_spawn / subagent_call / subagent_answer / subagent_settle - the
 * agent's door onto the Sub-agent Switchboard: fenced spawn of ephemeral
 * workers under a bounded mandate, a correlated question/answer call between
 * coworkers, and the settle step that delivers a child's result to its parent
 * and reaps it.
 *
 * The switchboard is a singleton in the shared Agent Systems wiring; it is
 * imported lazily inside execute() so this registry stays out of any startup
 * import cycle (the house pattern every mechanism tool follows).
 *
 * The parent identity is this task's id: it is the fan-out grouping key the
 * fences count against, and the hire port maps it to a teammate manager only
 * when it names a known teammate (a task is not one, so spawned seats are
 * hired without a manager rather than refused). A caller that is itself a
 * sub-agent run also carries its switchboard lineage: the spawn is then a
 * child of that run, so the depth fence counts it instead of treating every
 * generation as a new root.
 *
 * Two facts from the caller scope the request, never the model's claim: the
 * mandate's tool list must sit inside the tools the caller actually holds
 * (its computed grant for a sub-agent run, its engine belt otherwise), and
 * the child is hired onto the caller's own engine - a work coworker builds
 * work sub-agents, a personal one builds personal ones.
 */

/** The tools this caller actually holds: the run's computed grant when the
 *  runner set one, otherwise the belt of the task's engine. */
async function parentToolNames(ctx: ToolContext): Promise<string[]> {
  if (ctx.grantedTools !== undefined) return [...ctx.grantedTools]
  const engineId = taskEngineId(ctx.task)
  const { effectiveToolsForEngine } = await import('../../engines/effective-tools')
  const { engineToolRegistry } = await import('./index')
  return effectiveToolsForEngine(engineId, engineToolRegistry(engineId)).tools.map((entry) => entry.id)
}

/**
 * The mandate's writable prefixes are workspace-relative, so they are only as
 * safe as the workspace they resolve under. Check each against the caller's
 * engine-boundary root set before anything is hired: a prefix outside the
 * folders this coworker may actually touch is refused, never handed to the
 * child as a write grant. Returns the refusal, or null when every prefix is
 * inside the roots.
 */
export function writablePrefixRefusal(
  workspace: string,
  prefixes: readonly string[],
  roots: readonly string[]
): string | null {
  for (const prefix of prefixes) {
    const target = resolve(workspace, prefix)
    if (!roots.some((root) => withinCanonical(resolve(root), target))) {
      return `writable prefix "${prefix}" resolves outside the folders this coworker may touch, so it cannot be delegated.`
    }
  }
  return null
}

/** A switchboard refusal keeps its typed code in the visible message. */
function switchboardError(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error)
  const code = (error as { code?: unknown } | null)?.code
  return {
    content: `Error${typeof code === 'string' && code ? ` [${code}]` : ''}: ${message}`,
    isError: true
  }
}

/** The mandate's reach beyond reading, as the approval card states it. */
export interface SpawnPrivilege {
  /** The loudest effect the mandate can hand the child. */
  sideEffect: 'write' | 'execute'
  /** What carries it: tool names and the path grant, for the person to see. */
  carriers: string[]
}

/**
 * Measures what a spawn would hand the child that can change the machine,
 * from the tool metadata registry rather than from the model's description.
 * A writable prefix is a write; a tool's action class decides the rest (a
 * stranger is classified as irreversible, the loudest kind, never as read).
 */
export function spawnPrivilegeFor(mandate: {
  allowedTools: readonly string[]
  writablePrefixes: readonly string[]
}): SpawnPrivilege | null {
  const write: string[] = []
  const execute: string[] = []
  for (const name of mandate.allowedTools) {
    const actionClass = actionClassOf(name)
    if (actionClass === 'read') continue
    if (actionClass === 'irreversible') execute.push(name)
    else write.push(name)
  }
  if (mandate.writablePrefixes.length > 0) write.push('writable prefixes')
  if (execute.length > 0) return { sideEffect: 'execute', carriers: [...execute, ...write] }
  if (write.length > 0) return { sideEffect: 'write', carriers: write }
  return null
}

/**
 * A spawn that can write or execute goes to a person first, with a card that
 * states exactly what the child would be able to do. A run with no human
 * surface (a sub-agent run) refuses instead of pretending an approval
 * happened - the same rule the dispatch seam applies to every
 * require-approval verdict. Returns the refusal, or null when the spawn may
 * proceed.
 */
async function approvePrivilegedSpawn(
  ctx: ToolContext,
  mandate: { objective: string; context: string; allowedTools: readonly string[]; writablePrefixes: readonly string[]; successCriteria: string; budgetMicros: number; timeoutMs: number },
  privilege: SpawnPrivilege,
  slotName: string
): Promise<ToolResult | null> {
  const what =
    privilege.sideEffect === 'execute'
      ? 'write to the workspace and run commands'
      : 'write to the workspace'
  if (ctx.actor === 'subagent') {
    return {
      content:
        `Error: this mandate would let the child ${what}, and a spawn that can do that needs a person's approval. ` +
        'This run is itself a sub-agent with no human surface, so it cannot raise one: narrow the mandate to read-only tools and no writable prefixes, or let the coworker that owns the task spawn it.',
      isError: true
    }
  }
  const { approvals } = await import('../../approvals')
  const approved = await approvals.request(ctx.task.id, {
    tool: 'subagent_spawn',
    title: 'Spawn a sub-agent that can change things?',
    summary: mandate.objective,
    details: [
      `The child could ${what}.`,
      `Tools carrying it: ${privilege.carriers.join(', ')}`,
      `Writable prefixes: ${mandate.writablePrefixes.join(', ') || 'none'}`,
      `Budget: ${(mandate.budgetMicros / 1_000_000).toFixed(2)} dollars, ${Math.round(mandate.timeoutMs / 60_000)} minute(s)`
    ].join('\n'),
    risk: 'high',
    allowAlways: false,
    /* The T3 promise is that a person sees what will happen: the card carries
     * the mandate itself, not just its objective. */
    review: {
      kind: 'library-page',
      title: 'Sub-agent mandate',
      destination: `slot ${slotName}`,
      content: [
        `Objective: ${mandate.objective}`,
        mandate.context ? `Context: ${mandate.context}` : '',
        `Tools: ${mandate.allowedTools.join(', ')}`,
        `Writable prefixes: ${mandate.writablePrefixes.join(', ') || 'none (read-only)'}`,
        `Definition of done: ${mandate.successCriteria}`,
        `Budget: ${(mandate.budgetMicros / 1_000_000).toFixed(2)} dollars · ${Math.round(mandate.timeoutMs / 60_000)} minute(s)`
      ]
        .filter(Boolean)
        .join('\n')
    },
    effect:
      privilege.sideEffect === 'execute'
        ? { sideEffect: 'execute', capability: 'shell.exec' }
        : { sideEffect: 'write' },
    ...(ctx.approvalTtlMs ? { ttlMs: ctx.approvalTtlMs } : {})
  })
  if (approved) return null
  return {
    content:
      'Error: the person did not approve spawning a sub-agent that can write or execute; nothing was spawned.',
    isError: true
  }
}

const SubagentRoleSchema = z.enum([
  'researcher',
  'analyst',
  'engineer',
  'writer',
  'reviewer',
  'operator'
])

const MandateSchema = z.object({
  objective: z
    .string()
    .trim()
    .min(8)
    .max(400)
    .describe('One bounded outcome, in one sentence.'),
  context: z.string().max(8000).describe('Everything the child needs that it cannot look up itself.'),
  budgetMicros: z
    .number()
    .int()
    .min(0)
    .max(50_000_000)
    .describe('Micro-dollar ceiling for the whole run (50 dollars max without a human).'),
  timeoutMs: z
    .number()
    .int()
    .min(5_000)
    .max(3_600_000)
    .describe('Wall-clock ceiling in milliseconds.'),
  allowedTools: z.array(z.string().min(1).max(120)).min(1).max(200),
  writablePrefixes: z
    .array(z.string().min(1).max(500))
    .max(50)
    .describe('Workspace-relative path prefixes the child may write; [] = read-only.'),
  successCriteria: z.string().trim().min(10).max(2000).describe('What a good result must show.'),
  resultRequiresApproval: z
    .boolean()
    .describe('True parks the result behind a human approval before it reaches you.')
})

export const subagentSpawnTool = defineTool({
  name: 'subagent_spawn',
  title: 'Spawn a sub-agent',
  description:
    'Hire one ephemeral sub-agent under a bounded mandate (objective, budget, wall clock, allowed tools, writable prefixes, success criteria). The child works in its own lane and reports back through the switchboard; use subagent_settle to deliver its result and reap it. The child runs on your engine and its allowed tools must be a subset of the tools you hold yourself. The company fences apply: delegation depth (bounded per engine), live children per parent, and a company-wide live cap. A mandate above 50 dollars needs a human, not a spawn. A mandate that can write or execute is put to a person first; a sub-agent run has no human surface, so it is refused there.',
  schema: z.object({
    slotName: z
      .string()
      .trim()
      .min(1)
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 _-]*$/, 'use letters, digits, spaces, dashes or underscores')
      .describe('Short role name for the child ("scout", "tester"); it becomes scout-1, scout-2…'),
    role: SubagentRoleSchema.optional(),
    mandate: MandateSchema
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const parentTools = await parentToolNames(ctx)
      /* The child's write grant can never leave the boundary its parent lives
       * in: prefixes are resolved against the workspace and checked against
       * the engine-filtered roots first. */
      const prefixRefusal = writablePrefixRefusal(
        ctx.workspace,
        args.mandate.writablePrefixes,
        ctx.roots
      )
      if (prefixRefusal) return { content: `Error: ${prefixRefusal}`, isError: true }
      /* A spawn the parent cannot grant is refused by the switchboard with its
       * typed reason; asking a person about it first would be a question with
       * no possible outcome. */
      const exceedsParent = args.mandate.allowedTools.some((tool) => !parentTools.includes(tool))
      const privilege = exceedsParent ? null : spawnPrivilegeFor(args.mandate)
      if (privilege) {
        const refusal = await approvePrivilegedSpawn(ctx, args.mandate, privilege, args.slotName)
        if (refusal) return refusal
      }
      const { subagentSwitchboard } = await import('../../services/agentSystems')
      const run = await subagentSwitchboard.spawn({
        parentId: ctx.task.id,
        parentRunId: ctx.delegationParentRunId ?? null,
        parentEngineId: taskEngineId(ctx.task),
        parentTools,
        slotName: args.slotName,
        mandate: args.mandate,
        ...(args.role !== undefined ? { role: args.role } : {})
      })
      return {
        content: [
          `Spawned sub-agent ${run.childAgentId} (run ${run.id}, depth ${run.depth}).`,
          `Objective: ${run.mandate.objective}`,
          'The opening brief is queued in its lane. Its outcome is delivered back to you when it ends; subagent_settle only reports a run that has already settled.'
        ].join('\n')
      }
    } catch (error) {
      return switchboardError(error)
    }
  },
  summarize: (args) => `${args.slotName}: ${args.mandate.objective.slice(0, 120)}`
})

export const subagentCallTool = defineTool({
  name: 'subagent_call',
  title: 'Call a coworker',
  description:
    'Ask one coworker a direct question inside your own turn and wait for its answer (bounded by a timeout). No new worker is hired and no workspace is created: the call is a correlated question/answer pair. A busy callee is refused honestly, and a call that would close a wait cycle is declined by construction. The callee answers with subagent_answer.',
  schema: z.object({
    calleeId: z.string().min(1).max(200).describe('The coworker/teammate id to ask.'),
    brief: z.string().trim().min(1).max(2000).describe('The question, with all context needed to answer.'),
    timeoutMs: z.number().int().min(1_000).max(120_000).optional()
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { subagentSwitchboard } = await import('../../services/agentSystems')
      const record = await subagentSwitchboard.place({
        callerId: ctx.task.id,
        calleeId: args.calleeId,
        brief: args.brief,
        ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {})
      })
      const lines = [
        `Call ${record.id} to ${record.calleeId}: ${record.status}.`,
        record.answer !== null ? `Answer:\n${record.answer}` : '',
        record.failureNote !== null ? `Note: ${record.failureNote}` : ''
      ].filter(Boolean)
      return { content: lines.join('\n'), ...(record.status === 'completed' ? {} : { isError: true }) }
    } catch (error) {
      return switchboardError(error)
    }
  },
  summarize: (args) => `call ${args.calleeId}: ${args.brief.slice(0, 100)}`
})

export const subagentAnswerTool = defineTool({
  name: 'subagent_answer',
  title: 'Answer a coworker call',
  description:
    'Route your answer back to a coworker waiting on a subagent_call. Pass the call id from the ring brief and your answer text; the caller resumes with it verbatim. Answering an unknown or already-settled call is a no-op reported honestly.',
  schema: z.object({
    callId: z.string().min(1).max(200),
    answer: z.string().trim().min(1).max(10_000)
  }),
  sideEffect: 'write',
  risk: 'low',
  approval: 'policy',
  execute: async (args) => {
    try {
      const { subagentSwitchboard } = await import('../../services/agentSystems')
      const completed = await subagentSwitchboard.answer(args.callId, args.answer)
      if (!completed) {
        return {
          content: `Call ${args.callId} is not waiting anymore (unknown, answered or timed out); the answer was not routed.`,
          isError: true
        }
      }
      return { content: `Answer routed to the caller of ${completed.id}.` }
    } catch (error) {
      return switchboardError(error)
    }
  },
  summarize: (args) => `answer ${args.callId}`
})

export const subagentSettleTool = defineTool({
  name: 'subagent_settle',
  title: 'Settle a sub-agent run',
  description:
    'Deliver a spawned sub-agent\'s result to its parent and reap it. A run settles exactly once: settling a run that already settled reports its recorded outcome instead of delivering it again, and only the task that spawned the run may settle it. Pass deliverToParent false to settle quietly (the result stays in the record only).',
  schema: z.object({
    runId: z.string().min(1).max(200),
    status: z.enum(['succeeded', 'failed', 'timed_out', 'cancelled']),
    result: z.string().max(8000),
    spentMicros: z.number().int().min(0).max(1_000_000_000).optional(),
    deliverToParent: z.boolean().optional()
  }),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    try {
      const { subagentSwitchboard } = await import('../../services/agentSystems')
      const settled = await subagentSwitchboard.settle({
        runId: args.runId,
        status: args.status,
        result: args.result,
        spentMicros: args.spentMicros ?? 0,
        parentId: ctx.task.id,
        ...(args.deliverToParent !== undefined ? { deliverToParent: args.deliverToParent } : {})
      })
      return {
        content: `Run ${settled.id} settled ${settled.status} and reaped (child ${settled.childAgentId}).`
      }
    } catch (error) {
      /* A run that already settled elsewhere (the outcome watcher, the
       * timeout sweep, an ancestor's cascade) is not a tool failure: the
       * ledger holds its real outcome, so report that once and never
       * deliver it a second time. The bare "(failed)" refusal used to hide
       * why the child ended. */
      if ((error as { code?: unknown } | null)?.code === 'run_settled') {
        try {
          const { subagentSwitchboard } = await import('../../services/agentSystems')
          const run = await subagentSwitchboard.getRun(args.runId)
          const settled = run.status !== 'running' && run.status !== 'spawning'
          if (settled) {
            const reason =
              run.result ?? (run.status === 'failed' ? 'the run recorded no result text' : null)
            return {
              content: [
                `Run ${run.id} was already settled ${run.status} and reaped (child ${run.childAgentId}); nothing was delivered again.`,
                reason ? `Recorded result:\n${reason}` : null
              ]
                .filter(Boolean)
                .join('\n')
            }
          }
        } catch {
          /* The record could not be read: fall through to the typed error. */
        }
      }
      return switchboardError(error)
    }
  },
  summarize: (args) => `settle ${args.runId} as ${args.status}`
})

export const subagentSwitchboardTools: AgentTool[] = [
  subagentSpawnTool,
  subagentCallTool,
  subagentAnswerTool,
  subagentSettleTool
]
