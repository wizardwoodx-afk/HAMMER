/**
 * Company Bootstrap - turn the ready-made roster into a running org.
 *
 * Not a data import: the bootstrapper walks the roster in org order and
 * drives the injected ports for every seat -
 *
 * 1. **hire** the seat (the port adapts to whatever registry this app runs),
 * 2. **activate** its metric-backed responsibilities,
 * 3. **install** its standing watches,
 * 4. **open** one goal per department, owned by the department head,
 * 5. **install** the cadence derived from the charter's meeting table,
 * 6. **record** the assignment map and charter digest so drift is detectable.
 *
 * Idempotent and restart-safe: the state document records position ->
 * coworker assignments; a second bootstrap after completion refuses
 * (`BOOTSTRAP_CONFLICT` - dismantle first), while a crash mid-bootstrap
 * resumes from the assignment map: seats already hired are verified and
 * skipped, never re-hired. Checkpoints deliberately keep `bootstrappedAt`
 * null until the run completes, so a partial run is resumable instead of
 * looking finished.
 *
 * Storage follows the app's profile-store law: lazy root resolution through
 * `getPaths()` on first use, atomic writes, a mutation queue per instance,
 * and a stored document that is tolerated when missing but refused with a
 * typed error (left byte-for-byte unchanged) when corrupt.
 *
 * Overlap note: this is the template instantiator, not the live company
 * control plane. `src/main/company` (CompanyService) owns the running
 * organization, agents, goals, budgets and heartbeats; the ports below are
 * where a wiring adapts this bootstrap onto that service.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import {
  COMPANY_CHARTER,
  COMPANY_TEMPLATE_ID,
  CompanyCharterError,
  DEPARTMENTS,
  charterDigest,
  type CompanyCharter,
  type CompanyPosition,
  type DepartmentSpec,
  type PositionResponsibility,
  type PositionWatch
} from './companyCharter'
import { COMPANY_ROSTER, validateRoster } from './companyRoster'

/* ── The persisted bootstrap state ─────────────────────────────────────── */

/** The durable record of one company instantiation. */
export interface CompanyBootstrapState {
  /** Which company template was instantiated. */
  templateId: string
  /** Null until the whole bootstrap run has completed. */
  bootstrappedAt: string | null
  /** Position slug -> hired coworker id. */
  positionAssignments: Record<string, string>
  /** Charter digest at bootstrap, so later template edits are detectable. */
  charterDigest: string
  /** Department id -> goal id. */
  departmentGoalIds: Record<string, string>
}

function emptyBootstrapState(): CompanyBootstrapState {
  return {
    templateId: COMPANY_TEMPLATE_ID,
    bootstrappedAt: null,
    positionAssignments: {},
    charterDigest: 'none',
    departmentGoalIds: {}
  }
}

/* ── Ports: everything the bootstrapper drives ──────────────────────────── */

/** Everything the bootstrapper drives, injected by the composition root. */
export interface CompanyBootstrapPorts {
  /** Hires one seat and returns its coworker id. */
  hire(input: {
    name: string
    role: CompanyPosition['role']
    title: string
    reportsTo: string | null
    instructions: string
    accentHue: number
    monthlyBudgetMicros: number
  }): Promise<{ coworkerId: string }>

  /** True when the coworker id still exists in the registry. */
  isHired(coworkerId: string): Promise<boolean>

  /** Retires a seat (dismantle path). */
  retire(coworkerId: string): Promise<void>

  /** Activates one responsibility on a seat. */
  addResponsibility(coworkerId: string, responsibility: PositionResponsibility): Promise<void>

  /** Installs one standing watch on a seat. */
  addWatch(coworkerId: string, watch: PositionWatch): Promise<void>

  /** Opens a department goal, owned by the head. */
  createGoal(input: {
    title: string
    level: 'company' | 'project'
    ownerId: string
    kpis: string[]
  }): Promise<string>

  /** Installs the cadence definitions (chair/attendee ids resolved). */
  installCadence(input: {
    charter: CompanyCharter
    assignments: Record<string, string>
  }): Promise<void>

  /** Post-bootstrap hook (the composition root syncs loops + starts). */
  onBootstrapComplete?(summary: {
    assignments: Record<string, string>
    hiredCount: number
    seatCount: number
    departmentGoalIds: Record<string, string>
  }): Promise<void>
}

