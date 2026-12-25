import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getTask, taskWorkspace, resolveSafePath, readdir, stat, realpath } = vi.hoisted(() => ({
  getTask: vi.fn(),
  taskWorkspace: vi.fn(() => '/w'),
  resolveSafePath: vi.fn(),
  readdir: vi.fn(),
  stat: vi.fn(),
  realpath: vi.fn()
}))

vi.mock('node:fs', () => ({ promises: { readdir, stat, realpath } }))
vi.mock('../store', () => ({ store: { getTask } }))
vi.mock('../paths', () => ({ taskWorkspace }))
vi.mock('../security', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../security')>()
  return { ...actual, resolveSafePath }
})

import { PathAccessError } from '../security'
import { listExplorerDirectory } from './fileExplorer'

interface DirItem {
  name: string
  dir?: boolean
  size?: number
  /** Where the entry really lives; set it outside the roots to model an escape. */
  real?: string
}

/** Point the fs mocks at one directory's contents, keyed by the entry name. */
function defineDir(items: DirItem[]): void {
  const byName = new Map(items.map((item) => [item.name, item]))
  const leaf = (path: string): string => String(path).split(/[\\/]/).pop() ?? ''

  readdir.mockImplementation(async () =>
    items.map((item) => ({ name: item.name, isDirectory: () => item.dir === true }))
  )
  realpath.mockImplementation(async (path: string) => byName.get(leaf(path))?.real ?? path)
  stat.mockImplementation(async (path: string) => {
    const item = byName.get(leaf(path))
    return {
      size: item?.size ?? 0,
      mtime: new Date('2020-01-02T03:04:05.000Z'),
      isDirectory: () => item?.dir === true
    }
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getTask.mockReturnValue({ folders: [], artifacts: [] })
  // '.' resolves to the workspace root; anything else resolves to itself.
  resolveSafePath.mockImplementation(async (roots: string[], target: string) =>
    target === '.' ? roots[0] : target
  )
  defineDir([])
})

describe('listExplorerDirectory', () => {
  it('refuses a path that escapes the granted folders', async () => {
    resolveSafePath.mockRejectedValue(
      new PathAccessError('Path is outside the folders granted to this task.')
    )

    await expect(listExplorerDirectory('task-1', '/w/../../etc/passwd')).rejects.toThrow(
      /outside the folders/i
    )
    expect(readdir).not.toHaveBeenCalled()
  })

  it('maps a raw filesystem failure to a short human message', async () => {
    readdir.mockRejectedValue(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }))

    await expect(listExplorerDirectory('task-1', '/w/gone')).rejects.toThrow(
      'That folder no longer exists.'
    )
  })

  it('lists a granted subdirectory through the governance layer', async () => {
    getTask.mockReturnValue({ folders: ['/g/report'], artifacts: [] })
    defineDir([{ name: 'summary.txt', size: 42 }])

    const listing = await listExplorerDirectory('task-1', '/g/report')

    expect(listing.path).toBe('/g/report')
    expect(listing.entries).toHaveLength(1)
    expect(listing.entries[0]).toMatchObject({ name: 'summary.txt', kind: 'file', size: 42 })
    expect(resolveSafePath.mock.calls[0][0]).toEqual(['/w', '/g/report'])
  })

  it('lists the workspace and a live grant at the top, but no lapsed grant', async () => {
    getTask.mockReturnValue({
      folders: ['/g/live', '/g/expired'],
      folderExpiries: { '/g/expired': '2000-01-01T00:00:00.000Z' },
      artifacts: []
    })

    const listing = await listExplorerDirectory('task-1', '')
    const paths = listing.entries.map((entry) => entry.relPath)

    expect(paths).toContain('.')
    expect(paths).toContain('/g/live')
    expect(paths).not.toContain('/g/expired')
    expect(listing.entries.every((entry) => entry.kind === 'directory')).toBe(true)
  })

  it('drops dot-directories and the skipped build folders', async () => {
    defineDir([
      { name: '.git', dir: true },
      { name: '.cache', dir: true },
      { name: 'node_modules', dir: true },
      { name: 'dist', dir: true },
      { name: 'src', dir: true },
      { name: 'notes.txt' }
    ])

    const listing = await listExplorerDirectory('task-1', '.')

    expect(listing.entries.map((entry) => entry.name)).toEqual(['src', 'notes.txt'])
  })

  it('sorts directories first, then by name ignoring case', async () => {
    defineDir([
      { name: 'zebra.txt' },
      { name: 'Apple', dir: true },
      { name: 'b-dir', dir: true },
      { name: 'a.txt' }
    ])

    const listing = await listExplorerDirectory('task-1', '.')

    expect(listing.entries.map((entry) => entry.name)).toEqual(['Apple', 'b-dir', 'a.txt', 'zebra.txt'])
    expect(listing.entries.map((entry) => entry.kind)).toEqual([
      'directory',
      'directory',
      'file',
      'file'
    ])
  })

  it('classifies each file with the app-wide classifier, not its own table', async () => {
    defineDir([
      { name: 'notes.md' },
      { name: 'clip.mp4' },
      { name: 'bundle.zip' },
      { name: 'Sheet.XLSX' },
      { name: 'folder', dir: true }
    ])

    const listing = await listExplorerDirectory('task-1', '.')

    const byName = new Map(listing.entries.map((entry) => [entry.name, entry.fileKind]))
    expect(byName.get('folder')).toBeUndefined()
    expect(byName.get('notes.md')).toBe('text')
    expect(byName.get('clip.mp4')).toBe('video')
    expect(byName.get('bundle.zip')).toBe('archive')
    expect(byName.get('Sheet.XLSX')).toBe('spreadsheet')
  })

  it('caps a large directory at 2000 rows and reports truncation without statting every name', async () => {
    defineDir(Array.from({ length: 2050 }, (_, i) => ({ name: `f${String(i).padStart(4, '0')}` })))

    const listing = await listExplorerDirectory('task-1', '.')

    expect(listing.entries).toHaveLength(2000)
    expect(listing.truncated).toBe(true)
    // The cap bounds work, not just the response: past 2000 rows the remaining
    // names are counted for the truncation flag but never statted.
    expect(stat).toHaveBeenCalledTimes(2000)
  })

  it('skips an entry whose real path leaves the granted roots', async () => {
    defineDir([
      { name: 'inside.txt' },
      { name: 'link.txt', real: '/elsewhere/outside.txt' }
    ])

    const listing = await listExplorerDirectory('task-1', '.')

    expect(listing.entries.map((entry) => entry.name)).toEqual(['inside.txt'])
  })
})
