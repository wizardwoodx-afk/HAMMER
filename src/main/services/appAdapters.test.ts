import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mcpMocks = vi.hoisted(() => ({
  statuses: [] as Array<{
    id: string
    name: string
    status: string
    error?: string
    tools: Array<{ name: string }>
  }>,
  configs: [] as Array<{ id: string; name: string; toolAllowlist?: string[] }>,
  connectCalls: [] as string[],
  pollsUntilReady: 0,
  callTool: async (_id: string, _tool: string, _args: Record<string, unknown>) => ({
    text: 'tool output',
    isError: false
  })
}))

vi.mock('./mcp', () => ({
  mcpManager: {
    getStatuses: () => {
      if (mcpMocks.pollsUntilReady > 0) {
        mcpMocks.pollsUntilReady -= 1
        return mcpMocks.statuses.map((s) => ({ ...s, status: 'starting', tools: [] }))
      }
      return mcpMocks.statuses
    },
    callTool: (id: string, tool: string, args: Record<string, unknown>) => mcpMocks.callTool(id, tool, args),
    connect: async (config: { id: string }) => {
      mcpMocks.connectCalls.push(config.id)
      mcpMocks.pollsUntilReady = 2
    }
  }
}))

vi.mock('../store', () => ({
  store: { getMcpServerConfigs: () => mcpMocks.configs }
}))
import {
  AdapterDraftStore,
  AdapterHistoryStore,
  AppAdapterRegistry,
  AppInstanceStore,
  ContextBundleStore,
  buildDefaultAdapterRegistry,
  type AppAdapterDefinition
} from './appAdapters'
import { CRAFT_APPS } from '../craftApps/catalog'

function fakeAdapter(id: string, extensions: string[]): AppAdapterDefinition {
  return {
    id,
    label: id,
    kind: 'builtin',
    category: 'Test',
    purpose: 'test adapter',
    extensions,
    operations: ['probe'],
    probe: async () => ({ health: 'ready', detail: 'ok' })
  }
}

describe('AppAdapterRegistry', () => {
  it('rejects duplicate and blank ids', () => {
    const registry = new AppAdapterRegistry()
    registry.register(fakeAdapter('one', ['.txt']))
    expect(() => registry.register(fakeAdapter('one', ['.md']))).toThrow(/already registered/)
    expect(() => registry.register(fakeAdapter('  ', ['.md']))).toThrow(/blank/)
  })

  it('finds adapters by extension regardless of dot/case', () => {
    const registry = new AppAdapterRegistry()
    registry.register(fakeAdapter('docs', ['.docx', '.pdf']))
    registry.register(fakeAdapter('sheets', ['.xlsx']))
    expect(registry.forExtension('docx').map((d) => d.id)).toEqual(['docs'])
    expect(registry.forExtension('.PDF').map((d) => d.id)).toEqual(['docs'])
    expect(registry.forExtension('.pptx')).toEqual([])
  })

  it('degrades a throwing probe to unknown without breaking the list', async () => {
    const registry = new AppAdapterRegistry()
    registry.register(fakeAdapter('good', ['.txt']))
    registry.register({
      ...fakeAdapter('bad', ['.md']),
      probe: async () => {
        throw new Error('kaboom')
      }
    })
    const list = await registry.list()
    expect(list.find((a) => a.id === 'good')?.health).toBe('ready')
    const bad = list.find((a) => a.id === 'bad')
    expect(bad?.health).toBe('unknown')
    expect(bad?.healthDetail).toContain('kaboom')
  })

  it('probe() throws for an unknown id and deep-probes when available', async () => {
    const registry = new AppAdapterRegistry()
    registry.register({
      ...fakeAdapter('cli', ['.pptx']),
      probe: async () => ({ health: 'ready' }),
      deepProbe: async () => ({ health: 'ready', version: '1.2.3' })
    })
    await expect(registry.probe('nope')).rejects.toThrow(/Unknown application adapter/)
    const info = await registry.probe('cli')
    expect(info.version).toBe('1.2.3')
  })
})

