/**
 * The coworker bridge (Agents page): creation resolves a real Engine onto the
 * teammate profile (effective toolbelt + approval posture), an update can
 * never move the Engine, and both replies are the secret-free view.
 *
 * The IPC schemas are exercised here too: engineId is required on create and
 * refused on update, so the registry's typed engine error stays a backstop
 * rather than the first line of defence.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveEngine } from '@shared/engines'
import type { EngineId } from '@shared/engines'
import { engineToolRegistry } from './agent/tools'
import { effectiveToolsForEngine } from './engines/effective-tools'
import { EngineImmutableError } from './engines/policy'
import { createTeammateForBridge, updateTeammateForBridge } from './ipc'
import { Schemas, validateIpc } from './ipcValidate'
import { TeammateService } from './services/teammateProfile'

function makeService(): TeammateService {
  return new TeammateService({ rootDir: mkdtempSync(join(tmpdir(), 'si-teammate-bridge-')) })
}

/** The tool names the Engine allows, from the same computation main uses. */
const engineToolNames = (engineId: EngineId): string[] =>
  effectiveToolsForEngine(engineId, engineToolRegistry(engineId)).tools.map((tool) => tool.id)

describe('the coworker IPC contract', () => {
  it('requires an engine on create', () => {
    expect(() =>
      validateIpc(Schemas.teammateCreate, { name: 'Wren', job: 'Research' }, 'teammate:create')
    ).toThrow(/engineId/)
  })

  it('rejects an engine on update, even beside a valid field', () => {
    expect(() =>
      validateIpc(
        Schemas.teammateUpdate,
        { id: 'teammate_1', engineId: 'work', name: 'Wren II' },
        'teammate:update'
      )
    ).toThrow(/Unrecognized key/)
  })

  it('accepts exactly the contract shapes', () => {
    expect(
      validateIpc(
        Schemas.teammateCreate,
        {
          name: 'Wren',
          job: 'Research',
          description: 'Reads the web',
          engineId: 'personal',
          model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
          avatarHue: 43,
          avatarGlyph: 'sun'
        },
        'teammate:create'
      )
    ).toEqual({
      name: 'Wren',
      job: 'Research',
      description: 'Reads the web',
      engineId: 'personal',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      avatarHue: 43,
      avatarGlyph: 'sun'
    })
    expect(
      validateIpc(Schemas.teammateUpdate, { id: 'teammate_1', name: 'Wren II' }, 'teammate:update')
    ).toEqual({ id: 'teammate_1', name: 'Wren II' })
  })

  it('bounds the avatar choice: an off-wheel hue or an unknown face is refused', () => {
    expect(() =>
      validateIpc(
        Schemas.teammateCreate,
        { name: 'Wren', job: 'Research', engineId: 'personal', avatarHue: 360 },
        'teammate:create'
      )
    ).toThrow(/avatarHue/)
    expect(() =>
      validateIpc(
        Schemas.teammateUpdate,
        { id: 'teammate_1', avatarGlyph: 'not-a-face' },
        'teammate:update'
      )
    ).toThrow(/avatarGlyph/)
  })
})

