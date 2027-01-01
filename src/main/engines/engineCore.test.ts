/**
 * Engine core contract: effective tools respect both the engine's packs and
 * the coworker's own list; a tool without a declared class is irreversible;
 * hidden settings, disallowed models and engine switches are refused by the
 * core, not just the UI.
 */
import { describe, expect, it } from 'vitest'
import type { AgentTool } from '../agent/tools/types'
import { actionClassOf, packOf, toolMetadata } from './toolPacks'
import { effectiveTools, effectiveToolsForEngine } from './effective-tools'
import {
  EngineImmutableError,
  HiddenSettingError,
  ModelPolicyError,
  ToolPolicyError,
  assertEngineUnchanged,
  checkModelChoiceFor,
  checkSettingsPatchFor,
  checkToolPermissionFor,
  evaluateToolPolicyFor,
  resolveImmutableEngine
} from './policy'

/** A stand-in tool: effectiveTools only reads `name`. */
function tool(name: string): AgentTool {
  return { name } as AgentTool
}

describe('tool metadata', () => {
  it('treats an unknown tool as irreversible', () => {
    expect(actionClassOf('some_tool_that_does_not_exist')).toBe('irreversible')
    expect(toolMetadata('some_tool_that_does_not_exist').actionClass).toBe('irreversible')
  })

  it('declares a class and pack for known tools', () => {
    expect(actionClassOf('read_file')).toBe('read')
    expect(packOf('read_file')).toBe('core')
  })
})

describe('effectiveTools', () => {
  // read_file is core (both engines); teammate is messaging and
  // studio_compose_image is photos (personal only).
  const registry = [tool('read_file'), tool('teammate'), tool('studio_compose_image')]

  it('drops tools whose pack the engine denies', () => {
    const work = effectiveTools({ id: 'cw', engineId: 'work' }, registry)
    const ids = work.tools.map((t) => t.id)
    expect(ids).toContain('read_file')
    expect(ids).toContain('teammate') // workforce management is core, not messaging
    expect(ids).not.toContain('studio_compose_image') // photos are off on work
  })

  it('intersects with the coworker list on top of the engine', () => {
    const only = effectiveTools({ id: 'cw', engineId: 'personal', enabledTools: ['read_file'] }, registry)
    expect(only.tools.map((t) => t.id)).toEqual(['read_file'])
  })

  it('reports a requested pack the engine refuses instead of silently dropping it', () => {
    const report = effectiveTools({ id: 'cw', engineId: 'work', enabledTools: ['messaging'] }, registry)
    expect(report.refused).toEqual(expect.arrayContaining([{ requested: 'messaging', reason: 'pack_not_allowed' }]))
  })

  it('reports one refusal per requested entry, not one per duplicate', () => {
    const report = effectiveTools(
      {
        id: 'cw',
        engineId: 'work',
        enabledTools: ['messaging', 'messaging', 'studio_compose_image', 'studio_compose_image']
      },
      registry
    )
    expect(
      report.refused.filter((entry) => entry.requested === 'messaging' && entry.reason === 'pack_not_allowed')
    ).toHaveLength(1)
    expect(
      report.refused.filter(
        (entry) => entry.requested === 'studio_compose_image' && entry.reason === 'engine_denied'
      )
    ).toHaveLength(1)
  })

  it('gives the personal engine more tools than the work engine', () => {
    const personal = effectiveTools({ id: 'cw', engineId: 'personal' }, registry).tools.map((t) => t.id)
    const work = effectiveTools({ id: 'cw', engineId: 'work' }, registry).tools.map((t) => t.id)
    expect(personal.length).toBeGreaterThan(work.length)
  })

  it('exposes the same computation to a caller holding only an engine id', () => {
    const viaEngine = effectiveToolsForEngine('work', registry).tools.map((t) => t.id)
    const viaCoworker = effectiveTools({ id: 'cw', engineId: 'work' }, registry).tools.map((t) => t.id)
    expect(viaEngine).toEqual(viaCoworker)
    expect(effectiveToolsForEngine('personal', registry, ['teammate']).tools.map((t) => t.id)).toEqual([
      'teammate'
    ])
  })
})

