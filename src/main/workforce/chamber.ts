/**
 * Chamber & Charter management for SelfImpulse Specialists.
 *
 * Each Specialist gets:
 * - an isolated local Chamber (`<root>/chambers/<slug>/`) with `files/`, `queue/`, `browser/`
 * - a human-readable, versionable Charter (`<root>/charters/<slug>.json`)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { atomicWriteJson } from '../util'
import { SpecialistCharterSchema, type SpecialistCharter } from './schemas'

export function toSpecialistSlug(shortName: string): string {
  const base = shortName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || 'specialist'
}

export function isPathInsideChamber(chamberRoot: string, targetPath: string): boolean {
  const rel = relative(resolve(chamberRoot), resolve(targetPath))
  return rel === '' || (!rel.startsWith('..') && !rel.includes('..\\') && !rel.includes('../'))
}

export function ensureSpecialistChamber(workforceRoot: string, slug: string): string {
  const safeSlug = toSpecialistSlug(slug)
  const chambersRoot = join(workforceRoot, 'chambers')
  const chamberDir = join(chambersRoot, safeSlug)
  if (!isPathInsideChamber(chambersRoot, chamberDir)) {
    throw new Error(`Invalid specialist slug "${slug}" — chamber path containment failed`)
  }
  mkdirSync(join(chamberDir, 'files'), { recursive: true })
  mkdirSync(join(chamberDir, 'queue'), { recursive: true })
  mkdirSync(join(chamberDir, 'browser'), { recursive: true })
  return chamberDir
}

export async function writeSpecialistCharter(
  workforceRoot: string,
  charter: SpecialistCharter
): Promise<string> {
  const chartersDir = join(workforceRoot, 'charters')
  mkdirSync(chartersDir, { recursive: true })
  const filePath = join(chartersDir, `${charter.slug}.json`)
  await atomicWriteJson(filePath, charter)
  return filePath
}

export function loadSpecialistCharters(workforceRoot: string): SpecialistCharter[] {
  const chartersDir = join(workforceRoot, 'charters')
  if (!existsSync(chartersDir)) return []
  const out: SpecialistCharter[] = []
  for (const name of readdirSync(chartersDir)) {
    if (!name.endsWith('.json')) continue
    try {
      const raw = JSON.parse(readFileSync(join(chartersDir, name), 'utf8'))
      const parsed = SpecialistCharterSchema.safeParse(raw)
      if (parsed.success) out.push(parsed.data)
    } catch {
      // Skip malformed charter file without crashing workforce load
    }
  }
  return out
}