/* ── State file: lazy path, tolerant load, serialized atomic writes ────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function corruptBootstrap(detail: string): CompanyCharterError {
  return new CompanyCharterError(
    'STORAGE_CORRUPT',
    `Company bootstrap state is corrupt or unreadable (${detail}). It was left unchanged - nothing was deleted or overwritten.`
  )
}

function parseStringRecord(raw: unknown, field: string): Record<string, string> {
  if (raw === undefined || raw === null) return {}
  if (!isRecord(raw)) throw corruptBootstrap(`${field} is not an object`)
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== 'string' || !value) {
      throw corruptBootstrap(`${field}["${key}"] is not a non-empty string`)
    }
    out[key] = value
  }
  return out
}

function parseIsoOrNull(raw: unknown, field: string): string | null {
  if (raw === undefined || raw === null) return null
  if (typeof raw !== 'string' || !Number.isFinite(Date.parse(raw))) {
    throw corruptBootstrap(`${field} is not an ISO date or null`)
  }
  return raw
}

/** Parse one stored document; tolerant of unknown extra fields, strict on shape. */
export function parseBootstrapState(raw: string): CompanyBootstrapState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw corruptBootstrap('not valid JSON')
  }
  if (!isRecord(parsed)) throw corruptBootstrap('top level is not an object')
  const templateId =
    typeof parsed.templateId === 'string' && parsed.templateId
      ? parsed.templateId
      : COMPANY_TEMPLATE_ID
  const charterDigestValue =
    typeof parsed.charterDigest === 'string' && parsed.charterDigest ? parsed.charterDigest : 'none'
  return {
    templateId,
    bootstrappedAt: parseIsoOrNull(parsed.bootstrappedAt, 'bootstrappedAt'),
    positionAssignments: parseStringRecord(parsed.positionAssignments, 'positionAssignments'),
    charterDigest: charterDigestValue,
    departmentGoalIds: parseStringRecord(parsed.departmentGoalIds, 'departmentGoalIds')
  }
}

/** The bootstrap state document on disk, with the app's store guarantees. */
export class CompanyBootstrapStateFile {
  private readonly filePathOverride?: string
  private state: CompanyBootstrapState | null = null
  private loadPromise: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()

  constructor(filePath?: string) {
    this.filePathOverride = filePath
  }

  private filePath(): string {
    if (this.filePathOverride !== undefined) return this.filePathOverride
    return join(getPaths().root, 'company-charter', 'company.json')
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

  private async load(): Promise<void> {
    let raw: string
    try {
      raw = await fs.readFile(this.filePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = emptyBootstrapState()
        return
      }
      throw corruptBootstrap('the stored file cannot be read')
    }
    this.state = parseBootstrapState(raw)
  }

  async read(): Promise<CompanyBootstrapState> {
    await this.ensureLoaded()
    return structuredClone(this.state as CompanyBootstrapState)
  }

  /** Persist first, swap the cache only after the write lands. */
  async mutate(
    change: (current: CompanyBootstrapState) => CompanyBootstrapState
  ): Promise<CompanyBootstrapState> {
    return this.enqueue(async () => {
      await this.ensureLoaded()
      const next = change(structuredClone(this.state as CompanyBootstrapState))
      await atomicWriteFile(this.filePath(), JSON.stringify(next, null, 2), { mode: 0o600 })
      this.state = next
      return structuredClone(next)
    })
  }
}

/* ── The bootstrapper ──────────────────────────────────────────────────── */

export interface CompanyBootstrapperOptions {
  stateFile: CompanyBootstrapStateFile
  ports: CompanyBootstrapPorts
  /** Override the template (tests ship a two-seat company). */
  roster?: readonly CompanyPosition[]
  charter?: CompanyCharter
  departments?: readonly DepartmentSpec[]
}

/** Instantiates, resumes and dismantles the ready-made company. */
export class CompanyBootstrapper {
  private readonly state: CompanyBootstrapStateFile
  private readonly ports: CompanyBootstrapPorts
  private readonly roster: readonly CompanyPosition[]
  private readonly charter: CompanyCharter
  private readonly departments: readonly DepartmentSpec[]

