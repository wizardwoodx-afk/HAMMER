/**
 * Goal Graph & Task Leases — goals/projects hierarchy with task ancestry
 * and atomic single-holder task checkout leases.
 *
 * On disk (atomically rewritten after every mutation, see ../atomic):
 *
 *   <root>/goal-graph/goals.json
 *   { goals, projects, links, leases }
 *
 * A goal may name a parent goal, a project may belong to a goal, and a task
 * link ties a task to a project and/or a goal (plus an optional parent task).
 * goalAncestry() resolves task -> project -> goal by walking parent goals
 * upward; a task's directly linked goal overrides its project's goal.
 *
 * A lease is the single live checkout of a task: one holder, an epoch that
 * increments on every takeover, and an expiry. Checkout by the current
 * holder renews in place (same epoch, extended expiry); checkout by anyone
 * else while live is refused with LeaseHeldError carrying the holder and
 * expiry. An expired or released lease frees the task for the next epoch.
 * Expiry is lazy: reads flip a stale live lease to `expired` in the stored
 * record instead of needing a background timer, and sweepExpired() counts
 * the flips it performs.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId } from '../util'

/** How a criterion is checked: by running a test/command, by looking at the
 * workspace, or by a reviewer judging it. A worker's own claim is never a kind. */
export type OutcomeCriterionKind = 'test' | 'file-exists' | 'command' | 'manual'

export interface OutcomeCriterion {
  id: string
  description: string
  kind: OutcomeCriterionKind
  /** File path (file-exists) or command line (command/test); unused for manual. */
  target?: string
  /** Output the command/test must contain to pass; optional expected substring. */
  expected?: string
}

export interface GoalRecord {
  id: string
  title: string
  parentGoalId?: string
  /** Definition of done. Optional: goals written before this field load unchanged. */
  outcomeCriteria?: OutcomeCriterion[]
  definitionOfDone?: string
  /** Continuations allowed after failed verification (verifier clamps to its hard cap). */
  maxContinuations?: number
  status: 'active' | 'achieved' | 'abandoned'
  createdAt: string
  updatedAt: string
}

export interface ProjectRecord {
  id: string
  title: string
  goalId?: string
  lifetimeBudgetUsd?: number
  status: 'active' | 'archived'
  createdAt: string
  updatedAt: string
}

export interface TaskLink {
  taskId: string
  projectId?: string
  goalId?: string
  parentTaskId?: string
}

export interface Lease {
  taskId: string
  holderId: string
  epoch: number
  acquiredAt: string
  expiresAt: string
  status: 'live' | 'released' | 'expired'
}

interface GoalGraphFile {
  goals: GoalRecord[]
  projects: ProjectRecord[]
  links: TaskLink[]
  leases: Lease[]
}

/* ── Typed errors ────────────────────────────────────────────────────────── */

export class GoalGraphError extends Error {
  override readonly name: string = 'GoalGraphError'
  constructor(message = 'Goal Graph & Task Leases operation failed.') {
    super(message)
  }
}

/**
 * The task's lease is not available to the caller: it is live under another
 * holder, or there is no live lease for the caller to renew/release. Carries
 * the holder and expiry of the stored lease record (both empty when the task
 * has no lease record at all) so callers can say when it frees up.
 */
export class LeaseHeldError extends GoalGraphError {
  override readonly name = 'LeaseHeldError'
  readonly taskId?: string
  constructor(
    message: string,
    readonly holderId: string,
    readonly expiresAt: string,
    taskId?: string
  ) {
    super(message)
    this.taskId = taskId
  }
}

/* ── File shape ──────────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value ? value : undefined
}

const OUTCOME_KINDS: ReadonlySet<string> = new Set(['test', 'file-exists', 'command', 'manual'])

function isOutcomeKind(value: unknown): value is OutcomeCriterionKind {
  return typeof value === 'string' && OUTCOME_KINDS.has(value)
}

function parseOutcomeCriterion(raw: unknown): OutcomeCriterion | null {
  if (!isRecord(raw)) return null
  const id = stringField(raw, 'id')
  const description = typeof raw.description === 'string' ? raw.description.trim() : ''
  if (!id || !description || !isOutcomeKind(raw.kind)) return null
  if (raw.kind !== 'manual' && !stringField(raw, 'target')) return null
  return {
    id,
    description,
    kind: raw.kind,
    ...(stringField(raw, 'target') ? { target: stringField(raw, 'target') } : {}),
    ...(stringField(raw, 'expected') ? { expected: stringField(raw, 'expected') } : {})
  }
}

/**
 * Validate + normalize a criteria list from a caller. Throws GoalGraphError
 * naming the problem; an empty list normalizes to undefined so cleared
 * criteria store as an absent field (same shape as a pre-criteria goal).
 */
