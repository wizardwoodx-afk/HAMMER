import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicSettings, Task } from '@shared/types'
import {
  PRINCIPLE_HINT_MAX_CHARS,
  PRINCIPLE_HINT_MAX_ITEMS,
  loadPrincipleHint,
  loadPrincipleHintSync,
  renderPrincipleSection
} from './runtimeHint'
import { PrincipleRecordSchema } from './index'
import type { PrincipleRecord } from './index'
import { buildSystemPrompt } from '../agent/prompt'

/* The prompt builder resolves the profile root through getPaths(); tests pin
 * that root to a temp directory so nothing is ever read from the real profile. */
const roots = vi.hoisted(() => ({ root: '' }))
vi.mock('../paths', () => ({ getPaths: () => ({ root: roots.root }) }))

const AT = '2026-12-23T10:00:00Z'

const principle = (id: string, overrides: Partial<PrincipleRecord> = {}): PrincipleRecord =>
  PrincipleRecordSchema.parse({
    kind: 'principle',
    id,
    version: 1,
    statement: 'State uncertainty plainly.',
    evidenceIds: ['ev-paper-1'],
    contexts: { modes: [], capabilityFamilies: [] },
    strength: 'moderate',
    createdAt: AT,
    ...overrides
  })

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'si-principle-hint-'))
}

/** Write the registry document (or raw bytes) under <root>/evidence/principles.json. */
async function writeRegistry(root: string, items: PrincipleRecord[] | string): Promise<string> {
  await mkdir(join(root, 'evidence'), { recursive: true })
  const file = join(root, 'evidence', 'principles.json')
  const body = typeof items === 'string' ? items : `${JSON.stringify({ version: 1, items }, null, 2)}\n`
  await writeFile(file, body, 'utf8')
  return file
}

async function quarantinedFiles(root: string): Promise<string[]> {
  const names = await readdir(join(root, 'evidence')).catch(() => [] as string[])
  return names.filter((name) => name.startsWith('principles.json.corrupt-'))
}

describe('loadPrincipleHint', () => {
  it('renders approved principles only', async () => {
    const root = await tempRoot()
    await writeRegistry(root, [
      principle('bp-approved', { statement: 'Approved statement.', reviewStatus: 'approved' }),
      principle('bp-candidate', { statement: 'Candidate statement.', reviewStatus: 'candidate' }),
      principle('bp-retired', { statement: 'Retired statement.', reviewStatus: 'retired' })
    ])
    const hint = await loadPrincipleHint({ mode: 'personal', root })
    expect(hint).toContain('Approved statement.')
    expect(hint).not.toContain('Candidate statement.')
    expect(hint).not.toContain('Retired statement.')
  })

  it('returns empty for a missing registry and for an empty one', async () => {
    const missing = await tempRoot()
    expect(await loadPrincipleHint({ mode: 'personal', root: missing })).toBe('')

    const empty = await tempRoot()
    await writeRegistry(empty, [])
    expect(await loadPrincipleHint({ mode: 'personal', root: empty })).toBe('')
  })

  it('quarantines a corrupt registry and preserves its original bytes', async () => {
    const root = await tempRoot()
    const raw = '{ not json'
    await writeRegistry(root, raw)

    expect(await loadPrincipleHint({ mode: 'personal', root })).toBe('')

    const quarantined = await quarantinedFiles(root)
    expect(quarantined).toHaveLength(1)
    expect(await readFile(join(root, 'evidence', quarantined[0]), 'utf8')).toBe(raw)
  })

  it('returns empty for schema-invalid data and quarantines it too', async () => {
    const root = await tempRoot()
    await writeRegistry(root, JSON.stringify({ version: 1, items: [{ kind: 'principle', id: 'not-a-bp-id' }] }))

    expect(await loadPrincipleHint({ mode: 'personal', root })).toBe('')
    expect(await quarantinedFiles(root)).toHaveLength(1)
  })

  it('matches the mode and the capability family', async () => {
    const root = await tempRoot()
    await writeRegistry(root, [
      principle('bp-work', { statement: 'Work rule.', contexts: { modes: ['work'], capabilityFamilies: [] }, reviewStatus: 'approved' }),
      principle('bp-personal', { statement: 'Personal rule.', contexts: { modes: ['personal'], capabilityFamilies: [] }, reviewStatus: 'approved' }),
      principle('bp-manage', { statement: 'Manage rule.', contexts: { modes: [], capabilityFamilies: ['Manage'] }, reviewStatus: 'approved' }),
      principle('bp-build', { statement: 'Build rule.', contexts: { modes: [], capabilityFamilies: ['Build'] }, reviewStatus: 'approved' })
    ])

    const personal = await loadPrincipleHint({ mode: 'personal', capabilityFamily: 'Manage', root })
    expect(personal).toContain('Personal rule.')
    expect(personal).toContain('Manage rule.')
    expect(personal).not.toContain('Work rule.')
    expect(personal).not.toContain('Build rule.')

    const work = await loadPrincipleHint({ mode: 'work', root })
    expect(work).toContain('Work rule.')
    expect(work).not.toContain('Personal rule.')
  })

  it(`never carries more than ${PRINCIPLE_HINT_MAX_ITEMS} principles or ${PRINCIPLE_HINT_MAX_CHARS} characters`, async () => {
    const root = await tempRoot()
    await writeRegistry(
      root,
      Array.from({ length: 8 }, (_, index) =>
        principle(`bp-many-${index}`, {
          statement: `Principle number ${index} with a deliberately long statement so the budget is the constraint.`,
          strength: 'strong',
          reviewStatus: 'approved'
        })
      )
    )
    const hint = await loadPrincipleHint({ mode: 'personal', root })
    expect(hint.split('\n').length).toBeLessThanOrEqual(PRINCIPLE_HINT_MAX_ITEMS)
    expect(hint.length).toBeLessThanOrEqual(PRINCIPLE_HINT_MAX_CHARS)
  })

  it('holds the character cap with whole lines only', async () => {
    const root = await tempRoot()
    await writeRegistry(root, [
      principle('bp-long-a', { statement: 'A'.repeat(400), reviewStatus: 'approved' }),
      principle('bp-long-b', { statement: 'B'.repeat(400), reviewStatus: 'approved' })
    ])
    const hint = await loadPrincipleHint({ mode: 'personal', root })
    expect(hint.length).toBeLessThanOrEqual(PRINCIPLE_HINT_MAX_CHARS)
    for (const line of hint.split('\n')) {
      expect(line).toMatch(/^- \[bp-[a-z0-9-]+\] .+ \((strong|moderate|weak|conflicting|insufficient)\)$/)
    }
  })

  it('never throws for bad input', async () => {
    const root = await tempRoot()
    expect(await loadPrincipleHint({ mode: 'personal', root: '' })).toBe('')
    expect(await loadPrincipleHint({ mode: 'bogus' as never, root })).toBe('')
  })
})

