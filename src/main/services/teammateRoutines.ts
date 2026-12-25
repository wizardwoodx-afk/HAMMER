/**
 * Teach-to-Skill, Routines, Handoffs, and Approvals for teammates.
 *
 * A demonstrated task (an ordered list of steps) becomes a reusable skill
 * document. A skill can carry a schedule or event trigger as a routine,
 * teammates can hand work to one another, and consequential actions wait
 * for a human approval — unattended requests expire after a bounded time,
 * and so do pending handoffs nobody picks up (see `expireHandoffs`).
 *
 * Storage:
 *   <root>/teammate-routines/state.json
 *   <root>/teammate-skills/<teammateId>/<slug>/SKILL.md
 *
 * The teammateId directory segment keeps one teammate's draft separate
 * from another's: saving the same slug again for the same teammate
 * overwrites that teammate's earlier draft, and never a different
 * teammate's. State is written atomically (see ../atomic).
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'
import { isTeammateReadyToAct, type TeammateProfile } from './teammateProfile'

export interface DemonstratedStep {
  action: string
  detail?: string
  tool?: string
}

export interface DraftSkill {
  slug: string
  name: string
  markdown: string
  steps: DemonstratedStep[]
}

export type RoutineTrigger =
  | { kind: 'schedule'; cron: string; timezone: string }
  | { kind: 'event'; event: string }
  | { kind: 'manual' }

export interface TeammateRoutine {
  id: string
  teammateId: string
  name: string
  trigger: RoutineTrigger
  enabled: boolean
  createdAt: string
  updatedAt: string
  lastFiredAt?: string
}

export interface Handoff {
  id: string
  fromTeammateId: string
  toTeammateId: string
  task: string
  payload?: unknown
  status: 'pending' | 'accepted' | 'completed' | 'rejected'
  createdAt: string
  resolvedAt?: string
  /** The completing teammate's reply text (trimmed, max 8000 chars).
   *  Absent on legacy records and when no reply was given. */
  result?: string
  /** The teammate that resolved this handoff; defaults to the receiving
   *  teammate unless the caller names another resolver. */
  resolvedBy?: string
  /** Task this handoff belongs to, when known. */
  taskId?: string
}

export interface PendingApproval {
  id: string
  teammateId: string
  action: string
  detail: string
  status: 'pending' | 'approved' | 'denied' | 'expired'
  requestedAt: string
  expiresAt: string | null
  decidedBy?: string
  decidedAt?: string
}

export class TeammateRoutinesError extends Error {
  override readonly name: string = 'TeammateRoutinesError'
}

interface TeammateRoutinesState {
  version: 1
  routines: TeammateRoutine[]
  handoffs: Handoff[]
  approvals: PendingApproval[]
}

/* ── Small text helpers ──────────────────────────────────────────────────── */

/** Collapse whitespace so a value stays on one line (frontmatter, paths, ids). */
function singleLine(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim()
}

function requireText(value: unknown, label: string): string {
  const text = singleLine(value)
  if (!text) throw new TeammateRoutinesError(`${label} is required.`)
  return text
}

/** One path segment, no traversal: teammate ids and slugs become folders. */
function requirePathSegment(value: unknown, label: string): string {
  const segment = String(value ?? '').trim()
  if (
    !segment ||
    segment === '.' ||
    segment === '..' ||
    segment.includes('/') ||
    segment.includes('\\') ||
    segment.includes('\0')
  ) {
    throw new TeammateRoutinesError(`${label} must be a single folder name.`)
  }
  return segment
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Kebab-case slug: lowercase, every run of non-alphanumerics becomes one
 * `-`, leading/trailing `-` trimmed. Falls back when nothing usable remains.
 */
function slugFromName(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
  return slug || 'teammate-skill'
}

/* ── Teach-to-Skill ──────────────────────────────────────────────────────── */

/**
 * Turn one demonstration into a reusable skill document. The frontmatter
 * (`name` + a routing `description`) is shaped so the skills loader's
 * markdown parser reads it back name-for-name; the body carries the
 * demonstrated steps as a numbered list, with the tool named in backticks
 * wherever a step used one.
 */
export function teachToSkill(input: {
  name: string
  steps: DemonstratedStep[]
  when?: string
}): DraftSkill {
  const name = singleLine(input?.name) || 'Teammate Skill'
  const slug = slugFromName(singleLine(input?.name))
  const steps: DemonstratedStep[] = []
  for (const step of Array.isArray(input?.steps) ? input.steps : []) {
    const action = singleLine(step?.action)
    const detail = singleLine(step?.detail)
    const tool = singleLine(step?.tool)
    if (!action && !detail && !tool) continue
    const normalized: DemonstratedStep = { action }
    if (detail) normalized.detail = detail
    if (tool) normalized.tool = tool
    steps.push(normalized)
  }

  const clause = (singleLine(input?.when) || name).replace(/\.+$/, '')
  const description = `Use when ${clause}. Do not use for unrelated tasks.`

  const stepLines = steps.map((step, index) => {
    let line = `${index + 1}. ${step.action}`
    if (step.detail) line += ` — ${step.detail}`
    if (step.tool) line += ` (\`${step.tool}\`)`
    return line
  })

  const markdown = [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    '---',
    '',
    `# ${name}`,
    '',
    '## When to use',
    '',
    description,
    '',
    '## Steps',
    '',
    ...(stepLines.length ? stepLines : ['No steps demonstrated yet.']),
    '',
    '## Notes',
    '',
    'Add notes here as this skill is refined.',
    ''
  ].join('\n')

  return { slug, name, markdown, steps }
}

/* Cron matching ----------------------------------------------------------
 *
 * Five fields: minute hour dayOfMonth month dayOfWeek. Each field supports
 * an asterisk wildcard, a wildcard with a step suffix, a single value,
 * a range a-b, a stepped range a-b/n, and comma lists of those.
 * Sunday is 0; 7 is also accepted as Sunday. Matching reads the LOCAL
 * time fields of the supplied Date, so callers pass a Date already
 * expressed in the routine's timezone. An expression that does not
 * parse simply never matches.
 */

interface CronFieldSpec {
  min: number
  max: number
  sundayAsSeven?: boolean
}

const CRON_FIELDS: CronFieldSpec[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12 },
  { min: 0, max: 7, sundayAsSeven: true }
]

