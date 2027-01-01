import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SkillDetail, SkillSummary } from '@shared/types'
import { MindSkills, skillWarnings, type SkillPort } from './skillsLibrary'

function fakeSkills(seed: SkillSummary[]): SkillPort & { store: SkillSummary[] } {
  const store = [...seed]
  let n = store.length
  return {
    store,
    async list() {
      return [...store]
    },
    async read(id) {
      const found = store.find((s) => s.id === id)
      if (!found) return null
      const detail: SkillDetail = { ...found, content: `# ${found.name}\n\nBody of ${found.name}.` }
      return detail
    },
    async create(draft) {
      n += 1
      const summary: SkillSummary = {
        id: `skill-${n}`,
        name: draft.name,
        description: draft.description,
        source: 'local',
        files: 1,
      }
      store.push(summary)
      /* the real service answers create() with the full refreshed list */
      return [...store]
    },
    async remove(id) {
      const idx = store.findIndex((s) => s.id === id)
      if (idx >= 0) store.splice(idx, 1)
      return [...store]
    },
  }
}

const SHARED: SkillSummary = {
  id: 'shared-1',
  name: 'Shared helper',
  description: 'Use when helping generally.',
  source: 'bundled',
  files: 1,
}

describe('MindSkills', () => {
  let dir: string

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'si-skills-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('stamps a created skill with its mind and lists it only on that shelf (plus shared)', async () => {
    const service = fakeSkills([SHARED])
    const library = new MindSkills(service, dir)
    await library.create('personal', {
      name: 'Morning lists',
      description: 'Use when planning the day at home.',
      body: 'Steps: one, two, three — check the calendar, then the list.',
    })
    const home = await library.listFor('personal')
    const work = await library.listFor('work')
    expect(home.map((s) => s.name)).toContain('Morning lists')
    expect(work.map((s) => s.name)).not.toContain('Morning lists')
    expect(work.map((s) => s.name)).toContain('Shared helper')
    expect(home.find((s) => s.name === 'Morning lists')?.mind).toBe('personal')
  })

  it('warns when a description carries no trigger phrase', async () => {
    const warnings = skillWarnings({
      description: 'Helps with mornings',
      body: 'Step one. Step two. Step three. Step four. Step five. Done properly.',
    })
    expect(warnings.some((w) => w.includes('Use when'))).toBe(true)
  })

  it('stays quiet for a well-formed skill', () => {
    const warnings = skillWarnings({
      description: 'Use when writing the weekly family letter.',
      body: 'Open with the weather. Ask about school. Close with plans for Sunday. Read it aloud before sending.',
    })
    expect(warnings).toEqual([])
  })

  it('stamps only the new skill when create returns the full list', async () => {
    const service = fakeSkills([SHARED])
    const library = new MindSkills(service, dir)
    await library.create('work', {
      name: 'Board prep',
      description: 'Use when preparing the weekly board review.',
      body: 'Gather the open items, draft the pack, then ask before sending it anywhere.',
    })
    const all = await library.listAll()
    expect(all.find((s) => s.name === 'Board prep')?.mind).toBe('work')
    expect(all.find((s) => s.name === 'Shared helper')?.mind).toBe('shared')
  })

  it('reads a skill body through the service', async () => {
    const service = fakeSkills([SHARED])
    const library = new MindSkills(service, dir)
    const detail = await library.read('shared-1')
    expect(detail?.content).toContain('Shared helper')
    expect(await library.read('nope')).toBeNull()
  })

  it('creates through the service so the agent can really load it', async () => {
    const service = fakeSkills([])
    const library = new MindSkills(service, dir)
    const result = await library.create('work', {
      name: 'Status reports',
      description: 'Use when asked for a weekly status report.',
      body: 'Gather the week\'s commits, group by project, draft, then ask before sending.',
    })
    expect(result.skills).toHaveLength(1)
    expect(result.skills[0]?.mind).toBe('work')
    expect(service.store.map((s) => s.name)).toEqual(['Status reports'])
  })
})
