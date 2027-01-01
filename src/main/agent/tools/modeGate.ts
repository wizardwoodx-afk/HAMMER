import type { TaskMode } from '@shared/types'
import { engineDisplayName, engineForMode, resolvedEngineId } from '@shared/engines'
import type { EngineId } from '@shared/engines'
import { evaluateToolPolicyFor, type ToolPolicyDecision } from '../../engines/policy'
import type { AgentTool, ModeCapability, ToolContext, ToolResult } from './types'

/**
 * Name-keyed capability requirements for tools that were defined before the
 * modes contract existed and cannot all be edited to declare requiresCapability.
 * A tool may also declare its own requirement; that declaration wins.
 */
const CAPABILITY_BY_TOOL: Record<string, ModeCapability> = {
  // Terminal
  run_command: 'shell',
  run_checks: 'shell',
  studio_commands: 'shell',
  studio_run: 'shell',
  // Driving real input into the machine is at least as loud as a shell
  rook_gui_actuate: 'shell',
  cowork_kinetic_actuate: 'shell',
  // Workspace file work against real folders
  write_file: 'workspace',
  edit_file: 'workspace',
  make_directory: 'workspace',
  move_path: 'workspace',
  delete_path: 'workspace',
  apply_changes: 'workspace',
  apply_code_patch: 'workspace',
  extract_archive: 'workspace',
  rook_code_patch: 'workspace',
  // The browser surface
  browser_open: 'browser',
  browser_task_controller_act: 'browser',
  browser_visual_act: 'browser',
  browser_stealth_search: 'browser',
  // Deliverable-producing tools
  create_document: 'artifacts',
  create_spreadsheet: 'artifacts',
  create_presentation: 'artifacts',
  create_pdf: 'artifacts',
  convert_document: 'artifacts',
  run_app_adapter: 'artifacts',
  rook_package_deliverable: 'artifacts'
}

export function requiredCapability(tool: AgentTool): ModeCapability | undefined {
  return tool.requiresCapability ?? CAPABILITY_BY_TOOL[tool.name]
}

/** Full engine-scoped tool and permission decision for a tool. */
export function toolPermissionForEngine(tool: AgentTool, engineId: EngineId): ToolPolicyDecision {
  return evaluateToolPolicyFor(engineId, {
    name: tool.name,
    requiresCapability: requiredCapability(tool),
    allowAlways: tool.allowAlways
  })
}

/** Whether the resolved engine grants both the pack and runtime capability this tool needs. */
export function toolAllowedForEngine(tool: AgentTool, engineId: EngineId): boolean {
  return toolPermissionForEngine(tool, engineId).allowed
}

/** Compatibility door: a task mode is only a spelling for an engine. */
export function toolAllowedForMode(tool: AgentTool, mode: TaskMode): boolean {
  return toolAllowedForEngine(tool, engineForMode(mode))
}

/**
 * The execution-time half of the refusal. Hiding a tool from the list is not
 * enough: a model that can name a tool it should not have is a hole, and other
 * seams (engine bridges, future assembles) may hand the same tool object to a
 * task whose engine forbids it. So every gated tool carries its own check
 * inside execute, keyed by the live task's engine rather than by the belt it
 * was assembled for.
 */
function enforceAtExecution(tool: AgentTool): AgentTool {
  const inner = tool.execute
  return {
    ...tool,
    execute: async (args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> => {
      if (ctx.task) {
        const engineId = resolvedEngineId(ctx.task)
        const decision = toolPermissionForEngine(tool, engineId)
        if (!decision.allowed) {
          const cap = requiredCapability(tool)
          const detail = cap
            ? `requires the ${cap} capability`
            : `belongs to the ${decision.pack} pack`
          return {
            content:
              `Mode gate: ${tool.name} ${detail}, ` +
              `which ${engineDisplayName(engineId)} does not allow. It did not run and produced no output. ` +
              `Never claim it ran or invent a result for it; tell the user plainly that ${engineDisplayName(engineId)} cannot do it here.`,
            isError: true
          }
        }
      }
      return inner(args, ctx)
    }
  }
}

/** Filter the assembled belt to the engine's capabilities and bolt the
 *  execution-time check onto everything that survived. */
export function gateToolsForEngine(tools: AgentTool[], engineId: EngineId): AgentTool[] {
  return tools.filter((tool) => toolAllowedForEngine(tool, engineId)).map(enforceAtExecution)
}

/** Compatibility door for callers that only hold the old mode. */
export function gateToolsForMode(tools: AgentTool[], mode: TaskMode): AgentTool[] {
  return gateToolsForEngine(tools, engineForMode(mode))
}
