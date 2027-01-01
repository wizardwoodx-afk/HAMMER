/**
 * Mandate Store — human-issued mandates for lead agents, role cards, and
 * fail-closed action checks.
 *
 * A human issues a mandate (scope, limits, expiry, delegation) to a lead
 * agent. A mandate may be delegated to a sub-agent only when it allows
 * delegation, and sub-delegation may only narrow: every child tool/resource
 * pattern must be covered by a parent pattern, the child must keep covering
 * every parent forbidden pattern, spend/step limits and expiry may only
 * shrink, and approval tiers may only become stricter. Omitted child fields
 * inherit the parent values. A role card bundles identity, tools, resources,
 * forbidden patterns, budget, approval tier, data classes, and undo policy
 * per agent.
 *
 * Storage:
 *   <root>/mandate-store/store.json
 *
 * State is one JSON file written atomically (see ../atomic), and every
 * operation is serialized per state file through a shared promise chain,
 * mirroring the sibling services: instances backed by the same file cannot
 * interleave a load-modify-save sequence and lose an update.
 *
 * Load is tolerant for individual records (matching the effect outbox):
 * a missing file starts empty, and malformed entries are skipped while
 * duplicate mandate ids / role-card agent ids keep the first record. A
 * wholly unreadable state file is different: unparseable JSON, an
 * unexpected top-level shape, or a version this build does not know is
 * QUARANTINED (renamed aside) and a block marker refuses every later write,
 * so a tolerant read can never be followed by a mutation overwriting the
 * only copy of the mandates and run counts. Only a genuine read failure
 * (other than ENOENT) refuses outright.
 *
 * Daily usage is keyed by the UTC date on the mandate. When the date rolls,
 * checks read the counters as zero and `recordUsage` zeroes them before
 * incrementing. `recordUsage` records actual usage first and then throws
 * when a limit is exceeded, so the ledger stays truthful about spend that
 * already happened and later checks deny against the real counters.
 *
 * Engine runs are counted separately from daily usage: `claimRun` /
 * `releaseRun` maintain a lifetime per-mandate ledger (`runCounts`) that
 * does not reset with the date, because a run budget bounds a mandate's
 * whole life. Claims are serialized with every other state operation, so a
 * last free run cannot be handed out twice.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'

export type ApprovalTierName =
  | 'auto'
  | 'auto_notify'
  | 'approve_if_over_threshold'
  | 'approve_exact_action'

export interface MandateScope {
  tools: string[]
  resources: string[]
  forbidden: string[]
}

export interface MandateLimits {
  spendUsdPerDay?: number
  maxStepsPerTask?: number
  expiresAt: string
}

export interface Mandate {
  id: string
  issuedBy: string
  issuedTo: string
  scope: MandateScope
  limits: MandateLimits
  approvalTiers: Record<'R0' | 'R1' | 'R2' | 'R3', ApprovalTierName>
  delegation: { allowed: boolean; maxDepth: number }
  parentMandateId?: string
  depth: number
  usage: { date: string; steps: number; spendUsd: number }
  createdAt: string
  revokedAt?: string
}

export interface RoleCard {
  agentId: string
  tools: string[]
  resources: string[]
  forbidden: string[]
  budgetUsdPerDay?: number
  maxStepsPerTask?: number
  approvalTier: ApprovalTierName
  dataClasses: string[]
  undoPolicy: 'auto' | 'notify' | 'approve'
  updatedAt: string
}

export class MandateError extends Error {
  override readonly name: string = 'MandateError'
}

type ApprovalRiskClass = 'R0' | 'R1' | 'R2' | 'R3'

interface MandateStoreState {
  version: 1
  mandates: Mandate[]
  roleCards: RoleCard[]
  /**
   * Lifetime engine-run counts per mandate id. Separate from the daily
   * `usage` counters on a mandate: `maxRuns` bounds a mandate's whole life,
   * so its count must not reset when the UTC date rolls.
   */
  runCounts: Record<string, number>
}

const APPROVAL_TIER_NAMES: readonly ApprovalTierName[] = [
  'auto',
  'auto_notify',
  'approve_if_over_threshold',
  'approve_exact_action'
]

const APPROVAL_TIER_RANK: Record<ApprovalTierName, number> = {
  auto: 0,
  auto_notify: 1,
  approve_if_over_threshold: 2,
  approve_exact_action: 3
}

const DEFAULT_APPROVAL_TIERS: Record<ApprovalRiskClass, ApprovalTierName> = {
  R0: 'auto',
  R1: 'auto_notify',
  R2: 'approve_if_over_threshold',
  R3: 'approve_exact_action'
}

const APPROVAL_RISK_CLASSES: readonly ApprovalRiskClass[] = ['R0', 'R1', 'R2', 'R3']

const DATA_CLASSES: readonly string[] = ['S0', 'S1', 'S2', 'S3']

const UNDO_POLICIES: readonly string[] = ['auto', 'notify', 'approve']

/* ── Pattern helpers ─────────────────────────────────────────────────────── */

/**
 * Whether `parentPattern` covers `childPattern`. `*` alone covers
 * everything; a trailing-`*` parent covers child patterns and values that
 * start with its prefix (the child may itself end with `*` — prefixes are
 * compared); exact equality covers.
 */
export function patternCovers(parentPattern: string, childPattern: string): boolean {
  if (typeof parentPattern !== 'string' || typeof childPattern !== 'string') return false
  if (parentPattern === childPattern) return true
  if (parentPattern === '*') return true
  if (parentPattern.endsWith('*')) {
    const prefix = parentPattern.slice(0, -1)
    const childPrefix = childPattern.endsWith('*')
      ? childPattern.slice(0, -1)
      : childPattern
    return childPrefix.startsWith(prefix)
  }
  return false
}

/** Whether any pattern covers `value`, with `value` treated as a literal. */
export function actionMatches(patterns: string[], value: string): boolean {
  if (!Array.isArray(patterns) || typeof value !== 'string') return false
  return patterns.some((pattern) => patternCovers(pattern, value))
}

