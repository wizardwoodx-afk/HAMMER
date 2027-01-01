/**
 * Source-linked research findings and the persistent browser-profile registry.
 *
 * Two small JSON documents live in the app profile:
 *
 *   <profile>/research/findings.json   the newest findings, capped
 *   <profile>/browser-profiles.json    named browser profiles + the active one
 *
 * Both are loaded lazily, validated with zod, and written through the app's
 * atomic JSON writer. Every disk operation runs on one queue, so a save and a
 * list can never interleave a read-modify-write and a read always sees the
 * write that preceded it.
 *
 * A file that cannot be trusted is reported and treated as empty: nothing in
 * it is used, and the next write moves it aside to `<file>.corrupt-<stamp>`
 * instead of silently destroying what the person might still recover.
 *
 * The browser service creates Electron sessions synchronously, so it reads the
 * active profile through the synchronous accessor below; the async API is the
 * one tools and tests use.
 */
import { promises as fs, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { BrowserChannel } from '@shared/browserChannels'
import { atomicWriteJson, newId } from '../../util'
import { getPaths } from '../../paths'

/** Findings kept on disk. The oldest are dropped first. */
export const MAX_RESEARCH_FINDINGS = 500

const FINDINGS_VERSION = 1
const PROFILES_VERSION = 1

export interface SourceLinkedFinding {
  id: string
  topic: string
  summary: string
  sourceUrl: string
  capturedAt: string
}

export interface BrowserProfileConfig {
  id: string
  label: string
  userDataDir: string
  persistent: boolean
}

/**
 * Why a source URL cannot be used, or null when it can. A finding without a
 * source is not a finding: it cannot be checked later, so both the tool schema
 * and the store refuse it.
 */
export function sourceUrlProblem(value: string): string | null {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) {
    return 'Not saved: a research finding needs the URL of the page it came from. Give the http(s) source, or do not save it.'
  }
  if (text.length > 2048) return 'Not saved: the source URL is longer than 2048 characters.'
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return `Not saved: "${text}" is not a URL. Give the full http(s) address of the page the finding came from.`
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return `Not saved: a research source must be an http(s) page, and "${url.protocol}" is not.`
  }
  if (!url.hostname) {
    return 'Not saved: the source URL has no host. Give the full http(s) address of the page.'
  }
  return null
}

export const SourceUrlSchema = z
  .string()
  .trim()
  .min(1, 'A source URL is required.')
  .max(2048, 'The source URL is longer than 2048 characters.')
  .superRefine((value, ctx) => {
    const problem = sourceUrlProblem(value)
    if (problem) ctx.addIssue({ code: 'custom', message: problem })
  })

export const SourceLinkedFindingSchema: z.ZodType<SourceLinkedFinding> = z.object({
  id: z.string().min(1).max(120),
  topic: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(20_000),
  sourceUrl: SourceUrlSchema,
  capturedAt: z.string().min(1).max(64)
})

export const BrowserProfileIdSchema = z
  .string()
  .trim()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/,
    'Profile ids use letters, digits, dashes and underscores, start with a letter or digit, and are at most 64 characters.'
  )

export const BrowserProfileConfigSchema: z.ZodType<BrowserProfileConfig> = z.object({
  id: BrowserProfileIdSchema,
  label: z.string().trim().min(1).max(120),
  userDataDir: z
    .string()
    .trim()
    .min(1)
    .max(4096)
    .refine((value) => isAbsolute(value), 'A browser profile needs an absolute userDataDir.'),
  persistent: z.boolean()
})

const FindingInputSchema = z.object({
  topic: z.string().trim().min(1).max(200),
  summary: z.string().trim().min(1).max(20_000),
  sourceUrl: SourceUrlSchema
})

interface BrowserProfileRegistry {
  activeProfileId: string | null
  profiles: Map<string, BrowserProfileConfig>
}

function describeIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.') || 'value'}: ${issue.message}`)
    .join('; ')
}

/** Parse a findings document entry by entry; null means the file itself is untrusted. */
function parseFindingsFile(raw: string, file: string, maxFindings: number): SourceLinkedFinding[] | null {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const document = json as { version?: unknown; findings?: unknown }
  if (document.version !== FINDINGS_VERSION || !Array.isArray(document.findings)) return null
  const findings: SourceLinkedFinding[] = []
  for (const entry of document.findings) {
    const parsed = SourceLinkedFindingSchema.safeParse(entry)
    if (!parsed.success) {
      console.warn(`[research] Dropping an invalid finding in ${file}: ${describeIssues(parsed.error)}`)
      continue
    }
    findings.push(parsed.data)
  }
  if (findings.length > maxFindings) {
    console.warn(`[research] ${file} holds ${findings.length} findings; keeping the newest ${maxFindings}.`)
    return findings.slice(-maxFindings)
  }
  return findings
}