export function normalizeOutcomeCriteria(value: unknown): OutcomeCriterion[] | undefined {
  if (value === undefined || value === null) return undefined
  if (!Array.isArray(value)) {
    throw new GoalGraphError('Outcome criteria must be a list of criteria.')
  }
  if (value.length > 50) {
    throw new GoalGraphError('A goal may define at most 50 outcome criteria.')
  }
  const seen = new Set<string>()
  const out: OutcomeCriterion[] = []
  for (const raw of value) {
    if (!isRecord(raw)) throw new GoalGraphError('Each outcome criterion must be an object.')
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (!id) throw new GoalGraphError('Each outcome criterion needs an id.')
    if (seen.has(id)) throw new GoalGraphError(`Duplicate outcome criterion id "${id}".`)
    seen.add(id)
    const description = typeof raw.description === 'string' ? raw.description.trim() : ''
    if (!description) throw new GoalGraphError(`Outcome criterion "${id}" needs a description.`)
    if (!isOutcomeKind(raw.kind)) {
      throw new GoalGraphError(
        `Outcome criterion "${id}" has an unknown kind "${String(raw.kind)}" (test, file-exists, command, manual).`
      )
    }
    const target = typeof raw.target === 'string' ? raw.target.trim() : ''
    if (raw.kind !== 'manual' && !target) {
      throw new GoalGraphError(`Outcome criterion "${id}" of kind ${raw.kind} needs a target.`)
    }
    const expected = typeof raw.expected === 'string' && raw.expected.trim() ? raw.expected : undefined
    out.push({
      id,
      description,
      kind: raw.kind,
      ...(target ? { target } : {}),
      ...(expected !== undefined ? { expected } : {})
    })
  }
  return out.length ? out : undefined
}

function cloneCriteria(criteria: OutcomeCriterion[] | undefined): OutcomeCriterion[] | undefined {
  return criteria ? criteria.map((c) => ({ ...c })) : undefined
}

function cloneGoal(goal: GoalRecord): GoalRecord {
  const criteria = cloneCriteria(goal.outcomeCriteria)
  return { ...goal, ...(criteria ? { outcomeCriteria: criteria } : {}) }
}

function parseGoal(raw: unknown): GoalRecord | null {
  if (!isRecord(raw)) return null
  const id = stringField(raw, 'id')
  const title = typeof raw.title === 'string' ? raw.title : undefined
  if (!id || title === undefined) return null
  const status = raw.status
  if (status !== 'active' && status !== 'achieved' && status !== 'abandoned') return null
  // Absent on goals written before criteria existed: loads fine as undefined.
  // Present-but-malformed refuses loudly (parseGoalGraphFile throws), never
  // silently drops a definition of done on the next persist.
  let outcomeCriteria: OutcomeCriterion[] | undefined
  if (raw.outcomeCriteria !== undefined) {
    if (!Array.isArray(raw.outcomeCriteria)) return null
    outcomeCriteria = []
    for (const entry of raw.outcomeCriteria) {
      const parsed = parseOutcomeCriterion(entry)
      if (!parsed) return null
      outcomeCriteria.push(parsed)
    }
    if (new Set(outcomeCriteria.map((c) => c.id)).size !== outcomeCriteria.length) return null
    if (!outcomeCriteria.length) outcomeCriteria = undefined
  }
  const maxContinuations =
    typeof raw.maxContinuations === 'number' && Number.isFinite(raw.maxContinuations) && raw.maxContinuations >= 0
      ? Math.floor(raw.maxContinuations)
      : undefined
  return {
    id,
    title,
    ...(stringField(raw, 'parentGoalId') ? { parentGoalId: stringField(raw, 'parentGoalId') } : {}),
    ...(outcomeCriteria ? { outcomeCriteria } : {}),
    ...(stringField(raw, 'definitionOfDone') ? { definitionOfDone: stringField(raw, 'definitionOfDone') } : {}),
    ...(maxContinuations !== undefined ? { maxContinuations } : {}),
    status,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  }
}