function parseCronField(field: string, spec: CronFieldSpec): Set<number> | null {
  if (!field) return null
  const values = new Set<number>()
  for (const part of field.split(',')) {
    if (!part) return null
    const match = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part)
    if (!match) return null
    const [, base, rangeEnd, stepRaw] = match
    const step = stepRaw === undefined ? 1 : Number(stepRaw)
    if (!Number.isInteger(step) || step < 1) return null
    let start: number
    let end: number
    if (base === '*') {
      if (rangeEnd !== undefined) return null
      start = spec.min
      end = spec.max
    } else {
      start = Number(base)
      if (rangeEnd !== undefined) end = Number(rangeEnd)
      else if (stepRaw !== undefined) end = spec.max
      else end = start
    }
    if (start < spec.min || end > spec.max || start > end) return null
    for (let value = start; value <= end; value += step) {
      values.add(spec.sundayAsSeven && value === 7 ? 0 : value)
    }
  }
  return values.size ? values : null
}

/** Parse a 5-field expression into one value set per field, or null if invalid. */
function parseCronExpression(expr: string): Array<Set<number>> | null {
  if (typeof expr !== 'string') return null
  const trimmed = expr.trim()
  if (!trimmed) return null
  const fields = trimmed.split(/\s+/)
  if (fields.length !== CRON_FIELDS.length) return null
  const parsed: Array<Set<number>> = []
  for (let i = 0; i < CRON_FIELDS.length; i += 1) {
    const values = parseCronField(fields[i]!, CRON_FIELDS[i]!)
    if (values === null) return null
    parsed.push(values)
  }
  return parsed
}

/**
 * Whether `date` falls on `expr`, reading the date's local fields
 * (minute, hour, day of month, month, day of week; Sunday = 0 or 7).
 * Invalid expressions never match.
 */
export function cronMatches(expr: string, date: Date): boolean {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return false
  const parsed = parseCronExpression(expr)
  if (parsed === null) return false
  const localValues = [
    date.getMinutes(),
    date.getHours(),
    date.getDate(),
    date.getMonth() + 1,
    date.getDay()
  ]
  return localValues.every((value, index) => parsed[index]!.has(value))
}

function sameMinute(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate() &&
    a.getHours() === b.getHours() &&
    a.getMinutes() === b.getMinutes()
  )
}

/* ── Routines, Handoffs, Approvals ───────────────────────────────────────── */

const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000

/**
 * A pending handoff nobody picked up within this window is swept to
 * `rejected` (see `expireHandoffs`). A day is long enough for an unattended
 * queue to drain across a night and short enough that a handoff addressed to
 * a teammate that was deleted can never wait forever.
 */
export const DEFAULT_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000

function normalizeRoutineTrigger(trigger: RoutineTrigger): RoutineTrigger {
  if (!isRecord(trigger)) {
    throw new TeammateRoutinesError('A routine trigger is required.')
  }
  switch (trigger.kind) {
    case 'manual':
      return { kind: 'manual' }
    case 'event': {
      const event = requireText(trigger.event, 'Routine event')
      return { kind: 'event', event }
    }
    case 'schedule': {
      const cron = String(trigger.cron ?? '').trim()
      if (!cron || parseCronExpression(cron) === null) {
        throw new TeammateRoutinesError(`Invalid cron expression "${cron}" for this routine.`)
      }
      const timezone = typeof trigger.timezone === 'string' ? trigger.timezone.trim() : ''
      return { kind: 'schedule', cron, timezone }
    }
    default:
      throw new TeammateRoutinesError(
        `Invalid routine trigger kind "${String((trigger as { kind?: unknown }).kind ?? '')}".`
      )
  }
}