/** Parse a profile registry entry by entry; null means the file itself is untrusted. */
function parseProfilesFile(raw: string, file: string): BrowserProfileRegistry | null {
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const document = json as { version?: unknown; activeProfileId?: unknown; profiles?: unknown }
  if (document.version !== PROFILES_VERSION || !Array.isArray(document.profiles)) return null
  const profiles = new Map<string, BrowserProfileConfig>()
  for (const entry of document.profiles) {
    const parsed = BrowserProfileConfigSchema.safeParse(entry)
    if (!parsed.success) {
      console.warn(`[research] Dropping an invalid browser profile in ${file}: ${describeIssues(parsed.error)}`)
      continue
    }
    profiles.set(parsed.data.id, parsed.data)
  }
  const activeProfileId =
    typeof document.activeProfileId === 'string' && document.activeProfileId.trim()
      ? document.activeProfileId.trim()
      : null
  return { activeProfileId, profiles }
}

export interface ResearchAndProfileStoreOptions {
  /** Profile root. Defaults to getPaths().root the first time something touches disk. */
  rootDir?: string
  /** Findings kept on disk; older ones are dropped. Defaults to MAX_RESEARCH_FINDINGS. */
  maxFindings?: number
}

export class ResearchAndProfileStore {
  private readonly explicitRoot?: string
  private readonly maxFindings: number
  private findings: SourceLinkedFinding[] | null = null
  private registry: BrowserProfileRegistry | null = null
  /** Files that failed validation and must not be overwritten without being kept first. */
  private readonly untrusted = new Set<string>()
  private readonly warnedMissingProfiles = new Set<string>()
  private queue: Promise<unknown> = Promise.resolve()

  constructor(options: ResearchAndProfileStoreOptions = {}) {
    const maxFindings = options.maxFindings ?? MAX_RESEARCH_FINDINGS
    if (!Number.isSafeInteger(maxFindings) || maxFindings < 1) {
      throw new Error('maxFindings must be a positive integer.')
    }
    this.explicitRoot = options.rootDir
    this.maxFindings = maxFindings
  }

  private root(): string {
    return this.explicitRoot ?? getPaths().root
  }

  private findingsFile(): string {
    return join(this.root(), 'research', 'findings.json')
  }

  private profilesFile(): string {
    return join(this.root(), 'browser-profiles.json')
  }

  /**
   * Serializes every disk-touching operation. A failed action is handed to its
   * caller but never poisons the queue for the next one.
   */
  private enqueue<T>(action: () => Promise<T>): Promise<T> {
    const current = this.queue.then(action, action)
    this.queue = current.then(
      () => undefined,
      () => undefined
    )
    return current
  }

