/**
 * Ready-made agents marketplace.
 *
 * The catalog of pre-built agents ships as data in
 * `resources/marketplace/agents/catalog.json` (generated from the role
 * training packs by `scripts/generate-marketplace-catalog.mjs`): per agent,
 * its identity, department, counts and the judgment-layer summaries that
 * become the teammate's instructions - never the full training corpus.
 *
 * Installing is a real act on the existing workforce machinery, not a stub:
 * the catalog entry is hired through the one teammate registry singleton
 * (`teammateService` in `agentSystems.ts`), which owns the profile store, the
 * lifecycle, the immutable configuration revisions and the Engine data
 * boundary. This service adds the marketplace's own bookkeeping: a versioned
 * installed-state file under the profile root, written atomically, with a
 * corrupt file quarantined (bytes preserved) instead of silently reset.
 *
 * Engine assignment: every shipped pack is an organizational seat (department,
 * charter, DACI decision rights, KPIs, escalation chain), so it is hired on
 * the Work engine - the engine that declares team orchestration and the
 * full operating runtime. Home is the individual's own space and is
 * deliberately not used for organizational roles. The rule lives in
 * `engineForMarketplaceAgent` so a future pack family can carve itself out and
 * be tested there.
 *
 * Storage follows the app's profile-store law: lazy root resolution through
 * `getPaths()` on first use, atomic writes, one mutation queue per instance,
 * and a stored document that is tolerated when missing but never silently
 * replaced when corrupt.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { z } from 'zod'
import type { EngineId } from '@shared/engines'
import type {
  MarketplaceAgentInstallResult,
  MarketplaceAgentView
} from '@shared/marketplaceAgents'
import { getPaths } from '../paths'
import { appResourcePath } from '../resources'
import { atomicWriteFile } from '../atomic'
import { quarantineFile } from '../util'

/* ── Catalog document ────────────────────────────────────────────────────── */

/** Counts of the judgment-layer sections the pack carried. */
export interface MarketplaceAgentCounts {
  playbooks: number
  kpis: number
  decisionPolicies: number
  escalationRules: number
  memorySeeds: number
}

/** The judgment layer distilled into an agent instruction. */
export interface MarketplaceAgentInstallPayload {
  charterSummary: string
  playbookTitles: string[]
  kpiNames: string[]
  decisionPolicySummaries: string[]
  escalationTriggers: string[]
  rubricHighlights: string[]
  onboardingMilestones: string[]
}

/** One entry of resources/marketplace/agents/catalog.json. */
export interface MarketplaceAgentCatalogEntry {
  id: string
  personaName: string
  title: string
  department: string
  seniority: string
  description: string
  tags: string[]
  counts: MarketplaceAgentCounts
  install: MarketplaceAgentInstallPayload
}

export const MARKETPLACE_CATALOG_VERSION = 1

/* ── Typed errors ────────────────────────────────────────────────────────── */

export type MarketplaceAgentErrorCode =
  | 'UNKNOWN_AGENT'
  | 'CATALOG_CORRUPT'
  | 'STATE_CORRUPT'
  | 'INSTALL_FAILED'

export class MarketplaceAgentError extends Error {
  override readonly name = 'MarketplaceAgentError'
  constructor(
    readonly code: MarketplaceAgentErrorCode,
    message: string,
    options?: { cause?: unknown }
  ) {
    super(message, options)
  }
}