function copyRoutine(routine: TeammateRoutine): TeammateRoutine {
  return { ...routine, trigger: { ...routine.trigger } }
}

function copyApproval(approval: PendingApproval): PendingApproval {
  return { ...approval }
}

/**
 * One promise chain per state file, shared across instances in this
 * process. Every operation loads the state fresh from disk, so without
 * serialization two concurrent load-modify-save sequences (even on the
 * same instance) race: the later save silently drops the earlier update,
 * and two concurrent dueRoutines() sweeps can both fire the same routine
 * in the same minute. Cross-process writers still race on the atomic
 * rename — that needs an OS file lock, which this in-process chain cannot
 * provide — but instances in one process, the supported wiring, are safe.
 */
const stateChains = new Map<string, Promise<void>>()

function enqueueStateOp<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = stateChains.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  const tail = current.then(
    () => undefined,
    () => undefined
  )
  stateChains.set(key, tail)
  void tail.then(() => {
    if (stateChains.get(key) === tail) stateChains.delete(key)
  })
  return current
}

/** Hard cap on a handoff reply: stored trimmed, never longer than this. */
const HANDOFF_RESULT_MAX_CHARS = 8000

/**
 * Normalize a reply provided when resolving a handoff: trim it, drop it
 * entirely when nothing but whitespace was given, and cap it at
 * HANDOFF_RESULT_MAX_CHARS so a stored record stays bounded.
 */
function normalizeHandoffResult(result: unknown): string | undefined {
  if (typeof result !== 'string') return undefined
  const trimmed = result.trim()
  if (!trimmed) return undefined
  return trimmed.length > HANDOFF_RESULT_MAX_CHARS
    ? trimmed.slice(0, HANDOFF_RESULT_MAX_CHARS)
    : trimmed
}

const HANDOFF_TRANSITIONS: Record<Handoff['status'], readonly Handoff['status'][]> = {
  pending: ['accepted', 'completed', 'rejected'],
  accepted: ['completed', 'rejected'],
  completed: [],
  rejected: []
}

export class TeammateRoutines {
  private readonly rootDirOverride?: string
  private readonly nowFn?: () => number
  private readonly approvalTtlMs: number
  private readonly handoffTtlMs: number