describe('loadPrincipleHintSync', () => {
  it('renders the same capped hint as the async loader', async () => {
    const root = await tempRoot()
    await writeRegistry(root, [
      principle('bp-sync', { statement: 'Sync rule.', reviewStatus: 'approved' })
    ])
    const input = { mode: 'personal' as const, root }
    expect(loadPrincipleHintSync(input)).toBe(await loadPrincipleHint(input))
  })

  it('returns empty for a missing registry and quarantines a corrupt one', async () => {
    const root = await tempRoot()
    expect(loadPrincipleHintSync({ mode: 'personal', root })).toBe('')

    const raw = 'not a registry'
    await writeRegistry(root, raw)
    expect(loadPrincipleHintSync({ mode: 'personal', root })).toBe('')
    const quarantined = await quarantinedFiles(root)
    expect(quarantined).toHaveLength(1)
    expect(await readFile(join(root, 'evidence', quarantined[0]), 'utf8')).toBe(raw)
  })
})

describe('renderPrincipleSection', () => {
  it('labels a non-empty hint and adds nothing for an empty one', () => {
    expect(renderPrincipleSection('')).toBe('')
    expect(renderPrincipleSection('   ')).toBe('')
    expect(renderPrincipleSection('- [bp-a] Rule. (moderate)')).toBe('Principles:\n- [bp-a] Rule. (moderate)')
  })
})

describe('prompt integration', () => {
  const settings = {
    agentName: 'Vesta',
    defaultProviderId: 'p1',
    defaultModel: 'model-a',
    customInstructions: ''
  } as unknown as PublicSettings

  const task = {
    id: 't1',
    title: 'A task',
    objective: 'Do the thing',
    mode: 'chat',
    permissionMode: 'auto',
    folders: [],
    messages: []
  } as unknown as Task

  const forMode = (mode: 'chat' | 'cowork'): string =>
    buildSystemPrompt({ task: { ...task, mode } as unknown as Task, workspace: 'C:\\work', settings })

  beforeEach(async () => {
    roots.root = await tempRoot()
  })

  it('adds nothing for a work turn when the registry is empty', () => {
    expect(forMode('cowork')).not.toContain('Principles:')
  })

  it('adds approved principles after the mode and permission paragraphs', async () => {
    await writeRegistry(roots.root, [
      principle('bp-work-turn', {
        statement: 'Prefer verified evidence over assumption.',
        contexts: { modes: ['work'], capabilityFamilies: [] },
        reviewStatus: 'approved'
      })
    ])
    const text = forMode('cowork')
    expect(text).toContain('Principles:')
    expect(text).toContain('Prefer verified evidence over assumption.')
    expect(text.indexOf('Principles:')).toBeGreaterThan(text.indexOf('Permission mode:'))
  })

  it('keeps a personal prompt free of work-only principles', async () => {
    await writeRegistry(roots.root, [
      principle('bp-work-only', {
        statement: 'Work-only rule.',
        contexts: { modes: ['work'], capabilityFamilies: [] },
        reviewStatus: 'approved'
      })
    ])
    const text = forMode('chat')
    expect(text).not.toContain('Principles:')
    expect(text).not.toContain('Work-only rule.')
  })

  it('never puts the whole registry in the prompt', async () => {
    await writeRegistry(
      roots.root,
      Array.from({ length: 6 }, (_, index) =>
        principle(`bp-prompt-${index}`, {
          statement: `Prompt principle ${index}.`,
          strength: 'strong',
          reviewStatus: 'approved'
        })
      )
    )
    const text = forMode('chat')
    const lines = text.split('\n').filter((line) => /^- \[bp-/.test(line))
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.length).toBeLessThanOrEqual(PRINCIPLE_HINT_MAX_ITEMS)
  })
})
