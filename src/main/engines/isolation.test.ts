/**
 * Engine isolation contract: the engine a task resolves to is the authority
 * for the folders it may reach and the credentials it can address.
 *
 *   - a personal-engine task reading a work-engine granted folder fails;
 *   - the reverse fails;
 *   - `..` traversal and symlink escapes fail;
 *   - a credential saved under one engine+coworker namespace is not readable
 *     from the other.
 */
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  BoundaryError,
  coworkerBoundary,
  ensureCoworkerStorage,
  type BoundarySubject
} from './boundary'
import { engineFolderRefusal, engineWorkspaceRoots, workspaceSubjectsFromTasks } from './workspace'

function makeRoot(prefix = 'si-isolation-'): string {
  return mkdtempSync(join(tmpdir(), prefix))
}

async function expectBoundaryError(promise: Promise<unknown>, code: BoundaryError['code']): Promise<void> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(BoundaryError)
  expect((error as BoundaryError).code).toBe(code)
}

/** A work folder granted to a work coworker, and a personal one. */
async function twoEngineWorld(): Promise<{
  dataRoot: string
  workFolder: string
  personalFolder: string
  coworkers: BoundarySubject[]
}> {
  const dataRoot = makeRoot()
  const workFolder = makeRoot('si-work-granted-')
  const personalFolder = makeRoot('si-personal-granted-')
  writeFileSync(join(workFolder, 'contract.txt'), 'work only')
  writeFileSync(join(personalFolder, 'diary.txt'), 'personal only')
  await ensureCoworkerStorage(dataRoot, 'cw_work')
  await ensureCoworkerStorage(dataRoot, 'cw_personal')
  return {
    dataRoot,
    workFolder,
    personalFolder,
    coworkers: [
      { id: 'cw_work', engineId: 'work', grantedFolders: [workFolder] },
      { id: 'cw_personal', engineId: 'personal', grantedFolders: [personalFolder] }
    ]
  }
}

describe('cross-engine folder access', () => {
  it('refuses a personal task reading a work-granted folder', async () => {
    const { dataRoot, workFolder, coworkers } = await twoEngineWorld()
    const personal = coworkerBoundary(coworkers[1], { dataRoot, coworkers })
    await expectBoundaryError(personal.access({ path: join(workFolder, 'contract.txt') }), 'cross-engine')
  })

  it('refuses a work task reading a personal-granted folder', async () => {
    const { dataRoot, personalFolder, coworkers } = await twoEngineWorld()
    const work = coworkerBoundary(coworkers[0], { dataRoot, coworkers })
    await expectBoundaryError(work.access({ path: join(personalFolder, 'diary.txt') }), 'cross-engine')
  })

  it('refuses both sides when the same folder is granted to both engines', async () => {
    const dataRoot = makeRoot()
    const shared = makeRoot('si-shared-')
    writeFileSync(join(shared, 'data.txt'), 'ambiguous')
    await ensureCoworkerStorage(dataRoot, 'cw_personal')
    await ensureCoworkerStorage(dataRoot, 'cw_work')
    const coworkers: BoundarySubject[] = [
      { id: 'cw_personal', engineId: 'personal', grantedFolders: [shared] },
      { id: 'cw_work', engineId: 'work', grantedFolders: [shared] }
    ]
    await expectBoundaryError(
      coworkerBoundary(coworkers[0], { dataRoot, coworkers }).access({ path: join(shared, 'data.txt') }),
      'cross-engine'
    )
    await expectBoundaryError(
      coworkerBoundary(coworkers[1], { dataRoot, coworkers }).access({ path: join(shared, 'data.txt') }),
      'cross-engine'
    )
  })

  it('lets a task read its own engine-granted folder', async () => {
    const { dataRoot, workFolder, coworkers } = await twoEngineWorld()
    const work = coworkerBoundary(coworkers[0], { dataRoot, coworkers })
    await expect(work.access({ path: join(workFolder, 'contract.txt') })).resolves.toBeTruthy()
  })
})

