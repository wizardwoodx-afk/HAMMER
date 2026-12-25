/**
 * Scope resolver contract: tolerant reads (missing, corrupt, tampered), atomic
 * writes, per-engine value resolution, and the typed refusal that keeps the
 * data boundary unshareable. The lazy root resolves through `getPaths()` only
 * when a default resolver is actually used.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { NeverShareScopeError } from '@shared/engines/scope'
import {
  ENGINE_SCOPE_FILE,
  EngineScopeResolver,
  defaultScopeRecord,
  normalizeScopeRecord
} from './scopeResolver'

const pathsMock = vi.hoisted(() => ({ root: '' }))
vi.mock('../paths', () => ({ getPaths: () => ({ root: pathsMock.root }) }))

function makeFile(): string {
  return join(mkdtempSync(join(tmpdir(), 'si-scope-')), 'scope.json')
}

const values = { personal: 'personal-value', work: 'work-value' }

describe('the default record', () => {
  it('fills every group with the owner-approved default', () => {
    const record = defaultScopeRecord()
    expect(record.scopes.brain).toBe('shared')
    expect(record.scopes.general).toBe('shared')
    expect(record.scopes.voice).toBe('personal')
    expect(record.scopes.approvals).toBe('personal')
    expect(record.scopes.workspace).toBe('personal')
    expect(record.shared).toEqual({})
  })

  it('returns a fresh record each time', () => {
    const first = defaultScopeRecord()
    first.scopes.brain = 'work'
    expect(defaultScopeRecord().scopes.brain).toBe('shared')
  })
})

describe('load', () => {
  it('falls back to the defaults when the file is missing', () => {
    const resolver = new EngineScopeResolver(makeFile())
    expect(resolver.load()).toEqual(defaultScopeRecord())
  })

  it('falls back to the defaults when the file is corrupt', () => {
    const file = makeFile()
    writeFileSync(file, '{ not json', 'utf8')
    expect(new EngineScopeResolver(file).load()).toEqual(defaultScopeRecord())
  })

  it('drops a shared value stored beside a non-shared choice', () => {
    const file = makeFile()
    writeFileSync(
      file,
      JSON.stringify({ scopes: { brain: 'personal' }, shared: { brain: 'stale-work-value' } }),
      'utf8'
    )
    expect(new EngineScopeResolver(file).load().shared.brain).toBeUndefined()
  })

  it('drops unknown groups, invalid choices and any share of the data boundary', () => {
    const file = makeFile()
    writeFileSync(
      file,
      JSON.stringify({
        scopes: { brain: 'shared', workspace: 'shared', nope: 'shared', voice: 'both' },
        shared: { brain: { model: 'm' }, workspace: 'leaked', nope: true }
      }),
      'utf8'
    )
    const record = new EngineScopeResolver(file).load()
    expect(record.scopes.brain).toBe('shared')
    expect(record.shared.brain).toEqual({ model: 'm' })
    expect(record.scopes.workspace).toBe('personal')
    expect(record.shared.workspace).toBeUndefined()
    expect(record.scopes.voice).toBe('personal')
    expect(record.shared).not.toHaveProperty('nope')
  })
})

describe('save', () => {
  it('writes atomically and reads back through a new resolver', () => {
    const file = makeFile()
    const resolver = new EngineScopeResolver(file)
    resolver.seedSharedFrom('brain', 'work', values)
    expect(existsSync(file)).toBe(true)
    const written = JSON.parse(readFileSync(file, 'utf8'))
    expect(written.scopes.brain).toBe('shared')
    expect(written.shared.brain).toBe('work-value')
    const reread = new EngineScopeResolver(file).load()
    expect(reread.scopes.brain).toBe('shared')
    expect(reread.shared.brain).toBe('work-value')
  })

  it('never persists a shared value for a group that is not shared', () => {
    const file = makeFile()
    const record = defaultScopeRecord()
    record.scopes.brain = 'work'
    record.shared.brain = 'stale-value'
    new EngineScopeResolver(file).save(record)
    expect(JSON.parse(readFileSync(file, 'utf8')).shared.brain).toBeUndefined()
  })

  it('sanitizes what it writes: a never-share share is never persisted', () => {
    const file = makeFile()
    const resolver = new EngineScopeResolver(file)
    const record = defaultScopeRecord()
    record.scopes.memory = 'shared'
    record.shared.memory = 'leaked'
    resolver.save(record)
    const written = JSON.parse(readFileSync(file, 'utf8'))
    expect(written.scopes.memory).toBe('personal')
    expect(written.shared.memory).toBeUndefined()
  })
})

describe('valueFor', () => {
  it('gives both engines the shared value once it is saved', () => {
    const resolver = new EngineScopeResolver(makeFile())
    resolver.seedSharedFrom('brain', 'personal', values)
    expect(resolver.valueFor('brain', 'personal', values)).toBe('personal-value')
    expect(resolver.valueFor('brain', 'work', values)).toBe('personal-value')
  })

  it('keeps each engine’s own value for a separate group', () => {
    const resolver = new EngineScopeResolver(makeFile())
    expect(resolver.valueFor('voice', 'personal', values)).toBe('personal-value')
    expect(resolver.valueFor('voice', 'work', values)).toBe('work-value')
  })

  it('keeps each engine’s own value for a never-share group', () => {
    const resolver = new EngineScopeResolver(makeFile())
    expect(resolver.valueFor('memory', 'personal', values)).toBe('personal-value')
    expect(resolver.valueFor('memory', 'work', values)).toBe('work-value')
  })

  it('falls back to the engine’s own value when a shared group has no value yet', () => {
    const resolver = new EngineScopeResolver(makeFile())
    const record = defaultScopeRecord()
    record.scopes.brain = 'shared'
    resolver.save(record)
    expect(resolver.valueFor('brain', 'work', values)).toBe('work-value')
  })
})

describe('setScope', () => {
  it('refuses a never-share group with a typed error and writes nothing', () => {
    const file = makeFile()
    const resolver = new EngineScopeResolver(file)
    expect(() => resolver.setScope('workspace', 'shared')).toThrow(NeverShareScopeError)
    expect(() => resolver.setScope('credentials', 'work')).toThrow(NeverShareScopeError)
    expect(existsSync(file)).toBe(false)
  })

  it('records the choice and drops the shared value when leaving shared', () => {
    const resolver = new EngineScopeResolver(makeFile())
    resolver.seedSharedFrom('brain', 'work', values)
    resolver.setScope('brain', 'personal')
    const record = resolver.load()
    expect(record.scopes.brain).toBe('personal')
    expect(record.shared.brain).toBeUndefined()
  })

  it('never resurrects a tampered shared value when a group is shared again', () => {
    const file = makeFile()
    writeFileSync(
      file,
      JSON.stringify({ scopes: { brain: 'personal' }, shared: { brain: 'stale-work-value' } }),
      'utf8'
    )
    const resolver = new EngineScopeResolver(file)
    resolver.setScope('brain', 'shared')
    expect(resolver.valueFor('brain', 'personal', values)).toBe('personal-value')
    expect(resolver.valueFor('brain', 'work', values)).toBe('work-value')
  })

  it('does not resurrect a dropped shared value when the group is shared again', () => {
    const resolver = new EngineScopeResolver(makeFile())
    resolver.seedSharedFrom('brain', 'work', values)
    resolver.setScope('brain', 'work')
    resolver.setScope('brain', 'shared')
    expect(resolver.load().shared.brain).toBeUndefined()
    expect(resolver.valueFor('brain', 'personal', values)).toBe('personal-value')
  })
})

describe('seedSharedFrom', () => {
  it('seeds from the named engine and marks the group shared', () => {
    const resolver = new EngineScopeResolver(makeFile())
    const record = resolver.seedSharedFrom('personality', 'work', values)
    expect(record.scopes.personality).toBe('shared')
    expect(record.shared.personality).toBe('work-value')
    expect(resolver.valueFor('personality', 'personal', values)).toBe('work-value')
  })

  it('refuses to seed a never-share group', () => {
    const resolver = new EngineScopeResolver(makeFile())
    expect(() => resolver.seedSharedFrom('logging', 'personal', values)).toThrow(NeverShareScopeError)
  })
})

describe('the lazy root', () => {
  it('resolves under the profile only when used', () => {
    pathsMock.root = mkdtempSync(join(tmpdir(), 'si-scope-root-'))
    const resolver = new EngineScopeResolver()
    expect(resolver.file()).toBe(join(pathsMock.root, ...ENGINE_SCOPE_FILE))
    resolver.setScope('brain', 'work')
    expect(existsSync(join(pathsMock.root, ...ENGINE_SCOPE_FILE))).toBe(true)
  })
})

describe('normalizeScopeRecord', () => {
  it('accepts garbage without throwing', () => {
    expect(normalizeScopeRecord(null)).toEqual(defaultScopeRecord())
    expect(normalizeScopeRecord('nope')).toEqual(defaultScopeRecord())
    expect(normalizeScopeRecord({ scopes: 4, shared: [] })).toEqual(defaultScopeRecord())
  })
})