/* ── Small helpers ───────────────────────────────────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new MandateError(`${label} is required.`)
  }
  return value.trim()
}

function normalizeStringArray(value: unknown, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new MandateError(`${label} must be an array of strings.`)
  }
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new MandateError(`${label} must be an array of strings.`)
    }
    const trimmed = entry.trim()
    if (trimmed) out.push(trimmed)
  }
  return out
}

function validateNonNegativeNumber(
  value: unknown,
  label: string
): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new MandateError(`${label} must be a finite number >= 0.`)
  }
  return value
}

/** Parse an expiry string; when `mustBeFuture`, it must also lie ahead. */
function validateExpiresAt(value: unknown, mustBeFuture: boolean): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new MandateError('expiresAt is required and must be a parseable date-time.')
  }
  const expiresAt = value.trim()
  const expiresMs = Date.parse(expiresAt)
  if (!Number.isFinite(expiresMs)) {
    throw new MandateError('expiresAt must be a parseable date-time.')
  }
  if (mustBeFuture && expiresMs <= Date.now()) {
    throw new MandateError('expiresAt must be in the future.')
  }
  return expiresAt
}

function normalizeApprovalTiers(
  input: unknown,
  base: Record<ApprovalRiskClass, ApprovalTierName>
): Record<ApprovalRiskClass, ApprovalTierName> {
  if (input === undefined) return { ...base }
  if (!isRecord(input)) {
    throw new MandateError('approvalTiers must be an object.')
  }
  const out: Record<ApprovalRiskClass, ApprovalTierName> = { ...base }
  for (const riskClass of APPROVAL_RISK_CLASSES) {
    const value = input[riskClass]
    if (value === undefined) continue
    if (
      typeof value !== 'string' ||
      !(APPROVAL_TIER_NAMES as readonly string[]).includes(value)
    ) {
      throw new MandateError(
        `Invalid approval tier for ${riskClass}: "${String(value)}".`
      )
    }
    out[riskClass] = value as ApprovalTierName
  }
  return out
}

function normalizeDelegation(
  input: unknown,
  base: { allowed: boolean; maxDepth: number }
): { allowed: boolean; maxDepth: number } {
  if (input === undefined) return { ...base }
  if (!isRecord(input)) {
    throw new MandateError('delegation must be an object.')
  }
  let allowed = base.allowed
  if (input.allowed !== undefined) {
    if (typeof input.allowed !== 'boolean') {
      throw new MandateError('delegation.allowed must be a boolean.')
    }
    allowed = input.allowed
  }
  const maxDepth =
    validateNonNegativeNumber(input.maxDepth, 'delegation.maxDepth') ?? base.maxDepth
  return { allowed, maxDepth }
}

function normalizeDataClasses(value: unknown): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new MandateError('dataClasses must be an array.')
  }
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') {
      throw new MandateError(
        `Invalid data class "${String(entry)}"; expected one of S0, S1, S2, S3.`
      )
    }
    const trimmed = entry.trim()
    if (!DATA_CLASSES.includes(trimmed)) {
      throw new MandateError(
        `Invalid data class "${trimmed}"; expected one of S0, S1, S2, S3.`
      )
    }
    out.push(trimmed)
  }
  return out
}

function copyMandate(mandate: Mandate): Mandate {
  return {
    id: mandate.id,
    issuedBy: mandate.issuedBy,
    issuedTo: mandate.issuedTo,
    scope: {
      tools: [...mandate.scope.tools],
      resources: [...mandate.scope.resources],
      forbidden: [...mandate.scope.forbidden]
    },
    limits: {
      ...(mandate.limits.spendUsdPerDay !== undefined
        ? { spendUsdPerDay: mandate.limits.spendUsdPerDay }
        : {}),
      ...(mandate.limits.maxStepsPerTask !== undefined
        ? { maxStepsPerTask: mandate.limits.maxStepsPerTask }
        : {}),
      expiresAt: mandate.limits.expiresAt
    },
    approvalTiers: { ...mandate.approvalTiers },
    delegation: { ...mandate.delegation },
    ...(mandate.parentMandateId !== undefined
      ? { parentMandateId: mandate.parentMandateId }
      : {}),
    depth: mandate.depth,
    usage: { ...mandate.usage },
    createdAt: mandate.createdAt,
    ...(mandate.revokedAt !== undefined ? { revokedAt: mandate.revokedAt } : {})
  }
}

function copyRoleCard(card: RoleCard): RoleCard {
  return {
    agentId: card.agentId,
    tools: [...card.tools],
    resources: [...card.resources],
    forbidden: [...card.forbidden],
    ...(card.budgetUsdPerDay !== undefined
      ? { budgetUsdPerDay: card.budgetUsdPerDay }
      : {}),
    ...(card.maxStepsPerTask !== undefined
      ? { maxStepsPerTask: card.maxStepsPerTask }
      : {}),
    approvalTier: card.approvalTier,
    dataClasses: [...card.dataClasses],
    undoPolicy: card.undoPolicy,
    updatedAt: card.updatedAt
  }
}

/** Newest first by createdAt; equal stamps keep reverse insertion order. */
function newestFirst(mandates: Mandate[]): Mandate[] {
  return mandates
    .map((mandate, index) => ({ mandate, index }))
    .sort((a, b) => {
      const aTime = Date.parse(a.mandate.createdAt)
      const bTime = Date.parse(b.mandate.createdAt)
      const aMs = Number.isFinite(aTime) ? aTime : 0
      const bMs = Number.isFinite(bTime) ? bTime : 0
      if (aMs !== bMs) return bMs - aMs
      return b.index - a.index
    })
    .map((entry) => entry.mandate)
}

function isActiveMandate(mandate: Mandate, nowMs: number): boolean {
  if (mandate.revokedAt !== undefined) return false
  const expiresMs = Date.parse(mandate.limits.expiresAt)
  return Number.isFinite(expiresMs) && expiresMs > nowMs
}

function findActiveMandate(
  state: MandateStoreState,
  agentId: string,
  nowMs: number
): Mandate | undefined {
  return newestFirst(
    state.mandates.filter(
      (mandate) => mandate.issuedTo === agentId && isActiveMandate(mandate, nowMs)
    )
  )[0]
}

/* ── Tolerant-load parsing ───────────────────────────────────────────────── */

/** A stored string array, or null when the shape is wrong. */
function parseStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null
  const out: string[] = []
  for (const entry of value) {
    if (typeof entry !== 'string') return null
    out.push(entry)
  }
  return out
}

