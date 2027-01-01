import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SkillDetail, SkillDraft, SkillSummary } from '@shared/types'

/* ============================================================================
   SKILLS LIBRARY (round twenty-one) — per-mind skills over the skill service.
   ----------------------------------------------------------------------------
   The 2026 skill standard (agentskills.io, Dec 2025) is a folder with a
   SKILL.md: frontmatter `name` + `description`, then the procedure, loaded
   progressively — the name/description ride along cheaply, the body is
   read only when the work matches. This app's SkillService already stores
   exactly that shape and serves it to the agent (read_skill), so this
   layer adds the two things the standard's ecosystem expects and the app
   lacked:

     · a mind stamp per skill (Home, Work, or shared) so Extensions can
       show each mind its own shelf;
     · a creation check: a description without a "use when…" trigger is
       the known failure mode of the format — the model cannot match what
       never says when it applies. The check warns; it never blocks.

   Stored in skills-mind.json beside the service's own data; the service
   itself is untouched, so every skill created here is immediately a real
   skill the agent can load.
   ============================================================================ */

export type SkillMind = 'personal' | 'work' | 'shared'

export interface SkillPort {
  list(): Promise<SkillSummary[]>
  read(id: string): Promise<SkillDetail | null>
  create(draft: SkillDraft): Promise<SkillSummary[]>
  remove(id: string): Promise<SkillSummary[]>
}

export interface MindSkill extends SkillSummary {
  mind: SkillMind
}

export interface CreateSkillResult {
  skills: MindSkill[]
  warnings: string[]
}

const MAX_CONTENT_CHARS = 200_000

function isSkillMind(v: unknown): v is SkillMind {
  return v === 'personal' || v === 'work' || v === 'shared'
}

/** The known trigger-phrase shapes of the open standard. */
const TRIGGER_HINT = /\b(use when|use if|applies when|when the user|when asked|whenever)\b/i

export function skillWarnings(draft: { description: string; body: string }): string[] {
  const warnings: string[] = []
  if (!TRIGGER_HINT.test(draft.description)) {
    warnings.push(
      'The description does not say when to use this skill. Add a "Use when…" line so the agent can match it to the right work.',
    )
  }
  if (draft.body.trim().length < 80) {
    warnings.push('The procedure is very short. A useful skill spells out the steps and how to know it worked.')
  }
  if (draft.body.length > 20_000) {
    warnings.push('The procedure is long. Move detail into reference files and keep SKILL.md to the steps — long bodies cost context on every load.')
  }
  return warnings
}

export class MindSkills {
  constructor(
    private readonly skills: SkillPort,
    private readonly rootDir: string,
  ) {}

  private sidecarPath(): string {
    return join(this.rootDir, 'skills-mind.json')
  }

  private readSidecar(): Record<string, SkillMind> {
    try {
      const raw = readFileSync(this.sidecarPath(), 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      const out: Record<string, SkillMind> = {}
      for (const [key, value] of Object.entries(parsed ?? {})) {
        if (isSkillMind(value)) out[key] = value
      }
      return out
    } catch {
      return {}
    }
  }

  private writeSidecar(map: Record<string, SkillMind>): void {
    try {
      mkdirSync(this.rootDir, { recursive: true })
      writeFileSync(this.sidecarPath(), JSON.stringify(map, null, 2), 'utf8')
    } catch {
      /* bookkeeping only — never fail the operation for the stamp */
    }
  }

  private annotate(skill: SkillSummary, sidecar: Record<string, SkillMind>): MindSkill {
    return { ...skill, mind: sidecar[skill.id] ?? sidecar[skill.name] ?? 'shared' }
  }

  /** The shelf for one mind: its own skills plus everything shared. */
  async listFor(mind: 'personal' | 'work'): Promise<MindSkill[]> {
    const sidecar = this.readSidecar()
    const all = await this.skills.list()
    return all
      .map((s) => this.annotate(s, sidecar))
      .filter((s) => s.mind === mind || s.mind === 'shared')
  }

  async listAll(): Promise<MindSkill[]> {
    const sidecar = this.readSidecar()
    const all = await this.skills.list()
    return all.map((s) => this.annotate(s, sidecar))
  }

  async read(id: string): Promise<SkillDetail | null> {
    const detail = await this.skills.read(id)
    if (!detail) return null
    if (detail.content.length <= MAX_CONTENT_CHARS) return detail
    return { ...detail, content: detail.content.slice(0, MAX_CONTENT_CHARS) }
  }

  async create(
    mind: 'personal' | 'work' | 'shared',
    draft: SkillDraft,
  ): Promise<CreateSkillResult> {
    const name = draft.name.trim()
    const description = draft.description.trim()
    if (!name) throw new Error('Give the skill a name.')
    if (!description) throw new Error('Describe when this skill should be used.')
    const clean: SkillDraft = { name, description, body: draft.body ?? '' }
    /* The service answers create() with the full refreshed list (same shape
       as remove()), so stamp only what is actually new: diff against the
       pre-create list, falling back to a name match if the diff is empty. */
    const before = await this.skills.list().catch(() => [] as SkillSummary[])
    const beforeIds = new Set(before.map((s) => s.id))
    const beforeNames = new Set(before.map((s) => s.name))
    const created = await this.skills.create(clean)
    const fresh = created.filter((s) => !beforeIds.has(s.id) && !beforeNames.has(s.name))
    const stampTargets =
      fresh.length > 0 ? fresh : created.filter((s) => s.name === clean.name)
    const sidecar = this.readSidecar()
    for (const skill of stampTargets) {
      sidecar[skill.id] = mind
      sidecar[skill.name] = mind
    }
    this.writeSidecar(sidecar)
    return {
      skills: created.map((s) => ({
        ...s,
        mind: sidecar[s.id] ?? sidecar[s.name] ?? ('shared' as SkillMind),
      })),
      warnings: skillWarnings(clean),
    }
  }

  async remove(id: string): Promise<MindSkill[]> {
    const remaining = await this.skills.remove(id)
    const sidecar = this.readSidecar()
    delete sidecar[id]
    /* drop any name-keyed stamp for the removed skill too */
    for (const key of Object.keys(sidecar)) {
      if (!remaining.some((s) => s.id === key || s.name === key)) delete sidecar[key]
    }
    this.writeSidecar(sidecar)
    return remaining.map((s) => this.annotate(s, sidecar))
  }
}
