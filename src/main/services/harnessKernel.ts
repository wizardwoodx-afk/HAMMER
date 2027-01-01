/**
 * Harness Kernel — the seven-wall pipeline every consequential act passes
 * through, composed natively over this app's mechanisms.
 *
 * ```text
 *   tool call
 *      │
 *      ▼
 *   ① policy      the Policy Gateway's verdict: allow | ask | deny
 *      │
 *      ▼
 *   ② hazard      the boundary scanner: allow | redact | block
 *      │           (input surfaces: args, shell lines, net targets, paths)
 *      ▼
 *   ③ rate        per-agent × per-tool token bucket
 *      │
 *      ▼
 *   ④ capability  ticket verify + caveat check + use consume
 *      │
 *      ▼
 *   ⑤ checkpoint  (write/destructive batches with a workspace only)
 *      │
 *      ▼
 *   ⑥ execute     the confined executor port — never a direct import
 *      │
 *      ▼
 *   ⑦ seal        model-bound output scan + a hash-chained receipt
 * ```
 *
 * A blocked act fails with the *specific* wall that refused it, so the UI can
 * say "blocked by the hazard scanner" rather than "denied". The kernel never
 * throws for policy reasons: it returns a `blocked` (or `ask`) outcome the
 * turn engine can surface as a tool result. It throws only for genuine
 * infrastructure faults (a checkpoint that cannot be restored, a storage
 * failure).
 *
 * ## Overlaps with existing agent-system services (honest map)
 *
 * - `policyGateway.ts` is wall ①. Wire it through `policyPortFromGateway`;
 *   the kernel does not re-implement rule evaluation.
 * - `agentIam.ts` / `agentAuthority.ts` own identity, roles, intent grants
 *   and the human approval queue. Capability tickets here are the *narrower*
 *   runtime artifact (an attenuating HMAC ticket for one call chain), not a
 *   replacement for IAM. The approval object on an `ask` outcome is meant to
 *   be handed to Agent Authority's approval queue by the wiring.
 * - `runControl.ts` owns run lifecycle and scope limits; wall ③ is only the
 *   per-agent × per-tool rate bucket, a limiter this kernel applies inline.
 * - `stepJournal.ts` / `flightRecorder.ts` own durable step evidence and the
 *   sealed flight timeline. Wall ⑦ keeps a compact hash-chained receipt log
 *   in the harness state file so the kernel is self-contained; the wiring can
 *   mirror receipts into the flight recorder for the auditor bundle.
 * - `effectOutbox.ts` / `rewindGuard.ts` / `snapshots.ts` own effect staging
 *   and file-level undo. Wall ⑤ is a whole-workspace photograph for a
 *   consequential batch, used only when the caller supplies a workspace; it
 *   is the belt to those services' suspenders, not a second outbox.
 * - `coworkOrchestrator.ts` plans multi-step crew work; this kernel is the
 *   single-call gate, not a planner.
 *
 * ## Ports
 *
 * The composition root injects the policy port, the hazard scanner, the
 * capability port, the checkpoint port and (per call) the executor. Nothing
 * here imports Electron, the provider graph or the tool registry.
 *
 * ## Storage
 *
 * `<profile root>/harness/harness-state.json` (hazard reports, checkpoint
 * manifests, receipt chain), written atomically through `../atomic` and
 * loaded lazily through `getPaths()` on first use. The root is overridable
 * for tests. Load is tolerant: a missing or corrupt document starts empty;
 * malformed entries are dropped rather than wedging every later act.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteFile } from '../atomic'
import { newId, nowIso } from '../util'
import {
  assertPathAllowed,
  assertSpawnAllowed,
  assertWriteLanded,
  HazardScanner,
  type ConfinementPolicy,
  type HazardReport,
  type HazardScanInput,
  type HazardScanOutcome,
  type HazardVerdict
} from './harnessBoundary'

/* ── Errors ─────────────────────────────────────────────────────────────── */

export type HarnessKernelErrorCode =
  | 'INVALID_INPUT'
  | 'CAPABILITY_INVALID'
  | 'CAPABILITY_EXPIRED'
  | 'CHECKPOINT_FAILED'
  | 'CHECKPOINT_GONE'
  | 'STORAGE_FAILED'

export class HarnessKernelError extends Error {
  readonly code: HarnessKernelErrorCode
  constructor(code: HarnessKernelErrorCode, message: string) {
    super(message)
    this.name = 'HarnessKernelError'
    this.code = code
  }
}

/* ── Canonical JSON + hashing ────────────────────────────────────────────── */

/** Deterministic JSON: object keys sorted, undefined members dropped, cycles marked. */
export function stableJson(value: unknown): string {
  const seen = new Set<object>()
  const walk = (input: unknown): string => {
    if (typeof input === 'bigint') return JSON.stringify(`${input.toString()}n`)
    if (input === null || typeof input !== 'object') return JSON.stringify(input) ?? 'null'
    if (seen.has(input)) return '"[Circular]"'
    seen.add(input)
    try {
      if (Array.isArray(input)) return `[${input.map(walk).join(',')}]`
      const entries = Object.entries(input as Record<string, unknown>)
        .filter(([, entry]) => entry !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${walk(entry)}`).join(',')}}`
    } finally {
      seen.delete(input)
    }
  }
  return walk(value)
}

export function sha256Hex(text: string | Uint8Array): string {
  return createHash('sha256').update(text).digest('hex')
}

/* ── Capability tickets ─────────────────────────────────────────────────── */

/**
 * One caveat narrowing a ticket. Caveats only remove authority: an
 * attenuation concatenates the parent's caveats with new ones, so a child
 * can never escape what the parent held.
 */
export type Caveat =
  | { kind: 'pathPrefix'; prefix: string }
  | { kind: 'toolEq'; tool: string }
  | { kind: 'singleRun'; runId: string }
  | { kind: 'expiresAt'; at: string }
  | { kind: 'useCount'; maxUses: number }
  | { kind: 'spendCapMicros'; capMicros: number }
  | { kind: 'custom'; predicate: string; args: unknown }

/** A signed proof of delegated authority for one agent and call chain. */
export interface Capability {
  id: string
  /** The agent the ticket empowers. */
  agentId: string
  /** The agent (or kernel) that granted it; null at the root. */
  grantedBy: string | null
  /** Position in the delegation chain; the ladder bottoms out at 8. */
  depth: number
  caveats: Caveat[]
  scope: string
  mintedAt: string
  /** HMAC-SHA256 over the canonical body, base64url. */
  signature: string
}

/** The context one caveat check runs against. */
export interface CapabilityCheckContext {
  tool: string
  scope: string
  paths: string[]
  costMicros: number
  runId: string
  args: Record<string, unknown>
}

/** Resolves a `custom` caveat. Must be pure and total. */
export type CustomCaveatPredicate = (
  args: unknown,
  context: CapabilityCheckContext
) => boolean | Promise<boolean>

export type CapabilityVerdict =
  | { ok: true; used: number }
  | { ok: false; reason: string; caveat: Caveat }

/** The capability wall as a port (default: the in-file authority). */
export interface CapabilityPort {
  /** Mint a root ticket when the caller presented none. */
  mintRoot?(input: { agentId: string; scope: string; runId: string }): Capability | Promise<Capability>
  checkAndConsume(
    capability: Capability,
    context: CapabilityCheckContext
  ): CapabilityVerdict | Promise<CapabilityVerdict>
}

export interface CapabilityAuthorityOptions {
  /** 32-byte key; generated once per instance and held in memory only. */
  key?: Buffer
  predicates?: Record<string, CustomCaveatPredicate>
  /** Clock for expiry checks; defaults to real time. */
  now?: () => string
}

/** Serializes one caveat to its signature-stable form. */
function caveatBody(caveat: Caveat): string {
  return `${caveat.kind}:${stableJson(caveat)}`
}

/** The canonical ticket body: exactly the bytes the signature covers. */
export function capabilityBody(capability: Omit<Capability, 'signature'>): string {
  const head = [
    capability.id,
    capability.agentId,
    capability.grantedBy ?? '-',
    String(capability.depth),
    capability.scope
  ].join('|')
  return capability.caveats.length === 0
    ? head
    : `${head}|${capability.caveats.map(caveatBody).join('|')}`
}

/** HMAC-SHA256, base64url. */
export function signCapabilityBody(body: string, key: Buffer): string {
  return createHmac('sha256', key).update(body, 'utf8').digest('base64url')
}

/** A fresh 32-byte harness key from the CSPRNG. */
export function generateCapabilityKey(): Buffer {
  return randomBytes(32)
}

function signatureEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8')
  const right = Buffer.from(b, 'utf8')
  if (left.length !== right.length || left.length === 0) return false
  return timingSafeEqual(left, right)
}

