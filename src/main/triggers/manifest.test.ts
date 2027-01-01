import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import {
  TriggerManifestError,
  TriggerManifestLoader,
  parseTriggerManifest
} from './manifest'
import { BASE_MANIFEST, removeDir, tempDir } from './testSupport'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir))
})

async function tempManifest(text: string): Promise<{ dir: string; file: string }> {
  const dir = await tempDir('si-triggers-manifest-')
  dirs.push(dir)
  const file = join(dir, 'company.yaml')
  await fs.writeFile(file, text, 'utf8')
  return { dir, file }
}

function manifestError(action: () => unknown): TriggerManifestError {
  try {
    action()
  } catch (error) {
    if (error instanceof TriggerManifestError) return error
    throw error
  }
  throw new Error('expected a TriggerManifestError')
}

describe('Trigger manifest parsing', () => {
  it('parses a valid manifest, applies defaults and freezes every level', () => {
    const manifest = parseTriggerManifest(BASE_MANIFEST, 'company.yaml')
    expect(manifest.version).toBe(1)
    expect(manifest.workspace.id).toBe('workspace-a')
    expect(manifest.agents[0]?.instructions).toBe('Help customers.')
    expect(manifest.agents[0]?.permissions.operations).toEqual([])
    expect(manifest.triggers[0]?.enabled).toBe(true)
    expect(manifest.triggers[0]?.concurrency).toBe(1)
    expect(manifest.triggers[0]?.cooldownSeconds).toBe(0)
    expect(manifest.triggers[0]?.dedupeWindowSeconds).toBe(86_400)
    expect(manifest.permissions.defaultAction).toBe('ask')
    expect(Object.isFrozen(manifest)).toBe(true)
    expect(Object.isFrozen(manifest.agents)).toBe(true)
    expect(Object.isFrozen(manifest.agents[0])).toBe(true)
    expect(Object.isFrozen(manifest.triggers[0])).toBe(true)
  })

  it('defaults permissions to Ask and an empty rule list', () => {
    const withoutPermissions = BASE_MANIFEST.slice(0, BASE_MANIFEST.indexOf('permissions:'))
    const manifest = parseTriggerManifest(withoutPermissions, 'company.yaml')
    expect(manifest.permissions.defaultAction).toBe('ask')
    expect(manifest.permissions.operations).toEqual([])
  })

  it('names the file and the path for an unknown key', () => {
    const error = manifestError(() =>
      parseTriggerManifest(`${BASE_MANIFEST}bogus: true\n`, 'company.yaml')
    )
    expect(error.file).toBe('company.yaml')
    expect(error.issues.some((issue) => issue.message.includes('bogus'))).toBe(true)
    expect(error.message).toContain('company.yaml')
  })

  it('reports a YAML syntax error with its line', () => {
    const error = manifestError(() => parseTriggerManifest('version: 1\nworkspace: [\n', 'broken.yaml'))
    expect(error.file).toBe('broken.yaml')
    expect(error.issues[0]?.path).toBe('yaml')
    expect(error.issues[0]?.message).toMatch(/line \d+/)
  })

  it('points at a missing skill reference', () => {
    const text = BASE_MANIFEST.replace('skills: [triage]', 'skills: [missing]')
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path === 'agents.0.skills.0')).toBe(true)
    expect(error.message).toContain('missing')
  })

  it('points at a missing connector reference on a trigger', () => {
    const text = BASE_MANIFEST.replace('    connector: gmail', '    connector: nowhere')
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path === 'triggers.0.connector')).toBe(true)
  })

  it('points at a missing agent reference on a trigger', () => {
    const text = BASE_MANIFEST.replace(
      '  - id: mail\n    type: connector_event\n    agent: support',
      '  - id: mail\n    type: connector_event\n    agent: ghost'
    )
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path === 'triggers.0.agent')).toBe(true)
  })

  it('rejects duplicate ids', () => {
    const text = BASE_MANIFEST.replace('  - id: mail', '  - id: daily')
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path === 'triggers.1.id' && issue.message.includes('duplicate'))).toBe(true)
  })

  it('rejects an invalid cron expression at its path', () => {
    const text = BASE_MANIFEST.replace('cron: "0 0 9 * * *"', 'cron: "not a cron"')
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path === 'triggers.1.cron')).toBe(true)
  })

  it('rejects a filter condition with two operators', () => {
    const text = BASE_MANIFEST.replace(
      'from: { not: [noreply@acme.test] }',
      'from: { not: [noreply@acme.test], prefix: [noreply] }'
    )
    const error = manifestError(() => parseTriggerManifest(text, 'company.yaml'))
    expect(error.issues.some((issue) => issue.path.startsWith('triggers.0.filter.from'))).toBe(true)
  })
})

describe('Trigger manifest revisions', () => {
  it('publishes a new immutable revision on change and keeps the old one intact', async () => {
    const { file } = await tempManifest(BASE_MANIFEST)
    const loader = new TriggerManifestLoader({
      file,
      clock: () => new Date('2026-01-01T00:00:00.000Z')
    })
    const first = await loader.load()
    expect(first.revision).toBe(1)

    await fs.writeFile(file, BASE_MANIFEST.replace('name: Acme Support', 'name: Acme Support 2'), 'utf8')
    const second = await loader.reload()
    expect(second.revision).toBe(2)
    expect(first.manifest.workspace.name).toBe('Acme Support')
    expect(second.manifest.workspace.name).toBe('Acme Support 2')
    expect(loader.revision()).toBe(second)
    expect(Object.isFrozen(second.manifest)).toBe(true)
  })

  it('returns the same revision object when the file content did not change', async () => {
    const { file } = await tempManifest(BASE_MANIFEST)
    const loader = new TriggerManifestLoader({ file })
    const first = await loader.load()
    const again = await loader.reload()
    expect(again).toBe(first)
  })

  it('keeps serving the previous revision after a failed reload', async () => {
    const { file } = await tempManifest(BASE_MANIFEST)
    const loader = new TriggerManifestLoader({ file })
    const first = await loader.load()
    await fs.writeFile(file, 'version: 1\nagents: not-a-list\n', 'utf8')
    await expect(loader.reload()).rejects.toBeInstanceOf(TriggerManifestError)
    expect(loader.revision()).toBe(first)
  })

  it('reports a missing manifest file by name', async () => {
    const dir = await tempDir()
    dirs.push(dir)
    const loader = new TriggerManifestLoader({ file: join(dir, 'nope.yaml') })
    await expect(loader.load()).rejects.toMatchObject({ file: expect.stringContaining('nope.yaml') })
  })
})
