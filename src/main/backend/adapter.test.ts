import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { makeSkillsPort, parseSkillMarkdown } from './adapter'
import type { SkillBundle } from './core/types'

/**
 * Regression: a skill id is model-supplied (`skill_manage` takes `args.id`).
 * The port used to join it onto the skills directory unchecked, and `remove`
 * guarded with a bare `startsWith` prefix check, so `../skills-evil` passed
 * and the sibling tree was recursively deleted.
 */

let root = ''
let skillsDir = ''
let siblingDir = ''

function bundle(id: string): SkillBundle {
  return {
    id,
    name: 'A skill',
    description: 'does a thing',
    version: '0.1.0',
    author: 'SelfImpulse',
    platforms: [],
    tags: [],
    body: '# body',
    createdAt: 0,
    updatedAt: 0
  }
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'selfimpulse-skills-port-'))
  skillsDir = join(root, 'skills')
  siblingDir = join(root, 'skills-evil')
  mkdirSync(skillsDir, { recursive: true })
  mkdirSync(siblingDir, { recursive: true })
  writeFileSync(join(siblingDir, 'precious.txt'), 'do not delete', 'utf8')
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('skills port path containment', () => {
  it('refuses to remove a sibling directory that shares the root prefix', async () => {
    const port = makeSkillsPort(skillsDir)
    expect(await port.remove('../skills-evil')).toBe(false)
    expect(existsSync(join(siblingDir, 'precious.txt'))).toBe(true)
  })

  it('refuses to write outside the skills root', async () => {
    const port = makeSkillsPort(skillsDir)
    await expect(port.write(bundle('../escaped'))).rejects.toThrow(/not a path inside the skills directory/i)
    expect(existsSync(join(root, 'escaped', 'SKILL.md'))).toBe(false)
  })

  it('reads nothing outside the skills root', async () => {
    writeFileSync(join(root, 'SKILL.md'), '---\nname: outside\n---\nsecret', 'utf8')
    const port = makeSkillsPort(skillsDir)
    expect(await port.read('..')).toBeNull()
    expect(await port.read('../..')).toBeNull()
  })

  it('does not pin or unpin a skill outside the skills root', async () => {
    writeFileSync(join(root, 'SKILL.md'), '---\nname: outside\n---\nsecret', 'utf8')
    const port = makeSkillsPort(skillsDir)
    await port.setPinned('..', true)
    expect(await port.read('..')).toBeNull()
  })

  it('still handles the namespaced <owner>/<slug> layout', async () => {
    const port = makeSkillsPort(skillsDir)
    const written = await port.write(bundle('owner/slug'))
    expect(written.path).toBe(join(skillsDir, 'owner', 'slug', 'SKILL.md'))
    expect((await port.read('owner/slug'))?.id).toBe('owner/slug')
    expect(await port.remove('owner/slug')).toBe(true)
    expect(existsSync(join(skillsDir, 'owner', 'slug'))).toBe(false)
  })
})

describe('skills port pinning', () => {
  it('writes the pinned flag inside the frontmatter, never the body', async () => {
    const port = makeSkillsPort(skillsDir)
    await port.write(bundle('pinned-skill'))
    await port.setPinned('pinned-skill', true)

    const text = readFileSync(join(skillsDir, 'pinned-skill', 'SKILL.md'), 'utf8')
    const frontmatter = /^---\n([\s\S]*?)\n---\n?/.exec(text)![1]
    expect(frontmatter).toContain('pinned: true')
    /* The body must not carry the flag: parseSkillMarkdown reads everything
       after the closing delimiter as skill content served to the model. */
    const read = await port.read('pinned-skill')
    expect(read?.body).not.toContain('pinned')
    expect((await port.list())[0]?.pinned).toBe(true)
  })

  it('is idempotent and unpins cleanly', async () => {
    const port = makeSkillsPort(skillsDir)
    await port.write(bundle('toggle-skill'))
    await port.setPinned('toggle-skill', true)
    await port.setPinned('toggle-skill', true)
    const pinnedText = readFileSync(join(skillsDir, 'toggle-skill', 'SKILL.md'), 'utf8')
    expect(pinnedText.match(/pinned:/g)).toHaveLength(1)

    await port.setPinned('toggle-skill', false)
    const text = readFileSync(join(skillsDir, 'toggle-skill', 'SKILL.md'), 'utf8')
    expect(text).not.toContain('pinned:')
    expect((await port.list())[0]?.pinned).toBe(false)
  })

  it('cleans the legacy body-level marker when unpinning', async () => {
    /* The old implementation inserted `pinned: true` after the closing
       delimiter. Unpinning must remove it, or list() keeps reporting pinned. */
    mkdirSync(join(skillsDir, 'legacy-skill'), { recursive: true })
    writeFileSync(
      join(skillsDir, 'legacy-skill', 'SKILL.md'),
      '---\nname: legacy\ndescription: old pin\n---\npinned: true\n# body\n',
      'utf8'
    )
    const port = makeSkillsPort(skillsDir)
    await port.setPinned('legacy-skill', false)
    const text = readFileSync(join(skillsDir, 'legacy-skill', 'SKILL.md'), 'utf8')
    expect(text).not.toContain('pinned')
    expect((await port.list())[0]?.pinned).toBe(false)
  })
})

describe('SKILL.md parsing', () => {
  it('parses a CRLF file exactly like an LF one', () => {
    const lf = '---\nname: a\ndescription: b\n---\n# body\n'
    const crlf = lf.replace(/\n/g, '\r\n')
    const fromLf = parseSkillMarkdown(lf, 'a')
    const fromCrlf = parseSkillMarkdown(crlf, 'a')
    expect(fromCrlf).not.toBeNull()
    expect(fromCrlf?.name).toBe(fromLf?.name)
    expect(fromCrlf?.description).toBe(fromLf?.description)
    expect(fromCrlf?.body.trim()).toBe('# body')
  })
})