/** undefined when absent, the number when valid, null when malformed. */
function parseOptionalLimit(value: unknown): number | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

function isParseableTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value))
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/**
 * Shape-check one persisted mandate for the tolerant load. Malformed
 * entries are skipped rather than failing the whole store.
 */
function parseMandate(entry: unknown): Mandate | null {
  if (!isRecord(entry)) return null
  const { id, issuedBy, issuedTo, createdAt } = entry
  if (!isNonEmptyString(id) || !isNonEmptyString(issuedBy) || !isNonEmptyString(issuedTo)) {
    return null
  }
  if (!isParseableTimestamp(createdAt)) return null
  if (entry.revokedAt !== undefined && !isParseableTimestamp(entry.revokedAt)) return null
  if (
    entry.parentMandateId !== undefined &&
    !isNonEmptyString(entry.parentMandateId)
  ) {
    return null
  }
  if (
    typeof entry.depth !== 'number' ||
    !Number.isFinite(entry.depth) ||
    entry.depth < 0
  ) {
    return null
  }

  if (!isRecord(entry.scope)) return null
  const tools = parseStringArray(entry.scope.tools)
  const resources = parseStringArray(entry.scope.resources)
  const forbidden = parseStringArray(entry.scope.forbidden)
  if (tools === null || resources === null || forbidden === null) return null

  if (!isRecord(entry.limits)) return null
  if (!isParseableTimestamp(entry.limits.expiresAt)) return null
  const spendUsdPerDay = parseOptionalLimit(entry.limits.spendUsdPerDay)
  const maxStepsPerTask = parseOptionalLimit(entry.limits.maxStepsPerTask)
  if (spendUsdPerDay === null || maxStepsPerTask === null) return null

  const approvalTiers: Record<ApprovalRiskClass, ApprovalTierName> = {
    ...DEFAULT_APPROVAL_TIERS
  }
  if (entry.approvalTiers !== undefined) {
    if (!isRecord(entry.approvalTiers)) return null
    for (const riskClass of APPROVAL_RISK_CLASSES) {
      const value = entry.approvalTiers[riskClass]
      if (value === undefined) continue
      if (
        typeof value !== 'string' ||
        !(APPROVAL_TIER_NAMES as readonly string[]).includes(value)
      ) {
        return null
      }
      approvalTiers[riskClass] = value as ApprovalTierName
    }
  }

  let delegation = { allowed: false, maxDepth: 0 }
  if (entry.delegation !== undefined) {
    if (!isRecord(entry.delegation)) return null
    const maxDepth = parseOptionalLimit(entry.delegation.maxDepth)
    if (maxDepth === null) return null
    if (
      entry.delegation.allowed !== undefined &&
      typeof entry.delegation.allowed !== 'boolean'
    ) {
      return null
    }
    delegation = {
      allowed:
        typeof entry.delegation.allowed === 'boolean' ? entry.delegation.allowed : false,
      maxDepth: maxDepth ?? 0
    }
  }

  if (!isRecord(entry.usage)) return null
  if (!isNonEmptyString(entry.usage.date)) return null
  if (
    typeof entry.usage.steps !== 'number' ||
    !Number.isFinite(entry.usage.steps) ||
    entry.usage.steps < 0 ||
    typeof entry.usage.spendUsd !== 'number' ||
    !Number.isFinite(entry.usage.spendUsd) ||
    entry.usage.spendUsd < 0
  ) {
    return null
  }

  return {
    id,
    issuedBy,
    issuedTo,
    scope: { tools, resources, forbidden },
    limits: {
      ...(spendUsdPerDay !== undefined ? { spendUsdPerDay } : {}),
      ...(maxStepsPerTask !== undefined ? { maxStepsPerTask } : {}),
      expiresAt: entry.limits.expiresAt
    },
    approvalTiers,
    delegation,
    ...(typeof entry.parentMandateId === 'string'
      ? { parentMandateId: entry.parentMandateId }
      : {}),
    depth: entry.depth,
    usage: {
      date: entry.usage.date,
      steps: entry.usage.steps,
      spendUsd: entry.usage.spendUsd
    },
    createdAt,
    ...(typeof entry.revokedAt === 'string' ? { revokedAt: entry.revokedAt } : {})
  }
}

/** Shape-check one persisted role card for the tolerant load. */
function parseRoleCard(entry: unknown): RoleCard | null {
  if (!isRecord(entry)) return null
  const { agentId, approvalTier, undoPolicy, updatedAt } = entry
  if (!isNonEmptyString(agentId)) return null
  if (
    typeof approvalTier !== 'string' ||
    !(APPROVAL_TIER_NAMES as readonly string[]).includes(approvalTier)
  ) {
    return null
  }
  if (typeof undoPolicy !== 'string' || !UNDO_POLICIES.includes(undoPolicy)) return null
  if (!isParseableTimestamp(updatedAt)) return null
  const tools = parseStringArray(entry.tools)
  const resources = parseStringArray(entry.resources)
  const forbidden = parseStringArray(entry.forbidden)
  const dataClasses = parseStringArray(entry.dataClasses)
  if (tools === null || resources === null || forbidden === null || dataClasses === null) {
    return null
  }
  if (!dataClasses.every((dataClass) => DATA_CLASSES.includes(dataClass))) return null
  const budgetUsdPerDay = parseOptionalLimit(entry.budgetUsdPerDay)
  const maxStepsPerTask = parseOptionalLimit(entry.maxStepsPerTask)
  if (budgetUsdPerDay === null || maxStepsPerTask === null) return null
  return {
    agentId,
    tools,
    resources,
    forbidden,
    ...(budgetUsdPerDay !== undefined ? { budgetUsdPerDay } : {}),
    ...(maxStepsPerTask !== undefined ? { maxStepsPerTask } : {}),
    approvalTier: approvalTier as ApprovalTierName,
    dataClasses,
    undoPolicy: undoPolicy as RoleCard['undoPolicy'],
    updatedAt
  }
}

/* ── Serialized state operations ─────────────────────────────────────────── */

/**
 * One promise chain per state file, shared across instances in this
 * process. Every operation loads the state fresh from disk, so without
 * serialization two concurrent load-modify-save sequences (even on the
 * same instance) race: the later save silently drops the earlier update.
 * Cross-process writers still race on the atomic rename — that needs an OS
 * file lock, which this in-process chain cannot provide — but instances in
 * one process, the supported wiring, are safe.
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

/* ── The service ─────────────────────────────────────────────────────────── */

