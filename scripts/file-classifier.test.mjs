import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { candidateKeysFor, resolveImportFile, toKey } from './file-classifier.mjs'

const stemMap = (files) => new Map(files.map((file) => [toKey(file).replace(/\.(ts|tsx)$/, ''), toKey(file)]))

const posixAliases = [
  [/^@shared\//, 'src/shared/'],
  [/^@\//, 'src/renderer/src/app/']
]

describe('file classifier path resolution', () => {
  it('resolves relative imports on POSIX without malformed file URLs', () => {
    const fromFile = '/home/dev/app/src/main/index.ts'
    const byStem = stemMap([
      '/home/dev/app/src/main/util.ts',
      '/home/dev/app/src/shared/contracts.ts',
      '/home/dev/app/src/shared/dir/index.ts'
    ])
    const opts = { fromFile, rootDir: '/home/dev/app', aliases: posixAliases, pathApi: posix, byStem }

    expect(resolveImportFile('./util', opts)).toBe('/home/dev/app/src/main/util.ts')
    expect(resolveImportFile('../shared/contracts', opts)).toBe('/home/dev/app/src/shared/contracts.ts')
    expect(resolveImportFile('../shared/dir', opts)).toBe('/home/dev/app/src/shared/dir/index.ts')
  })

  it('resolves aliases and .js specifiers on POSIX', () => {
    const fromFile = '/home/dev/app/src/main/index.ts'
    const byStem = stemMap([
      '/home/dev/app/src/shared/injection.ts',
      '/home/dev/app/src/main/types.ts',
      '/home/dev/app/src/renderer/src/app/main.tsx'
    ])
    const opts = { fromFile, rootDir: '/home/dev/app', aliases: posixAliases, pathApi: posix, byStem }

    expect(resolveImportFile('@shared/injection', opts)).toBe('/home/dev/app/src/shared/injection.ts')
    expect(resolveImportFile('./types.js', opts)).toBe('/home/dev/app/src/main/types.ts')
    expect(resolveImportFile('@/main', opts)).toBe('/home/dev/app/src/renderer/src/app/main.tsx')
  })

  it('resolves relative and alias imports identically on Windows', () => {
    const fromFile = 'D:\\repo\\src\\main\\index.ts'
    const byStem = stemMap([
      'D:/repo/src/main/util.ts',
      'D:/repo/src/shared/contracts.ts',
      'D:/repo/src/main/types.ts'
    ])
    const opts = { fromFile, rootDir: 'D:\\repo', aliases: posixAliases, pathApi: win32, byStem }

    expect(resolveImportFile('./util', opts)).toBe('D:/repo/src/main/util.ts')
    expect(resolveImportFile('../shared/contracts', opts)).toBe('D:/repo/src/shared/contracts.ts')
    expect(resolveImportFile('@shared/contracts', opts)).toBe('D:/repo/src/shared/contracts.ts')
    expect(resolveImportFile('./types.js', opts)).toBe('D:/repo/src/main/types.ts')
  })

  it('prefers a sibling .ts file over a directory index, matching TypeScript', () => {
    const keys = candidateKeysFor('/home/dev/app/src/shared/rsirals')
    expect(keys.indexOf('/home/dev/app/src/shared/rsirals')).toBeLessThan(
      keys.indexOf('/home/dev/app/src/shared/rsirals/index')
    )
  })
})