describe('hidden settings are backend-rejected', () => {
  it('refuses chat colour and voice for a work coworker', () => {
    expect(() => checkSettingsPatchFor('work', { chatColor: '#f00' })).toThrow(HiddenSettingError)
    expect(() => checkSettingsPatchFor('work', { voice: 'aria' })).toThrow(HiddenSettingError)
  })

  it('accepts the same patch on personal, and unrelated keys everywhere', () => {
    expect(() => checkSettingsPatchFor('personal', { chatColor: '#f00' })).not.toThrow()
    expect(() => checkSettingsPatchFor('work', { name: 'ENTPS' })).not.toThrow()
  })

  it('ignores hidden keys carrying undefined (a full-form save)', () => {
    expect(() => checkSettingsPatchFor('work', { chatColor: undefined })).not.toThrow()
  })
})

describe('model policy', () => {
  it('blocks free-tier models on work but not personal', () => {
    const facts = { id: 'free-mini', freeTier: true }
    expect(() => checkModelChoiceFor('work', { model: 'free-mini', facts })).toThrow(ModelPolicyError)
    expect(() => checkModelChoiceFor('personal', { model: 'free-mini', facts })).not.toThrow()
  })

  it('requires an explicit model on work', () => {
    expect(() => checkModelChoiceFor('work', { model: null })).toThrow(ModelPolicyError)
    expect(() => checkModelChoiceFor('work', { model: 'frontier-1' })).not.toThrow()
  })
})

describe('engine immutability', () => {
  it('refuses a settings patch that would switch engines', () => {
    expect(() => checkSettingsPatchFor('work', { engineId: 'personal' })).toThrow(EngineImmutableError)
    expect(() => checkSettingsPatchFor('personal', { engineId: 'work' })).toThrow(EngineImmutableError)
  })

  it('allows the same engine back and ignores an absent field', () => {
    expect(() => checkSettingsPatchFor('work', { engineId: 'work' })).not.toThrow()
    expect(() => checkSettingsPatchFor('work', { name: 'ENTPS' })).not.toThrow()
  })

  it('exposes the typed guard for the coworker store', () => {
    let caught: unknown = null
    try {
      assertEngineUnchanged('personal', 'work')
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(EngineImmutableError)
    expect((caught as EngineImmutableError).code).toBe('engine/immutable')
    expect(() => assertEngineUnchanged('personal', undefined)).not.toThrow()
    expect(() => assertEngineUnchanged('personal', 'personal')).not.toThrow()
  })

  it('resolves immutable engine and rejects cross-engine drift', () => {
    expect(resolveImmutableEngine({ engineId: 'work', mode: 'chat' })).toBe('work')
    expect(resolveImmutableEngine({ engineId: 'personal' }, 'personal')).toBe('personal')
    expect(() => resolveImmutableEngine({ engineId: 'work' }, 'personal')).toThrow(EngineImmutableError)
  })
})

describe('tool & permission policy', () => {
  it('enforces pack and capability rules per engine', () => {
    const photos = evaluateToolPolicyFor('work', { name: 'studio_compose_image' })
    expect(photos.allowed).toBe(false)
    expect(photos.pack).toBe('photos')

    const crm = evaluateToolPolicyFor('personal', { name: 'erpnext_submit_doc' })
    expect(crm.allowed).toBe(false)
    expect(crm.pack).toBe('email_work')

    expect(() => checkToolPermissionFor('personal', { name: 'run_command', requiresCapability: 'shell' })).toThrow(
      ToolPolicyError
    )
    expect(checkToolPermissionFor('work', { name: 'erpnext_submit_doc' }).packMode).toBe('draft_only')
  })

  it('enforces allowAlwaysForIrreversible per engine', () => {
    const workDelete = evaluateToolPolicyFor('work', { name: 'delete_path' })
    expect(workDelete.allowed).toBe(true)
    expect(workDelete.approval).toBe('always_ask')
    expect(workDelete.allowAlways).toBe(false)

    const personalDelete = evaluateToolPolicyFor('personal', { name: 'delete_path' })
    expect(personalDelete.allowed).toBe(true)
    expect(personalDelete.approval).toBe('always_ask')
    expect(personalDelete.allowAlways).toBe(true)
  })
})