describe('workspace roots are intersected with the engine boundary', () => {
  it('drops a folder held by the other engine and keeps the own grant', async () => {
    const { workFolder, personalFolder, coworkers } = await twoEngineWorld()
    const workspace = makeRoot('si-workspace-')
    const personal = coworkers[1]
    const roots = engineWorkspaceRoots(personal, { workspace, coworkers })

    expect(roots).toContain(workspace)
    expect(roots).toContain(personalFolder)
    expect(roots).not.toContain(workFolder)
  })

  it('drops a granted folder that contains the other engine’s folder', async () => {
    const dataRoot = makeRoot()
    const parent = makeRoot('si-parent-')
    const workChild = join(parent, 'client-secrets')
    mkdirSync(workChild, { recursive: true })
    writeFileSync(join(workChild, 'contract.txt'), 'work only')
    await ensureCoworkerStorage(dataRoot, 'cw_personal')
    await ensureCoworkerStorage(dataRoot, 'cw_work')
    const coworkers: BoundarySubject[] = [
      { id: 'cw_personal', engineId: 'personal', grantedFolders: [parent] },
      { id: 'cw_work', engineId: 'work', grantedFolders: [workChild] }
    ]
    const workspace = makeRoot('si-workspace-')
    const subject = coworkers[0]

    // A root list cannot subtract one subfolder, so the parent grant is
    // dropped rather than handing the work folder to the personal task.
    const roots = engineWorkspaceRoots(subject, { workspace, coworkers })
    expect(roots).not.toContain(parent)
    expect(roots).toContain(workspace)
    expect(
      engineFolderRefusal(subject, { workspace, coworkers }, join(workChild, 'contract.txt'))
    ).toBe('cross-engine')
    expect(engineFolderRefusal(subject, { workspace, coworkers }, join(parent, 'own.txt'))).toBe(
      'not-granted'
    )
  })

  it('starts the work engine with no roots beyond its own workspace', async () => {
    const workspace = makeRoot('si-workspace-')
    const roots = engineWorkspaceRoots({ id: 'cw_new', engineId: 'work' }, { workspace, coworkers: [] })
    expect(roots).toEqual([workspace])
  })

  it('names the reason a folder is refused', async () => {
    const { workFolder, coworkers } = await twoEngineWorld()
    const workspace = makeRoot('si-workspace-')
    const personal = coworkers[1]
    expect(engineFolderRefusal(personal, { workspace, coworkers }, workFolder)).toBe('cross-engine')
    expect(
      engineFolderRefusal(personal, { workspace, coworkers }, join(workspace, 'inside.txt'))
    ).toBeUndefined()
    expect(
      engineFolderRefusal(personal, { workspace, coworkers }, makeRoot('si-never-granted-'))
    ).toBe('not-granted')
  })

  it('builds boundary subjects from a task list, old mode-only records included', () => {
    expect(
      workspaceSubjectsFromTasks([
        { id: 't_old_work', mode: 'cowork', folders: ['C:/w'] },
        { id: 't_new', engineId: 'personal', folders: ['C:/p'] },
        { id: 't_plain' }
      ])
    ).toEqual([
      { id: 't_old_work', engineId: 'work', grantedFolders: ['C:/w'] },
      { id: 't_new', engineId: 'personal', grantedFolders: ['C:/p'] },
      { id: 't_plain', engineId: 'personal', grantedFolders: [] }
    ])
  })
})

describe('traversal and symlink escapes', () => {
  it('refuses a ".." segment even when it lands back inside a root', async () => {
    const dataRoot = makeRoot()
    const storage = await ensureCoworkerStorage(dataRoot, 'cw_traverse')
    const boundary = coworkerBoundary(
      { id: 'cw_traverse', engineId: 'personal' },
      { dataRoot, coworkers: [] }
    )
    await expectBoundaryError(
      boundary.access({ path: `${storage.workspace}\\..\\workspace\\x.txt`, mode: 'write' }),
      'traversal'
    )
  })

  it('refuses a symlink that re-points a checked path outside the roots', async () => {
    const dataRoot = makeRoot()
    const outside = makeRoot('si-outside-')
    writeFileSync(join(outside, 'secret.txt'), 'not yours')
    const storage = await ensureCoworkerStorage(dataRoot, 'cw_link')
    const link = join(storage.workspace, 'escape')
    try {
      symlinkSync(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return // the host cannot create links; nothing to assert
    }
    const boundary = coworkerBoundary(
      { id: 'cw_link', engineId: 'personal' },
      { dataRoot, coworkers: [] }
    )
    await expectBoundaryError(boundary.access({ path: join(link, 'secret.txt') }), 'symlink-escape')
  })

  it('refuses an absolute path outside every root', async () => {
    const dataRoot = makeRoot()
    const elsewhere = makeRoot('si-elsewhere-')
    await ensureCoworkerStorage(dataRoot, 'cw_out')
    const boundary = coworkerBoundary({ id: 'cw_out', engineId: 'work' }, { dataRoot, coworkers: [] })
    await expectBoundaryError(boundary.access({ path: join(elsewhere, 'x.txt') }), 'outside-roots')
  })
})

describe('credential namespaces', () => {
  it('gives each engine and coworker a namespace the other cannot address', () => {
    const dataRoot = makeRoot()
    const personal = coworkerBoundary(
      { id: 'cw_personal', engineId: 'personal' },
      { dataRoot, coworkers: [] }
    )
    const work = coworkerBoundary({ id: 'cw_work', engineId: 'work' }, { dataRoot, coworkers: [] })

    expect(personal.credentialNamespace()).toEqual(['personal', 'cw_personal'])
    expect(work.credentialNamespace()).toEqual(['work', 'cw_work'])
    expect(personal.credentialKey('mail')).toBe('personal:cw_personal:mail')
    expect(work.credentialKey('mail')).toBe('work:cw_work:mail')
    expect(personal.credentialKey('mail')).not.toBe(work.credentialKey('mail'))

    // A vault keyed by the flat namespace keys: one side's secret is simply
    // absent under the other's key, never readable across the boundary.
    const vault = new Map<string, string>([[work.credentialKey('mail'), 'work-secret']])
    expect(vault.get(personal.credentialKey('mail'))).toBeUndefined()
    expect(vault.get(work.credentialKey('mail'))).toBe('work-secret')
  })
})