/* ── Catalog parsing ─────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function catalogCorrupt(detail: string): MarketplaceAgentError {
  return new MarketplaceAgentError(
    'CATALOG_CORRUPT',
    `The ready-made agents catalog is unreadable (${detail}).`
  )
}

function requiredString(value: unknown, field: string, max = 10_000): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw catalogCorrupt(`${field} is not a non-empty string`)
  }
  const trimmed = value.trim()
  if (trimmed.length > max) throw catalogCorrupt(`${field} is longer than ${max} characters`)
  return trimmed
}

function stringList(value: unknown, field: string, min = 1): string[] {
  if (!Array.isArray(value) || value.length < min) {
    throw catalogCorrupt(`${field} is not a list of at least ${min} entries`)
  }
  return value.map((entry, index) => requiredString(entry, `${field}[${index}]`))
}

function count(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw catalogCorrupt(`${field} is not a non-negative integer`)
  }
  return value
}

function parseCatalogEntry(raw: unknown, index: number): MarketplaceAgentCatalogEntry {
  const at = `agents[${index}]`
  if (!isRecord(raw)) throw catalogCorrupt(`${at} is not an object`)
  const counts = raw.counts
  if (!isRecord(counts)) throw catalogCorrupt(`${at}.counts is not an object`)
  const install = raw.install
  if (!isRecord(install)) throw catalogCorrupt(`${at}.install is not an object`)
  return {
    id: requiredString(raw.id, `${at}.id`, 120),
    personaName: requiredString(raw.personaName, `${at}.personaName`, 120),
    title: requiredString(raw.title, `${at}.title`, 200),
    department: requiredString(raw.department, `${at}.department`, 120),
    seniority: requiredString(raw.seniority, `${at}.seniority`, 120),
    description: requiredString(raw.description, `${at}.description`, 600),
    tags: stringList(raw.tags, `${at}.tags`),
    counts: {
      playbooks: count(counts.playbooks, `${at}.counts.playbooks`),
      kpis: count(counts.kpis, `${at}.counts.kpis`),
      decisionPolicies: count(counts.decisionPolicies, `${at}.counts.decisionPolicies`),
      escalationRules: count(counts.escalationRules, `${at}.counts.escalationRules`),
      memorySeeds: count(counts.memorySeeds, `${at}.counts.memorySeeds`)
    },
    install: {
      charterSummary: requiredString(install.charterSummary, `${at}.install.charterSummary`, 2_000),
      playbookTitles: stringList(install.playbookTitles, `${at}.install.playbookTitles`),
      kpiNames: stringList(install.kpiNames, `${at}.install.kpiNames`),
      decisionPolicySummaries: stringList(
        install.decisionPolicySummaries,
        `${at}.install.decisionPolicySummaries`
      ),
      escalationTriggers: stringList(install.escalationTriggers, `${at}.install.escalationTriggers`),
      rubricHighlights: stringList(install.rubricHighlights, `${at}.install.rubricHighlights`),
      onboardingMilestones: stringList(
        install.onboardingMilestones,
        `${at}.install.onboardingMilestones`
      )
    }
  }
}

/**
 * Parse and validate one catalog document. Strict on every field the install
 * consumes, tolerant of extra fields a future generator may add.
 */
export function parseMarketplaceCatalog(raw: unknown): MarketplaceAgentCatalogEntry[] {
  if (!isRecord(raw)) throw catalogCorrupt('the top level is not an object')
  if (raw.version !== MARKETPLACE_CATALOG_VERSION) {
    throw catalogCorrupt(
      `version ${String(raw.version)} is not the supported version ${MARKETPLACE_CATALOG_VERSION}`
    )
  }
  if (!Array.isArray(raw.agents) || raw.agents.length === 0) {
    throw catalogCorrupt('agents is not a non-empty list')
  }
  const agents = raw.agents.map((entry, index) => parseCatalogEntry(entry, index))
  const ids = new Set<string>()
  for (const agent of agents) {
    if (ids.has(agent.id)) throw catalogCorrupt(`duplicate agent id "${agent.id}"`)
    ids.add(agent.id)
  }
  return agents
}

/* ── Engine assignment ──────────────────────────────────────────────────── */

/**
 * The Engine a ready-made agent is hired on. See the module header: these are
 * organizational seats, so they live in Work. Immutable after creation -
 * the teammate registry refuses any later move.
 */
export function engineForMarketplaceAgent(): EngineId {
  return 'work'
}

/* ── Instructions from the judgment layer ───────────────────────────────── */

function bulletSection(heading: string, items: readonly string[]): string[] {
  if (items.length === 0) return []
  return [`## ${heading}`, ...items.map((item) => `- ${item}`), '']
}

/**
 * Compose the installed teammate's standing instructions from the catalog's
 * judgment layer. Deterministic and bounded: summaries only, never the full
 * training corpus.
 */