/**
 * Mints, attenuates and verifies capability tickets. One instance per
 * process, owned by the harness kernel.
 *
 * HMAC (not a public-key signature) is deliberate: tickets are ephemeral
 * runtime artifacts with a single verifier in this process, so a symmetric
 * key needs no distribution ceremony. Durable receipts are the kernel's
 * hash chain, not the ticket.
 */
export class CapabilityAuthority implements CapabilityPort {
  private readonly key: Buffer
  private readonly predicates: Record<string, CustomCaveatPredicate>
  private readonly now: () => string
  private readonly useCounts = new Map<
    string,
    { used: number; spent: number; max?: number; cap?: number }
  >()

  constructor(opts: CapabilityAuthorityOptions = {}) {
    if (opts.key !== undefined && (!Buffer.isBuffer(opts.key) || opts.key.length !== 32)) {
      throw new HarnessKernelError('INVALID_INPUT', 'the harness key must be a 32-byte buffer')
    }
    this.key = opts.key ?? generateCapabilityKey()
    this.predicates = { ...(opts.predicates ?? {}) }
    this.now = opts.now ?? (() => new Date().toISOString())
  }

  /** Mints a root ticket (depth 0). */
  mint(input: { agentId: string; scope: string; caveats?: Caveat[] }): Capability {
    return this.seal({
      id: newId('cap'),
      agentId: input.agentId,
      grantedBy: null,
      depth: 0,
      caveats: [...(input.caveats ?? [])],
      scope: input.scope,
      mintedAt: this.now()
    })
  }

  /** Root mint for the kernel's capability port. */
  mintRoot(input: { agentId: string; scope: string; runId: string }): Capability {
    return this.mint({
      agentId: input.agentId,
      scope: input.scope,
      caveats: [{ kind: 'singleRun', runId: input.runId }]
    })
  }

  /**
   * Attenuates a ticket: derives a child for another agent with additional
   * caveats. The parent must verify first (a dead ticket cannot delegate),
   * and a parent at depth 8 cannot attenuate further.
   */
  attenuate(
    parent: Capability,
    input: { toAgentId: string; additionalCaveats: Caveat[]; scopeOfChild?: string }
  ): Capability {
    this.verify(parent)
    if (parent.depth >= 8) {
      throw new HarnessKernelError(
        'CAPABILITY_INVALID',
        'the delegation ladder bottoms out at depth 8; this ticket cannot delegate'
      )
    }
    return this.seal({
      id: newId('cap'),
      agentId: input.toAgentId,
      grantedBy: parent.agentId,
      depth: parent.depth + 1,
      caveats: [...parent.caveats, ...input.additionalCaveats],
      scope: intersectScope(parent.scope, input.scopeOfChild ?? parent.scope),
      mintedAt: this.now()
    })
  }

  /**
   * Verifies a ticket end-to-end: signature, expiry, use-count and spend
   * caps. Does not consume counters (that is `checkAndConsume`).
   */
  verify(capability: Capability): void {
    const expected = signCapabilityBody(capabilityBody(capability), this.key)
    if (!signatureEquals(capability.signature, expected)) {
      throw new HarnessKernelError(
        'CAPABILITY_INVALID',
        'capability signature mismatch (tampered or foreign ticket)'
      )
    }
    const nowMs = Date.parse(this.now())
    for (const caveat of capability.caveats) {
      if (caveat.kind === 'expiresAt' && Date.parse(caveat.at) <= nowMs) {
        throw new HarnessKernelError('CAPABILITY_EXPIRED', `capability expired at ${caveat.at}`)
      }
    }
    const counts = this.useCounts.get(capability.id)
    if (counts?.max !== undefined && counts.used >= counts.max) {
      throw new HarnessKernelError('CAPABILITY_EXPIRED', 'capability exhausted its use count')
    }
    if (counts?.cap !== undefined && counts.spent >= counts.cap) {
      throw new HarnessKernelError('CAPABILITY_EXPIRED', 'capability exhausted its spend cap')
    }
  }

  /** Verifies against an imminent call, then consumes one use. */
  async checkAndConsume(
    capability: Capability,
    context: CapabilityCheckContext
  ): Promise<CapabilityVerdict> {
    this.verify(capability)
    for (const caveat of capability.caveats) {
      if (!(await this.caveatHolds(caveat, context))) {
        return { ok: false, reason: caveatRejection(caveat), caveat }
      }
    }
    const counts = this.countsFor(capability)
    counts.used += 1
    counts.spent += context.costMicros
    return { ok: true, used: counts.used }
  }

  /** Tracks spend against a ticket without consuming a use. */
  chargeSpend(capability: Capability, costMicros: number): void {
    this.countsFor(capability).spent += costMicros
  }

  private countsFor(capability: Capability): {
    used: number
    spent: number
    max?: number
    cap?: number
  } {
    let counts = this.useCounts.get(capability.id)
    if (!counts) {
      let max: number | undefined
      let capMicros: number | undefined
      for (const caveat of capability.caveats) {
        if (caveat.kind === 'useCount') max = caveat.maxUses
        if (caveat.kind === 'spendCapMicros') capMicros = caveat.capMicros
      }
      counts = { used: 0, spent: 0, max, cap: capMicros }
      this.useCounts.set(capability.id, counts)
    }
    return counts
  }

  private async caveatHolds(caveat: Caveat, context: CapabilityCheckContext): Promise<boolean> {
    switch (caveat.kind) {
      case 'pathPrefix':
        return context.paths.length > 0 && context.paths.every((path) => path.startsWith(caveat.prefix))
      case 'toolEq':
        return context.tool === caveat.tool
      case 'singleRun':
        return context.runId === caveat.runId
      case 'expiresAt':
      case 'spendCapMicros':
      case 'useCount':
        return true // verified in verify() / counters
      case 'custom': {
        const predicate = this.predicates[caveat.predicate]
        if (!predicate) {
          throw new HarnessKernelError(
            'CAPABILITY_INVALID',
            `custom caveat predicate "${caveat.predicate}" is not registered with the authority`
          )
        }
        return predicate(caveat.args, context)
      }
    }
  }

  private seal(body: Omit<Capability, 'signature'>): Capability {
    return { ...body, signature: signCapabilityBody(capabilityBody(body), this.key) }
  }
}