describe('buildDefaultAdapterRegistry', () => {
  it('registers the builtin document engine plus one adapter per catalogued CLI', () => {
    const registry = buildDefaultAdapterRegistry()
    expect(registry.get('documents')?.kind).toBe('builtin')
    for (const app of CRAFT_APPS) {
      expect(registry.get(app.id)?.kind).toBe('external-cli')
    }
    expect(registry.ids()).toHaveLength(CRAFT_APPS.length + 1)
  })

  it('routes .docx to both the builtin engine and the Word CLI adapter', () => {
    const registry = buildDefaultAdapterRegistry()
    const ids = registry.forExtension('.docx').map((d) => d.id)
    expect(ids).toContain('documents')
    expect(ids).toContain('wordcraft')
  })

  it('builtin document probe reports ready when its libraries load', async () => {
    const registry = buildDefaultAdapterRegistry()
    const info = await registry.probe('documents')
    expect(info.health).toBe('ready')
  })

  it('exposes executable operations on the listed adapters', async () => {
    const registry = buildDefaultAdapterRegistry()
    const list = await registry.list()
    expect(list.find((a) => a.id === 'documents')?.executableOperations).toContain('extract-text')
    expect(list.find((a) => a.id === 'wordcraft')?.executableOperations).toContain('detect')
  })
})

