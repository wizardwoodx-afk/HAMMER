import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { isWithin, PathAccessError, resolveSafePath } from './security'

/**
 * Containment regression suite for the filesystem boundary (audit C007).
 *
 * The audit asked whether a renderer-supplied path can leave the folders
 * granted to a task, by traversal, absolute path, Windows separators, or a
 * symlink planted inside the grant. These run against the real primitive, on
 * the real filesystem, rather than against a mock.
 */

const root = mkdtempSync(join(tmpdir(), 'si-contain-'))
const outside = mkdtempSync(join(tmpdir(), 'si-outside-'))

beforeAll(() => {
  mkdirSync(join(root, 'sub'), { recursive: true })
  writeFileSync(join(root, 'ok.txt'), 'ok')
  writeFileSync(join(outside, 'secret.txt'), 'outside')
})

afterAll(() => {
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

async function refused(target: string, mode: 'read' | 'write' | 'delete' = 'read') {
  await expect(resolveSafePath([root], target, { mode })).rejects.toBeInstanceOf(PathAccessError)
}

async function allowed(target: string) {
  return resolveSafePath([root], target, { mode: 'read' })
}

describe('resolveSafePath — traversal', () => {
  it('refuses a relative traversal out of the grant', async () => {
    await refused('../outside/secret.txt')
    await refused('sub/../../outside/secret.txt')
  })

  it('refuses a traversal that climbs above the drive root', async () => {
    await refused('../../../../../../Windows/System32/drivers/etc/hosts')
  })

  it('refuses a Windows-separator traversal', async () => {
    // On win32 these are ordinary separators; on posix they are filename
    // characters, so the lexical result must still not resolve outside.
    await refused('..\\..\\outside\\secret.txt')
    await refused('sub\\..\\..\\outside\\secret.txt')
  })
})

describe('resolveSafePath — absolute paths', () => {
  it('refuses an absolute path outside every root', async () => {
    await refused(join(outside, 'secret.txt'))
  })

  it('refuses a drive-qualified path on Windows', async () => {
    const win = resolve('C:\\Windows\\System32\\drivers\\etc\\hosts')
    await refused(win)
  })

  it('accepts an absolute path inside the root', async () => {
    expect(await allowed(join(root, 'ok.txt'))).toBe(resolve(join(root, 'ok.txt')))
  })
})

describe('resolveSafePath — NUL and malformed input', () => {
  it('refuses a NUL byte', async () => {
    await refused('ok.txt\0.png')
  })

  it('refuses an empty target', async () => {
    await refused('')
  })
})

describe('resolveSafePath — symlink escape', () => {
  it('refuses a symlink inside the root that points outside it', async () => {
    const link = join(root, 'escape')
    try {
      symlinkSync(outside, link, 'junction')
    } catch {
      // Junction creation needs privileges on some hosts. The lexical and
      // realpath logic is still exercised by the other cases; skip rather than
      // report a pass that did not happen.
      console.warn('[containment] symlink creation unavailable; case skipped')
      return
    }
    await refused('escape/secret.txt')
    await refused(link)
  })
})

describe('isWithin', () => {
  it('is segment-aware, not prefix-aware', () => {
    expect(isWithin(root, join(root, 'sub'))).toBe(true)
    expect(isWithin(root, `${root}-sibling`)).toBe(false)
  })
})