/** One-line rejection reason for a failed caveat (audit-safe, no secrets). */
function caveatRejection(caveat: Caveat): string {
  switch (caveat.kind) {
    case 'pathPrefix':
      return `path outside the permitted prefix (confined to ${caveat.prefix})`
    case 'toolEq':
      return `this ticket only empowers ${caveat.tool}`
    case 'spendCapMicros':
      return 'spend cap reached for this ticket'
    case 'useCount':
      return 'use count reached for this ticket'
    case 'expiresAt':
      return 'ticket expired'
    case 'singleRun':
      return 'ticket is bound to a different run'
    case 'custom':
      return `custom predicate "${caveat.predicate}" refused`
  }
}

/**
 * Intersects two scopes conservatively: when the child scope is broader than
 * (or disjoint with) the parent's, the parent's wins. Both are plain
 * patterns, so a precise intersection is undecidable; parent-wins is the
 * safe lattice bottom.
 */
function intersectScope(parentScope: string, childScope: string): string {
  if (childScope === parentScope) return parentScope
  if (parentScope === '*') return childScope
  if (childScope === '*') return parentScope
  if (parentScope.endsWith(childScope) || childScope.startsWith(parentScope)) {
    return childScope.length <= parentScope.length ? childScope : parentScope
  }
  return parentScope
}

/* ── Rate limiting ──────────────────────────────────────────────────────── */

export interface RateLimitVerdict {
  allowed: boolean
  remaining: number
  retryAfterMs: number
}

/**
 * A token bucket per key (agent × tool). Capacity is the burst; refill is
 * per second. A refused take reports how long until one token returns.
 */
export class TokenBucketLimiter {
  private readonly capacity: number
  private readonly refillPerSecond: number
  private readonly now: () => number
  private readonly buckets = new Map<string, { tokens: number; updatedAt: number }>()

  constructor(opts: { capacity: number; refillPerSecond: number; now?: () => number }) {
    if (!Number.isFinite(opts.capacity) || opts.capacity < 1) {
      throw new HarnessKernelError('INVALID_INPUT', 'rate burst capacity must be at least 1')
    }
    if (!Number.isFinite(opts.refillPerSecond) || opts.refillPerSecond < 0) {
      throw new HarnessKernelError('INVALID_INPUT', 'rate refill must be a finite number >= 0')
    }
    this.capacity = opts.capacity
    this.refillPerSecond = opts.refillPerSecond
    this.now = opts.now ?? (() => Date.now())
  }

  take(key: string): RateLimitVerdict {
    const now = this.now()
    let bucket = this.buckets.get(key)
    if (!bucket) {
      bucket = { tokens: this.capacity, updatedAt: now }
      this.buckets.set(key, bucket)
    }
    const elapsedMs = Math.max(0, now - bucket.updatedAt)
    bucket.tokens = Math.min(
      this.capacity,
      bucket.tokens + (elapsedMs / 1000) * this.refillPerSecond
    )
    bucket.updatedAt = now
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1
      return { allowed: true, remaining: Math.floor(bucket.tokens), retryAfterMs: 0 }
    }
    const needed = 1 - bucket.tokens
    const retryAfterMs =
      this.refillPerSecond > 0 ? Math.ceil((needed / this.refillPerSecond) * 1000) : 60_000
    return { allowed: false, remaining: 0, retryAfterMs }
  }
}

/* ── Harness contracts ──────────────────────────────────────────────────── */

export type HarnessRisk = 'read' | 'write' | 'destructive'

/** The gated call shape the kernel receives. */
export interface HarnessedCall {
  callId: string
  tool: string
  risk: HarnessRisk
  args: Record<string, unknown>
  /** Filesystem paths the call touches (absolute or workspace-relative). */
  paths: string[]
  netTargets?: string[]
  shellLines?: string[]
}

/** The result the executor hands back. */
export interface HarnessedResult {
  ok: boolean
  summary: string
  /** Text destined for the model; scanned on the model-bound side. */
  outputText: string
  outputJson?: unknown
}

/** The port the composition root binds to the real tool registry. */
export interface HarnessedExecutor {
  execute(call: HarnessedCall, context: HarnessedContext): Promise<HarnessedResult>
}

/** Everything the kernel knows about the caller. */
export interface HarnessedContext {
  runId: string
  agentId: string
  sessionId: string
  /** The confinement policy for this execution. */
  confinement: ConfinementPolicy
  /** The capability ticket presented; a root ticket is minted when absent. */
  capability?: Capability
  /** Absolute workspace root, for checkpointing. */
  workspaceRoot: string | null
  workspaceId: string | null
}

export interface HarnessApproval {
  id: string
  summary: string
  approvers: string[]
}

export interface PolicyVerdict {
  effect: 'allow' | 'ask' | 'deny'
  reason: string
  approval?: HarnessApproval
}

/** Wall ① as a port: the Policy Gateway is wired in through this shape. */
export interface PolicyPort {
  check(call: HarnessedCall, context: HarnessedContext): PolicyVerdict | Promise<PolicyVerdict>
}

/** The struct the Policy Gateway's evaluate() returns (for the adapter). */
export interface GatewayDecisionLike {
  verdict: 'allow' | 'deny' | 'require_approval'
  reason: string
  decisionId?: string
  approvers?: string[]
}

/**
 * Bridges the Policy Gateway into the kernel without importing it (the
 * gateway owns its semantics; the kernel only reads the verdict). The
 * second evaluate argument is the run id, so the gateway's per-run call
 * accounting stays aligned with the harness run.
 */
export function policyPortFromGateway(gateway: {
  evaluate(
    input: { tool: string; args?: Record<string, unknown>; risk?: string; agentId?: string },
    runId?: string
  ): GatewayDecisionLike
}): PolicyPort {
  return {
    check(call, context) {
      const decision = gateway.evaluate(
        {
          tool: call.tool,
          args: call.args,
          risk: call.risk,
          agentId: context.agentId
        },
        context.runId
      )
      if (decision.verdict === 'allow') return { effect: 'allow', reason: decision.reason }
      if (decision.verdict === 'deny') return { effect: 'deny', reason: decision.reason }
      return {
        effect: 'ask',
        reason: decision.reason,
        approval: {
          id: decision.decisionId ?? newId('approval'),
          summary: `${call.tool}: ${decision.reason}`,
          approvers: [...(decision.approvers ?? [])]
        }
      }
    }
  }
}

/** Wall ② as a port (default: the boundary scanner). */
export interface HazardPort {
  scan(input: HazardScanInput): HazardScanOutcome | Promise<HazardScanOutcome>
}

/** Wall ⑤ as a port (default: the file-backed checkpoint ledger below). */
export interface CheckpointPort {
  create(input: {
    runId: string
    agentId: string
    workspaceId: string
    workspaceRoot: string
    reason: string
  }): Promise<{ id: string }>
  restore(checkpointId: string): Promise<{ filesRestored: number; filesRemoved: number }>
  list?(): Promise<CheckpointManifest[]>
  latestForRun?(runId: string): Promise<CheckpointManifest | null>
  sweep?(nowMs?: number): Promise<number>
}

export type HarnessWall =
  | 'policy'
  | 'hazard'
  | 'rate'
  | 'capability'
  | 'checkpoint'
  | 'confinement'
  | 'executor'
  | 'receipt'

/** What the kernel hands the turn engine back. */
export type HarnessedOutcome =
  | {
      kind: 'allowed'
      callId: string
      findings: number
      /** Model-bound text after hazard redaction (never the raw text). */
      redactedText: string
      result: HarnessedResult
      receiptId: string
    }
  | {
      kind: 'blocked'
      callId: string
      by: HarnessWall
      reason: string
      findings: number
      receiptId: string
    }
  | {
      kind: 'ask'
      callId: string
      reason: string
      approval?: HarnessApproval
      receiptId: string
    }

/* ── The receipt chain ──────────────────────────────────────────────────── */