  private async loadFindings(): Promise<SourceLinkedFinding[]> {
    if (this.findings) return this.findings
    const file = this.findingsFile()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.findings = []
        return this.findings
      }
      throw error
    }
    const parsed = parseFindingsFile(raw, file, this.maxFindings)
    if (!parsed) {
      this.untrusted.add(file)
      console.warn(
        `[research] ${file} is not a readable findings document; it is treated as empty and nothing in it is trusted.`
      )
      this.findings = []
      return this.findings
    }
    this.findings = parsed
    return parsed
  }

  private async loadRegistry(): Promise<BrowserProfileRegistry> {
    if (this.registry) return this.registry
    const file = this.profilesFile()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.registry = { activeProfileId: null, profiles: new Map() }
        return this.registry
      }
      throw error
    }
    const parsed = parseProfilesFile(raw, file)
    if (!parsed) {
      this.untrusted.add(file)
      console.warn(
        `[research] ${file} is not a readable browser-profile registry; it is treated as empty and nothing in it is trusted.`
      )
      this.registry = { activeProfileId: null, profiles: new Map() }
      return this.registry
    }
    this.registry = parsed
    return parsed
  }

  /** Synchronous twin for the browser service, whose session creation cannot await. */
  private loadRegistrySync(): BrowserProfileRegistry {
    if (this.registry) return this.registry
    const file = this.profilesFile()
    let raw: string | null = null
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn(
          `[research] Could not read ${file}: ${error instanceof Error ? error.message : String(error)}. No browser profiles are used.`
        )
      }
    }
    const parsed = raw === null ? null : parseProfilesFile(raw, file)
    if (raw !== null && !parsed) {
      this.untrusted.add(file)
      console.warn(
        `[research] ${file} is not a readable browser-profile registry; it is treated as empty and nothing in it is trusted.`
      )
    }
    this.registry = parsed ?? { activeProfileId: null, profiles: new Map() }
    return this.registry
  }

  /**
   * Keep a file we refused to trust instead of overwriting it. Runs right
   * before the first write that would replace it; if it cannot be moved, the
   * write is refused rather than destroying it.
   */
  private async preserveUntrusted(file: string): Promise<void> {
    if (!this.untrusted.has(file)) return
    const kept = `${file}.corrupt-${Date.now()}`
    try {
      await fs.rename(file, kept)
      this.untrusted.delete(file)
      console.warn(`[research] Kept the unreadable ${file} as ${kept}; a fresh file starts now.`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        this.untrusted.delete(file)
        return
      }
      throw new Error(
        `Refusing to overwrite the unreadable ${file}: ${error instanceof Error ? error.message : String(error)}. Move it away and try again.`,
        { cause: error }
      )
    }
  }

  private async writeDocument(file: string, value: unknown): Promise<void> {
    await this.preserveUntrusted(file)
    await atomicWriteJson(file, value)
  }

  /** Save one source-linked finding. Refuses a missing or non-http(s) source. */
  async saveFinding(topic: string, summary: string, sourceUrl: string): Promise<SourceLinkedFinding> {
    const problem = sourceUrlProblem(sourceUrl)
    if (problem) throw new Error(problem)
    const input = FindingInputSchema.parse({ topic, summary, sourceUrl })
    return this.enqueue(async () => {
      const findings = await this.loadFindings()
      const finding: SourceLinkedFinding = {
        id: newId('finding'),
        topic: input.topic,
        summary: input.summary,
        sourceUrl: input.sourceUrl,
        capturedAt: new Date().toISOString()
      }
      const next = [...findings, finding].slice(-this.maxFindings)
      await this.writeDocument(this.findingsFile(), { version: FINDINGS_VERSION, findings: next })
      this.findings = next
      return finding
    })
  }

  /** Newest last. A topic filters case-insensitively on a substring. */
  async listFindings(topic?: string): Promise<SourceLinkedFinding[]> {
    return this.enqueue(async () => {
      const findings = [...(await this.loadFindings())]
      const query = topic?.trim().toLowerCase()
      if (!query) return findings
      return findings.filter((finding) => finding.topic.toLowerCase().includes(query))
    })
  }

  async upsertProfile(profile: BrowserProfileConfig): Promise<BrowserProfileConfig> {
    const parsed = BrowserProfileConfigSchema.parse(profile)
    return this.enqueue(async () => {
      const registry = await this.loadRegistry()
      const profiles = new Map(registry.profiles)
      profiles.set(parsed.id, parsed)
      const next: BrowserProfileRegistry = { activeProfileId: registry.activeProfileId, profiles }
      await this.writeDocument(this.profilesFile(), this.serializeRegistry(next))
      this.registry = next
      return parsed
    })
  }

  async getProfile(id: string): Promise<BrowserProfileConfig | undefined> {
    const key = id.trim()
    return this.enqueue(async () => (await this.loadRegistry()).profiles.get(key))
  }

  async listProfiles(): Promise<BrowserProfileConfig[]> {
    return this.enqueue(async () =>
      [...(await this.loadRegistry()).profiles.values()].sort((a, b) => a.id.localeCompare(b.id))
    )
  }

  /** Choose the profile the browser service should open sessions on. */
  async setActiveProfile(id: string | null): Promise<void> {
    return this.enqueue(async () => {
      const registry = await this.loadRegistry()
      if (id !== null && !registry.profiles.has(id)) {
        throw new Error(`No browser profile "${id}" is registered.`)
      }
      if (registry.activeProfileId === id) return
      const next: BrowserProfileRegistry = { activeProfileId: id, profiles: registry.profiles }
      await this.writeDocument(this.profilesFile(), this.serializeRegistry(next))
      this.registry = next
    })
  }

  /**
   * The active profile, read synchronously because Electron session creation
   * is synchronous. An id that no longer exists (a hand-edited or deleted
   * registry) is reported once and ignored: the browser keeps its default
   * per-scope partition.
   */
  getActiveProfileSync(): BrowserProfileConfig | null {
    const registry = this.loadRegistrySync()
    const id = registry.activeProfileId
    if (!id) return null
    const profile = registry.profiles.get(id)
    if (!profile) {
      if (!this.warnedMissingProfiles.has(id)) {
        this.warnedMissingProfiles.add(id)
        console.warn(
          `[research] The configured browser profile "${id}" is not in the registry; the browser falls back to its per-scope profile.`
        )
      }
      return null
    }
    return profile
  }

  private serializeRegistry(registry: BrowserProfileRegistry): unknown {
    return {
      version: PROFILES_VERSION,
      activeProfileId: registry.activeProfileId,
      profiles: [...registry.profiles.values()].sort((a, b) => a.id.localeCompare(b.id))
    }
  }
}

/**
 * The directory a persistent profile owns for one channel. The channel stays
 * part of the path, exactly like the per-scope partitions it replaces, so the
 * anonymous search session and the person's logins can never share storage.
 */
export function persistentProfileDir(profile: BrowserProfileConfig, channel: BrowserChannel): string {
  return join(profile.userDataDir, channel)
}

export const researchAndProfileStore = new ResearchAndProfileStore()
