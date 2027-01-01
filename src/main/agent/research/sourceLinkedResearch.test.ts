import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ToolContext } from '../tools/types'

// Electron is mocked once for every main-process suite by vitest.setup.mts.
// This suite only redirects the profile root, so nothing here can read or
// write the real profile.
const profile = vi.hoisted(() => ({ root: '' }))
vi.mock('../../paths', () => ({ getPaths: () => ({ root: profile.root }) }))

let root: string

beforeEach(async () => {
  vi.resetModules()
  root = await fs.mkdtemp(join(tmpdir(), 'si-research-store-'))
  profile.root = root
})

afterEach(async () => {
  vi.restoreAllMocks()
  await fs.rm(root, { recursive: true, force: true })
})

async function newStore(options: { maxFindings?: number } = {}) {
  const { ResearchAndProfileStore } = await import('./sourceLinkedResearch')
  return new ResearchAndProfileStore({ rootDir: root, ...options })
}

function context(): ToolContext {
  return {
    task: { id: 'research-tools-test', folders: [] } as ToolContext['task'],
    workspace: root,
    roots: [],
    allowShell: false,
    addArtifact: async () => null,
    setBrowser: () => undefined,
    setPlan: () => undefined,
    toast: () => undefined
  }
}

describe('ResearchAndProfileStore persistence', () => {
  it('round-trips findings and browser profiles across store instances', async () => {
    const first = await newStore()
    const finding = await first.saveFinding(
      'electron',
      'IPC handlers live in the main process',
      'https://electronjs.org/docs/latest'
    )
    await first.upsertProfile({
      id: 'work',
      label: 'Work',
      userDataDir: join(root, 'browser', 'work'),
      persistent: true
    })
    await first.setActiveProfile('work')

    const second = await newStore()
    expect(await second.listFindings()).toEqual([finding])
    expect(await second.listFindings('ELECT')).toEqual([finding])
    expect(await second.getProfile('work')).toMatchObject({ id: 'work', label: 'Work', persistent: true })
    expect(await second.listProfiles()).toHaveLength(1)
    expect(second.getActiveProfileSync()?.id).toBe('work')

    const document = JSON.parse(await fs.readFile(join(root, 'research', 'findings.json'), 'utf8'))
    expect(document.version).toBe(1)
    expect(document.findings).toHaveLength(1)
    const registry = JSON.parse(await fs.readFile(join(root, 'browser-profiles.json'), 'utf8'))
    expect(registry).toMatchObject({ version: 1, activeProfileId: 'work' })
  })

  it('does not trust a corrupt findings file, keeps it, and starts fresh on the next save', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.mkdir(join(root, 'research'), { recursive: true })
    await fs.writeFile(join(root, 'research', 'findings.json'), '{"version":1,"findings":[', 'utf8')

    const store = await newStore()
    expect(await store.listFindings()).toEqual([])
    await store.saveFinding('recovered', 'a fresh finding', 'https://example.com/page')
    expect(await store.listFindings()).toHaveLength(1)

    const names = await fs.readdir(join(root, 'research'))
    expect(names.some((name) => name.startsWith('findings.json.corrupt-'))).toBe(true)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a readable findings document'))
  })

  it('treats a corrupt profile registry as empty instead of crashing the browser', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.writeFile(join(root, 'browser-profiles.json'), 'not json at all', 'utf8')

    const store = await newStore()
    expect(store.getActiveProfileSync()).toBeNull()
    expect(await store.listProfiles()).toEqual([])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a readable browser-profile registry'))
  })
})