  constructor(opts?: {
    rootDir?: string
    now?: () => number
    approvalTtlMs?: number
    /** Lifetime of a pending handoff before the sweep rejects it. */
    handoffTtlMs?: number
  }) {
    const rootDir = typeof opts?.rootDir === 'string' ? opts.rootDir.trim() : ''
    this.rootDirOverride = rootDir || undefined
    this.nowFn = typeof opts?.now === 'function' ? opts.now : undefined
    const ttl = opts?.approvalTtlMs
    if (ttl !== undefined && (!Number.isFinite(ttl) || ttl < 0)) {
      throw new TeammateRoutinesError('Approval time-to-live must be a non-negative number of milliseconds.')
    }
    this.approvalTtlMs = ttl ?? DEFAULT_APPROVAL_TTL_MS
    const handoffTtl = opts?.handoffTtlMs
    if (handoffTtl !== undefined && (!Number.isFinite(handoffTtl) || handoffTtl < 0)) {
      throw new TeammateRoutinesError(
        'Handoff time-to-live must be a non-negative number of milliseconds.'
      )
    }
    this.handoffTtlMs = handoffTtl ?? DEFAULT_HANDOFF_TTL_MS
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'teammate-routines', 'state.json')
  }

  private nowMs(): number {
    if (!this.nowFn) return Date.now()
    const value = this.nowFn()
    return Number.isFinite(value) ? value : Date.now()
  }

  private nowTimestamp(): string {
    return this.nowFn ? new Date(this.nowMs()).toISOString() : nowIso()
  }

  private async loadState(): Promise<TeammateRoutinesState> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { version: 1, routines: [], handoffs: [], approvals: [] }
      }
      throw new TeammateRoutinesError('Teammate routines state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new TeammateRoutinesError('Teammate routines state is corrupt and was left unchanged.')
    }
    if (!isRecord(parsed) || (parsed.version !== undefined && parsed.version !== 1)) {
      throw new TeammateRoutinesError('Teammate routines state is corrupt and was left unchanged.')
    }
    const arrays: Record<string, unknown> = {
      routines: parsed.routines ?? [],
      handoffs: parsed.handoffs ?? [],
      approvals: parsed.approvals ?? []
    }
    for (const key of Object.keys(arrays)) {
      if (!Array.isArray(arrays[key])) {
        throw new TeammateRoutinesError('Teammate routines state is corrupt and was left unchanged.')
      }
    }
    // Entries are shape-checked, not cast blindly: a hand-edited or torn
    // record used to flow into dueRoutines()/resolveHandoff() as a bare
    // TypeError (or never expire), and the next save would then persist
    // the mangled shape. Refuse loudly and leave the file as found.
    const corrupt = (): TeammateRoutinesError =>
      new TeammateRoutinesError('Teammate routines state is corrupt and was left unchanged.')
    const stringId = (value: unknown): value is string =>
      typeof value === 'string' && value.trim() !== ''

    const routines: TeammateRoutine[] = []
    const routineIds = new Set<string>()
    for (const entry of arrays.routines as unknown[]) {
      if (!isRecord(entry) || !stringId(entry.id) || !stringId(entry.teammateId) || !stringId(entry.name)) {
        throw corrupt()
      }
      if (typeof entry.enabled !== 'boolean' || !isRecord(entry.trigger)) throw corrupt()
      const kind = entry.trigger.kind
      if (kind !== 'schedule' && kind !== 'event' && kind !== 'manual') throw corrupt()
      if (kind === 'schedule' && (typeof entry.trigger.cron !== 'string' || !entry.trigger.cron.trim())) {
        throw corrupt()
      }
      if (kind === 'event' && !stringId(entry.trigger.event)) throw corrupt()
      if (entry.lastFiredAt !== undefined && !stringId(entry.lastFiredAt)) throw corrupt()
      if (routineIds.has(entry.id)) throw corrupt()
      routineIds.add(entry.id)
      routines.push(entry as unknown as TeammateRoutine)
    }

    const handoffs: Handoff[] = []
    const handoffIds = new Set<string>()
    for (const entry of arrays.handoffs as unknown[]) {
      if (
        !isRecord(entry) ||
        !stringId(entry.id) ||
        !stringId(entry.fromTeammateId) ||
        !stringId(entry.toTeammateId) ||
        !stringId(entry.task)
      ) {
        throw corrupt()
      }
      if (
        entry.status !== 'pending' &&
        entry.status !== 'accepted' &&
        entry.status !== 'completed' &&
        entry.status !== 'rejected'
      ) {
        throw corrupt()
      }
      // `result` / `resolvedBy` / `taskId` are optional: legacy records
      // persisted before they existed load unchanged, but a present field
      // of the wrong shape is still corruption, not something to pass on.
      if (entry.result !== undefined && typeof entry.result !== 'string') throw corrupt()
      if (entry.resolvedBy !== undefined && !stringId(entry.resolvedBy)) throw corrupt()
      if (entry.taskId !== undefined && !stringId(entry.taskId)) throw corrupt()
      if (handoffIds.has(entry.id)) throw corrupt()
      handoffIds.add(entry.id)
      handoffs.push(entry as unknown as Handoff)
    }

    const approvals: PendingApproval[] = []
    const approvalIds = new Set<string>()
    for (const entry of arrays.approvals as unknown[]) {
      if (!isRecord(entry) || !stringId(entry.id) || !stringId(entry.teammateId) || !stringId(entry.action)) {
        throw corrupt()
      }
      if (
        entry.status !== 'pending' &&
        entry.status !== 'approved' &&
        entry.status !== 'denied' &&
        entry.status !== 'expired'
      ) {
        throw corrupt()
      }
      // expiresAt must be present and null (attended) or a parseable
      // timestamp; a missing/unparseable expiry would otherwise never
      // expire an unattended approval.
      if (entry.expiresAt !== null) {
        if (typeof entry.expiresAt !== 'string' || !Number.isFinite(Date.parse(entry.expiresAt))) {
          throw corrupt()
        }
      }
      if (approvalIds.has(entry.id)) throw corrupt()
      approvalIds.add(entry.id)
      approvals.push(entry as unknown as PendingApproval)
    }

    return { version: 1, routines, handoffs, approvals }
  }

  private async saveState(state: TeammateRoutinesState): Promise<void> {
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  /**
   * Write a draft skill to
   * `<root>/teammate-skills/<teammateId>/<slug>/SKILL.md` and return the
   * file path. Re-saving the same slug for the same teammate overwrites
   * that teammate's draft.
   */
  async saveSkillDraft(teammateId: string, skill: DraftSkill): Promise<string> {
    return enqueueStateOp(this.statePath(), () => this.saveSkillDraftLocked(teammateId, skill))
  }

  private async saveSkillDraftLocked(teammateId: string, skill: DraftSkill): Promise<string> {
    const owner = requirePathSegment(teammateId, 'Teammate id')
    if (!isRecord(skill)) throw new TeammateRoutinesError('A skill draft is required.')
    const slugRaw =
      typeof skill.slug === 'string' && skill.slug.trim()
        ? skill.slug
        : slugFromName(singleLine(skill.name))
    const slug = requirePathSegment(slugRaw, 'Skill slug')
    const markdown = typeof skill.markdown === 'string' ? skill.markdown : ''
    const dir = join(this.rootDir(), 'teammate-skills', owner, slug)
    await fs.mkdir(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    await atomicWriteFile(file, markdown)
    return file
  }

  async createRoutine(input: {
    teammateId: string
    name: string
    trigger: RoutineTrigger
  }): Promise<TeammateRoutine> {
    return enqueueStateOp(this.statePath(), () => this.createRoutineLocked(input))
  }

  private async createRoutineLocked(input: {
    teammateId: string
    name: string
    trigger: RoutineTrigger
  }): Promise<TeammateRoutine> {
    const teammateId = requireText(input?.teammateId, 'Teammate id')
    const name = requireText(input?.name, 'Routine name')
    const trigger = normalizeRoutineTrigger(input?.trigger)
    const at = this.nowTimestamp()
    const routine: TeammateRoutine = {
      id: newId('routine'),
      teammateId,
      name,
      trigger,
      enabled: true,
      createdAt: at,
      updatedAt: at
    }
    const state = await this.loadState()
    state.routines.push(routine)
    await this.saveState(state)
    return copyRoutine(routine)
  }

  async listRoutines(teammateId?: string): Promise<TeammateRoutine[]> {
    return enqueueStateOp(this.statePath(), () => this.listRoutinesLocked(teammateId))
  }

  private async listRoutinesLocked(teammateId?: string): Promise<TeammateRoutine[]> {
    const state = await this.loadState()
    const filter = teammateId !== undefined ? String(teammateId).trim() : undefined
    return state.routines
      .filter((routine) => filter === undefined || routine.teammateId === filter)
      .map(copyRoutine)
  }

  async setRoutineEnabled(id: string, enabled: boolean): Promise<TeammateRoutine> {
    return enqueueStateOp(this.statePath(), () => this.setRoutineEnabledLocked(id, enabled))
  }

  private async setRoutineEnabledLocked(id: string, enabled: boolean): Promise<TeammateRoutine> {
    const routineId = requireText(id, 'Routine id')
    const state = await this.loadState()
    const routine = state.routines.find((entry) => entry.id === routineId)
    if (!routine) throw new TeammateRoutinesError(`No routine with id "${routineId}" exists.`)
    routine.enabled = Boolean(enabled)
    routine.updatedAt = this.nowTimestamp()
    await this.saveState(state)
    return copyRoutine(routine)
  }

  /**
   * Enabled schedule routines matching `at`, firing each at most once per
   * minute: a routine already fired within the same minute bucket is
   * skipped, and firing records `lastFiredAt` as `at` in ISO form.
   */
  async dueRoutines(at: Date): Promise<TeammateRoutine[]> {
    return enqueueStateOp(this.statePath(), () => this.dueRoutinesLocked(at))
  }

  private async dueRoutinesLocked(at: Date): Promise<TeammateRoutine[]> {
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) return []
    const state = await this.loadState()
    const fired: TeammateRoutine[] = []
    for (const routine of state.routines) {
      if (!routine.enabled || routine.trigger.kind !== 'schedule') continue
      if (!cronMatches(routine.trigger.cron, at)) continue
      if (routine.lastFiredAt) {
        const last = new Date(routine.lastFiredAt)
        if (Number.isFinite(last.getTime()) && sameMinute(last, at)) continue
      }
      routine.lastFiredAt = at.toISOString()
      routine.updatedAt = at.toISOString()
      fired.push(routine)
    }
    if (fired.length) await this.saveState(state)
    return fired.map(copyRoutine)
  }

  async teachAndCreateRoutine(input: {
    teammateId: string
    name: string
    steps: DemonstratedStep[]
    when?: string
    trigger: RoutineTrigger
  }): Promise<{ skill: DraftSkill; skillPath: string; routine: TeammateRoutine }> {
    // Validate everything up front so a bad trigger or name cannot leave
    // a written skill behind with no routine to carry it.
    const teammateId = requireText(input?.teammateId, 'Teammate id')
    requireText(input?.name, 'Routine name')
    const trigger = normalizeRoutineTrigger(input?.trigger)
    const skill = teachToSkill({
      name: input.name,
      steps: input.steps,
      ...(input.when !== undefined ? { when: input.when } : {})
    })
    const skillPath = await this.saveSkillDraft(teammateId, skill)
    const routine = await this.createRoutine({ teammateId, name: input.name, trigger })
    return { skill, skillPath, routine }
  }

  async handoff(input: {
    fromTeammateId: string
    toTeammateId: string
    task: string
    payload?: unknown
    taskId?: string
  }): Promise<Handoff> {
    return enqueueStateOp(this.statePath(), () => this.handoffLocked(input))
  }

  private async handoffLocked(input: {
    fromTeammateId: string
    toTeammateId: string
    task: string
    payload?: unknown
    taskId?: string
  }): Promise<Handoff> {
    const fromTeammateId = requireText(input?.fromTeammateId, 'Sending teammate id')
    const toTeammateId = requireText(input?.toTeammateId, 'Receiving teammate id')
    const task = requireText(input?.task, 'Handoff task')
    const taskId = singleLine(input?.taskId)
    // Ready-guard: a KNOWN receiving teammate that cannot act right now
    // (paused, proposed, preparing, terminated, ...) refuses the handoff
    // before anything is persisted. An id the profile store does not know
    // keeps the historical ad-hoc behaviour and is allowed through.
    await this.assertReceivingTeammateReady(toTeammateId)
    const record: Handoff = {
      id: newId('handoff'),
      fromTeammateId,
      toTeammateId,
      task,
      ...(input.payload !== undefined ? { payload: input.payload } : {}),
      ...(taskId ? { taskId } : {}),
      status: 'pending',
      createdAt: this.nowTimestamp()
    }
    const state = await this.loadState()
    state.handoffs.push(record)
    await this.saveState(state)
    // Best-effort wake for the receiving teammate: notification only, so
    // a wake failure never fails a handoff that already persisted.
    await this.enqueueHandoffWake(record)
    return { ...record }
  }

  /**
   * Refuse when the receiving teammate exists in the profile store but is
   * not ready to act (`isTeammateReadyToAct`). The profile singleton is
   * reached through the shared wiring by lazy import: that module imports
   * this one, so a static import would be a cycle, while at call time the
   * wiring is fully initialized. Only a genuine "no such teammate" passes
   * (the historical ad-hoc id behaviour); a profile-store failure refuses
   * the handoff, fail closed, because an unreadable roster cannot prove the
   * receiver is able to act.
   */
  private async assertReceivingTeammateReady(toTeammateId: string): Promise<void> {
    let profile: TeammateProfile | null
    try {
      const { teammateService } = await import('./agentSystems')
      profile = await teammateService.get(toTeammateId)
    } catch (error) {
      throw new TeammateRoutinesError(
        `The teammate roster could not be read, so the handoff to "${toTeammateId}" was refused (fail closed): ${
          error instanceof Error ? error.message : String(error ?? '')
        }`
      )
    }
    if (!profile) return
    if (!isTeammateReadyToAct(profile)) {
      throw new TeammateRoutinesError(
        `Receiving teammate "${toTeammateId}" is not ready to act (status "${profile.status}"), so the handoff was refused.`
      )
    }
  }

  /**
   * Queue a `handoff` wake for the receiving teammate on the shared wake
   * queue, reached by lazy import for the same cycle reason as the
   * ready-guard above. Swallows every error: the handoff is already
   * persisted, and the wake is only a notification.
   */
  private async enqueueHandoffWake(record: Handoff): Promise<void> {
    try {
      const { wakeQueue } = await import('./agentSystems')
      wakeQueue.enqueue({
        agentId: record.toTeammateId,
        reason: 'handoff',
        ...(record.taskId ? { taskId: record.taskId } : {}),
        detail: `Handoff ${record.id}: ${record.task}`.slice(0, 500)
      })
    } catch {
      /* notification only: never fail the create */
    }
  }

  async pendingHandoffs(toTeammateId: string): Promise<Handoff[]> {
    return enqueueStateOp(this.statePath(), () => this.pendingHandoffsLocked(toTeammateId))
  }

  private async pendingHandoffsLocked(toTeammateId: string): Promise<Handoff[]> {
    const receiver = String(toTeammateId ?? '').trim()
    const state = await this.loadState()
    return state.handoffs
      .filter((entry) => entry.toTeammateId === receiver && entry.status === 'pending')
      .map((entry) => ({ ...entry }))
  }

  /**
   * Reject every pending handoff addressed to one teammate, durably and in
   * one write, so a sender whose receiver can no longer act (paused,
   * terminated, deleted) gets an honest terminal answer instead of a record
   * that waits forever. A `rejected` handoff is never executed again.
   * Returns the rejected records.
   */
  async rejectPendingHandoffs(teammateId: string, reason: string): Promise<Handoff[]> {
    return enqueueStateOp(this.statePath(), () =>
      this.rejectPendingHandoffsLocked(teammateId, reason)
    )
  }

  private async rejectPendingHandoffsLocked(
    teammateId: string,
    reason: string
  ): Promise<Handoff[]> {
    const receiver = String(teammateId ?? '').trim()
    if (!receiver) return []
    const why = singleLine(reason) || 'The receiving teammate can no longer act.'
    const state = await this.loadState()
    const rejected: Handoff[] = []
    for (const record of state.handoffs) {
      if (record.toTeammateId !== receiver || record.status !== 'pending') continue
      record.status = 'rejected'
      record.resolvedAt = this.nowTimestamp()
      record.resolvedBy = 'system'
      record.result = normalizeHandoffResult(`Rejected without running: ${why}`)
      rejected.push(record)
    }
    if (rejected.length) await this.saveState(state)
    return rejected.map((record) => ({ ...record }))
  }

  /**
   * Sweep pending handoffs older than the handoff time-to-live (the
   * constructor's, or the argument) to `rejected`. This is the backstop for
   * handoffs addressed to a teammate that was deleted (nothing is left to
   * reject them on its behalf) and for queues nobody drains. Returns the
   * expired records.
   */
  async expireHandoffs(ttlMs?: number): Promise<Handoff[]> {
    return enqueueStateOp(this.statePath(), () => this.expireHandoffsLocked(ttlMs))
  }

  private async expireHandoffsLocked(ttlMs?: number): Promise<Handoff[]> {
    const ttl =
      typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs >= 0
        ? ttlMs
        : this.handoffTtlMs
    const nowMs = this.nowMs()
    const state = await this.loadState()
    const expired: Handoff[] = []
    for (const record of state.handoffs) {
      if (record.status !== 'pending') continue
      const createdMs = Date.parse(record.createdAt)
      if (!Number.isFinite(createdMs) || nowMs - createdMs < ttl) continue
      record.status = 'rejected'
      record.resolvedAt = this.nowTimestamp()
      record.resolvedBy = 'system'
      record.result = normalizeHandoffResult(
        'Expired without running: no teammate picked this handoff up within its time-to-live.'
      )
      expired.push(record)
    }
    if (expired.length) await this.saveState(state)
    return expired.map((record) => ({ ...record }))
  }

  async listHandoffs(input?: { teammateId?: string; limit?: number }): Promise<Handoff[]> {
    return enqueueStateOp(this.statePath(), () => this.listHandoffsLocked(input))
  }

  private async listHandoffsLocked(input?: {
    teammateId?: string
    limit?: number
  }): Promise<Handoff[]> {
    const teammateFilter =
      input?.teammateId !== undefined ? String(input.teammateId).trim() : undefined
    const rawLimit = input?.limit
    const limit =
      typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.min(1000, Math.max(1, Math.trunc(rawLimit)))
        : 200
    const state = await this.loadState()
    return state.handoffs
      .filter(
        (entry) =>
          teammateFilter === undefined ||
          entry.fromTeammateId === teammateFilter ||
          entry.toTeammateId === teammateFilter
      )
      .sort((a, b) => {
        const aTime = Date.parse(a.createdAt)
        const bTime = Date.parse(b.createdAt)
        if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) {
          return aTime - bTime
        }
        if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
        if (a.id !== b.id) return a.id < b.id ? -1 : 1
        return 0
      })
      .slice(0, limit)
      .map((entry) => ({ ...entry }))
  }

  /**
   * Move a handoff on from `pending` or `accepted`: a pending handoff may
   * be accepted, completed, or rejected; an accepted one may be completed
   * or rejected. Completed and rejected are terminal — any further move
   * is an invalid transition and throws.
   *
   * The caller may carry the completing teammate's reply text and/or an
   * explicit resolver: the reply is stored trimmed (whitespace-only is
   * omitted, over-long is capped), and `resolvedBy` defaults to the
   * receiving teammate. Both may be passed positionally
   * (`result`, `resolvedBy`) or as one options object.
   */
  async resolveHandoff(
    id: string,
    status: 'accepted' | 'completed' | 'rejected',
    result?: string | { result?: string; resolvedBy?: string },
    resolvedBy?: string
  ): Promise<Handoff> {
    return enqueueStateOp(this.statePath(), () =>
      this.resolveHandoffLocked(id, status, result, resolvedBy)
    )
  }

  private async resolveHandoffLocked(
    id: string,
    status: 'accepted' | 'completed' | 'rejected',
    result?: string | { result?: string; resolvedBy?: string },
    resolvedBy?: string
  ): Promise<Handoff> {
    const handoffId = requireText(id, 'Handoff id')
    if (status !== 'accepted' && status !== 'completed' && status !== 'rejected') {
      throw new TeammateRoutinesError(`Invalid handoff status "${String(status)}".`)
    }
    const state = await this.loadState()
    const record = state.handoffs.find((entry) => entry.id === handoffId)
    if (!record) throw new TeammateRoutinesError(`No handoff with id "${handoffId}" exists.`)
    if (!(HANDOFF_TRANSITIONS[record.status] ?? []).includes(status)) {
      throw new TeammateRoutinesError(
        `Invalid handoff transition from "${record.status}" to "${status}".`
      )
    }
    const resultText =
      typeof result === 'string' ? result : isRecord(result) ? result.result : undefined
    const explicitResolver = singleLine(
      typeof resolvedBy === 'string'
        ? resolvedBy
        : isRecord(result)
          ? result.resolvedBy
          : undefined
    )
    record.status = status
    record.resolvedAt = this.nowTimestamp()
    const normalizedResult = normalizeHandoffResult(resultText)
    if (normalizedResult !== undefined) record.result = normalizedResult
    record.resolvedBy = explicitResolver || record.toTeammateId
    await this.saveState(state)
    return { ...record }
  }

  async requestApproval(input: {
    teammateId: string
    action: string
    detail: string
    unattended?: boolean
  }): Promise<PendingApproval> {
    return enqueueStateOp(this.statePath(), () => this.requestApprovalLocked(input))
  }

  private async requestApprovalLocked(input: {
    teammateId: string
    action: string
    detail: string
    unattended?: boolean
  }): Promise<PendingApproval> {
    const teammateId = requireText(input?.teammateId, 'Teammate id')
    const action = requireText(input?.action, 'Approval action')
    const detail = singleLine(input?.detail)
    const requestedMs = this.nowMs()
    const approval: PendingApproval = {
      id: newId('approval'),
      teammateId,
      action,
      detail,
      status: 'pending',
      requestedAt: new Date(requestedMs).toISOString(),
      expiresAt: input?.unattended
        ? new Date(requestedMs + this.approvalTtlMs).toISOString()
        : null
    }
    const state = await this.loadState()
    state.approvals.push(approval)
    await this.saveState(state)
    return copyApproval(approval)
  }

  private approvalExpired(approval: PendingApproval, nowMs: number): boolean {
    if (approval.expiresAt === null) return false
    const expiresMs = Date.parse(approval.expiresAt)
    return Number.isFinite(expiresMs) && nowMs >= expiresMs
  }

  async decideApproval(
    id: string,
    decision: 'approved' | 'denied',
    decidedBy: string
  ): Promise<PendingApproval> {
    return enqueueStateOp(this.statePath(), () => this.decideApprovalLocked(id, decision, decidedBy))
  }

  private async decideApprovalLocked(
    id: string,
    decision: 'approved' | 'denied',
    decidedBy: string
  ): Promise<PendingApproval> {
    const approvalId = requireText(id, 'Approval id')
    if (decision !== 'approved' && decision !== 'denied') {
      throw new TeammateRoutinesError(`Invalid approval decision "${String(decision)}".`)
    }
    const decider = requireText(decidedBy, 'Deciding person')
    const state = await this.loadState()
    const approval = state.approvals.find((entry) => entry.id === approvalId)
    if (!approval) throw new TeammateRoutinesError(`No approval with id "${approvalId}" exists.`)
    if (approval.status !== 'pending') {
      throw new TeammateRoutinesError(
        `Approval "${approvalId}" is already ${approval.status} and cannot be decided again.`
      )
    }
    if (this.approvalExpired(approval, this.nowMs())) {
      approval.status = 'expired'
      await this.saveState(state)
      throw new TeammateRoutinesError('expired')
    }
    approval.status = decision
    approval.decidedBy = decider
    approval.decidedAt = this.nowTimestamp()
    await this.saveState(state)
    return copyApproval(approval)
  }

  /** Sweep every pending approval past its expiry to `expired`. */
  async expireApprovals(): Promise<PendingApproval[]> {
    return enqueueStateOp(this.statePath(), () => this.expireApprovalsLocked())
  }

  private async expireApprovalsLocked(): Promise<PendingApproval[]> {
    const state = await this.loadState()
    const nowMs = this.nowMs()
    const swept: PendingApproval[] = []
    for (const approval of state.approvals) {
      if (approval.status === 'pending' && this.approvalExpired(approval, nowMs)) {
        approval.status = 'expired'
        swept.push(approval)
      }
    }
    if (swept.length) await this.saveState(state)
    return swept.map(copyApproval)
  }

  async listApprovals(
    teammateId?: string,
    status?: PendingApproval['status']
  ): Promise<PendingApproval[]> {
    return enqueueStateOp(this.statePath(), () => this.listApprovalsLocked(teammateId, status))
  }

  private async listApprovalsLocked(
    teammateId?: string,
    status?: PendingApproval['status']
  ): Promise<PendingApproval[]> {
    const state = await this.loadState()
    const teammateFilter = teammateId !== undefined ? String(teammateId).trim() : undefined
    return state.approvals
      .filter((approval) => teammateFilter === undefined || approval.teammateId === teammateFilter)
      .filter((approval) => status === undefined || approval.status === status)
      .map(copyApproval)
  }
}
