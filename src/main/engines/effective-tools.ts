/**
 * What a coworker can actually do, computed in one place.
 *
 *   effectiveTools = toolRegistry ∩ engine.allowedPacks ∩ coworker.enabledTools
 *
 * then the engine's per-pack policy is applied (a pack the engine disables is
 * removed even if the coworker asked for it; a pack the person may not disable
 * stays even if they tried). UI, tool dispatch and tests all call this, so
 * they cannot disagree about a coworker's belt.
 *
 * `enabledTools` is the coworker's own list. For compatibility with records
 * written before engines existed, it may hold pack ids ("documents") or tool
 * ids ("read_document"); a pack entry enables every tool in it. Omitting it
 * means "everything the engine allows".
 */
import { resolveEngine } from '@shared/engines'
import type { EngineId, EngineDefinition } from '@shared/engines'
import type { AgentTool } from '../agent/tools/types'
import { actionClassOf, packOf, type ToolActionClass } from './toolPacks'

/** The coworker fields this resolver reads. Nothing else is consulted. */
export interface CoworkerToolSubject {
  id: string
  engineId: EngineId
  /** Tool ids or pack ids; omitted means every tool the engine allows. */
  enabledTools?: string[]
}

export interface EffectiveTool {
  id: string
  pack: string
  actionClass: ToolActionClass
  tool: AgentTool
}

export interface EffectiveToolsReport {
  engine: EngineDefinition
  tools: EffectiveTool[]
  /** Requested entries the engine or the registry refused, with the reason. */
  refused: Array<{ requested: string; reason: 'unknown' | 'pack_not_allowed' | 'engine_denied' }>
}

/** The packs an engine allows: enabled in its definition. */
export function allowedPacks(engine: EngineDefinition): string[] {
  return Object.entries(engine.toolPacks)
    .filter(([, policy]) => policy?.enabled)
    .map(([pack]) => pack)
}

/**
 * The full computation, with the refusal reasons kept for the UI's honest
 * "why isn't this tool here" line. `registry` is the assembled toolbelt (the
 * real one in production, a fixture in tests).
 */
export function effectiveTools(coworker: CoworkerToolSubject, registry: AgentTool[]): EffectiveToolsReport {
  const engine = resolveEngine(coworker.engineId)
  const allowed = new Set(allowedPacks(engine))
  const requested = coworker.enabledTools
  const refused: EffectiveToolsReport['refused'] = []

  const byId = new Map(registry.map((tool) => [tool.name, tool]))
  const knownPacks = new Set(Object.keys(engine.toolPacks))
  /* One line per refused request: a list that repeats an entry must not turn
   * into repeated "why isn't this here" rows in the UI. */
  const refuse = (entry: string, reason: EffectiveToolsReport['refused'][number]['reason']): void => {
    if (refused.some((existing) => existing.requested === entry && existing.reason === reason)) return
    refused.push({ requested: entry, reason })
  }

  const wants = (toolId: string): boolean => {
    if (requested === undefined) return true
    if (requested.includes(toolId)) return true
    return requested.includes(packOf(toolId))
  }

  if (requested !== undefined) {
    for (const entry of requested) {
      if (byId.has(entry)) continue
      if (knownPacks.has(entry) || allowed.has(entry)) {
        if (!allowed.has(entry)) refuse(entry, 'pack_not_allowed')
        continue
      }
      refuse(entry, 'unknown')
    }
  }

  const tools: EffectiveTool[] = []
  for (const tool of registry) {
    const pack = packOf(tool.name)
    if (!allowed.has(pack)) {
      if (requested?.includes(tool.name) || requested?.includes(pack)) {
        refuse(tool.name, 'engine_denied')
      }
      continue
    }
    if (!wants(tool.name)) continue
    tools.push({ id: tool.name, pack, actionClass: actionClassOf(tool.name), tool })
  }
  return { engine, tools, refused }
}

/** The tool ids a coworker can use, for a caller that only needs the names. */
export function effectiveToolIds(coworker: CoworkerToolSubject, registry: AgentTool[]): string[] {
  return effectiveTools(coworker, registry).tools.map((entry) => entry.id)
}

/**
 * The same computation for a caller that holds only an engine id (task
 * dispatch, the engine IPC listing): the engine is the subject, and the
 * coworker list is whatever the caller passes.
 */
export function effectiveToolsForEngine(
  engineId: EngineId,
  registry: AgentTool[],
  enabledTools?: string[]
): EffectiveToolsReport {
  return effectiveTools({ id: 'engine', engineId, enabledTools }, registry)
}
