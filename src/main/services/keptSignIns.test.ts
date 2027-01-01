import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const root = vi.hoisted(() => ({ dir: '' }))
vi.mock('../paths', () => ({ getPaths: () => ({ root: root.dir }) }))
vi.mock('../store', () => ({ store: { getTask: (id: string) => (id === 'helper' ? undefined : { id, engineId: id.startsWith('p') ? 'personal' : 'work' }) } }))
vi.mock('../engines/taskEngine', () => ({ taskEngineId: (task: { engineId: string }) => task.engineId }))

beforeEach(() => {
  root.dir = mkdtempSync(join(tmpdir(), 'kept-'))
  vi.resetModules()
})
const load = () => import('./keptSignIns')

describe('sign in once', () => {
  it('shares between chats of one space and never across spaces', async () => {
    const { sharedSignInDir } = await load()
    expect(sharedSignInDir('p1', 'credentials')).toBe(sharedSignInDir('p2', 'credentials'))
    expect(sharedSignInDir('p1', 'credentials')).not.toBe(sharedSignInDir('w1', 'credentials'))
    expect(sharedSignInDir('p1', 'credentials')).not.toBe(sharedSignInDir('p1', 'search'))
  })
  it('gives a helper no sign-ins', async () => expect((await load()).sharedSignInDir('helper', 'credentials')).toBeNull())
  it('remembers being switched off', async () => {
    const first = await load()
    first.setKeepsSignIns(false)
    expect(first.sharedSignInDir('p1', 'search')).toBeNull()
    vi.resetModules()
    expect((await load()).keepsSignIns()).toBe(false)
  })
})