describe('ResearchAndProfileStore validation and bounds', () => {
  it('refuses a finding without a real http(s) source', async () => {
    const store = await newStore()
    for (const sourceUrl of ['', '   ', 'not a url', 'javascript:alert(1)', 'file:///etc/passwd', 'ftp://example.com/file']) {
      await expect(store.saveFinding('topic', 'summary', sourceUrl)).rejects.toThrow()
    }
    expect(await store.listFindings()).toEqual([])
    await expect(fs.stat(join(root, 'research', 'findings.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps only the newest findings', async () => {
    const store = await newStore({ maxFindings: 3 })
    for (let index = 0; index < 5; index += 1) {
      await store.saveFinding(`topic-${index}`, `summary ${index}`, 'https://example.com')
    }
    expect((await store.listFindings()).map((finding) => finding.topic)).toEqual(['topic-2', 'topic-3', 'topic-4'])
    const reopened = await newStore({ maxFindings: 3 })
    expect(await reopened.listFindings()).toHaveLength(3)
  })

  it('refuses an empty findings bound instead of silently keeping everything', async () => {
    const { ResearchAndProfileStore } = await import('./sourceLinkedResearch')
    expect(() => new ResearchAndProfileStore({ rootDir: root, maxFindings: 0 })).toThrow()
  })

  it('upserts and lists profiles, refusing invalid ones', async () => {
    const store = await newStore()
    await store.upsertProfile({ id: 'work', label: 'Work', userDataDir: join(root, 'work'), persistent: true })
    await store.upsertProfile({ id: 'personal', label: 'Personal', userDataDir: join(root, 'personal'), persistent: true })
    await store.upsertProfile({ id: 'work', label: 'Work (updated)', userDataDir: join(root, 'work'), persistent: true })

    expect((await store.listProfiles()).map((entry) => entry.id)).toEqual(['personal', 'work'])
    expect((await store.getProfile('work'))?.label).toBe('Work (updated)')
    expect(await store.getProfile('missing')).toBeUndefined()

    await expect(
      store.upsertProfile({ id: '../escape', label: 'bad', userDataDir: join(root, 'x'), persistent: true })
    ).rejects.toThrow()
    await expect(
      store.upsertProfile({ id: 'relative', label: 'bad', userDataDir: 'relative/dir', persistent: true })
    ).rejects.toThrow()
    await expect(store.setActiveProfile('nope')).rejects.toThrow()
  })

  it('falls back and says so once when the active profile id is unknown', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await fs.writeFile(
      join(root, 'browser-profiles.json'),
      JSON.stringify({ version: 1, activeProfileId: 'ghost', profiles: [] }),
      'utf8'
    )

    const store = await newStore()
    expect(store.getActiveProfileSync()).toBeNull()
    expect(store.getActiveProfileSync()).toBeNull()
    expect(warn.mock.calls.filter(([message]) => String(message).includes('ghost'))).toHaveLength(1)
  })
})

describe('research tools', () => {
  it('exposes save as a low-risk write and list as a read', async () => {
    const { researchTools } = await import('../tools/researchTools')
    const save = researchTools.find((tool) => tool.name === 'save_research_finding')!
    const list = researchTools.find((tool) => tool.name === 'list_research_findings')!
    expect(save).toMatchObject({ sideEffect: 'write', risk: 'low' })
    expect(list).toMatchObject({ sideEffect: 'read', risk: 'low', approval: 'never' })
  })

  it('never saves without an http(s) source and lists what was saved', async () => {
    const { researchTools } = await import('../tools/researchTools')
    const { researchAndProfileStore } = await import('./sourceLinkedResearch')
    const save = researchTools.find((tool) => tool.name === 'save_research_finding')!
    const list = researchTools.find((tool) => tool.name === 'list_research_findings')!
    const ctx = context()

    const refused = await save.execute({ topic: 'topic', summary: 'summary', sourceUrl: 'file:///etc/passwd' }, ctx)
    expect(refused.isError).toBe(true)
    expect(await researchAndProfileStore.listFindings()).toEqual([])

    const saved = await save.execute(
      { topic: 'electron', summary: 'IPC is handled in main', sourceUrl: 'https://electronjs.org' },
      ctx
    )
    expect(saved.isError).toBeFalsy()
    const listed = await list.execute({ topic: 'elect' }, ctx)
    expect(listed.content).toContain('https://electronjs.org')
    expect(listed.content).toContain('IPC is handled in main')
  })
})