export class MandateStore {
  private readonly rootDirOverride?: string

  constructor(rootDir?: string) {
    const trimmed = typeof rootDir === 'string' ? rootDir.trim() : ''
    this.rootDirOverride = trimmed || undefined
  }

  private rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  private statePath(): string {
    return join(this.rootDir(), 'mandate-store', 'store.json')
  }

  private nowMs(): number {
    return Date.now()
  }

  private nowTimestamp(): string {
    return nowIso()
  }

  private todayKey(): string {
    return this.nowTimestamp().slice(0, 10)
  }

  /**
   * Tolerant load: a missing file starts empty; malformed individual
   * records are dropped. A wholly unreadable file is quarantined and
   * returns an empty view (writes are blocked by the marker; see
   * `quarantineState`). Entries are shape-checked individually; duplicate
   * mandate ids and duplicate role-card agent ids keep only the first
   * record.
   */
  private async loadState(): Promise<MandateStoreState> {
    const empty = (): MandateStoreState => ({ version: 1, mandates: [], roleCards: [], runCounts: {} })
    if ((await this.readBlockMarker()) !== null) return empty()
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return empty()
      throw new MandateError('Mandate store state cannot be read.')
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      await this.quarantineState('state file is not valid JSON')
      return empty()
    }
    if (!isRecord(parsed)) {
      await this.quarantineState('state file is not a JSON object')
      return empty()
    }
    if (parsed.version !== undefined && parsed.version !== 1) {
      // Never downgrade an unknown version: a newer build wrote this and its
      // fields would be lost if this one rewrote it as v1.
      await this.quarantineState(`unsupported state version ${String(parsed.version)}`)
      return empty()
    }
    if (!Array.isArray(parsed.mandates) || !Array.isArray(parsed.roleCards)) {
      await this.quarantineState('state file has an unexpected top-level shape')
      return empty()
    }
    const mandates: Mandate[] = []
    const seenMandateIds = new Set<string>()
    for (const entry of parsed.mandates) {
      const mandate = parseMandate(entry)
      if (mandate === null) continue
      if (seenMandateIds.has(mandate.id)) continue
      seenMandateIds.add(mandate.id)
      mandates.push(mandate)
    }
    const roleCards: RoleCard[] = []
    const seenAgentIds = new Set<string>()
    for (const entry of parsed.roleCards) {
      const card = parseRoleCard(entry)
      if (card === null) continue
      if (seenAgentIds.has(card.agentId)) continue
      seenAgentIds.add(card.agentId)
      roleCards.push(card)
    }
    /* Run counts are a plain id -> count ledger. Malformed entries are
       dropped individually, like every other record in a tolerant load. */
    const runCounts: Record<string, number> = {}
    if (isRecord(parsed.runCounts)) {
      for (const [mandateId, value] of Object.entries(parsed.runCounts)) {
        if (!mandateId.trim()) continue
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue
        runCounts[mandateId] = Math.floor(value)
      }
    }
    return { version: 1, mandates, roleCards, runCounts }
  }

  private async saveState(state: MandateStoreState): Promise<void> {
    const blocked = await this.readBlockMarker()
    if (blocked !== null) {
      throw new MandateError(
        `Mandate store state is quarantined (${blocked}); refusing to overwrite it.`
      )
    }
    await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
  }

  /** Marker written beside a quarantined state file; its presence blocks writes. */
  private blockMarkerPath(): string {
    return `${this.statePath()}.blocked`
  }

  private async readBlockMarker(): Promise<string | null> {
    let raw: string
    try {
      raw = await fs.readFile(this.blockMarkerPath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
      throw new MandateError('Mandate store quarantine marker cannot be read.')
    }
    try {
      const parsed = JSON.parse(raw) as { reason?: unknown }
      if (typeof parsed.reason === 'string') return parsed.reason
    } catch {
      /* marker is plain text */
    }
    return raw
  }

  /**
   * Move an unreadable state file aside (never delete it) and block writes
   * until an operator resolves it by restoring the file or removing the
   * marker deliberately.
   */
  private async quarantineState(reason: string): Promise<void> {
    const dir = join(this.rootDir(), 'mandate-store')
    await fs.mkdir(dir, { recursive: true })
    const stamp = this.nowTimestamp().replace(/[:.]/g, '-')
    const quarantine = join(dir, `store.json.corrupt-${stamp}`)
    try {
      await fs.rename(this.statePath(), quarantine)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
        throw new MandateError('Mandate store state could not be quarantined.')
      }
    }
    await atomicWriteFile(
      this.blockMarkerPath(),
      JSON.stringify({ reason, quarantine, at: this.nowTimestamp() }, null, 2)
    )
  }

  /**
   * Issue a root mandate (depth 0). Scope arrays default to empty,
   * approval tiers default to the standard ladder merged with overrides,
   * and delegation defaults to disallowed at depth 0.
   */
  async issueMandate(input: {
    issuedBy: string
    issuedTo: string
    scope: Partial<MandateScope>
    limits: {
      spendUsdPerDay?: number
      maxStepsPerTask?: number
      expiresAt: string
    }
    approvalTiers?: Partial<Record<'R0' | 'R1' | 'R2' | 'R3', ApprovalTierName>>
    delegation?: { allowed?: boolean; maxDepth?: number }
  }): Promise<Mandate> {
    return enqueueStateOp(this.statePath(), () => this.issueMandateLocked(input))
  }

  private async issueMandateLocked(input: {
    issuedBy: string
    issuedTo: string
    scope: Partial<MandateScope>
    limits: {
      spendUsdPerDay?: number
      maxStepsPerTask?: number
      expiresAt: string
    }
    approvalTiers?: Partial<Record<'R0' | 'R1' | 'R2' | 'R3', ApprovalTierName>>
    delegation?: { allowed?: boolean; maxDepth?: number }
  }): Promise<Mandate> {
    const issuedBy = requireText(input?.issuedBy, 'issuedBy')
    const issuedTo = requireText(input?.issuedTo, 'issuedTo')
    if (input?.scope !== undefined && !isRecord(input.scope)) {
      throw new MandateError('scope must be an object.')
    }
    if (input?.limits !== undefined && !isRecord(input.limits)) {
      throw new MandateError('limits must be an object.')
    }
    const expiresAt = validateExpiresAt(input?.limits?.expiresAt, true)
    const spendUsdPerDay = validateNonNegativeNumber(
      input?.limits?.spendUsdPerDay,
      'limits.spendUsdPerDay'
    )
    const maxStepsPerTask = validateNonNegativeNumber(
      input?.limits?.maxStepsPerTask,
      'limits.maxStepsPerTask'
    )
    const scope: MandateScope = {
      tools: normalizeStringArray(input?.scope?.tools, 'scope.tools'),
      resources: normalizeStringArray(input?.scope?.resources, 'scope.resources'),
      forbidden: normalizeStringArray(input?.scope?.forbidden, 'scope.forbidden')
    }
    const approvalTiers = normalizeApprovalTiers(
      input?.approvalTiers,
      DEFAULT_APPROVAL_TIERS
    )
    const delegation = normalizeDelegation(input?.delegation, {
      allowed: false,
      maxDepth: 0
    })

    const state = await this.loadState()
    const mandate: Mandate = {
      id: newId('mandate'),
      issuedBy,
      issuedTo,
      scope,
      limits: {
        ...(spendUsdPerDay !== undefined ? { spendUsdPerDay } : {}),
        ...(maxStepsPerTask !== undefined ? { maxStepsPerTask } : {}),
        expiresAt
      },
      approvalTiers,
      delegation,
      depth: 0,
      usage: { date: this.todayKey(), steps: 0, spendUsd: 0 },
      createdAt: this.nowTimestamp()
    }
    state.mandates.push(mandate)
    await this.saveState(state)
    return copyMandate(mandate)
  }

  /**
   * Delegate a mandate to a sub-agent. The parent must exist, be active,
   * allow delegation, and permit the child depth. Omitted child fields
   * inherit the parent values; every provided field may only narrow the
   * parent (see the header): child tool/resource patterns must be covered
   * by parent patterns, the child's forbidden patterns must cover every
   * parent forbidden pattern, limits and expiry may only shrink, and
   * approval tiers may only become stricter.
   */
  async delegateMandate(input: {
    parentMandateId: string
    issuedTo: string
    scope?: Partial<MandateScope>
    limits?: Partial<MandateLimits>
    approvalTiers?: Partial<Record<'R0' | 'R1' | 'R2' | 'R3', ApprovalTierName>>
    delegation?: { allowed?: boolean; maxDepth?: number }
  }): Promise<Mandate> {
    return enqueueStateOp(this.statePath(), () => this.delegateMandateLocked(input))
  }

  private async delegateMandateLocked(input: {
    parentMandateId: string
    issuedTo: string
    scope?: Partial<MandateScope>
    limits?: Partial<MandateLimits>
    approvalTiers?: Partial<Record<'R0' | 'R1' | 'R2' | 'R3', ApprovalTierName>>
    delegation?: { allowed?: boolean; maxDepth?: number }
  }): Promise<Mandate> {
    const parentMandateId = requireText(input?.parentMandateId, 'parentMandateId')
    const issuedTo = requireText(input?.issuedTo, 'issuedTo')

    const state = await this.loadState()
    const parent = state.mandates.find((entry) => entry.id === parentMandateId)
    if (!parent) {
      throw new MandateError(`Parent mandate "${parentMandateId}" does not exist.`)
    }
    const nowMs = this.nowMs()
    if (parent.revokedAt !== undefined) {
      throw new MandateError(
        `Parent mandate "${parentMandateId}" is revoked and cannot delegate.`
      )
    }
    if (!isActiveMandate(parent, nowMs)) {
      throw new MandateError(
        `Parent mandate "${parentMandateId}" has expired and cannot delegate.`
      )
    }
    if (!parent.delegation.allowed) {
      throw new MandateError(
        `Parent mandate "${parentMandateId}" does not allow delegation.`
      )
    }
    const childDepth = parent.depth + 1
    if (childDepth > parent.delegation.maxDepth) {
      throw new MandateError(
        `Delegation depth ${childDepth} exceeds parent mandate maxDepth ${parent.delegation.maxDepth}.`
      )
    }

    if (input?.scope !== undefined && !isRecord(input.scope)) {
      throw new MandateError('scope must be an object.')
    }
    if (input?.limits !== undefined && !isRecord(input.limits)) {
      throw new MandateError('limits must be an object.')
    }
    const scope: MandateScope =
      input?.scope === undefined
        ? {
            tools: [...parent.scope.tools],
            resources: [...parent.scope.resources],
            forbidden: [...parent.scope.forbidden]
          }
        : {
            tools:
              input.scope.tools === undefined
                ? [...parent.scope.tools]
                : normalizeStringArray(input.scope.tools, 'scope.tools'),
            resources:
              input.scope.resources === undefined
                ? [...parent.scope.resources]
                : normalizeStringArray(input.scope.resources, 'scope.resources'),
            forbidden:
              input.scope.forbidden === undefined
                ? [...parent.scope.forbidden]
                : normalizeStringArray(input.scope.forbidden, 'scope.forbidden')
          }

    const spendUsdPerDay =
      input?.limits?.spendUsdPerDay === undefined
        ? parent.limits.spendUsdPerDay
        : validateNonNegativeNumber(
            input.limits.spendUsdPerDay,
            'limits.spendUsdPerDay'
          )
    const maxStepsPerTask =
      input?.limits?.maxStepsPerTask === undefined
        ? parent.limits.maxStepsPerTask
        : validateNonNegativeNumber(
            input.limits.maxStepsPerTask,
            'limits.maxStepsPerTask'
          )
    const expiresAt =
      input?.limits?.expiresAt === undefined
        ? parent.limits.expiresAt
        : validateExpiresAt(input.limits.expiresAt, true)

    const approvalTiers = normalizeApprovalTiers(
      input?.approvalTiers,
      parent.approvalTiers
    )
    const delegation = normalizeDelegation(input?.delegation, parent.delegation)

    for (const toolPattern of scope.tools) {
      const covered = parent.scope.tools.some((pattern) =>
        patternCovers(pattern, toolPattern)
      )
      if (!covered) {
        throw new MandateError(
          `Child tool pattern "${toolPattern}" is not covered by parent mandate tools.`
        )
      }
    }
    for (const resourcePattern of scope.resources) {
      const covered = parent.scope.resources.some((pattern) =>
        patternCovers(pattern, resourcePattern)
      )
      if (!covered) {
        throw new MandateError(
          `Child resource pattern "${resourcePattern}" is not covered by parent mandate resources.`
        )
      }
    }
    for (const parentForbidden of parent.scope.forbidden) {
      const covered = scope.forbidden.some((pattern) =>
        patternCovers(pattern, parentForbidden)
      )
      if (!covered) {
        throw new MandateError(
          `Child forbidden patterns do not cover parent forbidden pattern "${parentForbidden}".`
        )
      }
    }
    if (
      parent.limits.spendUsdPerDay !== undefined &&
      spendUsdPerDay !== undefined &&
      spendUsdPerDay > parent.limits.spendUsdPerDay
    ) {
      throw new MandateError(
        `Child spendUsdPerDay ${spendUsdPerDay} exceeds parent limit ${parent.limits.spendUsdPerDay}.`
      )
    }
    if (
      parent.limits.maxStepsPerTask !== undefined &&
      maxStepsPerTask !== undefined &&
      maxStepsPerTask > parent.limits.maxStepsPerTask
    ) {
      throw new MandateError(
        `Child maxStepsPerTask ${maxStepsPerTask} exceeds parent limit ${parent.limits.maxStepsPerTask}.`
      )
    }
    if (Date.parse(expiresAt) > Date.parse(parent.limits.expiresAt)) {
      throw new MandateError(
        `Child expiresAt "${expiresAt}" is after parent mandate expiry "${parent.limits.expiresAt}".`
      )
    }
    for (const riskClass of APPROVAL_RISK_CLASSES) {
      const childTier = approvalTiers[riskClass]
      const parentTier = parent.approvalTiers[riskClass]
      if (APPROVAL_TIER_RANK[childTier] < APPROVAL_TIER_RANK[parentTier]) {
        throw new MandateError(
          `Child approval tier for ${riskClass} ("${childTier}") loosens parent tier ("${parentTier}").`
        )
      }
    }

    const mandate: Mandate = {
      id: newId('mandate'),
      issuedBy: parent.issuedTo,
      issuedTo,
      scope,
      limits: {
        ...(spendUsdPerDay !== undefined ? { spendUsdPerDay } : {}),
        ...(maxStepsPerTask !== undefined ? { maxStepsPerTask } : {}),
        expiresAt
      },
      approvalTiers,
      delegation,
      parentMandateId: parent.id,
      depth: childDepth,
      usage: { date: this.todayKey(), steps: 0, spendUsd: 0 },
      createdAt: this.nowTimestamp()
    }
    state.mandates.push(mandate)
    await this.saveState(state)
    return copyMandate(mandate)
  }

  async getMandate(id: string): Promise<Mandate | null> {
    return enqueueStateOp(this.statePath(), () => this.getMandateLocked(id))
  }

  private async getMandateLocked(id: string): Promise<Mandate | null> {
    const mandateId = String(id ?? '').trim()
    const state = await this.loadState()
    const mandate = state.mandates.find((entry) => entry.id === mandateId)
    return mandate ? copyMandate(mandate) : null
  }

  /**
   * Revoke a mandate by stamping `revokedAt`. Re-revoking returns the
   * stored mandate unchanged; an unknown id throws.
   */
  async revokeMandate(id: string): Promise<Mandate> {
    return enqueueStateOp(this.statePath(), () => this.revokeMandateLocked(id))
  }

  private async revokeMandateLocked(id: string): Promise<Mandate> {
    const mandateId = String(id ?? '').trim()
    const state = await this.loadState()
    const mandate = state.mandates.find((entry) => entry.id === mandateId)
    if (!mandate) {
      throw new MandateError(`No mandate with id "${mandateId}" exists.`)
    }
    if (mandate.revokedAt !== undefined) return copyMandate(mandate)
    mandate.revokedAt = this.nowTimestamp()
    await this.saveState(state)
    return copyMandate(mandate)
  }

  /** Every mandate issued to an agent, newest first. */
  async listMandatesFor(agentId: string): Promise<Mandate[]> {
    return enqueueStateOp(this.statePath(), () => this.listMandatesForLocked(agentId))
  }

  private async listMandatesForLocked(agentId: string): Promise<Mandate[]> {
    const agent = String(agentId ?? '').trim()
    const state = await this.loadState()
    return newestFirst(state.mandates.filter((entry) => entry.issuedTo === agent)).map(
      copyMandate
    )
  }

  /** The latest-created mandate for an agent that is neither revoked nor expired. */
  async activeMandateFor(agentId: string): Promise<Mandate | null> {
    return enqueueStateOp(this.statePath(), () => this.activeMandateForLocked(agentId))
  }

  private async activeMandateForLocked(agentId: string): Promise<Mandate | null> {
    const agent = String(agentId ?? '').trim()
    const state = await this.loadState()
    const active = findActiveMandate(state, agent, this.nowMs())
    return active ? copyMandate(active) : null
  }

  /**
   * The delegation chain for an agent's active mandate: `agent:<issuedTo>`
   * per level from the leaf up to the root (deduped), then the root mandate
   * id, then `human:<root issuer>` with any leading `human:` stripped from
   * the root's issuedBy. Null when the agent has no active mandate.
   */
  async resolveChain(
    agentId: string
  ): Promise<{ chain: string[]; mandateId: string } | null> {
    return enqueueStateOp(this.statePath(), () => this.resolveChainLocked(agentId))
  }

  private async resolveChainLocked(
    agentId: string
  ): Promise<{ chain: string[]; mandateId: string } | null> {
    const agent = String(agentId ?? '').trim()
    const state = await this.loadState()
    const active = findActiveMandate(state, agent, this.nowMs())
    if (!active) return null

    const chain: string[] = []
    const visited = new Set<string>()
    let root: Mandate = active
    let current: Mandate | undefined = active
    while (current && !visited.has(current.id)) {
      visited.add(current.id)
      root = current
      const entry = `agent:${current.issuedTo}`
      if (!chain.includes(entry)) chain.push(entry)
      if (current.parentMandateId === undefined) break
      current = state.mandates.find((entry2) => entry2.id === current!.parentMandateId)
    }

    chain.push(root.id)
    const issuerRaw = root.issuedBy.trim()
    const issuer = issuerRaw.startsWith('human:')
      ? issuerRaw.slice('human:'.length).trim()
      : issuerRaw
    chain.push(`human:${issuer}`)
    return { chain, mandateId: active.id }
  }

  /**
   * Fail-closed action check against the agent's active mandate. Order:
   * no active mandate (distinguishing revoked/expired when mandates exist
   * but none is active), forbidden patterns (tool or resource), tool scope,
   * resource scope (only when resources are present and scoped), then the
   * remaining daily spend and steps budgets. Daily counters from an
   * earlier date read as zero.
   */
  async checkAction(input: {
    agentId: string
    tool: string
    resource?: string
    estimatedSpendUsd?: number
  }): Promise<{ allowed: boolean; reason: string; mandateId?: string }> {
    return enqueueStateOp(this.statePath(), () => this.checkActionLocked(input))
  }

  private async checkActionLocked(input: {
    agentId: string
    tool: string
    resource?: string
    estimatedSpendUsd?: number
  }): Promise<{ allowed: boolean; reason: string; mandateId?: string }> {
    const agentId = String(input?.agentId ?? '').trim()
    const tool = typeof input?.tool === 'string' ? input.tool.trim() : ''
    const resourceRaw = typeof input?.resource === 'string' ? input.resource.trim() : ''
    const resource = resourceRaw || undefined

    const state = await this.loadState()
    const agentMandates = state.mandates.filter((entry) => entry.issuedTo === agentId)
    const active = findActiveMandate(state, agentId, this.nowMs())
    if (!active) {
      if (agentMandates.length > 0) {
        return {
          allowed: false,
          reason: `mandate revoked or expired for agent "${agentId}"`
        }
      }
      return {
        allowed: false,
        reason: `no active mandate for agent "${agentId}"`
      }
    }
    const mandateId = active.id

    if (actionMatches(active.scope.forbidden, tool)) {
      return {
        allowed: false,
        reason: `tool "${tool}" is forbidden by mandate`,
        mandateId
      }
    }
    if (resource !== undefined && actionMatches(active.scope.forbidden, resource)) {
      return {
        allowed: false,
        reason: `resource "${resource}" is forbidden by mandate`,
        mandateId
      }
    }
    if (!tool) {
      return { allowed: false, reason: 'tool is required', mandateId }
    }
    if (!actionMatches(active.scope.tools, tool)) {
      return {
        allowed: false,
        reason: `tool "${tool}" is not covered by mandate scope`,
        mandateId
      }
    }
    if (
      resource !== undefined &&
      active.scope.resources.length > 0 &&
      !actionMatches(active.scope.resources, resource)
    ) {
      return {
        allowed: false,
        reason: `resource "${resource}" is not covered by mandate scope`,
        mandateId
      }
    }

    if (input?.estimatedSpendUsd !== undefined) {
      const estimated = input.estimatedSpendUsd
      if (typeof estimated !== 'number' || !Number.isFinite(estimated) || estimated < 0) {
        return {
          allowed: false,
          reason: 'estimatedSpendUsd must be a finite number >= 0',
          mandateId
        }
      }
    }
    const estimatedSpendUsd = input?.estimatedSpendUsd ?? 0

    const sameDay = active.usage.date === this.todayKey()
    const effectiveSteps = sameDay ? active.usage.steps : 0
    const effectiveSpendUsd = sameDay ? active.usage.spendUsd : 0

    if (
      active.limits.spendUsdPerDay !== undefined &&
      effectiveSpendUsd + estimatedSpendUsd > active.limits.spendUsdPerDay
    ) {
      return {
        allowed: false,
        reason:
          `estimated spend exceeds spendUsdPerDay limit ` +
          `(${effectiveSpendUsd} + ${estimatedSpendUsd} > ${active.limits.spendUsdPerDay})`,
        mandateId
      }
    }
    if (
      active.limits.maxStepsPerTask !== undefined &&
      effectiveSteps + 1 > active.limits.maxStepsPerTask
    ) {
      return {
        allowed: false,
        reason:
          `next step exceeds maxStepsPerTask limit ` +
          `(${effectiveSteps} + 1 > ${active.limits.maxStepsPerTask})`,
        mandateId
      }
    }

    return { allowed: true, reason: 'allowed', mandateId }
  }

  /**
   * Record actual usage against the agent's active mandate, zeroing the
   * counters first when the stored date is not today. The incremented
   * usage is persisted even when it exceeds a limit; the limit breach then
   * throws so the caller stops.
   */
  async recordUsage(
    agentId: string,
    usage: { steps?: number; spendUsd?: number }
  ): Promise<Mandate> {
    return enqueueStateOp(this.statePath(), () =>
      this.recordUsageLocked(agentId, usage)
    )
  }

  private async recordUsageLocked(
    agentId: string,
    usage: { steps?: number; spendUsd?: number }
  ): Promise<Mandate> {
    const agent = String(agentId ?? '').trim()
    const steps = validateNonNegativeNumber(usage?.steps, 'steps') ?? 0
    const spendUsd = validateNonNegativeNumber(usage?.spendUsd, 'spendUsd') ?? 0

    const state = await this.loadState()
    const active = findActiveMandate(state, agent, this.nowMs())
    if (!active) {
      const hasMandates = state.mandates.some((entry) => entry.issuedTo === agent)
      if (hasMandates) {
        throw new MandateError(
          `no active mandate for agent "${agent}": mandate revoked or expired`
        )
      }
      throw new MandateError(`no active mandate for agent "${agent}"`)
    }

    const today = this.todayKey()
    if (active.usage.date !== today) {
      active.usage.date = today
      active.usage.steps = 0
      active.usage.spendUsd = 0
    }
    active.usage.steps += steps
    active.usage.spendUsd += spendUsd
    await this.saveState(state)

    if (
      active.limits.spendUsdPerDay !== undefined &&
      active.usage.spendUsd > active.limits.spendUsdPerDay
    ) {
      throw new MandateError(
        `spendUsdPerDay limit exceeded for agent "${agent}" ` +
          `(${active.usage.spendUsd} > ${active.limits.spendUsdPerDay}).`
      )
    }
    if (
      active.limits.maxStepsPerTask !== undefined &&
      active.usage.steps > active.limits.maxStepsPerTask
    ) {
      throw new MandateError(
        `maxStepsPerTask limit exceeded for agent "${agent}" ` +
          `(${active.usage.steps} > ${active.limits.maxStepsPerTask}).`
      )
    }
    return copyMandate(active)
  }

  /**
   * How many engine runs a mandate has started, over its whole life.
   *
   * Run counting is a durable ledger keyed by mandate id (see `runCounts`
   * on the state), so a caller that holds a mandate from another store can
   * still bound its runs here. Unknown ids read as zero.
   */
  async runsUsed(mandateId: string): Promise<number> {
    return enqueueStateOp(this.statePath(), () => this.runsUsedLocked(mandateId))
  }

  private async runsUsedLocked(mandateId: string): Promise<number> {
    const id = requireText(mandateId, 'mandateId')
    const state = await this.loadState()
    return state.runCounts[id] ?? 0
  }

  /**
   * Atomically claim one run against a mandate's lifetime budget.
   *
   * Serialized with every other state operation, so two concurrent starts
   * cannot both see the last free run. Returns the count *before* the
   * claim (the number the limit is judged on) and whether it was allowed;
   * the count is only incremented when allowed. A refused claim changes
   * nothing. Callers that fail to actually start the run give it back with
   * `releaseRun`.
   */
  async claimRun(
    mandateId: string,
    maxRuns: number
  ): Promise<{ allowed: boolean; runs: number; reason?: string }> {
    return enqueueStateOp(this.statePath(), () => this.claimRunLocked(mandateId, maxRuns))
  }

  private async claimRunLocked(
    mandateId: string,
    maxRuns: number
  ): Promise<{ allowed: boolean; runs: number; reason?: string }> {
    const id = requireText(mandateId, 'mandateId')
    const limit = validateNonNegativeNumber(maxRuns, 'maxRuns')
    if (limit === undefined) {
      throw new MandateError('maxRuns is required.')
    }
    const state = await this.loadState()
    const runs = state.runCounts[id] ?? 0
    if (runs >= limit) {
      return { allowed: false, runs, reason: 'The mandate has no runs left.' }
    }
    state.runCounts[id] = runs + 1
    await this.saveState(state)
    return { allowed: true, runs }
  }

  /**
   * Give a claimed run back when the start it was claimed for never reached
   * the engine. Never goes below zero; returns the remaining count.
   */
  async releaseRun(mandateId: string): Promise<number> {
    return enqueueStateOp(this.statePath(), () => this.releaseRunLocked(mandateId))
  }

  private async releaseRunLocked(mandateId: string): Promise<number> {
    const id = requireText(mandateId, 'mandateId')
    const state = await this.loadState()
    const runs = state.runCounts[id] ?? 0
    if (runs === 0) return 0
    state.runCounts[id] = runs - 1
    await this.saveState(state)
    return runs - 1
  }

  /**
   * Insert or replace the role card for an agent. The card replaces any
   * stored card for the same agentId wholesale and is stamped with a fresh
   * `updatedAt`.
   */
  async upsertRoleCard(input: Omit<RoleCard, 'updatedAt'>): Promise<RoleCard> {
    return enqueueStateOp(this.statePath(), () => this.upsertRoleCardLocked(input))
  }

  private async upsertRoleCardLocked(
    input: Omit<RoleCard, 'updatedAt'>
  ): Promise<RoleCard> {
    const agentId = requireText(input?.agentId, 'agentId')
    const tools = normalizeStringArray(input?.tools, 'tools')
    const resources = normalizeStringArray(input?.resources, 'resources')
    const forbidden = normalizeStringArray(input?.forbidden, 'forbidden')
    const budgetUsdPerDay = validateNonNegativeNumber(
      input?.budgetUsdPerDay,
      'budgetUsdPerDay'
    )
    const maxStepsPerTask = validateNonNegativeNumber(
      input?.maxStepsPerTask,
      'maxStepsPerTask'
    )
    const approvalTier = input?.approvalTier
    if (
      typeof approvalTier !== 'string' ||
      !(APPROVAL_TIER_NAMES as readonly string[]).includes(approvalTier)
    ) {
      throw new MandateError(`Invalid approval tier "${String(approvalTier ?? '')}".`)
    }
    const dataClasses = normalizeDataClasses(input?.dataClasses)
    const undoPolicy = input?.undoPolicy
    if (typeof undoPolicy !== 'string' || !UNDO_POLICIES.includes(undoPolicy)) {
      throw new MandateError(`Invalid undo policy "${String(undoPolicy ?? '')}".`)
    }

    const card: RoleCard = {
      agentId,
      tools,
      resources,
      forbidden,
      ...(budgetUsdPerDay !== undefined ? { budgetUsdPerDay } : {}),
      ...(maxStepsPerTask !== undefined ? { maxStepsPerTask } : {}),
      approvalTier: approvalTier as ApprovalTierName,
      dataClasses,
      undoPolicy: undoPolicy as RoleCard['undoPolicy'],
      updatedAt: this.nowTimestamp()
    }

    const state = await this.loadState()
    const index = state.roleCards.findIndex((entry) => entry.agentId === agentId)
    if (index >= 0) state.roleCards[index] = card
    else state.roleCards.push(card)
    await this.saveState(state)
    return copyRoleCard(card)
  }

  async getRoleCard(agentId: string): Promise<RoleCard | null> {
    return enqueueStateOp(this.statePath(), () => this.getRoleCardLocked(agentId))
  }

  private async getRoleCardLocked(agentId: string): Promise<RoleCard | null> {
    const agent = String(agentId ?? '').trim()
    const state = await this.loadState()
    const card = state.roleCards.find((entry) => entry.agentId === agent)
    return card ? copyRoleCard(card) : null
  }

  async listRoleCards(): Promise<RoleCard[]> {
    return enqueueStateOp(this.statePath(), () => this.listRoleCardsLocked())
  }

  private async listRoleCardsLocked(): Promise<RoleCard[]> {
    const state = await this.loadState()
    return state.roleCards.map(copyRoleCard)
  }
}

export const mandateStore = new MandateStore()