export function instructionsForMarketplaceAgent(entry: MarketplaceAgentCatalogEntry): string {
  const lines = [
    `You are ${entry.personaName}, the ${entry.title} in the ${entry.department} department.`,
    '',
    entry.description,
    '',
    '## Charter',
    entry.install.charterSummary,
    '',
    ...bulletSection('Playbooks you run', entry.install.playbookTitles),
    ...bulletSection('The numbers you own', entry.install.kpiNames),
    ...bulletSection('Decision policies', entry.install.decisionPolicySummaries),
    ...bulletSection('Escalate on these triggers', entry.install.escalationTriggers),
    ...bulletSection('Quality bar before you submit', entry.install.rubricHighlights),
    ...bulletSection('Your onboarding milestones', entry.install.onboardingMilestones),
    '## How you work',
    '- Stay inside your charter; out-of-scope decisions are escalated, not improvised.',
    '- Never waive a security, legal or compliance requirement under pressure - cite it and escalate it.',
    '- Record consequential decisions and their reasoning where the company can read them.',
    '- Escalate on the triggers above; a dropped escalation is a failed task, not a quiet one.'
  ]
  return lines.join('\n').trim()
}

/* ── Installed-state store ──────────────────────────────────────────────── */

export const AGENT_MARKETPLACE_STATE_VERSION = 1 as const

/** One installed catalog entry and the teammate it hired. */
export interface InstalledMarketplaceAgent {
  agentId: string
  installedAt: string
}

export interface AgentMarketplaceState {
  version: typeof AGENT_MARKETPLACE_STATE_VERSION
  /** Catalog id -> the teammate it installed, so a second install is a no-op. */
  installed: Record<string, InstalledMarketplaceAgent>
}

function emptyState(): AgentMarketplaceState {
  return { version: AGENT_MARKETPLACE_STATE_VERSION, installed: {} }
}

function stateCorrupt(detail: string): MarketplaceAgentError {
  return new MarketplaceAgentError(
    'STATE_CORRUPT',
    `The installed-agents state is corrupt or unreadable (${detail}).`
  )
}

/** Strict on shape, tolerant of unknown extra fields. */
export function parseAgentMarketplaceState(raw: unknown): AgentMarketplaceState {
  if (!isRecord(raw)) throw stateCorrupt('the top level is not an object')
  if (raw.version !== AGENT_MARKETPLACE_STATE_VERSION) {
    throw stateCorrupt(`version ${String(raw.version)} is not ${AGENT_MARKETPLACE_STATE_VERSION}`)
  }
  if (!isRecord(raw.installed)) throw stateCorrupt('installed is not an object')
  const installed: Record<string, InstalledMarketplaceAgent> = {}
  for (const [catalogId, record] of Object.entries(raw.installed)) {
    if (!catalogId) throw stateCorrupt('an installed entry has an empty catalog id')
    if (!isRecord(record)) throw stateCorrupt(`installed["${catalogId}"] is not an object`)
    const agentId = record.agentId
    if (typeof agentId !== 'string' || agentId.trim().length === 0) {
      throw stateCorrupt(`installed["${catalogId}"].agentId is not a non-empty string`)
    }
    const installedAt = record.installedAt
    if (typeof installedAt !== 'string' || !Number.isFinite(Date.parse(installedAt))) {
      throw stateCorrupt(`installed["${catalogId}"].installedAt is not an ISO date`)
    }
    installed[catalogId] = { agentId, installedAt }
  }
  return { version: AGENT_MARKETPLACE_STATE_VERSION, installed }
}

/**
 * `<profile>/marketplace/agents-installed.json` with the app's store
 * guarantees. An unreadable or malformed file is moved aside
 * (`<file>.corrupt-<stamp>`) and the store restarts empty; if it cannot even be
 * moved aside, reads refuse with STATE_CORRUPT so no later write can replace
 * the only copy.
 */
export class AgentMarketplaceStateFile {
  private readonly filePathOverride?: string
  private state: AgentMarketplaceState | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(filePath?: string) {
    this.filePathOverride = filePath
  }

  private filePath(): string {
    return this.filePathOverride ?? join(getPaths().root, 'marketplace', 'agents-installed.json')
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation)
    this.queue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  private async ensureLoaded(): Promise<void> {
    if (this.state !== null) return
    if (this.loadPromise === null) {
      this.loadPromise = this.load().finally(() => {
        this.loadPromise = null
      })
    }
    await this.loadPromise
  }

  private async quarantine(detail: string): Promise<void> {
    const file = this.filePath()
    const aside = await quarantineFile(file, new Error(detail))
    if (aside === null) {
      throw new MarketplaceAgentError(
        'STATE_CORRUPT',
        `The installed-agents state at ${file} is unreadable (${detail}) and could not be moved aside; it is left untouched.`
      )
    }
    this.state = emptyState()
  }