export interface HarnessReceipt {
  id: string
  seq: number
  callId: string
  runId: string
  agentId: string
  tool: string
  risk: HarnessRisk
  /** The wall that decided the act, or `none` when it ran clean. */
  wall: HarnessWall | 'none'
  outcome: 'allowed' | 'redacted' | 'blocked' | 'rolled_back' | 'failed' | 'asked'
  findings: number
  checkpointId?: string
  reason?: string
  at: string
  prevHash: string
  hash: string
}

/** The persisted harness document: hazard inbox, rewind timeline, receipt chain. */
export interface HarnessKernelState {
  version: 1
  hazardReports: HazardReport[]
  checkpoints: CheckpointManifest[]
  receipts: HarnessReceipt[]
  /** The last receipt sequence ever issued (survives trimming). */
  receiptSeq: number
  /** Hash of the last trimmed receipt, so the retained chain still links. */
  receiptBaseHash: string
}

export function emptyHarnessKernelState(): HarnessKernelState {
  return {
    version: 1,
    hazardReports: [],
    checkpoints: [],
    receipts: [],
    receiptSeq: 0,
    receiptBaseHash: ''
  }
}

const HAZARD_REPORT_LIMIT = 2000
const RECEIPT_LIMIT = 5000
const RECEIPT_TRIM_BATCH = 1000
const ACT_LOG_LIMIT = 500

/* ── Tolerant parsing of the persisted document ─────────────────────────── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

const HAZARD_VERDICTS: ReadonlySet<string> = new Set(['allow', 'redact', 'block'])
const RISK_CLASSES: ReadonlySet<string> = new Set(['read', 'write', 'destructive'])
const RECEIPT_OUTCOMES: ReadonlySet<string> = new Set([
  'allowed',
  'redacted',
  'blocked',
  'rolled_back',
  'failed',
  'asked'
])
const HARNESS_WALLS: ReadonlySet<string> = new Set([
  'policy',
  'hazard',
  'rate',
  'capability',
  'checkpoint',
  'confinement',
  'executor',
  'receipt',
  'none'
])

function parseHazardReport(value: unknown): HazardReport | null {
  if (!isRecord(value) || !isNonEmptyString(value.id)) return null
  const verdict = typeof value.verdict === 'string' && HAZARD_VERDICTS.has(value.verdict)
    ? (value.verdict as HazardVerdict)
    : null
  if (verdict === null || !Array.isArray(value.findings)) return null
  if (typeof value.scannedAt !== 'string') return null
  const findings: HazardReport['findings'] = []
  for (const entry of value.findings) {
    if (!isRecord(entry)) continue
    if (typeof entry.kind !== 'string' || typeof entry.surface !== 'string') continue
    if (typeof entry.evidence !== 'string') continue
    const severity = finiteNumber(entry.severity)
    const findingVerdict =
      typeof entry.verdict === 'string' && HAZARD_VERDICTS.has(entry.verdict)
        ? (entry.verdict as HazardVerdict)
        : null
    if (severity === null || findingVerdict === null) continue
    const redactions = Array.isArray(entry.redactions)
      ? entry.redactions.flatMap((span) => {
          if (!isRecord(span)) return []
          const start = finiteNumber(span.start)
          const end = finiteNumber(span.end)
          return start !== null && end !== null ? [{ start, end }] : []
        })
      : []
    findings.push({
      kind: entry.kind as HazardReport['findings'][number]['kind'],
      surface: entry.surface,
      evidence: entry.evidence,
      severity,
      verdict: findingVerdict,
      redactions
    })
  }
  return {
    id: value.id,
    runId: typeof value.runId === 'string' ? value.runId : null,
    agentId: typeof value.agentId === 'string' ? value.agentId : null,
    tool: typeof value.tool === 'string' ? value.tool : null,
    scannedAt: value.scannedAt,
    findings,
    verdict
  }
}

export interface CheckpointEntry {
  /** Workspace-relative path with forward slashes (portable in the manifest). */
  path: string
  sha256: string
  bytes: number
}

export interface CheckpointManifest {
  id: string
  runId: string
  agentId: string
  workspaceId: string
  /** The photographed workspace root, so a rollback needs only the id. */
  workspaceRoot: string
  createdAt: string
  reason: string
  entries: CheckpointEntry[]
  restoredAt: string | null
}

function parseCheckpoint(value: unknown): CheckpointManifest | null {
  if (!isRecord(value) || !isNonEmptyString(value.id)) return null
  if (!isNonEmptyString(value.runId) || !isNonEmptyString(value.agentId)) return null
  if (typeof value.workspaceId !== 'string' || typeof value.createdAt !== 'string') return null
  if (typeof value.reason !== 'string' || !Array.isArray(value.entries)) return null
  const entries: CheckpointEntry[] = []
  for (const entry of value.entries) {
    if (!isRecord(entry)) continue
    if (!isNonEmptyString(entry.path)) continue
    if (typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) continue
    const bytes = finiteNumber(entry.bytes)
    if (bytes === null || bytes < 0) continue
    entries.push({ path: entry.path, sha256: entry.sha256, bytes })
  }
  return {
    id: value.id,
    runId: value.runId,
    agentId: value.agentId,
    workspaceId: value.workspaceId,
    workspaceRoot: typeof value.workspaceRoot === 'string' ? value.workspaceRoot : '',
    createdAt: value.createdAt,
    reason: value.reason,
    entries,
    restoredAt: typeof value.restoredAt === 'string' ? value.restoredAt : null
  }
}

function parseReceipt(value: unknown): HarnessReceipt | null {
  if (!isRecord(value)) return null
  if (!isNonEmptyString(value.id) || !isNonEmptyString(value.callId)) return null
  if (!isNonEmptyString(value.runId) || !isNonEmptyString(value.agentId)) return null
  if (!isNonEmptyString(value.tool) || !isNonEmptyString(value.at)) return null
  const seq = finiteNumber(value.seq)
  const findings = finiteNumber(value.findings)
  if (seq === null || findings === null || !Number.isInteger(seq)) return null
  if (typeof value.risk !== 'string' || !RISK_CLASSES.has(value.risk)) return null
  if (typeof value.wall !== 'string' || !HARNESS_WALLS.has(value.wall)) return null
  if (typeof value.outcome !== 'string' || !RECEIPT_OUTCOMES.has(value.outcome)) return null
  if (typeof value.prevHash !== 'string' || typeof value.hash !== 'string') return null
  return {
    id: value.id,
    seq,
    callId: value.callId,
    runId: value.runId,
    agentId: value.agentId,
    tool: value.tool,
    risk: value.risk as HarnessRisk,
    wall: value.wall as HarnessReceipt['wall'],
    outcome: value.outcome as HarnessReceipt['outcome'],
    findings,
    ...(typeof value.checkpointId === 'string' ? { checkpointId: value.checkpointId } : {}),
    ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    at: value.at,
    prevHash: value.prevHash,
    hash: value.hash
  }
}

