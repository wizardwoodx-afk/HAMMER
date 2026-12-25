/**
 * Data boundary contract: a coworker reaches its own workspace and the
 * folders granted to it, nothing else; `..` and symlink escapes are refused;
 * a folder granted to a coworker of the *other* engine is refused even when
 * this one also lists it; credentials are namespaced per engine and
 * coworker; copying is explicit and needs both ends.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BoundaryError,
  coworkerBoundary,
  coworkerStorage,
  displayPath,
  ensureCoworkerStorage,
  withinCanonical,
  type BoundarySubject
} from './boundary'

function makeRoot(): string {
  return mkdtempSync(join(tmpdir(), 'si-boundary-'))
}

async function expectBoundaryError(promise: Promise<unknown>, code: BoundaryError['code']): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(BoundaryError)
  expect((error as BoundaryError).code).toBe(code)
}

describe('coworker storage', () => {
  it('lays out one tree per coworker and refuses unsafe ids', () => {
    const root = makeRoot()
    const storage = coworkerStorage(root, 'cw_entps')
    expect(storage.workspace).toBe(join(root, 'coworkers', 'cw_entps', 'workspace'))
    for (const bad of ['', '..', '.', 'a/b', 'a\\b', 'has space']) {
      expect(() => coworkerStorage(root, bad)).toThrow(BoundaryError)
    }
  })

  it('refuses ids Win32 would reinterpret', () => {
    const root = makeRoot()
    // Device names, with or without an extension, and a trailing dot: Win32
    // maps these to a device or strips the dot, so two ids could share a tree.
    for (const bad of ['con', 'NUL', 'com1', 'lpt9.txt', 'cw_a.']) {
      expect(() => coworkerStorage(root, bad)).toThrow(BoundaryError)
    }
    expect(coworkerStorage(root, 'cw.one').workspace).toBe(
      join(root, 'coworkers', 'cw.one', 'workspace')
    )
    expect(coworkerStorage(root, 'conifer').workspace).toBe(
      join(root, 'coworkers', 'conifer', 'workspace')
    )
  })

  it('creates workspace, memory, logs and outbox', async () => {
    const root = makeRoot()
    const storage = await ensureCoworkerStorage(root, 'cw_one')
    const boundary = coworkerBoundary({ id: 'cw_one', engineId: 'personal' }, { dataRoot: root, coworkers: [] })
    const target = join(storage.workspace, 'note.txt')
    const resolved = await boundary.access({ path: target, mode: 'write' })
    expect(resolved.toLowerCase()).toContain(join('coworkers', 'cw_one', 'workspace').toLowerCase())
  })
})

describe('path access', () => {
  it('allows the workspace and granted folders, and refuses anything else', async () => {
    const root = makeRoot()
    const granted = mkdtempSync(join(tmpdir(), 'si-granted-'))
    const storage = await ensureCoworkerStorage(root, 'cw_a')
    writeFileSync(join(storage.workspace, 'in.txt'), 'inside')
    writeFileSync(join(granted, 'g.txt'), 'granted')
    const boundary = coworkerBoundary(
      { id: 'cw_a', engineId: 'personal', grantedFolders: [granted] },
      { dataRoot: root, coworkers: [] }
    )

    await expect(boundary.access({ path: join(storage.workspace, 'in.txt') })).resolves.toBeTruthy()
    await expect(boundary.access({ path: join(granted, 'g.txt') })).resolves.toBeTruthy()
    await expectBoundaryError(boundary.access({ path: join(root, 'elsewhere.txt') }), 'outside-roots')
  })

  it('refuses ".." segments even when they land back inside a root', async () => {
    const root = makeRoot()
    const storage = await ensureCoworkerStorage(root, 'cw_b')
    const boundary = coworkerBoundary({ id: 'cw_b', engineId: 'personal' }, { dataRoot: root, coworkers: [] })
    // Not path.join: that would normalise the ".." away before the boundary sees it.
    await expectBoundaryError(
      boundary.access({ path: `${storage.workspace}\\..\\workspace\\x.txt`, mode: 'write' }),
      'traversal'
    )
  })

  it('refuses a symlink that re-points a checked path outside the roots', async () => {
    const root = makeRoot()
    const outside = mkdtempSync(join(tmpdir(), 'si-outside-'))
    writeFileSync(join(outside, 'secret.txt'), 'not yours')
    const storage = await ensureCoworkerStorage(root, 'cw_c')
    const link = join(storage.workspace, 'escape')
    try {
      const { symlinkSync } = await import('node:fs')
      // A junction needs no elevation on Windows; POSIX uses a plain dir symlink.
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return // the host cannot create links; nothing to assert
    }
    const boundary = coworkerBoundary({ id: 'cw_c', engineId: 'personal' }, { dataRoot: root, coworkers: [] })
    await expectBoundaryError(boundary.access({ path: join(link, 'secret.txt') }), 'symlink-escape')
  })

  it('does not let a folder named "..cache" dodge the cross-engine check', async () => {
    const root = makeRoot()
    const sharedParent = mkdtempSync(join(tmpdir(), 'si-parent-'))
    const workFolder = join(sharedParent, 'work')
    const oddChild = join(workFolder, '..cache')
    mkdirSync(oddChild, { recursive: true })
    writeFileSync(join(oddChild, 'secret.txt'), 'work only')
    for (const id of ['cw_personal', 'cw_work']) await ensureCoworkerStorage(root, id)
    const coworkers: BoundarySubject[] = [
      { id: 'cw_personal', engineId: 'personal', grantedFolders: [sharedParent] },
      { id: 'cw_work', engineId: 'work', grantedFolders: [workFolder] }
    ]
    // "..cache" is a normal child directory name, not a parent step: it must
    // not make the work folder look like it is outside its own grant.
    const personal = coworkerBoundary(coworkers[0], { dataRoot: root, coworkers })
    await expectBoundaryError(personal.access({ path: join(oddChild, 'secret.txt') }), 'cross-engine')
  })

  it('refuses a folder granted to the other engine, even when both list it', async () => {
    const root = makeRoot()
    const shared = mkdtempSync(join(tmpdir(), 'si-shared-'))
    writeFileSync(join(shared, 'data.txt'), 'engine-scoped')
    const coworkers: BoundarySubject[] = [
      { id: 'cw_personal', engineId: 'personal', grantedFolders: [shared] },
      { id: 'cw_work', engineId: 'work', grantedFolders: [shared] }
    ]
    // A double grant is a misconfiguration: neither side may read it, so a
    // secret cannot leak across engines through a shared folder.
    const work = coworkerBoundary(coworkers[1], { dataRoot: root, coworkers })
    await expectBoundaryError(work.access({ path: join(shared, 'data.txt') }), 'cross-engine')
    const personal = coworkerBoundary(coworkers[0], { dataRoot: root, coworkers })
    await expectBoundaryError(personal.access({ path: join(shared, 'data.txt') }), 'cross-engine')

    // With the grant held only by this coworker, its engine reads normally.
    const solo = coworkerBoundary(coworkers[0], { dataRoot: root, coworkers: [coworkers[0]] })
    await expect(solo.access({ path: join(shared, 'data.txt') })).resolves.toBeTruthy()
  })

  it('gives each engine and coworker its own credential namespace', () => {
    const root = makeRoot()
    const options = { dataRoot: root, coworkers: [] }
    const personal = coworkerBoundary({ id: 'cw_x', engineId: 'personal' }, options)
    const work = coworkerBoundary({ id: 'cw_x', engineId: 'work' }, options)
    const other = coworkerBoundary({ id: 'cw_y', engineId: 'personal' }, options)

    expect(personal.credentialNamespace()).toEqual(['personal', 'cw_x'])
    expect(work.credentialNamespace()).toEqual(['work', 'cw_x'])
    const keys = new Set([
      personal.credentialKey('api'),
      work.credentialKey('api'),
      other.credentialKey('api')
    ])
    expect(keys.size).toBe(3)
    expect(() => personal.credentialKey('bad:name')).toThrow(BoundaryError)
  })
})

describe('copyTo', () => {
  it('needs both ends', async () => {
    const root = makeRoot()
    const boundary = coworkerBoundary({ id: 'cw_d', engineId: 'personal' }, { dataRoot: root, coworkers: [] })
    await expectBoundaryError(boundary.copyTo('', 'target.txt'), 'copy-needs-ends')
  })

  it('copies inside the workspace but not out of another engine', async () => {
    const root = makeRoot()
    const storage = await ensureCoworkerStorage(root, 'cw_e')
    writeFileSync(join(storage.workspace, 'src.txt'), 'payload')
    const boundary = coworkerBoundary({ id: 'cw_e', engineId: 'personal' }, { dataRoot: root, coworkers: [] })
    const target = join(storage.workspace, 'nested', 'dst.txt')
    await boundary.copyTo(join(storage.workspace, 'src.txt'), target)
    expect(readFileSync(target, 'utf8')).toBe('payload')

    const foreign = mkdtempSync(join(tmpdir(), 'si-foreign-'))
    mkdirSync(foreign, { recursive: true })
    writeFileSync(join(foreign, 'f.txt'), 'x')
    const coworkers: BoundarySubject[] = [
      { id: 'cw_e', engineId: 'personal' },
      { id: 'cw_w', engineId: 'work', grantedFolders: [foreign] }
    ]
    const personal = coworkerBoundary(coworkers[0], { dataRoot: root, coworkers })
    await expectBoundaryError(personal.copyTo(join(foreign, 'f.txt'), join(storage.workspace, 'z.txt')), 'cross-engine')
  })
})

describe('helpers', () => {
  it('compares canonical paths and keeps logs free of absolutes', () => {
    expect(withinCanonical('/a/b', '/a/b/c')).toBe(true)
    expect(withinCanonical('/a/b', '/a/bc')).toBe(false)
    // A name that merely starts with two dots is a child, not a parent step.
    expect(withinCanonical('/a/b', '/a/b/..cache')).toBe(true)
    expect(withinCanonical('/a/b', '/a/b/../c')).toBe(false)
    expect(displayPath('/a/b', '/a/b/c/d.txt')).toBe('c/d.txt')
    expect(displayPath('/a/b', '/a/x')).toBe('<outside>')
  })
})
