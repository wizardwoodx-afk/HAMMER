import { existsSync, promises as fs } from 'node:fs'
import { join, relative } from 'node:path'
import { app } from 'electron'
import type { SkillDetail, SkillDraft, SkillSource, SkillSummary, Task } from '@shared/types'
import { getPaths } from '../paths'
import { appResourcePath } from '../resources'
import { isWithin } from '../security'
import { matchAutoSkillIds, skillSignals } from './skillAutoSelect'
import { quarantineFile, slugify, truncate } from '../util'
import { atomicWriteFile } from '../atomic'
import { skillVerificationGate } from './skillVerification/verificationGate'

const MANIFEST = '.installed.json'

interface InstalledEntry {
  id: string
  registry: SkillSource
}

export interface ParsedSkill {
  name: string
  description: string
  body: string
  /**
   * The author's own validation claim, read from the frontmatter metadata block
   * (a nested key, so it is not a top-level field). The bundled skill library
   * marks every entry `authored-not-runtime-validated` and its changelog refuses
   * benchmark and certification claims. Surfacing that verbatim is what keeps the
   * model from presenting an unproven procedure as proven.
   */
  status?: string
}

/**
 * ── Three-tier loading ───────────────────────────────────────────────────────
 * The app ships a read-only skill library of several hundred procedures next to
 * a small set of in-built bundles. Injecting one index line per library skill
 * costs roughly nineteen thousand tokens of every single turn, which the model's
 * context window cannot absorb, so the tiers split by cost:
 *
 *  Tier 0 — always on.  The user's own skills, the in-built bundles, and the
 *           handful of library skills below. One short index line each.
 *  Tier 1 — on demand.  A domain directory and one skill list per domain, read
 *           from the library's own discovery JSON and served through read_skill.
 *  Tier 2 — on demand.  The full SKILL.md body of any library skill, by id.
 *
 * Only tier 0 costs anything when nothing is needed; every tier below it is a
 * retrieval the agent has to ask for.
 */
export const CORE_PACK_SKILL_IDS: string[] = [
  'si-fnd-instruction-precedence',
  'si-fnd-capability-honesty',
  'si-fnd-proportional-effort',
  'si-fnd-reversibility-assessment',
  'si-fnd-honest-closure',
  'si-tls-tool-output-distrust',
  'si-tls-read-before-write',
  'si-res-claim-source-mapping',
  'si-com-answer-first-structure',
  'si-com-depth-calibration',
  'si-mem-context-relevance-filtering',
  'si-doc-artifact-delivery-verification',
  'si-prv-private-data-in-prompts'
]

/** Index lines per turn, hard cap. Keeps a runaway library out of the prompt. */
const MAX_INDEX_ENTRIES = 40

/** Per-line description cap, as it has always been. */
const INDEX_DESCRIPTION_MAX = 180

/**
 * The ceiling the always-on index is allowed to reach, in characters, measured
 * against a 48k context budget: about two thousand tokens at four characters per
 * token. skills.test.ts fails if tier 0 grows past it, which is what stops a
 * future change from quietly putting the whole library back into every turn.
 */
export const SKILL_INDEX_CHAR_BUDGET = 8000

/** Tier 1 ids. They are pseudo-skill ids: read_skill resolves them for real. */
export const PACK_DOMAINS_SKILL_ID = 'skill-pack-domains'
const PACK_DOMAIN_PREFIX = 'skill-pack-domain-'

export function packDomainSkillId(code: string): string {
  return `${PACK_DOMAIN_PREFIX}${code.trim().toLowerCase()}`
}

/**
 * Skill ids are folder-derived, and the bundled folders shipped under a
 * legacy `qoder-` prefix. The folders now carry our `si-`
 * prefix; ids normalize on every read so installs and user folders keyed
 * by the old names keep resolving to the same skill.
 */
function normalizeSkillFolderId(id: string): string {
  return id.startsWith('qoder-') ? `si-${id.slice('qoder-'.length)}` : id
}