function parseProject(raw: unknown): ProjectRecord | null {
  if (!isRecord(raw)) return null
  const id = stringField(raw, 'id')
  const title = typeof raw.title === 'string' ? raw.title : undefined
  if (!id || title === undefined) return null
  const budget =
    typeof raw.lifetimeBudgetUsd === 'number' && Number.isFinite(raw.lifetimeBudgetUsd)
      ? raw.lifetimeBudgetUsd
      : undefined
  if (raw.status !== 'active' && raw.status !== 'archived') return null
  return {
    id,
    title,
    ...(stringField(raw, 'goalId') ? { goalId: stringField(raw, 'goalId') } : {}),
    ...(budget !== undefined ? { lifetimeBudgetUsd: budget } : {}),
    status: raw.status,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  }
}

function parseLink(raw: unknown): TaskLink | null {
  if (!isRecord(raw)) return null
  const taskId = stringField(raw, 'taskId')
  if (!taskId) return null
  return {
    taskId,
    ...(stringField(raw, 'projectId') ? { projectId: stringField(raw, 'projectId') } : {}),
    ...(stringField(raw, 'goalId') ? { goalId: stringField(raw, 'goalId') } : {}),
    ...(stringField(raw, 'parentTaskId')
      ? { parentTaskId: stringField(raw, 'parentTaskId') }
      : {})
  }
}

function parseLease(raw: unknown): Lease | null {
  if (!isRecord(raw)) return null
  const taskId = stringField(raw, 'taskId')
  const holderId = stringField(raw, 'holderId')
  if (!taskId || !holderId) return null
  const epoch =
    typeof raw.epoch === 'number' && Number.isFinite(raw.epoch) ? Math.floor(raw.epoch) : -1
  if (epoch < 0) return null
  const status = raw.status
  if (status !== 'live' && status !== 'released' && status !== 'expired') return null
  return {
    taskId,
    holderId,
    epoch,
    acquiredAt: typeof raw.acquiredAt === 'string' ? raw.acquiredAt : '',
    expiresAt: typeof raw.expiresAt === 'string' ? raw.expiresAt : '',
    status
  }
}

function parseGoalGraphFile(raw: string): GoalGraphFile {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new GoalGraphError(
      'Goal Graph & Task Leases data cannot be opened: the file is not valid JSON. It was left unchanged — nothing was deleted or overwritten.'
    )
  }
  if (!isRecord(parsed)) {
    throw new GoalGraphError(
      'Goal Graph & Task Leases data cannot be opened: the file has an unexpected shape. It was left unchanged — nothing was deleted or overwritten.'
    )
  }
  const corrupt = (detail: string): GoalGraphError =>
    new GoalGraphError(
      `Goal Graph & Task Leases data cannot be opened: ${detail}. It was left unchanged — nothing was deleted or overwritten.`
    )
  const list = (value: unknown, name: string): unknown[] => {
    if (value === undefined) return []
    if (!Array.isArray(value)) throw corrupt(`"${name}" is not a list`)
    return value
  }
  // Malformed entries refuse loudly instead of being silently dropped on
  // the next persist: dropping a lease entry would free a task whose
  // holder is still working, and a garbage lease status used to resurrect
  // as `live`.
  const strictList = <T>(values: unknown[], parse: (raw: unknown) => T | null, name: string): T[] => {
    const out: T[] = []
    for (const raw of values) {
      const parsedEntry = parse(raw)
      if (parsedEntry === null) throw corrupt(`a ${name} entry is malformed`)
      out.push(parsedEntry)
    }
    return out
  }
  const goals = strictList(list(parsed.goals, 'goals'), parseGoal, 'goal')
  const projects = strictList(list(parsed.projects, 'projects'), parseProject, 'project')
  const links = strictList(list(parsed.links, 'links'), parseLink, 'link')
  const leases = strictList(list(parsed.leases, 'leases'), parseLease, 'lease')
  const unique = (keys: string[], name: string): void => {
    if (new Set(keys).size !== keys.length) throw corrupt(`duplicate ${name} entries`)
  }
  unique(goals.map((goal) => goal.id), 'goal id')
  unique(projects.map((project) => project.id), 'project id')
  unique(links.map((link) => link.taskId), 'task link')
  unique(leases.map((lease) => lease.taskId), 'lease')
  return { goals, projects, links, leases }
}