function parseState(raw: string): HarnessKernelState {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return emptyHarnessKernelState()
  }
  if (!isRecord(parsed) || (parsed.version !== undefined && parsed.version !== 1)) {
    return emptyHarnessKernelState()
  }
  const state = emptyHarnessKernelState()
  const seen = { hazard: new Set<string>(), checkpoint: new Set<string>(), receipt: new Set<string>() }
  if (Array.isArray(parsed.hazardReports)) {
    for (const entry of parsed.hazardReports) {
      const report = parseHazardReport(entry)
      if (report === null || seen.hazard.has(report.id)) continue
      seen.hazard.add(report.id)
      state.hazardReports.push(report)
    }
  }
  if (Array.isArray(parsed.checkpoints)) {
    for (const entry of parsed.checkpoints) {
      const checkpoint = parseCheckpoint(entry)
      if (checkpoint === null || seen.checkpoint.has(checkpoint.id)) continue
      seen.checkpoint.add(checkpoint.id)
      state.checkpoints.push(checkpoint)
    }
  }
  if (Array.isArray(parsed.receipts)) {
    for (const entry of parsed.receipts) {
      const receipt = parseReceipt(entry)
      if (receipt === null || seen.receipt.has(receipt.id)) continue
      seen.receipt.add(receipt.id)
      state.receipts.push(receipt)
    }
  }
  const receiptSeq = finiteNumber(parsed.receiptSeq)
  state.receiptSeq = receiptSeq !== null ? Math.floor(receiptSeq) : state.receipts.at(-1)?.seq ?? 0
  state.receiptBaseHash =
    typeof parsed.receiptBaseHash === 'string'
      ? parsed.receiptBaseHash
      : state.receipts[0]?.prevHash ?? ''
  return state
}

/* ── The durable state store ────────────────────────────────────────────── */

/**
 * One promise chain per state file, shared across instances in this process:
 * every load-modify-save sequence serializes, so concurrent wall steps cannot
 * lose an update. Cross-process writers still rely on the atomic rename; the
 * in-process chain is the supported wiring.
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

/**
 * The atomic JSON document behind the harness (hazard inbox, checkpoint
 * manifests, receipt chain). The root resolves lazily through getPaths() so
 * importing this module never touches Electron; tests pass a temp root.
 */
export class HarnessStateStore {
  private readonly rootDirOverride?: string

  constructor(rootDir?: string) {
    this.rootDirOverride =
      typeof rootDir === 'string' && rootDir.trim() ? rootDir.trim() : undefined
  }

  /** The profile data root (or the test override). */
  rootDir(): string {
    return this.rootDirOverride ?? getPaths().root
  }

  statePath(): string {
    return join(this.rootDir(), 'harness', 'harness-state.json')
  }

  /** Reads the current document, waiting for any in-flight write first. */
  async read(): Promise<HarnessKernelState> {
    const tail = stateChains.get(this.statePath())
    if (tail) await tail
    return this.load()
  }

  private async load(): Promise<HarnessKernelState> {
    let raw: string
    try {
      raw = await fs.readFile(this.statePath(), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return emptyHarnessKernelState()
      throw new HarnessKernelError(
        'STORAGE_FAILED',
        'Harness state cannot be read; the file was left unchanged.'
      )
    }
    return parseState(raw)
  }

  /**
   * Serialized read-modify-write. The callback receives the freshly loaded
   * document, may mutate it (or return a value), and the document is written
   * atomically only when the callback succeeds. Never call `read()` from
   * inside the callback: it would wait on this very operation.
   */
  async update<T>(fn: (state: HarnessKernelState) => T | Promise<T>): Promise<T> {
    return enqueueStateOp(this.statePath(), async () => {
      const state = await this.load()
      const value = await fn(state)
      await atomicWriteFile(this.statePath(), JSON.stringify(state, null, 2))
      return value
    })
  }
}

/* ── Checkpoint ledger (wall ⑤) ─────────────────────────────────────────── */

interface FileFacts {
  path: string
  sha256: string
  bytes: number
}

/** Walk a workspace, hashing every regular file (bounded by the caller).
 *  Symlinks are skipped: a photograph must never follow a link out of the
 *  workspace it is guarding. */
async function scanTree(root: string): Promise<FileFacts[]> {
  const facts: FileFacts[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(full)
      } else if (entry.isFile()) {
        const body = await fs.readFile(full)
        facts.push({
          path: relative(root, full).split(sep).join('/'),
          sha256: sha256Hex(body),
          bytes: body.byteLength
        })
      }
    }
  }
  await walk(root)
  return facts
}

export interface CheckpointLedgerOptions {
  state: HarnessStateStore
  /** Directory for manifests' bodies; defaults under the harness root. */
  rootDir?: string
  /** Retention for untouched checkpoints (default 14 days). */
  retentionMs?: number
  /** Runaway guards (defaults 20_000 files / 512 MiB). */
  maxFiles?: number
  maxBytes?: number
}

/**
 * Photographs a workspace before a consequential batch and rolls it back
 * file-by-file when the batch fails or a write escapes confinement.
 *
 * File bodies live under `<root>/bodies/<checkpointId>/<sha256>` (content
 * addressed, never edited), manifests live in the harness state document.
 * Rollback is all-or-nothing: every body is verified present before the
 * first file is copied, so a pruned store refuses instead of half-restoring.
 */
export class CheckpointLedger implements CheckpointPort {
  private readonly state: HarnessStateStore
  private readonly rootDirOverride?: string
  private readonly retentionMs: number
  private readonly maxFiles: number
  private readonly maxBytes: number

  constructor(opts: CheckpointLedgerOptions) {
    if (!opts?.state) {
      throw new HarnessKernelError('INVALID_INPUT', 'a checkpoint ledger needs a state store')
    }
    this.state = opts.state
    this.rootDirOverride = opts.rootDir
    this.retentionMs = opts.retentionMs ?? 14 * 24 * 3600_000
    this.maxFiles = opts.maxFiles ?? 20_000
    this.maxBytes = opts.maxBytes ?? 512 * 1024 * 1024
  }

  private root(): string {
    return this.rootDirOverride ?? join(this.state.rootDir(), 'harness', 'checkpoints')
  }

  private bodiesDir(checkpointId: string): string {
    return join(this.root(), 'bodies', checkpointId)
  }

