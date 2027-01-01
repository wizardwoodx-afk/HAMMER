/**
 * Installed-skill manifest durability: a corrupt manifest is quarantined (the
 * bytes survive) instead of being silently reset by the next save, and the
 * manifest is written atomically. Tmp-dir backed; no profile touched.
 */
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const paths = vi.hoisted(() => ({ skills: '' }))
vi.mock('../paths', () => ({ getPaths: () => paths }))

import { SkillService } from './skills'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'si-skills-manifest-'))
  paths.skills = root
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function manifestPath(): string {
  return join(root, '.installed.json')
}

function quarantined(): string[] {
  return readdirSync(root).filter((name) => name.startsWith('.installed.json.corrupt-'))
}

describe('installed-skill manifest durability', () => {
  it('quarantines a corrupt manifest instead of silently resetting it', async () => {
    const corrupt = '{ this is not json'
    writeFileSync(manifestPath(), corrupt, 'utf8')

    const service = new SkillService()
    const listed = await service.list()
    expect(listed.every((entry) => entry.source !== 'installed')).toBe(true)

    const aside = quarantined()
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(root, aside[0]!), 'utf8')).toBe(corrupt)
    expect(existsSync(manifestPath())).toBe(false)
  })

  it('quarantines a manifest with the wrong shape', async () => {
    const wrongShape = JSON.stringify({ id: 'not-an-array', registry: 'marketplace' })
    writeFileSync(manifestPath(), wrongShape, 'utf8')

    const service = new SkillService()
    await service.list()

    const aside = quarantined()
    expect(aside).toHaveLength(1)
    expect(readFileSync(join(root, aside[0]!), 'utf8')).toBe(wrongShape)
  })

  it('writes the manifest atomically and leaves no temp siblings behind', async () => {
    const service = new SkillService()
    await service.remove('no-such-skill')

    expect(JSON.parse(readFileSync(manifestPath(), 'utf8'))).toEqual([])
    expect(readdirSync(root).filter((name) => name.includes('.tmp'))).toEqual([])
  })

  it('reads a valid manifest unchanged', async () => {
    const valid = JSON.stringify([{ id: 'demo-skill', registry: 'marketplace' }], null, 2)
    writeFileSync(manifestPath(), valid, 'utf8')

    const service = new SkillService()
    await service.list()

    expect(readFileSync(manifestPath(), 'utf8')).toBe(valid)
    expect(quarantined()).toEqual([])
  })
})