  constructor(options: CompanyBootstrapperOptions) {
    this.state = options.stateFile
    this.ports = options.ports
    this.roster = options.roster ?? COMPANY_ROSTER
    this.charter = options.charter ?? COMPANY_CHARTER
    this.departments = options.departments ?? DEPARTMENTS
  }

  /** True when the company has already been instantiated. */
  async isBootstrapped(): Promise<boolean> {
    const state = await this.state.read()
    return state.bootstrappedAt !== null && Object.keys(state.positionAssignments).length > 0
  }

  /**
   * Instantiates the company. Resumable: seats with an assignment are
   * verified (still hired) and skipped. Returns the assignment map.
   */
  async bootstrap(): Promise<Record<string, string>> {
    const existing = await this.state.read()
    if (existing.bootstrappedAt && Object.keys(existing.positionAssignments).length > 0) {
      throw new CompanyCharterError(
        'BOOTSTRAP_CONFLICT',
        'the company is already instantiated (dismantle before re-bootstrapping)'
      )
    }
    validateRoster(this.roster, this.departments)

    const assignments: Record<string, string> = { ...existing.positionAssignments }
    let hired = 0

    for (const position of this.roster) {
      const assigned = assignments[position.slug]
      if (assigned !== undefined) {
        await this.assertStillHired(assigned, position)
        continue
      }
      const managerId = position.reportsTo === null ? null : (assignments[position.reportsTo] ?? null)
      if (position.reportsTo !== null && managerId === null) {
        throw new CompanyCharterError(
          'ROSTER_INVALID',
          `position ${position.slug} needs manager ${position.reportsTo}, which has no assignment - hire order is broken`
        )
      }

      const { coworkerId } = await this.ports.hire({
        name: displayNameFor(position),
        role: position.role,
        title: position.title,
        reportsTo: managerId,
        instructions: instructionsFor(position, this.charter),
        accentHue: position.accentHue,
        monthlyBudgetMicros: position.monthlyBudgetMicros
      })
      assignments[position.slug] = coworkerId
      hired += 1

      for (const responsibility of position.responsibilities) {
        await this.ports.addResponsibility(coworkerId, responsibility)
      }
      for (const watch of position.watches) {
        await this.ports.addWatch(coworkerId, watch)
      }

      // Checkpoint every 10 hires (crash resumability). `bootstrappedAt`
      // stays null until the whole run completes, so a checkpoint never
      // pretends the company is finished.
      if (hired % 10 === 0) {
        await this.save(assignments, existing)
      }
    }

    const departmentGoalIds: Record<string, string> = {}
    for (const department of this.departments) {
      const headId = assignments[department.ledBy]
      if (headId === undefined) continue
      const goalId = await this.ports.createGoal({
        title: `${department.name}: ${department.mandate}`,
        level: 'company',
        ownerId: headId,
        kpis: department.kpis.map((kpi) => kpi.name)
      })
      departmentGoalIds[department.id] = goalId
    }

    await this.ports.installCadence({ charter: this.charter, assignments })
    await this.save(
      assignments,
      existing,
      departmentGoalIds,
      existing.bootstrappedAt ?? new Date().toISOString()
    )
    if (this.ports.onBootstrapComplete) {
      await this.ports.onBootstrapComplete({
        assignments: { ...assignments },
        hiredCount: hired,
        seatCount: Object.keys(assignments).length,
        departmentGoalIds: { ...departmentGoalIds }
      })
    }
    return assignments
  }

  /**
   * Dismantles the company: retires every assigned seat (through the
   * registry's retirement port) and clears the state. The nuclear option,
   * human-initiated only.
   */
  async dismantle(): Promise<{ retired: number }> {
    const state = await this.state.read()
    const ids = Object.values(state.positionAssignments)
    if (ids.length === 0) {
      throw new CompanyCharterError('BOOTSTRAP_NOT_STARTED', 'nothing to dismantle')
    }
    let retired = 0
    const retiredIds = new Set<string>()
    // Leaves first (reports before managers), so a registry's open-task
    // check never blocks on a subordinate's work.
    for (const position of [...this.roster].reverse()) {
      const id = state.positionAssignments[position.slug]
      if (id === undefined) continue
      await this.ports.retire(id)
      retiredIds.add(id)
      retired += 1
    }
    // Anything assigned but no longer on the roster still gets retired - a
    // seat is never silently forgotten just because the template shrank.
    for (const id of ids) {
      if (retiredIds.has(id)) continue
      await this.ports.retire(id)
      retired += 1
    }
    await this.state.mutate(() => emptyBootstrapState())
    return { retired }
  }