  /** Photographs the workspace and lands the checkpoint manifest. */
  async create(input: {
    runId: string
    agentId: string
    workspaceId: string
    workspaceRoot: string
    reason: string
  }): Promise<{ id: string }> {
    let stat
    try {
      stat = await fs.stat(input.workspaceRoot)
    } catch {
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        `workspace root "${input.workspaceRoot}" does not exist`
      )
    }
    if (!stat.isDirectory()) {
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        `workspace root "${input.workspaceRoot}" is not a directory`
      )
    }
    const facts = await scanTree(input.workspaceRoot)
    if (facts.length > this.maxFiles) {
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        `workspace holds ${facts.length} files, above the ${this.maxFiles} checkpoint ceiling`
      )
    }
    const totalBytes = facts.reduce((sum, fact) => sum + fact.bytes, 0)
    if (totalBytes > this.maxBytes) {
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        `workspace weighs ${totalBytes} bytes, above the ${this.maxBytes} checkpoint ceiling`
      )
    }
    const id = newId('ckp')
    const bodies = this.bodiesDir(id)
    await fs.mkdir(bodies, { recursive: true })
    for (const fact of facts) {
      const bodyPath = join(bodies, fact.sha256)
      try {
        await fs.access(bodyPath)
      } catch {
        await fs.copyFile(join(input.workspaceRoot, ...fact.path.split('/')), bodyPath)
      }
    }
    const manifest: CheckpointManifest = {
      id,
      runId: input.runId,
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      workspaceRoot: input.workspaceRoot,
      createdAt: nowIso(),
      reason: input.reason.slice(0, 120),
      entries: facts.map((fact) => ({ path: fact.path, sha256: fact.sha256, bytes: fact.bytes })),
      restoredAt: null
    }
    await this.state.update((state) => {
      state.checkpoints.push(manifest)
    })
    return { id }
  }

  /** Rolls the workspace back to the photograph, file-by-file. */
  async restore(
    checkpointId: string,
    workspaceRoot?: string
  ): Promise<{ filesRestored: number; filesRemoved: number }> {
    const state = await this.state.read()
    const checkpoint = state.checkpoints.find((entry) => entry.id === checkpointId)
    if (!checkpoint) {
      throw new HarnessKernelError('CHECKPOINT_GONE', `checkpoint ${checkpointId} does not exist`)
    }
    if (checkpoint.restoredAt !== null) {
      throw new HarnessKernelError(
        'CHECKPOINT_GONE',
        'checkpoint was already restored (double rollback)'
      )
    }
    const root = workspaceRoot ?? checkpoint.workspaceRoot
    if (!root) {
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        'a rollback needs the workspace root the checkpoint was taken from'
      )
    }
    const bodies = this.bodiesDir(checkpoint.id)
    // All-or-nothing: verify every body before touching the workspace.
    for (const entry of checkpoint.entries) {
      try {
        await fs.access(join(bodies, entry.sha256))
      } catch {
        throw new HarnessKernelError(
          'CHECKPOINT_GONE',
          `checkpoint body for "${entry.path}" is missing — the store was pruned underneath the rollback`
        )
      }
    }
    let filesRestored = 0
    for (const entry of checkpoint.entries) {
      const target = join(root, ...entry.path.split('/'))
      await fs.mkdir(dirname(target), { recursive: true })
      await fs.copyFile(join(bodies, entry.sha256), target)
      filesRestored += 1
    }
    const manifestPaths = new Set(checkpoint.entries.map((entry) => entry.path))
    let filesRemoved = 0
    for (const fact of await scanTree(root)) {
      if (!manifestPaths.has(fact.path)) {
        await fs.rm(join(root, ...fact.path.split('/')), { force: true })
        filesRemoved += 1
      }
    }
    await this.state.update((state) => {
      state.checkpoints = state.checkpoints.map((entry) =>
        entry.id === checkpoint.id ? { ...entry, restoredAt: nowIso() } : entry
      )
    })
    return { filesRestored, filesRemoved }
  }

  /** All persisted manifests (the rewind timeline's source). */
  async list(): Promise<CheckpointManifest[]> {
    return (await this.state.read()).checkpoints.map((entry) => ({
      ...entry,
      entries: entry.entries.map((item) => ({ ...item }))
    }))
  }

  /** The newest un-restored checkpoint guarding a run, when one exists. */
  async latestForRun(runId: string): Promise<CheckpointManifest | null> {
    const all = (await this.list()).filter(
      (entry) => entry.runId === runId && entry.restoredAt === null
    )
    if (all.length === 0) return null
    return all.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
  }

  /** Retires one checkpoint (bodies removed, manifest kept for audit). */
  async retire(checkpointId: string): Promise<void> {
    const state = await this.state.read()
    if (!state.checkpoints.some((entry) => entry.id === checkpointId)) {
      throw new HarnessKernelError('CHECKPOINT_GONE', `checkpoint ${checkpointId} does not exist`)
    }
    await fs.rm(this.bodiesDir(checkpointId), { recursive: true, force: true })
    await this.state.update((next) => {
      next.checkpoints = next.checkpoints.filter((entry) => entry.id !== checkpointId)
    })
  }

  /** Retires every checkpoint older than the retention window. */
  async sweep(nowMs = Date.now()): Promise<number> {
    const cutoff = nowMs - this.retentionMs
    const old = (await this.list()).filter((entry) => Date.parse(entry.createdAt) < cutoff)
    for (const checkpoint of old) await this.retire(checkpoint.id)
    return old.length
  }
}

/* ── Kernel options ────────────────────────────────────────────────────── */

export interface HarnessKernelOptions {
  /** Data root (tests). Omit to resolve through getPaths() lazily. */
  rootDir?: string
  /** Wall ①: the policy port (wire the Policy Gateway through policyPortFromGateway). */
  policy: PolicyPort
  /** Wall ②: defaults to the built-in boundary scanner. */
  hazard?: HazardPort
  /** The capability authority (minting/attenuation). Defaults to a fresh one. */
  capabilityAuthority?: CapabilityAuthority
  /** Wall ④: defaults to the capability authority. */
  capabilityPort?: CapabilityPort
  /** Wall ⑤: defaults to the file-backed checkpoint ledger. */
  checkpoints?: CheckpointPort
  /**
   * Post-write verification (wall ⑥'s TOCTOU close). Defaults to the real
   * confinement check; tests inject a thrower to exercise the rollback path.
   */
  verifyWrite?: (context: HarnessedContext, resolvedPath: string) => void
  /** Registered custom caveat predicates (when the default authority is used). */
  predicates?: Record<string, CustomCaveatPredicate>
  /** Rate limits: calls per agent per tool per second (default 2). */
  ratePerToolPerSecond?: number
  /** Rate-limiter burst capacity (default 30). */
  rateBurst?: number
  /** Rate-limiter clock (tests). */
  now?: () => number
  /** Private hosts the company may reach. */
  allowedPrivateHosts?: string[]
  /** Checkpoint guards (see CheckpointLedgerOptions). */
  checkpointRetentionMs?: number
  maxCheckpointFiles?: number
  maxCheckpointBytes?: number
}

/* ── The kernel ────────────────────────────────────────────────────────── */

export class HarnessKernel {
  private readonly state: HarnessStateStore
  private readonly policy: PolicyPort
  private readonly hazard: HazardPort
  private readonly authority: CapabilityAuthority
  private readonly capabilities: CapabilityPort
  private readonly checkpoints: CheckpointPort
  private readonly verifyWrite: (context: HarnessedContext, resolvedPath: string) => void
  private readonly limiter: TokenBucketLimiter
  private readonly acts: HarnessReceipt[] = []

  constructor(opts: HarnessKernelOptions) {
    if (!opts?.policy || typeof opts.policy.check !== 'function') {
      throw new HarnessKernelError('INVALID_INPUT', 'a policy port with check() is required')
    }
    this.state = new HarnessStateStore(opts.rootDir)
    this.policy = opts.policy
    this.hazard = opts.hazard ?? new HazardScanner(opts.allowedPrivateHosts ?? [])
    this.authority =
      opts.capabilityAuthority ??
      new CapabilityAuthority({ predicates: opts.predicates })
    this.capabilities = opts.capabilityPort ?? this.authority
    this.checkpoints =
      opts.checkpoints ??
      new CheckpointLedger({
        state: this.state,
        ...(opts.checkpointRetentionMs !== undefined
          ? { retentionMs: opts.checkpointRetentionMs }
          : {}),
        ...(opts.maxCheckpointFiles !== undefined ? { maxFiles: opts.maxCheckpointFiles } : {}),
        ...(opts.maxCheckpointBytes !== undefined ? { maxBytes: opts.maxCheckpointBytes } : {})
      })
    this.verifyWrite =
      opts.verifyWrite ??
      ((context, resolvedPath) => assertWriteLanded(context.confinement, resolvedPath))
    this.limiter = new TokenBucketLimiter({
      capacity: opts.rateBurst ?? 30,
      refillPerSecond: opts.ratePerToolPerSecond ?? 2,
      ...(opts.now !== undefined ? { now: opts.now } : {})
    })
  }

  /** The capability authority (mint/attenuate for spawners). */
  get capabilityAuthority(): CapabilityAuthority {
    return this.authority
  }

  /** The checkpoint wall (list/sweep when the default ledger is wired). */
  get checkpointPort(): CheckpointPort {
    return this.checkpoints
  }

  /** Sweeps expired checkpoints when the checkpoint port supports it. */
  async sweepCheckpoints(nowMs?: number): Promise<number> {
    const sweep = this.checkpoints.sweep
    if (typeof sweep !== 'function') return 0
    return nowMs === undefined
      ? sweep.call(this.checkpoints)
      : sweep.call(this.checkpoints, nowMs)
  }

  /** The persisted hazard reports (the security inbox's data source). */
  async hazardReports(): Promise<HazardReport[]> {
    return (await this.state.read()).hazardReports
  }