describe('creating a real coworker', () => {
  it('records the work Engine, its effective toolbelt and its approval posture', async () => {
    const service = makeService()
    const view = await createTeammateForBridge(service, {
      name: 'Atlas',
      job: 'Plans the quarter',
      description: 'Keeps the roadmap honest.',
      engineId: 'work',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' }
    })
    expect(view).toMatchObject({
      name: 'Atlas',
      job: 'Plans the quarter',
      description: 'Keeps the roadmap honest.',
      engineId: 'work',
      status: 'ready',
      model: { providerId: 'anthropic', modelId: 'claude-sonnet-4-5' },
      toolCount: engineToolNames('work').length
    })

    const stored = await service.get(view.id)
    expect(stored).toMatchObject({
      engineId: 'work',
      approvals: resolveEngine('work').approvals,
      enabledTools: engineToolNames('work')
    })
  })

  it('records the personal Engine and its own posture', async () => {
    const service = makeService()
    const view = await createTeammateForBridge(service, {
      name: 'Milo',
      job: 'Planner',
      engineId: 'personal'
    })
    const stored = await service.get(view.id)
    expect(stored).toMatchObject({
      engineId: 'personal',
      approvals: resolveEngine('personal').approvals,
      enabledTools: engineToolNames('personal')
    })
    expect(stored?.model).toBeNull()
  })

  it('carries the avatar choices onto the profile and back in the view', async () => {
    const service = makeService()
    const view = await createTeammateForBridge(service, {
      name: 'Milo',
      job: 'Planner',
      engineId: 'personal',
      avatarHue: 330,
      avatarGlyph: 'sun'
    })
    expect(view).toMatchObject({ avatarHue: 330, avatarGlyph: 'sun' })
    expect(await service.get(view.id)).toMatchObject({ avatarHue: 330, avatarGlyph: 'sun' })
  })

  it('returns only the secret-free view fields', async () => {
    const view = await createTeammateForBridge(makeService(), {
      name: 'Milo',
      job: 'Planner',
      engineId: 'personal'
    })
    expect(Object.keys(view).sort()).toEqual([
      'avatarGlyph',
      'avatarHue',
      'createdAt',
      'description',
      'engineId',
      'id',
      'job',
      'model',
      'name',
      'status',
      'toolCount'
    ])
    const serialized = JSON.stringify(view)
    for (const leak of ['instructions', 'reportsTo', 'approvals', 'enabledTools', 'rootDir', 'filePath']) {
      expect(serialized).not.toContain(leak)
    }
  })
})

describe('updating a coworker', () => {
  it('applies every editable field and keeps the Engine', async () => {
    const service = makeService()
    const created = await createTeammateForBridge(service, {
      name: 'Atlas',
      job: 'Planner',
      engineId: 'work'
    })
    const updated = await updateTeammateForBridge(service, {
      id: created.id,
      name: 'Atlas II',
      job: 'Chief planner',
      description: 'Owns the roadmap.',
      model: { providerId: 'openai', modelId: 'gpt-5' },
      avatarHue: 210,
      avatarGlyph: 'hexagon'
    })
    expect(updated).toMatchObject({
      id: created.id,
      name: 'Atlas II',
      job: 'Chief planner',
      description: 'Owns the roadmap.',
      engineId: 'work',
      model: { providerId: 'openai', modelId: 'gpt-5' },
      avatarHue: 210,
      avatarGlyph: 'hexagon'
    })
    expect((await service.get(created.id))?.engineId).toBe('work')
  })

  it('stores the standing instructions from create and replaces them on update', async () => {
    const service = makeService()
    const created = await createTeammateForBridge(service, {
      name: 'Atlas',
      job: 'Planner',
      engineId: 'work',
      instructions: 'Keeps the roadmap honest.\nFiles: C:\\\\plans\\roadmap.md'
    })
    expect((await service.get(created.id))?.instructions).toContain('Keeps the roadmap honest.')
    // the create view stays secret-free: no instructions key leaves by this bridge
    expect('instructions' in created).toBe(false)
    const updated = await updateTeammateForBridge(service, {
      id: created.id,
      instructions: 'Ask before promising a date.'
    })
    expect((await service.get(updated.id))?.instructions).toBe('Ask before promising a date.')
    expect('instructions' in updated).toBe(false)
  })

  it('refuses a smuggled engine change with the typed error', async () => {
    const service = makeService()
    const created = await createTeammateForBridge(service, {
      name: 'Atlas',
      job: 'Planner',
      engineId: 'work'
    })
    await expect(
      updateTeammateForBridge(service, { id: created.id, engineId: 'personal' })
    ).rejects.toBeInstanceOf(EngineImmutableError)
    expect((await service.get(created.id))?.engineId).toBe('work')
  })
})