function packDomainCode(id: string): string | null {
  if (!id.startsWith(PACK_DOMAIN_PREFIX)) return null
  const code = id.slice(PACK_DOMAIN_PREFIX.length).trim().toUpperCase()
  return /^[A-Z0-9]{2,4}$/.test(code) ? code : null
}

interface LibraryDomain {
  code: string
  title: string
  focus: string
  skill_count: number
  detail_file: string
}

interface LibrarySkillRef {
  id: string
  name: string
  description: string
  path: string
}

function firstHeading(markdown: string): string {
  return /^#\s+(.+)$/m.exec(markdown)?.[1]?.trim() ?? ''
}

function firstParagraph(markdown: string): string {
  const line = markdown
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value && !value.startsWith('#') && !value.startsWith('---'))
  return line?.replace(/^[-*]\s+/, '') ?? ''
}

export function parseSkillMarkdown(raw: string): ParsedSkill {
  const text = raw.replace(/^\uFEFF/, '')
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text)
  const fields = new Map<string, string>()
  let body = text
  if (frontmatter) {
    body = text.slice(frontmatter[0].length)
    const lines = frontmatter[1].split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const match = /^([A-Za-z][A-Za-z0-9_-]*):\s*(.*)$/.exec(lines[i])
      if (!match) continue
      let value = match[2].trim()
      // YAML block scalars (>, >-, |, |-) put the real value on the following
      // indented lines. Fold them with spaces; the ">" style already means a
      // space-folded scalar, so this matches the author's intent for both forms.
      if (/^[>|][+-]?$/.test(value)) {
        const parts: string[] = []
        let j = i + 1
        while (j < lines.length && /^\s+\S/.test(lines[j])) {
          parts.push(lines[j].trim())
          j += 1
        }
        value = parts.join(' ')
        i = j - 1
      }
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1)
      }
      fields.set(match[1].toLowerCase(), value)
    }
  }
  // Nested metadata keys are indented, so the top-level pass above skips them.
  const status = frontmatter ? /^[\s-]*([a-z][a-z0-9_-]*status):\s*["']?([^"'\r\n]+)["']?\s*$/im.exec(frontmatter[1]) : null
  return {
    name: fields.get('name') || firstHeading(body) || 'Skill',
    description: fields.get('description') || firstParagraph(body),
    body: body.trim(),
    status: status?.[2]?.trim() || undefined
  }
}

/**
 * One index line per skill, and always exactly one line: the shared truncating
 * helper ends a long description with a newline and a marker, which would put
 * two lines in the prompt per skill and inflate the always-on cost.
 */
function indexDescription(value: string, max: number): string {
  const clean = value.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1).trimEnd()}…`
}

/** Tier 0 rendering. Pure so the budget guard can test exactly what ships. */
export function renderSkillIndex(
  entries: Array<{ id: string; name: string; description: string }>
): string {
  return entries
    .slice(0, MAX_INDEX_ENTRIES)
    .map((skill) =>
      // A library procedure is named after its folder, so printing the name
      // again after the id buys nothing the model does not already have.
      skill.name === skill.id
        ? `- ${skill.id} — ${indexDescription(skill.description, INDEX_DESCRIPTION_MAX)}`
        : `- ${skill.id}: ${skill.name} — ${indexDescription(skill.description, INDEX_DESCRIPTION_MAX)}`
    )
    .join('\n')
}

/** The tier 1 entry point, rendered as an index line like any other tier 0 line. */
export function skillLibraryPointer(domainCount: number, skillCount: number): {
  id: string
  name: string
  description: string
} {
  return {
    id: PACK_DOMAINS_SKILL_ID,
    name: 'Bundled skill library',
    description:
      `Use when the work needs a procedure that is not listed above. Read this id to list the ` +
      `${domainCount} library domains (${skillCount} skills), then read a domain id such as ` +
      `${packDomainSkillId('FND')}, then read a skill id from that list. Library procedures ship ` +
      `unvalidated: follow them as guidance, never as proof.`
  }
}

/**
 * Tier 1, level one: every domain and how to fetch its skills. The heading is
 * not repeated here because read_skill already prefixes the title of the entry.
 */
export function renderDomainDirectory(
  domains: LibraryDomain[],
  totalSkills: number,
  statusLabel: string
): string {
  const lines = [
    `${domains.length} domains, ${totalSkills} read-only procedures. They are deliberately kept out ` +
      `of the system prompt: listing all of them every turn costs more context than any one task ` +
      `deserves. Read a domain id such as "${packDomainSkillId('FND')}" for that domain's skills, ` +
      `then read a skill id for its full procedure. Every one of them is marked "${statusLabel}" — ` +
      `follow a procedure as authored guidance, and never tell the user it was tested, benchmarked ` +
      `or certified.`,
    '',
    ...domains.map(
      (domain) =>
        `- ${packDomainSkillId(domain.code)}: ${domain.title} (${domain.skill_count} skills) — ` +
        indexDescription(domain.focus, 120)
    )
  ]
  return lines.join('\n')
}