  /** The persisted checkpoint manifests (the rewind timeline's source). */
  async checkpointList(): Promise<CheckpointManifest[]> {
    return (await this.state.read()).checkpoints
  }

  /** The newest receipts, oldest first (bounded by `limit`). */
  async receipts(limit = 100): Promise<HarnessReceipt[]> {
    const bounded = Math.min(1000, Math.max(1, Math.floor(limit) || 100))
    return (await this.state.read()).receipts.slice(-bounded)
  }

  /** The in-memory act log of this process, newest last (bounded to 500). */
  actLog(): readonly HarnessReceipt[] {
    return this.acts.slice(-ACT_LOG_LIMIT)
  }

  /**
   * Re-walks the receipt chain. `brokenAt` is the seq of the first receipt
   * whose link or hash does not check out. Never throws on tampered data.
   */
  async verifyReceipts(): Promise<{ ok: boolean; brokenAt?: number; count: number }> {
    const state = await this.state.read()
    const receipts = state.receipts
    if (receipts.length > 0 && state.receiptBaseHash && receipts[0].prevHash !== state.receiptBaseHash) {
      return { ok: false, brokenAt: receipts[0].seq, count: receipts.length }
    }
    for (let index = 0; index < receipts.length; index += 1) {
      const receipt = receipts[index]
      const { hash, ...withoutHash } = receipt
      if (index > 0 && receipt.seq !== receipts[index - 1].seq + 1) {
        return { ok: false, brokenAt: receipt.seq, count: receipts.length }
      }
      if (index > 0 && receipt.prevHash !== receipts[index - 1].hash) {
        return { ok: false, brokenAt: receipt.seq, count: receipts.length }
      }
      if (sha256Hex(receipt.prevHash + stableJson(withoutHash)) !== hash) {
        return { ok: false, brokenAt: receipt.seq, count: receipts.length }
      }
    }
    return { ok: true, count: receipts.length }
  }

  /**
   * Runs one call through the seven walls. Never throws for policy reasons:
   * a refusal is a `blocked` outcome (or an `ask`), so the turn engine can
   * hand it to the model as a tool result. Throws only for genuine
   * infrastructure faults (an unrestorable checkpoint, storage failure) and
   * for an executor that itself threw (after any rollback).
   */
  async run(
    call: HarnessedCall,
    context: HarnessedContext,
    executor: HarnessedExecutor
  ): Promise<HarnessedOutcome> {
    if (!call || typeof call.callId !== 'string' || !call.callId) {
      throw new HarnessKernelError('INVALID_INPUT', 'a harnessed call needs a callId')
    }
    if (!executor || typeof executor.execute !== 'function') {
      throw new HarnessKernelError('INVALID_INPUT', 'a harnessed executor with execute() is required')
    }
    const reports: HazardReport[] = []

    // ① policy.
    let verdict: PolicyVerdict
    try {
      verdict = await this.policy.check(call, context)
    } catch (error) {
      return this.blocked(call, context, 'policy', `policy evaluation failed: ${messageOf(error)}`, 0, reports)
    }
    if (verdict.effect === 'deny') {
      return this.blocked(call, context, 'policy', `policy deny (${verdict.reason})`, 0, reports)
    }
    if (verdict.effect !== 'allow' && verdict.effect !== 'ask') {
      return this.blocked(call, context, 'policy', 'policy returned an unknown verdict', 0, reports)
    }

    // ② hazard on every input surface, then confinement of paths and spawns.
    const outbound = await this.scanned({
      surface: 'outbound',
      text: stableJson(call.args),
      runId: context.runId,
      agentId: context.agentId,
      tool: call.tool
    })
    reports.push(outbound.report)
    if (outbound.report.verdict === 'block') {
      return this.blocked(call, context, 'hazard', firstEvidence(outbound.report), outbound.report.findings.length, reports)
    }
    for (const line of call.shellLines ?? []) {
      const shellScan = await this.scanned({
        surface: 'shell',
        text: line,
        runId: context.runId,
        agentId: context.agentId,
        tool: call.tool
      })
      reports.push(shellScan.report)
      if (shellScan.report.verdict === 'block') {
        return this.blocked(call, context, 'hazard', firstEvidence(shellScan.report), shellScan.report.findings.length, reports)
      }
      try {
        assertSpawnAllowed(context.confinement, line)
      } catch (error) {
        return this.blocked(call, context, 'confinement', messageOf(error), 0, reports)
      }
    }
    for (const target of call.netTargets ?? []) {
      const netScan = await this.scanned({
        surface: 'net',
        text: target,
        runId: context.runId,
        agentId: context.agentId,
        tool: call.tool
      })
      reports.push(netScan.report)
      if (netScan.report.verdict === 'block') {
        return this.blocked(call, context, 'hazard', firstEvidence(netScan.report), netScan.report.findings.length, reports)
      }
    }
    const resolvedPaths: Record<string, string> = {}
    for (const path of call.paths) {
      const pathScan = await this.scanned({
        surface: 'fs_write',
        text: path,
        runId: context.runId,
        agentId: context.agentId,
        tool: call.tool
      })
      reports.push(pathScan.report)
      if (pathScan.report.verdict === 'block') {
        return this.blocked(call, context, 'hazard', firstEvidence(pathScan.report), pathScan.report.findings.length, reports)
      }
      try {
        resolvedPaths[path] = assertPathAllowed(
          context.confinement,
          path,
          call.risk === 'read' ? 'read' : 'write'
        )
      } catch (error) {
        return this.blocked(call, context, 'confinement', messageOf(error), 0, reports)
      }
    }
    const resolvedCall: HarnessedCall = {
      ...call,
      args: { ...call.args, __resolvedPaths: { ...resolvedPaths } }
    }

    // ③ rate: one bucket per agent × tool.
    const take = this.limiter.take(`${context.agentId}:${call.tool}`)
    if (!take.allowed) {
      return this.blocked(
        call,
        context,
        'rate',
        `rate limit exceeded for this tool (retry in ${Math.ceil(take.retryAfterMs / 1000)}s)`,
        0,
        reports
      )
    }

    // ④ capability: verify, check every caveat, consume one use.
    let capability = context.capability
    if (!capability) {
      const mintRoot = this.capabilities.mintRoot
      if (typeof mintRoot !== 'function') {
        return this.blocked(
          call,
          context,
          'capability',
          'no capability ticket was presented and the capability port cannot mint one',
          0,
          reports
        )
      }
      capability = await mintRoot.call(this.capabilities, {
        agentId: context.agentId,
        scope: call.tool,
        runId: context.runId
      })
    }
    let capabilityOutcome: CapabilityVerdict
    try {
      capabilityOutcome = await this.capabilities.checkAndConsume(capability, {
        tool: call.tool,
        scope: call.tool,
        paths: Object.values(resolvedPaths),
        costMicros: 0,
        runId: context.runId,
        args: call.args
      })
    } catch (error) {
      return this.blocked(call, context, 'capability', messageOf(error), 0, reports)
    }
    if (!capabilityOutcome.ok) {
      return this.blocked(call, context, 'capability', capabilityOutcome.reason, 0, reports)
    }
    if (verdict.effect === 'ask') {
      const receipt = await this.record(call, context, 'asked', 'policy', 0, verdict.reason, reports)
      return {
        kind: 'ask',
        callId: call.callId,
        reason: verdict.reason,
        ...(verdict.approval !== undefined ? { approval: verdict.approval } : {}),
        receiptId: receipt.id
      }
    }

    // ⑤ checkpoint: only a consequential batch with a workspace.
    const workspaceRoot = context.workspaceRoot
    const consequential =
      (call.risk === 'write' || call.risk === 'destructive') &&
      call.paths.length > 0 &&
      workspaceRoot !== null
    let checkpointId: string | undefined
    if (consequential && workspaceRoot !== null) {
      try {
        const checkpoint = await this.checkpoints.create({
          runId: context.runId,
          agentId: context.agentId,
          workspaceId: context.workspaceId ?? 'unprovisioned',
          workspaceRoot,
          reason: `${call.risk} batch via ${call.tool}`
        })
        checkpointId = checkpoint.id
      } catch (error) {
        return this.blocked(call, context, 'checkpoint', `checkpoint refused: ${messageOf(error)}`, 0, reports)
      }
    }

    // ⑥ execute through the port, never around it.
    let result: HarnessedResult
    try {
      result = await executor.execute(resolvedCall, context)
    } catch (error) {
      if (checkpointId !== undefined) {
        await this.restoreOrFault(checkpointId, error, call, context, reports)
      }
      await this.record(call, context, 'rolled_back', 'executor', 0, messageOf(error), reports, checkpointId)
      throw error
    }

    // Post-write verification: every write must have landed in bounds.
    if (consequential && checkpointId !== undefined) {
      for (const resolved of Object.values(resolvedPaths)) {
        try {
          this.verifyWrite(context, resolved)
        } catch (error) {
          await this.restoreOrFault(checkpointId, error, call, context, reports)
          const receipt = await this.record(
            call,
            context,
            'rolled_back',
            'confinement',
            1,
            messageOf(error),
            reports,
            checkpointId
          )
          return {
            kind: 'blocked',
            callId: call.callId,
            by: 'confinement',
            reason: 'a write escaped its writable root — the workspace was rolled back',
            findings: 1,
            receiptId: receipt.id
          }
        }
      }
    }

    // ⑦ seal: the model-bound scan, then the receipt.
    const outputScan = await this.scanned({
      surface: 'model_bound',
      text: typeof result?.outputText === 'string' ? result.outputText : '',
      runId: context.runId,
      agentId: context.agentId,
      tool: call.tool
    })
    reports.push(outputScan.report)
    if (outputScan.report.verdict === 'block') {
      const receipt = await this.record(
        call,
        context,
        'blocked',
        'hazard',
        outputScan.report.findings.length,
        firstEvidence(outputScan.report),
        reports,
        checkpointId
      )
      return {
        kind: 'blocked',
        callId: call.callId,
        by: 'hazard',
        reason: firstEvidence(outputScan.report),
        findings: outputScan.report.findings.length,
        receiptId: receipt.id
      }
    }
    const safeResult: HarnessedResult = { ...result, outputText: outputScan.redactedText }
    const receipt = await this.record(
      call,
      context,
      outputScan.report.verdict === 'redact' ? 'redacted' : 'allowed',
      'none',
      outputScan.report.findings.length,
      undefined,
      reports,
      checkpointId
    )
    return {
      kind: 'allowed',
      callId: call.callId,
      findings: outputScan.report.findings.length,
      redactedText: outputScan.redactedText,
      result: safeResult,
      receiptId: receipt.id
    }
  }