describe('AppAdapterRegistry.execute', () => {
  const workspace = tmpdir()

  function executableFake(id: string): AppAdapterDefinition {
    return {
      ...fakeAdapter(id, ['.txt']),
      operations: ['detect', 'frobnicate'],
      executableOperations: ['detect'],
      execute: async (operation, params) => ({
        summary: `${id}:${operation} ran`,
        text: typeof params.echo === 'string' ? params.echo : undefined
      })
    }
  }

  it('runs a declared executable operation against a real workspace', async () => {
    const registry = new AppAdapterRegistry().register(executableFake('fake'))
    const result = await registry.execute('fake', 'detect', { echo: 'hello' }, { workspace })
    expect(result.ok).toBe(true)
    expect(result.adapterId).toBe('fake')
    expect(result.operation).toBe('detect')
    expect(result.summary).toContain('ran')
    expect(result.text).toBe('hello')
  })

  it('rejects unknown adapters, undeclared operations, and non-executable operations', async () => {
    const registry = new AppAdapterRegistry().register(executableFake('fake'))
    await expect(registry.execute('nope', 'detect', {}, { workspace })).rejects.toThrow(/Unknown application adapter/)
    await expect(registry.execute('fake', 'explode', {}, { workspace })).rejects.toThrow(/has no operation/)
    await expect(registry.execute('fake', 'frobnicate', {}, { workspace })).rejects.toThrow(/not executable/)
  })

  it('rejects a workspace that is not an existing absolute directory', async () => {
    const registry = new AppAdapterRegistry().register(executableFake('fake'))
    await expect(registry.execute('fake', 'detect', {}, { workspace: 'relative/path' })).rejects.toThrow(/absolute/)
    await expect(
      registry.execute('fake', 'detect', {}, { workspace: join(workspace, 'definitely-not-here-xyz') })
    ).rejects.toThrow(/does not exist/)
  })

  it('documents adapter really extracts text and refuses paths outside the workspace', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-exec-'))
    try {
      await fs.writeFile(join(dir, 'plain.md'), '# Adapter proof\n\nHello from the registry.', 'utf8')
      const registry = buildDefaultAdapterRegistry()
      const extracted = await registry.execute('documents', 'extract-text', { path: 'plain.md' }, { workspace: dir })
      expect(extracted.ok).toBe(true)
      expect(extracted.text).toContain('Hello from the registry.')

      await expect(
        registry.execute('documents', 'extract-text', { path: '../outside.md' }, { workspace: dir })
      ).rejects.toThrow()

      await expect(
        registry.execute('documents', 'bogus-op', {}, { workspace: dir })
      ).rejects.toThrow(/has no operation/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('documents adapter really creates a .docx in the workspace', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-exec-'))
    try {
      const registry = buildDefaultAdapterRegistry()
      const created = await registry.execute(
        'documents',
        'create-document',
        { filename: 'made.docx', markdown: '# Made\n\nBy the registry.' },
        { workspace: dir }
      )
      expect(created.ok).toBe(true)
      expect(created.filePath).toContain('made.docx')
      const stat = await fs.stat(created.filePath!)
      expect(stat.isFile()).toBe(true)
      expect(stat.size).toBeGreaterThan(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('AdapterHistoryStore', () => {
  async function tempHistoryFile(): Promise<{ dir: string; file: string }> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-hist-'))
    return { dir, file: join(dir, 'history.json') }
  }

  const baseInput = {
    adapterId: 'documents',
    operation: 'create-document',
    workspace: 'C:\\ws',
    ok: true,
    summary: 'Created document x.docx.'
  }

  it('persists across instances and lists newest first with filters', async () => {
    const { dir, file } = await tempHistoryFile()
    try {
      const store = new AdapterHistoryStore(file)
      await store.append(baseInput)
      await store.append({ ...baseInput, adapterId: 'wordcraft', operation: 'detect', summary: 'ready' })

      const reloaded = new AdapterHistoryStore(file)
      const all = await reloaded.list()
      expect(all).toHaveLength(2)
      expect(all[0].adapterId).toBe('wordcraft')
      expect(await reloaded.list({ adapterId: 'documents' })).toHaveLength(1)
      expect(await reloaded.list({ workspace: 'C:\\elsewhere' })).toHaveLength(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('tracks per-file content revisions by SHA-256', async () => {
    const { dir, file } = await tempHistoryFile()
    try {
      const target = join(dir, 'a.txt')
      const store = new AdapterHistoryStore(file)
      await fs.writeFile(target, 'one', 'utf8')
      const first = await store.append({ ...baseInput, filePath: target })
      expect(first.fileRevision).toBe(1)
      expect(first.fileSha256).toMatch(/^[a-f0-9]{64}$/)

      const sameAgain = await store.append({ ...baseInput, filePath: target })
      expect(sameAgain.fileRevision).toBe(1)

      await fs.writeFile(target, 'two — changed', 'utf8')
      const changed = await store.append({ ...baseInput, filePath: target })
      expect(changed.fileRevision).toBe(2)
      expect(changed.fileSha256).not.toBe(first.fileSha256)

      const readOnly = await store.append({ ...baseInput, operation: 'extract-text', filePath: undefined })
      expect(readOnly.fileRevision).toBeUndefined()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  /* REGRESSION: ensureLoaded() flipped `loaded` before awaiting the read, so a
     list() racing the first append() let the append persist an empty book plus
     its one row, erasing every stored record. */
  it('does not lose an appended row to a list racing the first load', async () => {
    const { dir, file } = await tempHistoryFile()
    try {
      await fs.writeFile(
        file,
        JSON.stringify({
          version: 1,
          records: [
            {
              id: 'seed-1',
              adapterId: 'seed',
              operation: 'detect',
              workspace: 'C:\\ws',
              ok: true,
              summary: 'stored earlier',
              at: '2026-01-01T00:00:00.000Z'
            }
          ]
        }),
        'utf8'
      )
      const store = new AdapterHistoryStore(file)
      const realReadFile = fs.readFile
      let release!: () => void
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const spy = vi.spyOn(fs, 'readFile').mockImplementation((async (
        ...args: Parameters<typeof fs.readFile>
      ) => {
        await gate
        return (realReadFile as (...a: Parameters<typeof fs.readFile>) => ReturnType<typeof fs.readFile>)(
          ...args
        )
      }) as typeof fs.readFile)
      try {
        const listing = store.list()
        const appended = store.append(baseInput)
        release()
        await listing
        await appended
      } finally {
        spy.mockRestore()
      }

      const reloaded = new AdapterHistoryStore(file)
      const all = await reloaded.list()
      expect(all.map((record) => record.adapterId).sort()).toEqual(['documents', 'seed'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('quarantines a corrupt history file and starts empty', async () => {
    const { dir, file } = await tempHistoryFile()
    try {
      await fs.writeFile(file, '{not json', 'utf8')
      const store = new AdapterHistoryStore(file)
      expect(await store.list()).toEqual([])
      const names = await fs.readdir(dir)
      expect(names.some((n) => n.startsWith('history.json.corrupt-'))).toBe(true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('caps the book at 500 records, dropping the oldest', async () => {
    const { dir, file } = await tempHistoryFile()
    try {
      const seeded = Array.from({ length: 500 }, (_, i) => ({
        id: `seed-${i}`,
        adapterId: 'documents',
        operation: 'detect',
        workspace: 'C:\\ws',
        ok: true,
        summary: 'seeded',
        at: new Date(0).toISOString()
      }))
      await fs.writeFile(file, JSON.stringify({ version: 1, records: seeded }), 'utf8')
      const store = new AdapterHistoryStore(file)
      await store.append({ ...baseInput, summary: 'newest' })
      const list = await store.list({ limit: 500 })
      expect(list).toHaveLength(500)
      expect(list[0].summary).toBe('newest')
      expect(list.some((r) => r.id === 'seed-499')).toBe(false)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('registry execution recording', () => {
  it('records successes and failures, but not validation rejections', async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-hist-reg-'))
    try {
      const history = new AdapterHistoryStore(join(dir, 'history.json'))
      const registry = new AppAdapterRegistry({ history })
      registry.register({
        ...fakeAdapter('writer', ['.txt']),
        operations: ['write', 'explode'],
        executableOperations: ['write', 'explode'],
        execute: async (operation, params) => {
          if (operation === 'explode') throw new Error('handler blew up')
          const filePath = join(dir, 'out.txt')
          await fs.writeFile(filePath, String(params.content ?? 'x'), 'utf8')
          return { summary: 'wrote out.txt', filePath }
        }
      })

      await registry.execute('writer', 'write', { content: 'v1' }, { workspace: dir })
      await registry.execute('writer', 'write', { content: 'v2' }, { workspace: dir })
      await expect(registry.execute('writer', 'explode', {}, { workspace: dir })).rejects.toThrow(/handler blew up/)
      await expect(registry.execute('writer', 'nope', {}, { workspace: dir })).rejects.toThrow(/has no operation/)

      const records = await registry.history()
      expect(records).toHaveLength(3)
      expect(records[0].ok).toBe(false)
      expect(records[0].error).toContain('handler blew up')
      expect(records[1].fileRevision).toBe(2)
      expect(records[2].fileRevision).toBe(1)
      expect(records.every((r) => r.workspace === dir)).toBe(true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('adapter resource lifecycle (open → stage → revision-checked commit)', () => {
  async function lifecycleRegistry(): Promise<{ dir: string; registry: ReturnType<typeof buildDefaultAdapterRegistry> }> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-life-'))
    const registry = buildDefaultAdapterRegistry({
      history: new AdapterHistoryStore(join(dir, 'history.json')),
      drafts: new AdapterDraftStore(join(dir, 'drafts.json'))
    })
    return { dir, registry }
  }

  it('creates a new resource through stage + commit and records revision 1', async () => {
    const { dir, registry } = await lifecycleRegistry()
    try {
      const opened = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'notes.md' })
      expect(opened.draft.baseRevision).toBe(0)
      expect(opened.draft.baseSha256).toBeUndefined()
      expect(opened.draft.state).toBe('open')

      const staged = await registry.stageResource(opened.draft.id, '# Fresh\n\nCreated via draft.')
      expect(staged.state).toBe('staged')
      expect(staged.stagedSha256).toMatch(/^[a-f0-9]{64}$/)

      const committed = await registry.commitResource(opened.draft.id)
      expect(committed.fileRevision).toBe(1)
      expect(await fs.readFile(join(dir, 'notes.md'), 'utf8')).toContain('Created via draft.')

      const history = await registry.history()
      expect(history[0].operation).toBe('commit-resource')
      expect(history[0].fileRevision).toBe(1)

      await expect(registry.commitResource(opened.draft.id)).rejects.toThrow(/already committed/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses to commit over a file changed since open (conflict, not overwrite)', async () => {
    const { dir, registry } = await lifecycleRegistry()
    try {
      await fs.writeFile(join(dir, 'notes.md'), 'v1 original', 'utf8')
      const opened = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'notes.md' })
      expect(opened.draft.contentPreview).toContain('v1 original')
      await registry.stageResource(opened.draft.id, 'v2 mine')

      await fs.writeFile(join(dir, 'notes.md'), 'v3 someone else', 'utf8')
      await expect(registry.commitResource(opened.draft.id)).rejects.toThrow(/changed since it was opened/)
      expect(await fs.readFile(join(dir, 'notes.md'), 'utf8')).toBe('v3 someone else')

      const history = await registry.history()
      expect(history[0].ok).toBe(false)
      expect(history[0].operation).toBe('commit-resource')
      expect(history[0].error).toContain('changed since it was opened')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('commits cleanly on the second generation after re-open', async () => {
    const { dir, registry } = await lifecycleRegistry()
    try {
      await fs.writeFile(join(dir, 'notes.md'), 'gen one', 'utf8')
      const first = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'notes.md' })
      await registry.stageResource(first.draft.id, 'gen two')
      const c1 = await registry.commitResource(first.draft.id)
      expect(c1.fileRevision).toBe(1)

      const second = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'notes.md' })
      expect(second.draft.baseRevision).toBe(1)
      expect(second.currentRevision).toBe(1)
      await registry.stageResource(second.draft.id, 'gen three')
      const c2 = await registry.commitResource(second.draft.id)
      expect(c2.fileRevision).toBe(2)
      expect(await fs.readFile(join(dir, 'notes.md'), 'utf8')).toBe('gen three')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('validates adapter, extension, path containment, stage-before-commit, and discard', async () => {
    const { dir, registry } = await lifecycleRegistry()
    try {
      await expect(
        registry.openResource({ adapterId: 'nope', workspace: dir, path: 'a.md' })
      ).rejects.toThrow(/Unknown application adapter/)
      await expect(
        registry.openResource({ adapterId: 'documents', workspace: dir, path: 'movie.xyz' })
      ).rejects.toThrow(/does not handle/)
      await expect(
        registry.openResource({ adapterId: 'documents', workspace: dir, path: '../outside.md' })
      ).rejects.toThrow()

      const opened = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'a.md' })
      await expect(registry.commitResource(opened.draft.id)).rejects.toThrow(/Nothing is staged/)

      await registry.stageResource(opened.draft.id, 'first staged')
      const restaged = await registry.stageResource(opened.draft.id, 'second staged wins')
      expect(restaged.stagedContent).toBe('second staged wins')

      const discarded = await registry.discardResource(opened.draft.id)
      expect(discarded.state).toBe('discarded')
      await expect(registry.stageResource(opened.draft.id, 'too late')).rejects.toThrow(/discarded/)
      await expect(registry.commitResource(opened.draft.id)).rejects.toThrow(/discarded/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('context bundles (multi-resource revision sets)', () => {
  async function bundleRegistry(): Promise<{ dir: string; registry: ReturnType<typeof buildDefaultAdapterRegistry> }> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-bundle-'))
    const registry = buildDefaultAdapterRegistry({
      history: new AdapterHistoryStore(join(dir, 'history.json')),
      drafts: new AdapterDraftStore(join(dir, 'drafts.json')),
      bundles: new ContextBundleStore(join(dir, 'bundles.json'))
    })
    return { dir, registry }
  }

  it('pins files, then reports unchanged / changed / missing honestly', async () => {
    const { dir, registry } = await bundleRegistry()
    try {
      await fs.writeFile(join(dir, 'a.md'), 'alpha', 'utf8')
      await fs.writeFile(join(dir, 'b.md'), 'beta', 'utf8')
      const bundle = await registry.createContextBundle({
        name: 'pin set',
        workspace: dir,
        paths: ['a.md', 'b.md', 'a.md']
      })
      expect(bundle.entries).toHaveLength(2) // duplicate path deduped
      expect(bundle.entries[0].textSnapshot).toContain('alpha')
      expect(bundle.entries[0].sha256).toMatch(/^[a-f0-9]{64}$/)

      const clean = await registry.checkContextBundle(bundle.id)
      expect(clean.entries.every((e) => e.status === 'unchanged')).toBe(true)

      await fs.writeFile(join(dir, 'b.md'), 'beta CHANGED', 'utf8')
      await fs.rm(join(dir, 'a.md'))
      const dirty = await registry.checkContextBundle(bundle.id)
      const byPath = Object.fromEntries(dirty.entries.map((e) => [e.path, e.status]))
      expect(byPath['a.md']).toBe('missing')
      expect(byPath['b.md']).toBe('changed')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('captures the history revision of lifecycle-committed files', async () => {
    const { dir, registry } = await bundleRegistry()
    try {
      const opened = await registry.openResource({ adapterId: 'documents', workspace: dir, path: 'gen.md' })
      await registry.stageResource(opened.draft.id, 'generation one')
      await registry.commitResource(opened.draft.id)

      const bundle = await registry.createContextBundle({ name: 'gens', workspace: dir, paths: ['gen.md'] })
      expect(bundle.entries[0].revision).toBe(1)
      const check = await registry.checkContextBundle(bundle.id)
      expect(check.entries[0]).toMatchObject({ status: 'unchanged', capturedRevision: 1, currentRevision: 1 })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects missing files, escapes, bad names — and lists without snapshots', async () => {
    const { dir, registry } = await bundleRegistry()
    try {
      await fs.writeFile(join(dir, 'a.md'), 'alpha', 'utf8')
      await expect(
        registry.createContextBundle({ name: 'x', workspace: dir, paths: ['missing.md'] })
      ).rejects.toThrow()
      await expect(
        registry.createContextBundle({ name: 'x', workspace: dir, paths: ['../outside.md'] })
      ).rejects.toThrow()
      await expect(
        registry.createContextBundle({ name: ' ', workspace: dir, paths: ['a.md'] })
      ).rejects.toThrow(/name/)

      const bundle = await registry.createContextBundle({ name: 'listed', workspace: dir, paths: ['a.md'] })
      const listed = await registry.listContextBundles()
      expect(listed).toHaveLength(1)
      expect(listed[0].entries[0].textSnapshot).toBeUndefined()

      const full = await registry.getContextBundle(bundle.id)
      expect(full.entries[0].textSnapshot).toContain('alpha')

      expect(await registry.deleteContextBundle(bundle.id)).toEqual({ deleted: true })
      expect(await registry.deleteContextBundle(bundle.id)).toEqual({ deleted: false })
      await expect(registry.getContextBundle(bundle.id)).rejects.toThrow(/Unknown context bundle/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('application instances (tabs over the registry)', () => {
  async function instanceRegistry(): Promise<{ dir: string; registry: ReturnType<typeof buildDefaultAdapterRegistry> }> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-inst-'))
    const registry = buildDefaultAdapterRegistry({
      history: new AdapterHistoryStore(join(dir, 'history.json')),
      drafts: new AdapterDraftStore(join(dir, 'drafts.json')),
      bundles: new ContextBundleStore(join(dir, 'bundles.json')),
      instances: new AppInstanceStore(join(dir, 'instances.json'))
    })
    return { dir, registry }
  }

  it('opens a file-backed instance, stages+commits through it, and rotates the draft', async () => {
    const { dir, registry } = await instanceRegistry()
    try {
      await fs.writeFile(join(dir, 'tab.md'), 'tab generation one', 'utf8')
      const created = await registry.createInstance({ adapterId: 'documents', workspace: dir, path: 'tab.md' })
      expect(created.instance.state).toBe('open')
      expect(created.draft?.contentPreview).toContain('tab generation one')
      expect(created.instance.draftId).toBe(created.draft!.id)

      await registry.stageInstanceDraft(created.instance.id, 'tab generation two')
      const committed = await registry.commitInstanceDraft(created.instance.id)
      expect(committed.commit.fileRevision).toBe(1)
      expect(committed.draft).toBeDefined()
      expect(committed.draft!.id).not.toBe(created.draft!.id)
      expect(committed.draft!.baseRevision).toBe(1)
      expect(committed.instance.draftId).toBe(committed.draft!.id)
      expect(await fs.readFile(join(dir, 'tab.md'), 'utf8')).toBe('tab generation two')

      const listed = await registry.listInstances({ state: 'open' })
      expect(listed.map((i) => i.id)).toContain(created.instance.id)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('closing an instance discards its staged draft without touching the file', async () => {
    const { dir, registry } = await instanceRegistry()
    try {
      await fs.writeFile(join(dir, 'tab.md'), 'keep me', 'utf8')
      const created = await registry.createInstance({ adapterId: 'documents', workspace: dir, path: 'tab.md' })
      await registry.stageInstanceDraft(created.instance.id, 'never landed')
      const closed = await registry.closeInstance(created.instance.id)
      expect(closed.state).toBe('closed')
      const draft = await registry.getResourceDraft(created.draft!.id)
      expect(draft.state).toBe('discarded')
      expect(await fs.readFile(join(dir, 'tab.md'), 'utf8')).toBe('keep me')

      await expect(registry.activateInstance(created.instance.id)).rejects.toThrow(/closed/)
      await expect(registry.stageInstanceDraft(created.instance.id, 'x')).rejects.toThrow(/closed/)
      expect(await registry.listInstances({ state: 'open' })).toHaveLength(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('validates adapter/extension/file for file-backed instances; bare instances cannot stage', async () => {
    const { dir, registry } = await instanceRegistry()
    try {
      await expect(
        registry.createInstance({ adapterId: 'nope', workspace: dir })
      ).rejects.toThrow(/Unknown application adapter/)
      const fresh = await registry.createInstance({ adapterId: 'documents', workspace: dir, path: 'gone.md' })
      expect(fresh.draft!.baseRevision).toBe(0)
      expect(fresh.draft!.baseSha256).toBeUndefined()
      await registry.closeInstance(fresh.instance.id)
      await expect(
        registry.createInstance({ adapterId: 'documents', workspace: dir, path: 'clip.xyz' })
      ).rejects.toThrow(/does not handle/)

      const bare = await registry.createInstance({ adapterId: 'documents', workspace: dir, label: 'scratch' })
      expect(bare.instance.label).toBe('scratch')
      expect(bare.draft).toBeUndefined()
      await expect(registry.stageInstanceDraft(bare.instance.id, 'x')).rejects.toThrow(/no resource draft/)
      const activated = await registry.activateInstance(bare.instance.id)
      expect(activated.lastActiveAt >= bare.instance.lastActiveAt).toBe(true)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('persists instances across store instances', async () => {
    const { dir, registry } = await instanceRegistry()
    try {
      const created = await registry.createInstance({ adapterId: 'documents', workspace: dir, label: 'persisted' })
      const reopened = buildDefaultAdapterRegistry({
        history: new AdapterHistoryStore(join(dir, 'history.json')),
        drafts: new AdapterDraftStore(join(dir, 'drafts.json')),
        bundles: new ContextBundleStore(join(dir, 'bundles.json')),
        instances: new AppInstanceStore(join(dir, 'instances.json'))
      })
      const got = await reopened.getInstance(created.instance.id)
      expect(got.label).toBe('persisted')
      expect(got.state).toBe('open')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe('supervised MCP hosts', () => {
  beforeEach(() => {
    mcpMocks.statuses = [
      { id: 'srv1', name: 'Echo Server', status: 'ready', tools: [{ name: 'echo' }, { name: 'blocked-tool' }] },
      { id: 'srv2', name: 'Starting Server', status: 'starting', tools: [] },
      { id: 'srv3', name: 'Broken Server', status: 'error', error: 'spawn failed', tools: [] }
    ]
    mcpMocks.configs = [
      { id: 'srv1', name: 'Echo Server', toolAllowlist: ['echo'] },
      { id: 'srv2', name: 'Starting Server' },
      { id: 'srv3', name: 'Broken Server' }
    ]
    mcpMocks.connectCalls = []
    mcpMocks.pollsUntilReady = 0
    mcpMocks.callTool = async () => ({ text: 'tool output', isError: false })
  })

  async function mcpRegistry(): Promise<{ dir: string; registry: AppAdapterRegistry }> {
    const dir = await fs.mkdtemp(join(tmpdir(), 'adapter-mcp-'))
    const registry = new AppAdapterRegistry({
      history: new AdapterHistoryStore(join(dir, 'history.json'))
    })
    return { dir, registry }
  }

  it('maps manager statuses to host health', async () => {
    const { dir, registry } = await mcpRegistry()
    try {
      const hosts = await registry.listMcpHosts()
      const byId = Object.fromEntries(hosts.map((h) => [h.serverId, h]))
      expect(byId.srv1.health).toBe('ready')
      expect(byId.srv1.tools).toEqual(['echo', 'blocked-tool'])
      expect(byId.srv2.health).toBe('unknown')
      expect(byId.srv3.health).toBe('missing')
      expect(byId.srv3.error).toBe('spawn failed')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('calls an allowlisted tool and records it in history', async () => {
    const { dir, registry } = await mcpRegistry()
    try {
      const result = await registry.executeMcpOperation('srv1', 'echo', { say: 'hi' }, { workspace: dir })
      expect(result).toMatchObject({ serverId: 'srv1', tool: 'echo', ok: true, text: 'tool output' })
      const history = await registry.history()
      expect(history).toHaveLength(1)
      expect(history[0]).toMatchObject({ adapterId: 'mcp:srv1', operation: 'tool:echo', ok: true })
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects unknown server/tool, not-ready hosts, and non-allowlisted tools before recording', async () => {
    const { dir, registry } = await mcpRegistry()
    try {
      await expect(registry.executeMcpOperation('nope', 'echo', {}, { workspace: dir })).rejects.toThrow(/Unknown MCP server/)
      await expect(registry.executeMcpOperation('srv1', 'explode', {}, { workspace: dir })).rejects.toThrow(/has no tool/)
      await expect(registry.executeMcpOperation('srv2', 'echo', {}, { workspace: dir })).rejects.toThrow(/not ready/)
      await expect(registry.executeMcpOperation('srv1', 'blocked-tool', {}, { workspace: dir })).rejects.toThrow(/not allowlisted/)
      expect(await registry.history()).toHaveLength(0)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('records tool errors as failed history and surfaces them', async () => {
    const { dir, registry } = await mcpRegistry()
    try {
      mcpMocks.callTool = async () => ({ text: 'server said no', isError: true })
      await expect(registry.executeMcpOperation('srv1', 'echo', {}, { workspace: dir })).rejects.toThrow(/server said no/)
      const history = await registry.history()
      expect(history).toHaveLength(1)
      expect(history[0].ok).toBe(false)
      expect(history[0].error).toContain('server said no')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('restart reconnects and waits for the host to settle, recording the outcome', async () => {
    const { dir, registry } = await mcpRegistry()
    try {
      const view = await registry.restartMcpHost('srv1')
      expect(mcpMocks.connectCalls).toEqual(['srv1'])
      expect(view.status).toBe('ready')
      expect(view.health).toBe('ready')
      const history = await registry.history()
      expect(history[0]).toMatchObject({ adapterId: 'mcp:srv1', operation: 'host-restart', ok: true })
      await expect(registry.restartMcpHost('ghost')).rejects.toThrow(/Unknown MCP server/)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
