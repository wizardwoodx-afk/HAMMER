/**
 * The Sub-agent Switchboard is engine-level capability, not a personal-only
 * extra: every one of its four tools belongs to the `core` pack, and both
 * engines enable core. A coworker on either engine therefore has the doors;
 * what it may do with them is decided by the mandate, the parent grant and
 * the switchboard's own fences (tested beside the switchboard itself).
 */
import { describe, expect, it } from 'vitest'
import { resolveEngine } from '@shared/engines'
import type { EngineId } from '@shared/engines'
import type { AgentTool } from '../agent/tools/types'
import { effectiveToolsForEngine } from './effective-tools'
import { actionClassOf, packOf } from './toolPacks'

const SWITCHBOARD_TOOLS = [
  'subagent_spawn',
  'subagent_call',
  'subagent_answer',
  'subagent_settle'
] as const

const ENGINE_IDS: readonly EngineId[] = ['personal', 'work']

/** A stand-in tool: effectiveTools only reads `name`. */
function tool(name: string): AgentTool {
  return { name } as AgentTool
}

describe('the sub-agent switchboard in the engine packs', () => {
  it('maps every switchboard tool to the core pack that both engines enable', () => {
    for (const engineId of ENGINE_IDS) {
      expect(resolveEngine(engineId).toolPacks.core?.enabled).toBe(true)
    }
    for (const name of SWITCHBOARD_TOOLS) {
      expect(packOf(name)).toBe('core')
    }
  })

  it('keeps every switchboard tool in the effective belt of both engines', () => {
    const registry = SWITCHBOARD_TOOLS.map((name) => tool(name))
    for (const engineId of ENGINE_IDS) {
      const ids = effectiveToolsForEngine(engineId, registry).tools.map((entry) => entry.id)
      expect(ids).toEqual([...SWITCHBOARD_TOOLS])
    }
  })

  it('never classifies a spawn or a call as a quiet read', () => {
    expect(actionClassOf('subagent_spawn')).toBe('stageable')
    expect(actionClassOf('subagent_call')).toBe('stageable')
    expect(actionClassOf('subagent_answer')).toBe('read')
    expect(actionClassOf('subagent_settle')).toBe('read')
  })
})