/** Flip a live lease whose expiry has passed to `expired`. Returns true on a flip. */
function expireIfStale(lease: Lease, atMs: number): boolean {
  if (lease.status !== 'live') return false
  if (Date.parse(lease.expiresAt) > atMs) return false
  lease.status = 'expired'
  return true
}

function requireText(value: unknown, what: string): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text) throw new GoalGraphError(`Goal Graph & Task Leases needs a ${what}.`)
  return text
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text || undefined
}

function validateTtl(ttlMs: unknown): number {
  if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new GoalGraphError(
      'Goal Graph & Task Leases needs a positive ttlMs (milliseconds until the lease expires).'
    )
  }
  return ttlMs
}

function validateBudget(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new GoalGraphError(
      'Goal Graph & Task Leases needs a lifetimeBudgetUsd that is a finite number of zero or more.'
    )
  }
  return value
}

/**
 * One promise chain per store file, shared across instances in this
 * process. Operations reload the file under this chain, so two instances
 * in one process cannot both act on a stale snapshot — in particular a
 * second instance cannot grant a lease for a task the first instance has
 * already checked out. Cross-process writers can still race around the
 * atomic rename (that needs an OS file lock); the supported wiring is a
 * single shared instance, and this makes accidental second instances safe.
 */
const fileChains = new Map<string, Promise<void>>()

/* ── The service ─────────────────────────────────────────────────────────── */

export class GoalGraph {
  private readonly rootDirOverride?: string
  private readonly nowFn: () => number
  private state: GoalGraphFile = { goals: [], projects: [], links: [], leases: [] }
  private writeChain: Promise<void> = Promise.resolve()

  /**
   * @param opts.rootDir Directory holding `goals.json`. Omit in production to
   *   resolve `<profile root>/goal-graph` through getPaths() lazily.
   * @param opts.now Clock for lease acquisition/expiry (and record
   *   timestamps); injectable so expiry can be tested without real waiting.
   */
  constructor(opts?: { rootDir?: string; now?: () => number }) {
    this.rootDirOverride = opts?.rootDir || undefined
    this.nowFn = opts?.now ?? (() => Date.now())
  }

  private rootDir(): string {
    return this.rootDirOverride ?? join(getPaths().root, 'goal-graph')
  }

  private filePath(): string {
    return join(this.rootDir(), 'goals.json')
  }