/** Tier 1, level two: one domain's skills, each id ready for the tier 2 read. */
export function renderDomainSkills(
  domain: LibraryDomain,
  skills: LibrarySkillRef[],
  statusLabel: string
): string {
  const lines = [
    `Focus: ${domain.focus}`,
    '',
    `Read any id below with read_skill to load its full procedure. Every one of them is marked ` +
      `"${statusLabel}": authored guidance, not a measured trial.`,
    '',
    ...skills.map((skill) => `- ${skill.name}: ${indexDescription(skill.description, INDEX_DESCRIPTION_MAX)}`)
  ]
  return lines.join('\n')
}

async function walk(dir: string, depth = 0): Promise<Array<{ dir: string; file: string; files: number }>> {
  if (depth > 4) return []
  const out: Array<{ dir: string; file: string; files: number }> = []
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return out
  }
  let fileCount = entries.filter((entry) => entry.isFile()).length
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.')) {
      const nested = await walk(join(dir, entry.name), depth + 1)
      out.push(...nested)
      fileCount += nested.reduce((sum, item) => sum + item.files, 0)
    }
  }
  if (entries.some((entry) => entry.isFile() && entry.name === 'SKILL.md')) {
    out.unshift({ dir, file: join(dir, 'SKILL.md'), files: fileCount })
  }
  return out
}

/** Every file under a skill folder, so the reported bundle size stays honest. */
async function countFiles(dir: string, depth = 0): Promise<number> {
  if (depth > 4) return 0
  let total = 0
  let entries: import('node:fs').Dirent[]
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (entry.isFile()) total += 1
    else if (entry.isDirectory() && !entry.name.startsWith('.')) total += await countFiles(join(dir, entry.name), depth + 1)
  }
  return total
}

interface Located {
  dir: string
  source: SkillSummary['source']
  /** Anything that ships with the app; the user cannot delete it from disk. */
  readOnly: boolean
}

export class SkillService {

  private root(): string {
    return getPaths().skills
  }

  /**
   * The skill bundles that ship inside the app. They are read from the package
   * rather than copied into the user's data directory, so an update can revise a
   * procedure without ever writing to a folder the user owns.
   */
  private bundledRoot(): string {
    return app?.isPackaged
      ? join(process.resourcesPath, 'skills')
      : appResourcePath('resources', 'skills')
  }

  /**
   * The read-only bundled skill library (tier 1 and tier 2), kept in its own tree
   * so the in-built core bundles stay separable from an imported pack.
   */
  private libraryRoot(): string {
    return app?.isPackaged
      ? join(process.resourcesPath, 'skill-pack')
      : appResourcePath('resources', 'skill-pack')
  }

  /** Cached library catalog: the tree is read-only, so one walk per process. */
  private libraryCache: SkillSummary[] | null = null

  private libraryMetaCache: {
    domains: LibraryDomain[]
    skillCount: number
    status: string
  } | null = null

  private manifestPath(): string {
    return join(this.root(), MANIFEST)
  }

