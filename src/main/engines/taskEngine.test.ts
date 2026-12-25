/**
 * Task engine compatibility: a task written before engines existed keeps its
 * mode and resolves to an engine on read; a task written now stores the engine
 * and derives the mode. The engine can never change after creation.
 */
import { describe, expect, it } from 'vitest'
import { EngineImmutableError } from './policy'
import {
  assertTaskEngineUnchanged,
  engineFieldsFor,
  requestedEngine,
  taskEngineId
} from './taskEngine'

describe('task engine resolution', () => {
  it('reads the stored engine first', () => {
    expect(taskEngineId({ engineId: 'work' })).toBe('work')
    expect(taskEngineId({ engineId: 'personal' })).toBe('personal')
  })

  it('maps an old task mode when no engine was stored', () => {
    expect(taskEngineId({ mode: 'chat' })).toBe('personal')
    expect(taskEngineId({ mode: 'cowork' })).toBe('work')
  })

  it('defaults to personal for an empty or missing record', () => {
    expect(taskEngineId({})).toBe('personal')
    expect(taskEngineId(undefined)).toBe('personal')
  })

  it('lets the engine win over a stale mode field', () => {
    expect(taskEngineId({ engineId: 'work', mode: 'chat' })).toBe('work')
    expect(taskEngineId({ engineId: 'personal', mode: 'cowork' })).toBe('personal')
  })

  it('reads an unknown stored engine id as the personal default without rewriting it', () => {
    const record = { engineId: 'future-engine', mode: 'cowork' }
    expect(taskEngineId(record)).toBe('personal')
    expect(record.engineId).toBe('future-engine')
  })

  it('derives the compatibility mode from the engine on write', () => {
    expect(engineFieldsFor('work')).toEqual({ engineId: 'work', mode: 'cowork' })
    expect(engineFieldsFor('personal')).toEqual({ engineId: 'personal', mode: 'chat' })
  })

  it('resolves a create request by engine first, then old mode', () => {
    expect(requestedEngine({ engineId: 'work', mode: 'chat' })).toBe('work')
    expect(requestedEngine({ mode: 'cowork' })).toBe('work')
    expect(requestedEngine({ mode: 'chat' })).toBe('personal')
    expect(requestedEngine(undefined)).toBe('personal')
  })
})

describe('engine immutability on tasks', () => {
  it('refuses a mode update that would move an old task to another engine', () => {
    expect(() => assertTaskEngineUnchanged({ mode: 'chat' }, { mode: 'cowork' })).toThrow(
      EngineImmutableError
    )
    expect(() => assertTaskEngineUnchanged({ mode: 'cowork' }, { mode: 'chat' })).toThrow(
      EngineImmutableError
    )
  })

  it('refuses an explicit engine switch', () => {
    expect(() =>
      assertTaskEngineUnchanged({ engineId: 'work', mode: 'cowork' }, { engineId: 'personal' })
    ).toThrow(EngineImmutableError)
  })

  it('accepts the same engine back and an absent request', () => {
    expect(assertTaskEngineUnchanged({ engineId: 'work' }, { engineId: 'work' })).toBe('work')
    expect(assertTaskEngineUnchanged({ engineId: 'work' }, {})).toBe('work')
    expect(assertTaskEngineUnchanged({ mode: 'chat' }, { mode: 'chat' })).toBe('personal')
  })
})