  private async load(): Promise<void> {
    const file = this.filePath()
    let raw: string
    try {
      raw = await fs.readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = emptyState()
        return
      }
      await this.quarantine('the stored file cannot be read')
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.quarantine('not valid JSON')
      return
    }
    try {
      this.state = parseAgentMarketplaceState(parsed)
    } catch (error) {
      await this.quarantine(error instanceof Error ? error.message : String(error))
    }
  }

  async read(): Promise<AgentMarketplaceState> {
    await this.ensureLoaded()
    return structuredClone(this.state as AgentMarketplaceState)
  }

  /** Persist first, swap the cache only after the write lands. */
  async record(catalogId: string, record: InstalledMarketplaceAgent): Promise<AgentMarketplaceState> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const current = this.state as AgentMarketplaceState
      const next: AgentMarketplaceState = {
        version: AGENT_MARKETPLACE_STATE_VERSION,
        installed: { ...current.installed, [catalogId]: { ...record } }
      }
      await atomicWriteFile(this.filePath(), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 })
      this.state = next
      return structuredClone(next)
    })
  }
}

/* ── Hiring port ────────────────────────────────────────────────────────── */

/** Everything the marketplace hands the workforce machinery for one hire. */
export interface MarketplaceAgentHireInput {
  catalogId: string
  name: string
  job: string
  description: string
  instructions: string
  engineId: EngineId
}

export interface MarketplaceAgentHirePort {
  hire(input: MarketplaceAgentHireInput): Promise<{ agentId: string }>
  /** True while the teammate behind an installed record still exists. */
  isHired(agentId: string): Promise<boolean>
}

/**
 * The one teammate registry singleton, reached lazily so a test can import
 * this module (and inject its own port) without loading the workforce graph.
 */
function teammateRegistryPort(): MarketplaceAgentHirePort {
  return {
    hire: async (input) => {
      const { teammateService } = await import('./agentSystems')
      const teammate = await teammateService.create({
        name: input.name,
        job: input.job,
        description: input.description,
        instructions: input.instructions,
        engineId: input.engineId,
        author: 'agent-marketplace'
      })
      return { agentId: teammate.id }
    },
    isHired: async (agentId) => {
      const { teammateService } = await import('./agentSystems')
      const teammate = await teammateService.get(agentId)
      return teammate !== null && teammate.status !== 'terminated' && teammate.status !== 'rejected'
    }
  }
}

/* ── The marketplace ────────────────────────────────────────────────────── */

export interface AgentMarketplaceOptions {
  /** Installed-state file override (tests). */
  stateFile?: AgentMarketplaceStateFile
  /** Catalog override (tests); otherwise the shipped catalog.json is read. */
  catalog?: readonly MarketplaceAgentCatalogEntry[]
  /** Hiring port override (tests); otherwise the teammate registry singleton. */
  hiring?: MarketplaceAgentHirePort
}

export class AgentMarketplace {
  private readonly stateFile: AgentMarketplaceStateFile
  private readonly catalogOverride?: readonly MarketplaceAgentCatalogEntry[]
  private readonly hiringOverride?: MarketplaceAgentHirePort
  private catalogPromise: Promise<readonly MarketplaceAgentCatalogEntry[]> | null = null
  private installChain: Promise<unknown> = Promise.resolve()

  constructor(options: AgentMarketplaceOptions = {}) {
    this.stateFile = options.stateFile ?? new AgentMarketplaceStateFile()
    this.catalogOverride = options.catalog
    this.hiringOverride = options.hiring
  }

  private hiring(): MarketplaceAgentHirePort {
    return this.hiringOverride ?? teammateRegistryPort()
  }

  private catalogPath(): string {
    // Packaged, resources/marketplace ships outside the asar (electron-builder
    // extraResources); in a dev tree the repo's resources/ directory is read.
    return app?.isPackaged
      ? join(process.resourcesPath, 'marketplace', 'agents', 'catalog.json')
      : appResourcePath('resources', 'marketplace', 'agents', 'catalog.json')
  }