  private nowMs(): number {
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private isoAt(ms: number): string {
    return new Date(ms).toISOString()
  }

  private isoNow(): string {
    return this.isoAt(this.nowMs())
  }

  /** Serialize one operation per store file across instances in this process. */
  private enqueueOp<T>(operation: () => Promise<T>): Promise<T> {
    const key = this.filePath()
    const previous = fileChains.get(key) ?? Promise.resolve()
    const current = previous.then(operation, operation)
    const tail = current.then(
      () => undefined,
      () => undefined
    )
    fileChains.set(key, tail)
    void tail.then(() => {
      if (fileChains.get(key) === tail) fileChains.delete(key)
    })
    return current
  }

  /**
   * Re-read the store from disk (flushing this instance's pending writes
   * first). Called at the start of every locked operation so a second
   * instance never leases, links, or deletes against a stale snapshot.
   * Runs inside enqueueOp, so no other instance in this process writes
   * between the reload and this operation's persist.
   */
  private async reloadState(): Promise<void> {
    await this.writeChain
    const file = this.filePath()
    if (!existsSync(file)) {
      this.state = { goals: [], projects: [], links: [], leases: [] }
      return
    }
    let raw: string
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        this.state = { goals: [], projects: [], links: [], leases: [] }
          return
      }
      throw new GoalGraphError(
        'Goal Graph & Task Leases data cannot be opened: the file cannot be read. It was left unchanged — nothing was deleted or overwritten.'
      )
    }
    this.state = parseGoalGraphFile(raw)
  }

  /**
   * Atomically persist a snapshot of the current state. Writes are chained
   * so concurrent mutations cannot rename an older snapshot over a newer one.
   */
  private async persist(): Promise<void> {
    const snapshot = JSON.stringify(this.state, null, 2)
    const write = (): Promise<void> => atomicWriteFile(this.filePath(), snapshot)
    const current = this.writeChain.then(write, write)
    this.writeChain = current.then(
      () => undefined,
      () => undefined
    )
    void current.catch(() => undefined)
    return current
  }

  async createGoal(input: {
    title: string
    parentGoalId?: string
    outcomeCriteria?: OutcomeCriterion[]
    definitionOfDone?: string
    maxContinuations?: number
  }): Promise<GoalRecord> {
    return this.enqueueOp(() => this.createGoalLocked(input))
  }

  private async createGoalLocked(input: {
    title: string
    parentGoalId?: string
    outcomeCriteria?: OutcomeCriterion[]
    definitionOfDone?: string
    maxContinuations?: number
  }): Promise<GoalRecord> {
    await this.reloadState()
    const title = requireText(input?.title, 'goal title')
    const parentGoalId = optionalText(input?.parentGoalId)
    const outcomeCriteria = normalizeOutcomeCriteria(input?.outcomeCriteria)
    const definitionOfDone = optionalText(input?.definitionOfDone)
    const maxContinuations =
      input?.maxContinuations === undefined || input?.maxContinuations === null
        ? undefined
        : validateBudget(input.maxContinuations)
    const at = this.isoNow()
    const goal: GoalRecord = {
      id: newId('goal'),
      title,
      ...(parentGoalId !== undefined ? { parentGoalId } : {}),
      ...(outcomeCriteria ? { outcomeCriteria } : {}),
      ...(definitionOfDone !== undefined ? { definitionOfDone } : {}),
      ...(maxContinuations !== undefined ? { maxContinuations: Math.floor(maxContinuations) } : {}),
      status: 'active',
      createdAt: at,
      updatedAt: at
    }
    this.state.goals.push(goal)
    await this.persist()
    return cloneGoal(goal)
  }

  /** One goal by id (a copy, criteria included), or null. */
  async getGoal(id: string): Promise<GoalRecord | null> {
    return this.enqueueOp(() => this.getGoalLocked(id))
  }

  private async getGoalLocked(id: string): Promise<GoalRecord | null> {
    await this.reloadState()
    const goalId = typeof id === 'string' ? id.trim() : ''
    const found = this.state.goals.find((goal) => goal.id === goalId)
    return found ? cloneGoal(found) : null
  }

  /**
   * Every goal (copies, criteria included), oldest first by creation time.
   * Ties keep insertion order. The Goals module groups and re-sorts for
   * display; this is the store's own chronological read.
   */
  async listGoals(): Promise<GoalRecord[]> {
    return this.enqueueOp(() => this.listGoalsLocked())
  }

  private async listGoalsLocked(): Promise<GoalRecord[]> {
    await this.reloadState()
    const createdMs = (goal: GoalRecord): number => {
      const parsed = Date.parse(goal.createdAt)
      return Number.isFinite(parsed) ? parsed : 0
    }
    return [...this.state.goals]
      .map((goal, index) => ({ goal, index }))
      .sort((a, b) => createdMs(a.goal) - createdMs(b.goal) || a.index - b.index)
      .map(({ goal }) => cloneGoal(goal))
  }

  /** Replace (or, with an empty list, clear) a goal's definition of done. */
  async setOutcomeCriteria(id: string, criteria: OutcomeCriterion[]): Promise<GoalRecord> {
    return this.enqueueOp(() => this.setOutcomeCriteriaLocked(id, criteria))
  }

  private async setOutcomeCriteriaLocked(id: string, criteria: OutcomeCriterion[]): Promise<GoalRecord> {
    await this.reloadState()
    const goalId = requireText(id, 'goal id')
    const outcomeCriteria = normalizeOutcomeCriteria(criteria)
    const at = this.state.goals.findIndex((goal) => goal.id === goalId)
    if (at === -1) throw new GoalGraphError(`No goal with id "${goalId}" exists.`)
    const current = this.state.goals[at]!
    const updated: GoalRecord = {
      ...current,
      ...(outcomeCriteria ? { outcomeCriteria } : {}),
      updatedAt: this.isoNow()
    }
    if (!outcomeCriteria) delete updated.outcomeCriteria
    this.state.goals[at] = updated
    await this.persist()
    return cloneGoal(updated)
  }

  async createProject(input: {
    title: string
    goalId?: string
    lifetimeBudgetUsd?: number
  }): Promise<ProjectRecord> {
    return this.enqueueOp(() => this.createProjectLocked(input))
  }

  private async createProjectLocked(input: {
    title: string
    goalId?: string
    lifetimeBudgetUsd?: number
  }): Promise<ProjectRecord> {
    await this.reloadState()
    const title = requireText(input?.title, 'project title')
    const goalId = optionalText(input?.goalId)
    const budget =
      input?.lifetimeBudgetUsd !== undefined
        ? validateBudget(input.lifetimeBudgetUsd)
        : undefined
    const at = this.isoNow()
    const project: ProjectRecord = {
      id: newId('project'),
      title,
      ...(goalId !== undefined ? { goalId } : {}),
      ...(budget !== undefined ? { lifetimeBudgetUsd: budget } : {}),
      status: 'active',
      createdAt: at,
      updatedAt: at
    }
    this.state.projects.push(project)
    await this.persist()
    return { ...project }
  }

  async setGoalStatus(id: string, status: GoalRecord['status']): Promise<GoalRecord> {
    return this.enqueueOp(() => this.setGoalStatusLocked(id, status))
  }

  private async setGoalStatusLocked(id: string, status: GoalRecord['status']): Promise<GoalRecord> {
    await this.reloadState()
    const goalId = requireText(id, 'goal id')
    if (status !== 'active' && status !== 'achieved' && status !== 'abandoned') {
      throw new GoalGraphError(`Unknown goal status "${String(status)}".`)
    }
    const at = this.state.goals.findIndex((goal) => goal.id === goalId)
    if (at === -1) {
      throw new GoalGraphError(`No goal with id "${goalId}" exists.`)
    }
    const updated: GoalRecord = {
      ...this.state.goals[at]!,
      status,
      updatedAt: this.isoNow()
    }
    this.state.goals[at] = updated
    await this.persist()
    return { ...updated }
  }

  async setProjectBudget(
    id: string,
    lifetimeBudgetUsd?: number
  ): Promise<ProjectRecord> {
    return this.enqueueOp(() => this.setProjectBudgetLocked(id, lifetimeBudgetUsd))
  }

  private async setProjectBudgetLocked(
    id: string,
    lifetimeBudgetUsd?: number
  ): Promise<ProjectRecord> {
    await this.reloadState()
    const projectId = requireText(id, 'project id')
    // An omitted budget clears it (built field by field below so a cleared
    // value does not resurrect from the current record).
    const budget =
      lifetimeBudgetUsd === undefined || lifetimeBudgetUsd === null
        ? undefined
        : validateBudget(lifetimeBudgetUsd)
    const at = this.state.projects.findIndex((project) => project.id === projectId)
    if (at === -1) {
      throw new GoalGraphError(`No project with id "${projectId}" exists.`)
    }
    const current = this.state.projects[at]!
    const updated: ProjectRecord = {
      id: current.id,
      title: current.title,
      ...(current.goalId !== undefined ? { goalId: current.goalId } : {}),
      ...(budget !== undefined ? { lifetimeBudgetUsd: budget } : {}),
      status: current.status,
      createdAt: current.createdAt,
      updatedAt: this.isoNow()
    }
    this.state.projects[at] = updated
    await this.persist()
    return { ...updated }
  }

  /** Upsert the link for a task: a relink replaces the whole previous link. */
  async linkTask(link: TaskLink): Promise<void> {
    return this.enqueueOp(() => this.linkTaskLocked(link))
  }

  private async linkTaskLocked(link: TaskLink): Promise<void> {
    await this.reloadState()
    if (!isRecord(link)) {
      throw new GoalGraphError('Goal Graph & Task Leases needs a task link with a taskId.')
    }
    const taskId = requireText(link.taskId, 'task id')
    const normalized: TaskLink = {
      taskId,
      ...(optionalText(link.projectId) !== undefined
        ? { projectId: optionalText(link.projectId) }
        : {}),
      ...(optionalText(link.goalId) !== undefined
        ? { goalId: optionalText(link.goalId) }
        : {}),
      ...(optionalText(link.parentTaskId) !== undefined
        ? { parentTaskId: optionalText(link.parentTaskId) }
        : {})
    }
    const at = this.state.links.findIndex((entry) => entry.taskId === taskId)
    if (at === -1) {
      this.state.links.push(normalized)
    } else {
      this.state.links[at] = normalized
    }
    await this.persist()
  }

  /**
   * Resolve a task's ancestry: its project (if linked and found), its goal
   * (the directly linked goal, else the project's goal), and the chain of
   * ancestor goals above that goal, nearest first. The walk is cycle-safe:
   * a goal already in the chain stops it instead of looping forever.
   */
  async goalAncestry(taskId: string): Promise<{
    goal: GoalRecord | null
    project: ProjectRecord | null
    chain: GoalRecord[]
    parentTaskId?: string
  }> {
    return this.enqueueOp(() => this.goalAncestryLocked(taskId))
  }

  private async goalAncestryLocked(taskId: string): Promise<{
    goal: GoalRecord | null
    project: ProjectRecord | null
    chain: GoalRecord[]
    parentTaskId?: string
  }> {
    await this.reloadState()
    const wanted = typeof taskId === 'string' ? taskId.trim() : ''
    const link = this.state.links.find((entry) => entry.taskId === wanted)
    if (!link) return { goal: null, project: null, chain: [] }

    const project = link.projectId
      ? (this.state.projects.find((entry) => entry.id === link.projectId) ?? null)
      : null
    const goalId = link.goalId ?? project?.goalId
    const goal = goalId
      ? (this.state.goals.find((entry) => entry.id === goalId) ?? null)
      : null

    const chain: GoalRecord[] = []
    const visited = new Set<string>()
    let current: GoalRecord | null = goal
    while (current !== null && !visited.has(current.id)) {
      visited.add(current.id)
      chain.push(cloneGoal(current))
      current = current.parentGoalId
        ? (this.state.goals.find((entry) => entry.id === current!.parentGoalId) ?? null)
        : null
    }

    return {
      goal: goal ? cloneGoal(goal) : null,
      project: project ? { ...project } : null,
      chain,
      ...(link.parentTaskId !== undefined ? { parentTaskId: link.parentTaskId } : {})
    }
  }

  /**
   * Take (or extend) the checkout lease for a task. A live lease under
   * another holder throws LeaseHeldError; under the same holder it renews
   * with the same epoch and a fresh expiry. With no live lease (none,
   * released, or expired) a new lease starts at the previous epoch + 1
   * (epoch 1 for the first lease of a task).
   */
  async checkout(taskId: string, holderId: string, ttlMs: number): Promise<Lease> {
    return this.enqueueOp(() => this.checkoutLocked(taskId, holderId, ttlMs))
  }

  private async checkoutLocked(taskId: string, holderId: string, ttlMs: number): Promise<Lease> {
    await this.reloadState()
    const task = requireText(taskId, 'task id')
    const holder = requireText(holderId, 'holder id')
    const ttl = validateTtl(ttlMs)
    const atMs = this.nowMs()
    const acquiredAt = this.isoAt(atMs)
    const expiresAt = this.isoAt(atMs + ttl)

    const at = this.state.leases.findIndex((lease) => lease.taskId === task)
    const existing = at === -1 ? undefined : this.state.leases[at]!
    if (existing) {
      expireIfStale(existing, atMs)
      if (existing.status === 'live') {
        if (existing.holderId === holder) {
          existing.expiresAt = expiresAt
          await this.persist()
          return { ...existing }
        }
        throw new LeaseHeldError(
          `Task "${task}" is already checked out by "${existing.holderId}" until ${existing.expiresAt}.`,
          existing.holderId,
          existing.expiresAt,
          task
        )
      }
      const lease: Lease = {
        taskId: task,
        holderId: holder,
        epoch: existing.epoch + 1,
        acquiredAt,
        expiresAt,
        status: 'live'
      }
      this.state.leases[at] = lease
      await this.persist()
      return { ...lease }
    }

    const lease: Lease = {
      taskId: task,
      holderId: holder,
      epoch: 1,
      acquiredAt,
      expiresAt,
      status: 'live'
    }
    this.state.leases.push(lease)
    await this.persist()
    return { ...lease }
  }

  /**
   * Extend the caller's live lease (same epoch, fresh expiry). Throws
   * LeaseHeldError when the caller is not the live holder or the lease has
   * already ended (released/expired/no lease record).
   */
  async renew(taskId: string, holderId: string, ttlMs: number): Promise<Lease> {
    return this.enqueueOp(() => this.renewLocked(taskId, holderId, ttlMs))
  }

  private async renewLocked(taskId: string, holderId: string, ttlMs: number): Promise<Lease> {
    await this.reloadState()
    const task = requireText(taskId, 'task id')
    const holder = requireText(holderId, 'holder id')
    const ttl = validateTtl(ttlMs)
    const atMs = this.nowMs()

    const existing = this.state.leases.find((lease) => lease.taskId === task)
    if (!existing) {
      throw new LeaseHeldError(`Task "${task}" has no lease to renew.`, '', '', task)
    }
    expireIfStale(existing, atMs)
    if (existing.status !== 'live' || existing.holderId !== holder) {
      throw new LeaseHeldError(
        `Task "${task}" lease cannot be renewed by "${holder}": it is ${existing.status} and held by "${existing.holderId}" until ${existing.expiresAt}.`,
        existing.holderId,
        existing.expiresAt,
        task
      )
    }
    existing.expiresAt = this.isoAt(atMs + ttl)
    await this.persist()
    return { ...existing }
  }

  /**
   * Release the caller's lease, freeing the task for the next epoch. Throws
   * LeaseHeldError when someone else holds the lease (or there is none).
   * Releasing an already-released lease as its holder returns it unchanged.
   */
  async release(taskId: string, holderId: string): Promise<Lease> {
    return this.enqueueOp(() => this.releaseLocked(taskId, holderId))
  }

  private async releaseLocked(taskId: string, holderId: string): Promise<Lease> {
    await this.reloadState()
    const task = requireText(taskId, 'task id')
    const holder = requireText(holderId, 'holder id')

    const existing = this.state.leases.find((lease) => lease.taskId === task)
    if (!existing) {
      throw new LeaseHeldError(`Task "${task}" has no lease to release.`, '', '', task)
    }
    if (existing.holderId !== holder) {
      throw new LeaseHeldError(
        `Task "${task}" is held by "${existing.holderId}" until ${existing.expiresAt}, so "${holder}" cannot release it.`,
        existing.holderId,
        existing.expiresAt,
        task
      )
    }
    if (existing.status === 'released') return { ...existing }
    existing.status = 'released'
    await this.persist()
    return { ...existing }
  }

  /**
   * The live lease for a task, or null. A live-but-past-expiry record is
   * flipped to `expired` lazily (and the flip persisted) before returning null.
   */
  async lease(taskId: string): Promise<Lease | null> {
    return this.enqueueOp(() => this.leaseLocked(taskId))
  }

  private async leaseLocked(taskId: string): Promise<Lease | null> {
    await this.reloadState()
    const task = typeof taskId === 'string' ? taskId.trim() : ''
    const existing = this.state.leases.find((lease) => lease.taskId === task)
    if (!existing) return null
    if (expireIfStale(existing, this.nowMs())) {
      await this.persist()
      return null
    }
    return existing.status === 'live' ? { ...existing } : null
  }

  /** Flip every stale live lease to `expired`. Returns how many flipped. */
  async sweepExpired(): Promise<number> {
    return this.enqueueOp(() => this.sweepExpiredLocked())
  }

  private async sweepExpiredLocked(): Promise<number> {
    await this.reloadState()
    const atMs = this.nowMs()
    let transitioned = 0
    for (const lease of this.state.leases) {
      if (expireIfStale(lease, atMs)) transitioned += 1
    }
    if (transitioned > 0) await this.persist()
    return transitioned
  }
}
