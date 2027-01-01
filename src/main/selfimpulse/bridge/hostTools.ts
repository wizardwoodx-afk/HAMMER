/**
 * THE HOST TOOL PACK, handed to the SelfImpulse engine.
 *
 * The engine shipped ten tools of its own (calculator, clock, search,
 * web_search, memory_*, preference_save, workspace_*, system_info). The host
 * ships the working half of a desktop agent: real files, real documents, a
 * real browser, real shell, real web fetch, durable memory.
 *
 * This module is the seam. It does not reimplement any of them — it adapts
 * SelfImpulse's `AgentTool` contract to the engine's `SelfImpulseTool` contract and
 * registers the result in `SELFIMPULSE_TOOLS`, so the engine's own governed
 * execution throat (schema check → guardrail → human gate → capability →
 * receipt) still decides every call.
 *
 * Two tools are deliberately NOT registered:
 *   • `web_search` — the engine's own version is offline-capable (Wikipedia,
 *     Hacker News, GitHub) with live providers as an upgrade; replacing it
 *     would be a downgrade for a machine with no search key.
 *   • `update_plan` — the engine already owns planning per turn. A second plan
 *     surface that the engine does not read would be a claim, not a state.
 */
import type { Task } from '@shared/types'
import { getBuiltinTools } from '../../agent/tools'
import type { AgentTool, ToolContext } from '../../agent/tools/types'
import { toolExecutionGateway } from '../../agent/gateway/gateway'
import { captainActionIds } from '../../agent/governed'
import { computerTools } from '../../agent/tools/computer'
import { registerTool } from '../selfimpulse/engine/selfimpulse'

/** The engine's home on disk; created by the facade before tools register. */
export const SELFIMPULSE_TASK_ID = 'selfimpulse'

const SKIPPED = new Set(['web_search', 'update_plan'])

/**
 * The engine has no task row, so it gets a stable pseudo-task. Only `id` and
 * `folders` are read by the tools: `id` keys the browser session, `folders`
 * gives workspace-scoped memory somewhere to belong.
 */
export function hostToolContext(workspace: string, allowShell: boolean): ToolContext {
  const task = {
    id: SELFIMPULSE_TASK_ID,
    title: 'SelfImpulse',
    mode: 'cowork',
    status: 'running',
    workspace,
    folders: [workspace],
    attachments: [],
    messages: [],
    plan: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  } as unknown as Task

  return {
    task,
    workspace,
    roots: [workspace],
    allowShell,
    /* The file is real and its path is in the tool's own output. There is no
     * task artifact list to attach it to, so the receipt says null rather than
     * minting an artifact row that no surface can open. */
    addArtifact: async () => null,
    setBrowser: () => {},
    setPlan: () => {},
    toast: () => {}
  }
}

/** A compact argument hint for the engine's prompt — names and required keys. */
function argHint(tool: AgentTool): string {
  const schema = tool.inputSchema as {
    properties?: Record<string, unknown>
    required?: string[]
  }
  const names = Object.keys(schema?.properties ?? {})
  if (names.length === 0) return ''
  const required = new Set(schema?.required ?? [])
  return ` Arguments: ${names.map((n) => (required.has(n) ? `${n} (required)` : n)).join(', ')}.`
}

function describeFailure(error: unknown): string {
  if (error && typeof error === 'object' && 'issues' in error) {
    const issues = (error as { issues: Array<{ path: PropertyKey[]; message: string }> }).issues
    return issues
      .map((issue) => `${issue.path.filter((p): p is string => typeof p === 'string').join('.') || '<args>'}: ${issue.message}`)
      .join('; ')
  }
  return error instanceof Error ? error.message : String(error)
}

/**
 * Register SelfImpulse's tools under the engine's contract. Returns the names that
 * were added so the facade can state, in words, what the engine can now do.
 */
export function registerHostTools(ctx: ToolContext, options: { computerUse?: boolean } = {}): string[] {
  const added: string[] = []

  const tools = getBuiltinTools('cowork')
  /* Desktop control is opt-in, exactly as it is on the task loop. */
  if (options.computerUse) tools.push(...computerTools)

  for (const tool of tools) {
    if (SKIPPED.has(tool.name)) continue

    registerTool(tool.name, {
      name: tool.name,
      description: `${tool.title} — ${tool.description}${argHint(tool)}`,
      /* The host encodes the human gate in `approval`: `never` runs freely,
       * `policy` follows the task's permission mode, `always` needs a decision
       * in every mode. The engine only has a boolean gate, so anything that is
       * not `never` must be marked risky — otherwise the `always` tier would
       * be silently downgraded to "run without asking" on the engine path. */
      risky: tool.approval !== 'never',
      run: async (args) => {
        try {
          const parsed = tool.schema ? tool.schema.safeParse(args) : null
          if (parsed && !parsed.success) {
            return { output: `arguments refused: ${describeFailure(parsed.error)}`, ok: false }
          }
          const input = parsed ? parsed.data : args
          /* The engine host used to call `tool.execute` here directly, which put
           * every tool reachable from the engine outside Nomos policy, the
           * passport capability check, idempotency, quarantine and the receipt
           * chain — the same hole the crew path had before F20, on a second door.
           * The engine's own `risky` flag is a courtesy gate for its caller; the
           * gateway below is the authority. */
          const gatewayRes = await toolExecutionGateway.execute({
            ids: captainActionIds(ctx.task.id, ctx.task.id),
            tool: {
              name: tool.name,
              sideEffect: tool.sideEffect,
              risk: tool.risk,
              approval: tool.approval
            },
            args: (input && typeof input === 'object' ? input : {}) as Record<string, unknown>,
            execute: async () => {
              const result = await tool.execute(input, ctx)
              return { content: result.content, isError: result.isError }
            }
          })
          return { output: gatewayRes.content, ok: !gatewayRes.isError }
        } catch (error) {
          return { output: `the tool failed: ${describeFailure(error)}`, ok: false }
        }
      }
    })
    added.push(tool.name)
  }

  return added
}