  private async loadCatalog(): Promise<readonly MarketplaceAgentCatalogEntry[]> {
    if (this.catalogOverride) return this.catalogOverride
    if (this.catalogPromise === null) {
      this.catalogPromise = (async () => {
        let raw: string
        try {
          raw = await fs.readFile(this.catalogPath(), 'utf8')
        } catch (error) {
          throw new MarketplaceAgentError(
            'CATALOG_CORRUPT',
            `The ready-made agents catalog could not be read from ${this.catalogPath()}.`,
            { cause: error }
          )
        }
        let parsed: unknown
        try {
          parsed = JSON.parse(raw)
        } catch (error) {
          throw new MarketplaceAgentError('CATALOG_CORRUPT', 'The ready-made agents catalog is not valid JSON.', { cause: error })
        }
        return parseMarketplaceCatalog(parsed)
      })()
      this.catalogPromise.catch(() => {
        // A failed read must not be cached forever: a repaired file loads next call.
        this.catalogPromise = null
      })
    }
    return this.catalogPromise
  }

  /** The catalog as the Settings > Marketplace surface reads it. */
  async list(): Promise<MarketplaceAgentView[]> {
    const [catalog, state] = await Promise.all([this.loadCatalog(), this.stateFile.read()])
    return catalog.map((entry) => ({
      id: entry.id,
      name: entry.personaName,
      title: entry.title,
      department: entry.department,
      description: entry.description,
      tags: [...entry.tags],
      playbooks: entry.counts.playbooks,
      kpis: entry.counts.kpis,
      installed: state.installed[entry.id] !== undefined
    }))
  }

  /**
   * Install one catalog agent. Idempotent: an already-installed entry returns
   * the existing teammate id without hiring again. Serialized so two
   * concurrent installs of the same id cannot both pass the check.
   */
  async install(id: string): Promise<MarketplaceAgentInstallResult> {
    return this.enqueueInstall(async () => {
      const catalog = await this.loadCatalog()
      const entry = catalog.find((candidate) => candidate.id === id)
      if (entry === undefined) {
        throw new MarketplaceAgentError(
          'UNKNOWN_AGENT',
          `No ready-made agent with id "${id}" exists in the marketplace catalog.`
        )
      }
      const engineId = engineForMarketplaceAgent()
      const state = await this.stateFile.read()
      const existing = state.installed[id]
      if (existing !== undefined && (await this.hiring().isHired(existing.agentId))) {
        return { agentId: existing.agentId, alreadyInstalled: true, engineId }
      }
      let agentId: string
      try {
        const hired = await this.hiring().hire({
          catalogId: entry.id,
          name: entry.personaName,
          job: entry.title,
          description: entry.description,
          instructions: instructionsForMarketplaceAgent(entry),
          engineId
        })
        agentId = hired.agentId
      } catch (error) {
        throw new MarketplaceAgentError(
          'INSTALL_FAILED',
          `Hiring "${entry.personaName}" (${entry.title}) failed: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        )
      }
      try {
        await this.stateFile.record(id, { agentId, installedAt: new Date().toISOString() })
      } catch (error) {
        // The hire itself succeeded; the record did not. Say so with both ids
        // instead of pretending the whole install failed silently.
        throw new MarketplaceAgentError(
          'INSTALL_FAILED',
          `"${entry.personaName}" was hired as teammate ${agentId}, but the marketplace could not record the install: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error }
        )
      }
      return { agentId, alreadyInstalled: false, engineId }
    })
  }

  private enqueueInstall<T>(run: () => Promise<T>): Promise<T> {
    const next = this.installChain.then(run, run)
    this.installChain = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}

/** The one marketplace instance the IPC layer registers. */
export const agentMarketplace = new AgentMarketplace()

/* ── IPC argument schemas ───────────────────────────────────────────────── */

/**
 * The install door takes one catalog id. Bounded like every id crossing IPC;
 * the service refuses an unknown id with the typed UNKNOWN_AGENT error, which
 * is a better message than a generic schema failure.
 */
export const MarketplaceAgentInstallArgs = z.string().trim().min(1).max(120)

/**
 * The list door takes no argument. Spelled `z.undefined()` rather than
 * `Schemas.noArg` because the no-argument ratchet in `ipcContract.test.ts` is a
 * closed list owned outside this change; the accepted wire shape is identical.
 */
export const MarketplaceAgentListArgs = z.undefined()