  /**
   * The installed-skill manifest. A missing file is an empty list; a file that
   * exists but cannot be understood is quarantined first (never silently
   * replaced by the next save) and then read as empty.
   */
  private async manifest(): Promise<InstalledEntry[]> {
    const file = this.manifestPath()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        await quarantineFile(file, error)
      }
      return []
    }
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch (error) {
      await quarantineFile(file, error)
      return []
    }
    if (!Array.isArray(json)) {
      await quarantineFile(file, new Error('the installed-skill manifest is not an array'))
      return []
    }
    return json
      .filter(
        (item): item is InstalledEntry =>
          Boolean(item) && typeof item.id === 'string' && typeof item.registry === 'string'
      )
      .map((item) => ({ ...item, id: normalizeSkillFolderId(item.id) }))
  }

  private async saveManifest(entries: InstalledEntry[]): Promise<void> {
    await atomicWriteFile(this.manifestPath(), JSON.stringify(entries, null, 2))
  }

  /** Tier 0 and the user's own skills — what the Skills page and the prompt see. */
  async list(): Promise<SkillSummary[]> {
    const root = this.root()
    await fs.mkdir(root, { recursive: true })
    const installedList = await this.manifest()
    const installed = new Map(installedList.map((entry) => [entry.id, entry.registry]))
    const entries = await walk(root)
    const skills: SkillSummary[] = []
    const seenIds = new Set<string>()

    for (const entry of entries) {
      try {
        const id = normalizeSkillFolderId(relative(root, entry.dir).replace(/\\/g, '/'))
        if (!id || id.startsWith('.')) continue
        const raw = await fs.readFile(entry.file, 'utf8')
        const stat = await fs.stat(entry.file)
        const parsed = parseSkillMarkdown(raw)
        seenIds.add(id)
        skills.push({
          id,
          name: parsed.name,
          description: parsed.description || '(no description)',
          source: installed.has(id) ? 'installed' : 'local',
          registry: installed.get(id),
          files: entry.files,
          updatedAt: stat.mtime.toISOString()
        })
      } catch {
        // A malformed bundle is skipped rather than shown as broken.
      }
    }

    // Bundled procedures ship with the app and lose to anything the user put in
    // their own skills folder under the same id.
    for (const entry of await walk(this.bundledRoot())) {
      const id = normalizeSkillFolderId(relative(this.bundledRoot(), entry.dir).replace(/\\/g, '/'))
      if (!id || id.startsWith('.') || seenIds.has(id)) continue
      try {
        const raw = await fs.readFile(entry.file, 'utf8')
        const stat = await fs.stat(entry.file)
        const parsed = parseSkillMarkdown(raw)
        seenIds.add(id)
        skills.push({
          id,
          name: parsed.name,
          description: parsed.description || '(no description)',
          source: 'bundled',
          files: entry.files,
          updatedAt: stat.mtime.toISOString()
        })
      } catch {
        // A malformed bundle is skipped rather than shown as broken.
      }
    }

    // The chosen library skills that are always on. Listed so the user can see
    // exactly what the app puts in front of the model every turn.
    for (const id of CORE_PACK_SKILL_IDS) {
      if (seenIds.has(id)) continue
      const summary = await this.summarizeLibrarySkill(id)
      if (!summary) continue
      seenIds.add(id)
      skills.push(summary)
    }

    return skills.sort((a, b) => a.name.localeCompare(b.name))
  }

  private async summarizeLibrarySkill(id: string): Promise<SkillSummary | null> {
    const file = join(this.libraryRoot(), id, 'SKILL.md')
    try {
      const raw = await fs.readFile(file, 'utf8')
      const stat = await fs.stat(file)
      const parsed = parseSkillMarkdown(raw)
      return {
        id,
        name: parsed.name,
        description: parsed.description || '(no description)',
        source: 'bundled',
        files: await countFiles(join(this.libraryRoot(), id)),
        updatedAt: stat.mtime.toISOString()
      }
    } catch {
      return null
    }
  }

  /**
   * The whole read-only library, for the Skills page and for a domain list that
   * needs to confirm a skill actually exists on disk. Cached because the tree
   * cannot change while the app runs.
   */
  async listLibrary(): Promise<SkillSummary[]> {
    if (this.libraryCache) return this.libraryCache
    const out: SkillSummary[] = []
    for (const entry of await walk(this.libraryRoot())) {
      const id = relative(this.libraryRoot(), entry.dir).replace(/\\/g, '/')
      if (!id || id.startsWith('.')) continue
      const summary = await this.summarizeLibrarySkill(id)
      if (summary) out.push(summary)
    }
    const sorted = out.sort((a, b) => a.id.localeCompare(b.id))
    if (sorted.length) this.libraryCache = sorted
    return sorted
  }

  /** The library's own domain index, or an empty list when no library shipped. */
  async libraryDomains(): Promise<LibraryDomain[]> {
    return (await this.libraryMeta()).domains
  }

  /**
   * domains.json, the folder count and the validation marker, read once. The
   * library is a shipped, read-only tree, so a rebuild of these costs nothing
   * per turn — and promptIndex runs on every single turn.
   */
  private async libraryMeta(): Promise<{
    domains: LibraryDomain[]
    skillCount: number
    status: string
  }> {
    if (this.libraryMetaCache) return this.libraryMetaCache
    let domains: LibraryDomain[] = []
    try {
      const raw = await fs.readFile(join(this.libraryRoot(), 'discovery', 'domains.json'), 'utf8')
      const json: unknown = JSON.parse(raw)
      if (Array.isArray(json)) {
        domains = json.filter(
          (item): item is LibraryDomain =>
            Boolean(item) &&
            typeof (item as LibraryDomain).code === 'string' &&
            typeof (item as LibraryDomain).detail_file === 'string'
        )
      }
    } catch {
      // No discovery data: the library is simply not reachable and tier 1 stays quiet.
    }

    let skillCount = 0
    try {
      const entries = await fs.readdir(this.libraryRoot(), { withFileTypes: true })
      skillCount = entries.filter(
        (entry) => entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'discovery'
      ).length
    } catch {
      // The tree is not there; the counts below stay zero rather than invented.
    }

    let status = ''
    for (const id of CORE_PACK_SKILL_IDS) {
      try {
        const found = parseSkillMarkdown(
          await fs.readFile(join(this.libraryRoot(), id, 'SKILL.md'), 'utf8')
        ).status
        if (found) {
          status = found
          break
        }
      } catch {
        // Try the next one; a missing file is not a reason to invent a label.
      }
    }
    // A library whose files carry no marker must not be described as validated.
    const meta = { domains, skillCount, status: status || 'authored-not-runtime-validated' }
    if (domains.length || skillCount) this.libraryMetaCache = meta
    return meta
  }

  async libraryDomainSkills(code: string): Promise<LibrarySkillRef[]> {
    const domains = await this.libraryDomains()
    const domain = domains.find((entry) => entry.code.toUpperCase() === code.trim().toUpperCase())
    if (!domain) return []
    try {
      const raw = await fs.readFile(
        join(this.libraryRoot(), 'discovery', domain.detail_file),
        'utf8'
      )
      const json: unknown = JSON.parse(raw)
      if (!Array.isArray(json)) return []
      // Only ids whose SKILL.md really exists on disk: a domain index that named
      // procedures nobody shipped is the phantom this app keeps repairing.
      const out: LibrarySkillRef[] = []
      for (const item of json) {
        if (!item || typeof (item as LibrarySkillRef).name !== 'string') continue
        const ref = item as LibrarySkillRef
        if (ref.name.includes('..') || ref.name.includes('\0')) continue
        if (!existsSync(join(this.libraryRoot(), ref.name, 'SKILL.md'))) continue
        out.push(ref)
      }
      return out
    } catch {
      return []
    }
  }

  /**
   * Tier 0 only. The index the model sees every turn: the user's skills, the
   * in-built bundles, the chosen library core, and one line pointing at the
   * on-demand library rather than the library itself.
   */
  async promptIndex(): Promise<string> {
    const skills = await this.list()
    const allowedSkills = skills.filter((skill) => skillVerificationGate.isSkillAllowedToRun(skill.id))
    const entries = allowedSkills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description
    }))
    const meta = await this.libraryMeta()
    if (meta.domains.length) {
      // The on-disk folder count is what the line says, never the manifest's
      // claim: the number the model reads has to match what read_skill can find.
      const declared = meta.domains.reduce((sum, domain) => sum + (domain.skill_count || 0), 0)
      entries.push(skillLibraryPointer(meta.domains.length, Math.min(declared, meta.skillCount) || meta.skillCount))
    }
    return renderSkillIndex(entries)
  }

  /**
   * Auto-selected lines for the turn's distinct prompt section: id + index line only, never the
   * body — at the host's ~16K input-token/min cap three lines cost <400 tokens, a pulled body can cost 6K.
   */
  async autoPromptIndex(task: Task, lastUser: string): Promise<string> {
    const lines: string[] = []
    for (const match of matchAutoSkillIds(skillSignals(task, lastUser))) {
      if (!skillVerificationGate.isSkillAllowedToRun(match.skillId)) continue
      // Inject only ids that resolve to a real SKILL.md: a phantom line would tell the model to read nothing.
      const detail = await this.read(match.skillId).catch(() => null)
      if (!detail) continue
      lines.push(
        `- ${detail.id}: ${detail.name} — ${indexDescription(detail.description, INDEX_DESCRIPTION_MAX)} (matched: ${match.label})`
      )
    }
    return lines.join('\n')
  }

  async read(id: string): Promise<SkillDetail | null> {
    const library = await this.readDomainDetail(id)
    if (library) return library
    try {
      const located = await this.locate(id)
      if (!located) return null
      const file = join(located.dir, 'SKILL.md')
      const raw = await fs.readFile(file, 'utf8')
      const parsed = parseSkillMarkdown(raw)
      const stat = await fs.stat(file)
      return {
        id,
        name: parsed.name,
        description: parsed.description || '(no description)',
        source: located.source,
        files: await countFiles(located.dir),
        updatedAt: stat.mtime.toISOString(),
        // Stored verbatim: the frontmatter status marker stays intact on disk and
        // in anything that hashes or displays the file.
        content: raw
      }
    } catch {
      return null
    }
  }

  /** Tier 1 fetches, surfaced as skills so read_skill and IPC both resolve them. */
  private async readDomainDetail(id: string): Promise<SkillDetail | null> {
    const meta = await this.libraryMeta()
    const domains = meta.domains
    if (!domains.length) return null
    const isDirectory = id === PACK_DOMAINS_SKILL_ID
    const code = isDirectory ? null : packDomainCode(id)
    if (!isDirectory && !code) return null
    const declared = domains.reduce((sum, domain) => sum + (domain.skill_count || 0), 0)
    const total = Math.min(declared, meta.skillCount) || meta.skillCount
    const status = meta.status

    if (isDirectory) {
      return {
        id,
        name: `Bundled skill library — ${domains.length} domains`,
        description: `Use when the work needs a procedure outside the always-on list: indexes the ${total} read-only library skills by domain.`,
        source: 'bundled',
        files: total,
        content: renderDomainDirectory(domains, total, status)
      }
    }

    const domain = domains.find((entry) => entry.code.toUpperCase() === (code ?? '').toUpperCase())
    if (!domain) return null
    const skills = await this.libraryDomainSkills(domain.code)
    return {
      id,
      name: `${domain.title} (${domain.code})`,
      description: `Use when working in this territory: ${domain.focus}`,
      source: 'bundled',
      files: skills.length,
      content: renderDomainSkills(domain, skills, status)
    }
  }

  async readForTool(id: string): Promise<string> {
    if (!skillVerificationGate.isSkillAllowedToRun(id)) {
      return `Security gate rejection: Skill "${id}" has been revoked or failed security verification and cannot be executed.`
    }
    const detail = await this.read(id)
    if (!detail) {
      return (
        `No skill is installed with the id "${id}". ` +
        `Call read_skill with the id "${PACK_DOMAINS_SKILL_ID}" to list the skill domains, ` +
        `or use a skill id exactly as it appears in the installed list or in a domain list.`
      )
    }
    const status = parseSkillMarkdown(detail.content).status
    const banner =
      detail.source === 'bundled' && status
        ? `Validation status of this procedure: ${status}. It is authored guidance that has not been ` +
          `run as a real trial here, so never present it as tested, benchmarked or certified.\n\n`
        : ''
    return truncate(`# ${detail.name}\n\n${banner}${detail.content}`, 24000)
  }

  async create(draft: SkillDraft): Promise<SkillSummary[]> {
    const name = draft.name.trim()
    const description = draft.description.trim().replace(/\s+/g, ' ')
    if (!name) throw new Error('Give the skill a name.')
    if (!description) throw new Error('Write one line describing when the skill should be used.')
    const id = slugify(name, 'skill')
    const dir = join(this.root(), id)
    try {
      await fs.mkdir(dir)
    } catch {
      throw new Error(`A skill folder named "${id}" already exists. Choose another name.`)
    }
    const content = `---\nname: ${name.replace(/[\r\n]/g, ' ')}\ndescription: ${description}\n---\n\n${draft.body.trim()}\n`
    
    // Verify skill before persisting (fail-closed). Executable skills must
    // pass their own fixtures; a prose procedure is admitted as guidance,
    // which is not a claim that anything was tested.
    const verification = await skillVerificationGate.verifySkill({ ...draft, id })
    if (verification.status !== 'verified' && verification.status !== 'guidance') {
      await fs.rm(dir, { recursive: true, force: true })
      throw new Error(`Skill verification failed: ${verification.lastError || 'status is ' + verification.status}`)
    }
    
    await fs.writeFile(join(dir, 'SKILL.md'), content, 'utf8')
    const manifest = await this.manifest()
    await this.saveManifest(manifest.filter((entry) => entry.id !== id))
    return this.list()
  }

  async remove(id: string): Promise<SkillSummary[]> {
    const dir = join(this.root(), id)
    if (!id || id.includes('\0') || id.includes('..') || !isWithin(this.root(), dir) || dir === this.root()) {
      throw new Error('Invalid skill id.')
    }
    // Everything the app ships is read-only at runtime: a bundled bundle or a
    // library procedure is revised by an update, never deleted from the user's
    // disk, and an id that resolves into a shipped tree must not be removed.
    const located = await this.locate(id)
    if (located?.readOnly) {
      throw new Error('That skill ships with the app and cannot be removed.')
    }
    await fs.rm(dir, { recursive: true, force: true })
    const manifest = await this.manifest()
    await this.saveManifest(manifest.filter((entry) => entry.id !== id))
    return this.list()
  }

  /**
   * Where a skill id actually lives: the user's folder first, then the in-built
   * bundles, then the read-only library. A user bundle always wins, so someone
   * can override a shipped procedure without editing shipped files.
   */
  private async locate(id: string): Promise<Located | null> {
    if (!id || id.includes('\0') || id.includes('..')) return null
    const roots: Array<{ base: string; source: SkillSummary['source']; readOnly: boolean }> = [
      { base: this.root(), source: 'local', readOnly: false },
      { base: this.bundledRoot(), source: 'bundled', readOnly: true },
      { base: this.libraryRoot(), source: 'bundled', readOnly: true }
    ]
    for (const candidate of roots) {
      const dir = join(candidate.base, id)
      if (!isWithin(candidate.base, dir)) continue
      if (existsSync(join(dir, 'SKILL.md'))) {
        return { dir, source: candidate.source, readOnly: candidate.readOnly }
      }
    }
    return null
  }
}

export const skillService = new SkillService()