  /** The live org view: slug -> coworker id, for the hub and IPC. */
  async assignments(): Promise<Record<string, string>> {
    return { ...(await this.state.read()).positionAssignments }
  }

  /** Resolves a position's live coworker id. */
  async coworkerForSlug(slug: string): Promise<string> {
    const state = await this.state.read()
    const id = state.positionAssignments[slug]
    if (id === undefined) {
      throw new CompanyCharterError('POSITION_NOT_FOUND', `no assignment for position ${slug}`)
    }
    return id
  }

  /** Resolves a live coworker's position (the reverse map). */
  async positionForCoworker(coworkerId: string): Promise<CompanyPosition> {
    const state = await this.state.read()
    const slug = Object.entries(state.positionAssignments).find(([, id]) => id === coworkerId)?.[0]
    const position = slug === undefined ? undefined : this.roster.find((entry) => entry.slug === slug)
    if (position === undefined) {
      throw new CompanyCharterError(
        'POSITION_NOT_FOUND',
        `coworker ${coworkerId} holds no company position`
      )
    }
    return position
  }

  private async assertStillHired(coworkerId: string, position: CompanyPosition): Promise<void> {
    const exists = await this.ports.isHired(coworkerId)
    if (!exists) {
      throw new CompanyCharterError(
        'ROSTER_INVALID',
        `position ${position.slug} is assigned to ${coworkerId}, which is no longer hired - dismantle and re-bootstrap`
      )
    }
  }

  private async save(
    assignments: Record<string, string>,
    previous: CompanyBootstrapState,
    departmentGoalIds?: Record<string, string>,
    bootstrappedAt: string | null = previous.bootstrappedAt
  ): Promise<void> {
    await this.state.mutate(() => ({
      templateId: COMPANY_TEMPLATE_ID,
      bootstrappedAt,
      positionAssignments: { ...assignments },
      charterDigest: charterDigest(this.charter),
      departmentGoalIds: departmentGoalIds ?? previous.departmentGoalIds
    }))
  }
}

/* ── Derivation helpers ────────────────────────────────────────────────── */

/**
 * Human name for a seat: the title, trimmed to a registry-friendly bound
 * without cutting a word in half ("Chief Information Security Offic").
 */
function displayNameFor(position: CompanyPosition): string {
  const clean = position.title.replace(/\s+/g, ' ').trim()
  if (clean.length <= 32) return clean
  const boundary = clean.lastIndexOf(' ', 32)
  return boundary > 0 ? clean.slice(0, boundary) : clean.slice(0, 32)
}

/** The instructions bundle every seat starts with: charter + mandate. */
function instructionsFor(position: CompanyPosition, charter: CompanyCharter): string {
  return [
    `You hold the seat "${position.title}" in the company.`,
    ``,
    `## Your mandate`,
    position.mandate,
    ``,
    `## Standing responsibilities`,
    ...position.responsibilities.map(
      (responsibility) =>
        `- ${responsibility.area}: ${responsibility.goodIs} (metric ${responsibility.metric}, target ${responsibility.target})`
    ),
    ``,
    `## The charter you operate under`,
    charter.mission,
    ``,
    `Principles (in order of precedence):`,
    ...charter.principles.map((principle) => `- ${principle}`),
    ``,
    `Prohibitions (absolute):`,
    ...charter.prohibitions.map((prohibition) => `- ${prohibition}`),
    ``,
    `## How you work`,
    `- End quiet when nothing needs saying; interrupt only with value.`,
    `- Escalate by the ladder when you are stuck, blocked or over budget - never silently.`,
    `- Write down what changed in the shared drive; the company's memory is its files.`,
    `- You may call other coworkers directly for answers you need inside a turn.`,
    `- You may spawn your seat's sub-agent slots for bounded work; they inherit only your authority.`
  ].join('\n')
}