  /** Runs the hazard port, failing closed when it throws. */
  private async scanned(input: HazardScanInput): Promise<HazardScanOutcome> {
    try {
      return await this.hazard.scan(input)
    } catch (error) {
      const fallback = new HazardScanner().scan({
        ...input,
        text: ''
      })
      return {
        report: {
          ...fallback.report,
          verdict: 'block',
          findings: [
            {
              kind: 'injected_instruction',
              surface: input.surface,
              evidence: `hazard scanner failed closed: ${messageOf(error)}`,
              severity: 1,
              verdict: 'block',
              redactions: []
            }
          ]
        },
        redactedText: ''
      }
    }
  }

  /** Restores a checkpoint, or throws a fault naming both failures. */
  private async restoreOrFault(
    checkpointId: string,
    cause: unknown,
    call: HarnessedCall,
    context: HarnessedContext,
    reports: HazardReport[]
  ): Promise<void> {
    try {
      await this.checkpoints.restore(checkpointId)
    } catch (restoreError) {
      await this.record(
        call,
        context,
        'failed',
        'checkpoint',
        0,
        `act failed (${messageOf(cause)}) and the checkpoint could not be restored (${messageOf(restoreError)})`,
        reports,
        checkpointId
      )
      throw new HarnessKernelError(
        'CHECKPOINT_FAILED',
        `the act failed (${messageOf(cause)}) and the workspace could not be rolled back (${messageOf(restoreError)})`
      )
    }
  }

  private async blocked(
    call: HarnessedCall,
    context: HarnessedContext,
    by: HarnessWall,
    reason: string,
    findings: number,
    reports: HazardReport[]
  ): Promise<HarnessedOutcome> {
    const receipt = await this.record(call, context, 'blocked', by, findings, reason, reports)
    return { kind: 'blocked', callId: call.callId, by, reason, findings, receiptId: receipt.id }
  }

  /** Seals one receipt into the hash chain and appends it to the act log. */
  private async record(
    call: HarnessedCall,
    context: HarnessedContext,
    outcome: HarnessReceipt['outcome'],
    wall: HarnessReceipt['wall'],
    findings: number,
    reason: string | undefined,
    reports: HazardReport[],
    checkpointId?: string
  ): Promise<HarnessReceipt> {
    await this.persistReports(reports)
    const receipt = await this.state.update((state) => {
      const seq = state.receiptSeq + 1
      const prevHash =
        state.receipts.length > 0
          ? state.receipts[state.receipts.length - 1].hash
          : state.receiptBaseHash
      const base: Omit<HarnessReceipt, 'hash'> = {
        id: newId('hrc'),
        seq,
        callId: call.callId,
        runId: context.runId,
        agentId: context.agentId,
        tool: call.tool,
        risk: call.risk,
        wall,
        outcome,
        findings,
        ...(checkpointId !== undefined ? { checkpointId } : {}),
        ...(reason !== undefined ? { reason } : {}),
        at: nowIso(),
        prevHash
      }
      const sealed: HarnessReceipt = { ...base, hash: sha256Hex(prevHash + stableJson(base)) }
      state.receipts.push(sealed)
      state.receiptSeq = seq
      if (state.receipts.length > RECEIPT_LIMIT) {
        const drop = state.receipts.length - (RECEIPT_LIMIT - RECEIPT_TRIM_BATCH)
        const removed = state.receipts.splice(0, drop)
        const lastRemoved = removed[removed.length - 1]
        if (lastRemoved) state.receiptBaseHash = lastRemoved.hash
      }
      return sealed
    })
    this.acts.push(receipt)
    if (this.acts.length > ACT_LOG_LIMIT) this.acts.splice(0, this.acts.length - ACT_LOG_LIMIT)
    return receipt
  }

  /** Persists meaningful hazard reports, deduped and bounded. */
  private async persistReports(reports: HazardReport[]): Promise<void> {
    const meaningful = reports.filter((report) => report.findings.length > 0)
    if (meaningful.length === 0) return
    await this.state.update((state) => {
      const seen = new Set(state.hazardReports.map((report) => report.id))
      for (const report of meaningful) {
        if (seen.has(report.id)) continue
        seen.add(report.id)
        state.hazardReports.push(report)
      }
      if (state.hazardReports.length > HAZARD_REPORT_LIMIT) {
        state.hazardReports.splice(0, state.hazardReports.length - HAZARD_REPORT_LIMIT)
      }
    })
  }
}

/* ── Small helpers ─────────────────────────────────────────────────────── */

function firstEvidence(report: HazardReport): string {
  return report.findings[0]?.evidence ?? 'hazard scanner refused this act'
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message || error.name
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
}
