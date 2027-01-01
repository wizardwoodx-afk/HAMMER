/**
 * Real engine bindings for the RSIRALS ↔ proactive bridge.
 *
 * The bridge (`rsiralsProactive.ts`) speaks two structural loop ports. This
 * module is the one place that binds them to the RSIRALS engine under
 * `src/main/selfimpulse/rsirals/src/`:
 *
 *   - reflect → `l1/index.ts`: `L1Loop` over `L1Engine`, fed with the measured
 *     outcome episodes the substrate already recorded;
 *   - evolve  → `l4/index.ts`: `EvolutionLoop` behind the `HumanApprovalGate`,
 *     whose `ApprovalGate` port resolves the proactive initiative's recorded
 *     human approval id.
 *
 * Ports this tree cannot satisfy are typed failures that name the port, never
 * a silent success:
 *
 *   - model-client: no model client is adapted to the engine's ModelClient
 *     ports here. L1 therefore runs its documented offline heuristic
 *     reflector (no model work is claimed); L4 refuses to propose a patch.
 *   - benchmark-executor: no harness runner or frozen benchmark suite exists
 *     in this tree, so L4 cannot evaluate a variant; an accepted outcome with
 *     no suite registered is refused rather than reported as success.
 *
 * Ports that ARE satisfied for real:
 *
 *   - embeddings: deterministic hashing embeddings (the engine's own offline
 *     embedder) — stable, but not a semantic model;
 *   - L1 stores: JSONL episode/skill/reflection/memory/replay stores under the
 *     profile root;
 *   - harness source store: the engine's isolated in-memory working-copy
 *     adapter (only the archive is durable);
 *   - audit log: the L4 tamper-evident chain, mirrored entry by entry into the
 *     app's signed runtime audit ledger;
 *   - HITL: the proactive approval id is the L4 gate's approval.
 */
import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { RuntimeAuditEvent, RuntimeAuditOutcome } from '@shared/audit'
import { atomicWriteFile } from '../atomic'
import { EventBus } from '../selfimpulse/rsirals/src/core/eventbus/bus.js'
import type { Approval } from '../selfimpulse/rsirals/src/core/types/audit.js'
import {
  JsonlEpisodeStore,
  JsonlLongTermStore,
  JsonlReflectionStore,
  JsonlReplayStore,
  JsonlSkillStore,
  L1Engine,
  L1Loop,
  parseEpisodeRecord,
  type EpisodeRecord,
  type EpisodeStore
} from '../selfimpulse/rsirals/src/l1/index.js'
import {
  ArchiveInsertionPolicy,
  CheckpointStore,
  EvolutionLoop,
  FrozenBenchmarkRegistry,
  HumanApprovalGate,
  PatchApplier,
  PatchProposer,
  RegressionGate,
  ScoreAggregator,
  TamperEvidentLog,
  VariantArchive,
  parseL4Config,
  type AppendInput,
  type ApprovalGate as L4ApprovalGate,
  type BenchmarkExecutor,
  type ModelClient as L4ModelClient,
  type TamperEvidentEntry
} from '../selfimpulse/rsirals/src/l4/index.js'
import { MemSourceStore } from '../selfimpulse/rsirals/src/agent/adapters-l4.js'
import { defaultHarness, harnessToFiles } from '../selfimpulse/rsirals/src/agent/harness/index.js'
import { HashingEmbedder } from '../selfimpulse/rsirals/src/infra/model-clients/embedding.js'
import type {
  EvolutionProposalPort,
  ReflectionCyclePort,
  RsiralsEvolutionInput,
  RsiralsLoopOutcome,
  RsiralsReflectionInput
} from './rsiralsProactive'

/* ── Unavailable ports ─────────────────────────────────────────────────── */

/** The engine ports this tree cannot satisfy (each one fails by name). */
export type RsiralsUnavailablePort = 'model-client' | 'benchmark-executor'

/** A dependency the bridge needs but the tree cannot provide. */
export class RsiralsBindingUnavailableError extends Error {
  readonly code = 'rsirals/binding-unavailable'

  constructor(
    readonly port: RsiralsUnavailablePort,
    detail: string
  ) {
    super(`RSIRALS ${port} is unavailable: ${detail}`)
    this.name = 'RsiralsBindingUnavailableError'
  }
}

/** The loop itself stopped without producing a usable outcome. */
export class RsiralsLoopFailureError extends Error {
  readonly code = 'rsirals/loop-failed'

  constructor(
    readonly reason: 'budget-exhausted' | 'aborted',
    detail: string
  ) {
    super(`RSIRALS L4 loop ${reason}: ${detail}`)
    this.name = 'RsiralsLoopFailureError'
  }
}

function reportUnavailable(
  hook: ((port: RsiralsUnavailablePort, reason: string) => void) | undefined,
  port: RsiralsUnavailablePort,
  reason: string
): void {
  if (hook) hook(port, reason)
  else console.warn(`[rsirals-proactive] ${port} unavailable: ${reason}`)
}

/**
 * The profile layout both bindings share, exported so the status surface and
 * tests can find the durable pieces without guessing paths.
 */
export function rsiralsBindingPaths(rootDir: string): {
  l1Dir: string
  l4Dir: string
  l4SigningSecret: string
  l4ArchiveDir: string
  l4BlobDir: string
  l4AuditLog: string
  l4Checkpoints: string
} {
  const l4Dir = join(rootDir, 'rsirals', 'l4')
  return {
    l1Dir: join(rootDir, 'rsirals', 'l1'),
    l4Dir,
    l4SigningSecret: join(l4Dir, 'signing-secret'),
    l4ArchiveDir: join(l4Dir, 'archive'),
    l4BlobDir: join(l4Dir, 'blobs'),
    l4AuditLog: join(l4Dir, 'l4-log.jsonl'),
    l4Checkpoints: join(l4Dir, 'checkpoint.jsonl')
  }
}

/* ── L1 binding: the reflection cycle ──────────────────────────────────── */

/**
 * The shape the L1 cycle consumes: one measured outcome episode from the
 * substrate's evolution record (structural, so the evolve store's `Episode`
 * satisfies it without this module importing that store at runtime).
 */
export interface RsiralsOutcomeEpisode {
  id: string
  episodeId: string
  kind: string
  groundTruth: 'success' | 'failure' | 'divergence'
  subject: string
  evidence: string
  at: number
}

/**
 * Maps one measured outcome episode onto a schema-valid L1 episode. The
 * mapping is lossless where it matters: ground truth becomes the outcome and
 * reward, the subject becomes the task input, the evidence becomes the
 * observed output and the single observation step.
 */
export function l1EpisodeFromOutcome(episode: RsiralsOutcomeEpisode): EpisodeRecord {
  const at = new Date(Number.isFinite(episode.at) ? episode.at : Date.now()).toISOString()
  const outcome =
    episode.groundTruth === 'success' ? 'success' : episode.groundTruth === 'failure' ? 'failure' : 'partial'
  return parseEpisodeRecord({
    id: `rsirals-outcome:${episode.id}`,
    runId: `rsirals-outcome:${episode.episodeId}`,
    taskType: `rsirals-outcome:${episode.kind}`,
    taskInput: episode.subject,
    taskOutput: episode.evidence,
    outcome,
    reward: outcome === 'success' ? 1 : outcome === 'failure' ? 0 : 0.5,
    steps: [
      {
        index: 0,
        kind: 'observation',
        content: episode.evidence,
        verdict: 'ok',
        tokensIn: 0,
        tokensOut: 0,
        latencyMs: 0,
        startedAt: at
      }
    ],
    totalTokensIn: 0,
    totalTokensOut: 0,
    durationMs: 0,
    startedAt: at,
    endedAt: at,
    tags: ['rsirals-outcome', episode.kind],
    lifecycle: 'live',
    schemaVersion: 1
  })
}

export interface L1ReflectionBindingOptions {
  /** Profile root; the L1 stores live under `<root>/rsirals/l1`. */
  rootDir: string
  /**
   * Source of measured episodes to reflect on. Defaults to the RSIRALS
   * evolution record under the profile root (resolved lazily).
   */
  episodes?: () => Promise<readonly RsiralsOutcomeEpisode[]>
  /** L1 lifecycle events (default: only `l1.error` is logged). */
  onEvent?: (type: string, payload: unknown) => void
  /** Called once per port that cannot be satisfied, with the reason. */
  onUnavailable?: (port: RsiralsUnavailablePort, reason: string) => void
  /** Episodes per cycle (default 16; the rest stay pending). */
  batchSize?: number
}

interface L1World {
  loop: L1Loop
  episodes: EpisodeStore
}

/**
 * Binds the bridge's `reflect` port to the real L1 engine. The engine runs in
 * its documented offline mode: no model client exists in this tree, so
 * reflection, skill extraction and memory writes use the engine's heuristics.
 * Embeddings are the engine's deterministic hashing embedder.
 */
export function createL1ReflectionPort(options: L1ReflectionBindingOptions): ReflectionCyclePort {
  let world: L1World | null = null
  const ensureWorld = (): L1World => (world ??= buildL1World(options))

  reportUnavailable(
    options.onUnavailable,
    'model-client',
    'no model client is adapted here; L1 runs its offline heuristic reflector'
  )

  return {
    async run(input: RsiralsReflectionInput): Promise<RsiralsLoopOutcome> {
      const { loop, episodes } = ensureWorld()
      const source = await (options.episodes ?? loadSubstrateEpisodes)()
      const pending: EpisodeRecord[] = []
      for (const episode of source) {
        const record = l1EpisodeFromOutcome(episode)
        if (await episodes.find(record.id)) continue
        pending.push(record)
      }
      const report = await loop.processBatch(pending)
      const deferred = pending.length - report.processed
      const parts = [
        `L1 reflection${input.focus ? ` on "${input.focus}"` : ''} (offline heuristic reflector)`,
        `${report.processed} episode(s) processed`,
        `${report.skillsCreated} skill(s) created`,
        `${report.memoriesWritten} memory write(s)`
      ]
      if (report.failed > 0) parts.push(`${report.failed} failed`)
      if (deferred > 0) parts.push(`${deferred} deferred to the next cycle`)
      parts.push(`${source.length - pending.length} already reflected`)
      return { summary: `${parts.join('; ')}.` }
    }
  }
}

function buildL1World(options: L1ReflectionBindingOptions): L1World {
  const dir = rsiralsBindingPaths(options.rootDir).l1Dir
  const embedder = new HashingEmbedder({ dim: 128 })
  const embeddings = {
    async embed(texts: string[], signal?: AbortSignal) {
      signal?.throwIfAborted()
      try {
        return { ok: true as const, value: embedder.embed(texts) }
      } catch (error) {
        return { ok: false as const, error }
      }
    }
  }
  const onEvent =
    options.onEvent ??
    ((type: string, payload: unknown) => {
      if (type === 'l1.error') console.warn('[rsirals-proactive] L1 error:', payload)
    })
  const bus = { emit: (type: string, payload: unknown) => onEvent(type, payload) }
  const episodes = new JsonlEpisodeStore(join(dir, 'episodes.jsonl'))
  const engine = new L1Engine(
    null,
    embeddings,
    {
      episodes,
      skills: new JsonlSkillStore(join(dir, 'skills.jsonl')),
      reflections: new JsonlReflectionStore(join(dir, 'reflections.jsonl')),
      memory: new JsonlLongTermStore(join(dir, 'memory.jsonl')),
      replay: new JsonlReplayStore(join(dir, 'replay.jsonl'))
    },
    bus,
    {
      offline: true,
      /* No time-based schedules: the proactive initiative is the trigger, so
         the loop must not leave a timer (or a second trigger source) behind. */
      scheduler: { schedules: [] },
      consolidationEvery: 0,
      compactionThreshold: 0
    }
  )
  const loop = new L1Loop(engine, bus, { batchSize: options.batchSize ?? 16, periodicEvery: 0 })
  return { loop, episodes }
}

/** The substrate's own measured episodes, read lazily from the profile. */
async function loadSubstrateEpisodes(): Promise<readonly RsiralsOutcomeEpisode[]> {
  const { loadEvolutionRecord } = await import('../selfimpulse/rsirals/evolve/evolutionStore')
  return (await loadEvolutionRecord()).episodes
}

/* ── L4 binding: the HITL approval ─────────────────────────────────────── */

/**
 * The L4 `ApprovalGate` port backed by the proactive initiative's recorded
 * human approval. The approval itself was decided elsewhere (the approval
 * broker); the initiative ledger only records its id after a person approved,
 * so resolving that id is the whole mapping.
 */
export function proactiveApprovalGate(
  approvalId: string,
  context: { initiativeId: string }
): L4ApprovalGate {
  if (!approvalId.trim()) throw new Error('a proactive approval id is required')
  let last: Approval | null = null

  const view = (
    traceId: string,
    subject: Approval['subject'],
    reason: string,
    now: number,
    timeoutMs: number
  ): Approval => ({
    id: approvalId,
    traceId: traceId || `proactive-${context.initiativeId}`,
    subject,
    reason,
    status: 'approved',
    requestedAt: now,
    expiresAt: now + Math.max(0, timeoutMs),
    resolvedAt: now,
    decidedBy: 'proactive-initiative',
    rationale: `Human approval ${approvalId} was recorded on proactive initiative ${context.initiativeId} before dispatch.`
  })

  const fallback = (): Approval =>
    view(
      `proactive-${context.initiativeId}`,
      { kind: 'other', refId: approvalId, summary: `Proactive initiative ${context.initiativeId}`, risk: 'high' },
      'recorded proactive approval',
      Date.now(),
      0
    )

  return {
    async request(input) {
      last = view(input.traceId, input.subject, input.reason, input.now, input.timeoutMs)
      return last
    },
    async get(id) {
      if (id !== approvalId) return null
      return last ?? fallback()
    },
    async awaitDecision(id, signal) {
      signal?.throwIfAborted()
      if (id !== approvalId) {
        throw new Error(`no recorded human approval '${id}' belongs to this proactive dispatch`)
      }
      return last ?? fallback()
    }
  }
}

/* ── L4 binding: the evolution proposal ───────────────────────────────── */

/** One L4 audit entry mirrored into the app's audit chain. */
export type RsiralsAuditMirror = (entry: TamperEvidentEntry) => void | Promise<void>

/**
 * Maps one L4 tamper-log entry onto the runtime audit vocabulary. Only the
 * entry's own metadata and primitive payload are carried - never harness
 * source text.
 */
export function runtimeAuditEventForL4(entry: TamperEvidentEntry): RuntimeAuditEvent {
  const passed = entry.payload.passed === true
  const accepted = entry.payload.status === 'accepted'
  let outcome: RuntimeAuditOutcome = 'info'
  switch (entry.kind) {
    case 'variant-inserted':
    case 'variant-status':
      outcome = accepted ? 'ok' : 'denied'
      break
    case 'patch-rejected':
      outcome = 'denied'
      break
    case 'patch-applied':
    case 'rollback-executed':
      outcome = 'ok'
      break
    case 'gate-decision':
      outcome = passed ? 'ok' : 'denied'
      break
    case 'approval-requested':
      outcome = 'requested'
      break
    case 'approval-resolved':
      outcome = passed ? 'approved' : 'denied'
      break
    case 'budget-exhausted':
      outcome = 'blocked'
      break
    default:
      outcome = 'info'
  }
  return {
    actor: 'system',
    actorId: 'rsirals.l4',
    action: `rsirals.l4.${entry.kind}`,
    outcome,
    target: String(entry.payload.variantId ?? entry.payload.patchId ?? entry.traceId),
    detail: `${entry.traceId} · seq ${entry.seq}`,
    metadata: {
      kind: entry.kind,
      traceId: entry.traceId,
      seq: entry.seq,
      hash: entry.hash,
      at: entry.timestamp,
      ...entry.payload
    }
  }
}

/** The production mirror: the app's signed runtime audit ledger. */
export const runtimeAuditMirror: RsiralsAuditMirror = async (entry) => {
  const { runtimeAudit } = await import('../audit/runtime')
  await runtimeAudit.record(runtimeAuditEventForL4(entry))
}

/**
 * The engine's tamper-evident log with a mirror: the L4 chain stays the
 * authority for the port, and every entry is also offered to the app's own
 * audit chain. A failing mirror never breaks the engine append.
 */
export class MirroredTamperLog extends TamperEvidentLog {
  constructor(
    path: string,
    secret: string,
    private readonly mirror?: RsiralsAuditMirror
  ) {
    super(path, secret)
  }

  override async append(input: AppendInput): Promise<TamperEvidentEntry> {
    const entry = await super.append(input)
    if (this.mirror) {
      try {
        await this.mirror(entry)
      } catch (error) {
        console.warn(
          '[rsirals-proactive] L4 audit mirror failed:',
          error instanceof Error ? error.message : String(error)
        )
      }
    }
    return entry
  }
}

export interface L4EvolutionBindingOptions {
  /** Profile root; the L4 archive, audit chain and secret live under it. */
  rootDir: string
  /** Audit mirror (default: the app's runtime audit ledger). */
  mirrorAudit?: RsiralsAuditMirror
  /** Called once per port that cannot be satisfied, with the reason. */
  onUnavailable?: (port: RsiralsUnavailablePort, reason: string) => void
  /** Signing secret override (tests). Default: a profile-local 0600 secret. */
  signingSecret?: string
  /** Model client injection (tests only; production has none wired). */
  model?: L4ModelClient
  /** Benchmark executor injection (tests only; production has none). */
  executor?: BenchmarkExecutor
}

interface L4World {
  archive: VariantArchive
  registry: FrozenBenchmarkRegistry
  tamperLog: MirroredTamperLog
  checkpoints: CheckpointStore
  bus: EventBus
  signingSecret: string
}

/**
 * Binds the bridge's `evolve` port to the real L4 `EvolutionLoop`. One run per
 * proactive dispatch: the loop iterates once, under the initiative's budget,
 * with the proactive approval id as the HITL approval. Every dependency is the
 * engine's own implementation except the two unavailable ports above.
 */
export function createL4EvolutionPort(options: L4EvolutionBindingOptions): EvolutionProposalPort {
  let world: L4World | null = null
  const ensureWorld = async (): Promise<L4World> => {
    if (!world) {
      try {
        world = await buildL4World(options)
      } catch (error) {
        world = null
        throw error
      }
    }
    return world
  }

  if (!options.model) {
    reportUnavailable(
      options.onUnavailable,
      'model-client',
      'no model client is adapted to the engine ModelClient port; L4 cannot propose a patch'
    )
  }
  if (!options.executor) {
    reportUnavailable(
      options.onUnavailable,
      'benchmark-executor',
      'no harness runner or frozen benchmark suite exists in this tree; L4 cannot evaluate a variant'
    )
  }

  return {
    async open(input: RsiralsEvolutionInput): Promise<RsiralsLoopOutcome> {
      const shared = await ensureWorld()
      const config = parseL4Config({
        signingSecret: shared.signingSecret,
        evolution: {
          maxIterations: 1,
          /* The initiative's cap is the run's cost budget (micros → cents). */
          maxCostCents: Math.max(1, Math.round(input.budgetMicros / 10_000))
        }
      })
      const limits = { ...config.patching, riskWeights: config.approvalGate.riskWeights }
      const loop = new EvolutionLoop(
        {
          config,
          archive: shared.archive,
          registry: shared.registry,
          executor: options.executor ?? unavailableBenchmarkExecutor(),
          proposer: new PatchProposer(options.model ?? unavailableModelClient(), limits),
          applier: new PatchApplier(limits),
          aggregator: new ScoreAggregator({
            suiteWeights: config.evaluation.suiteWeights,
            ...config.regressionGate
          }),
          regressionGate: new RegressionGate(config.regressionGate),
          approvalGate: new HumanApprovalGate(
            proactiveApprovalGate(input.approvalId, { initiativeId: input.initiativeId }),
            config.approvalGate
          ),
          insertionPolicy: new ArchiveInsertionPolicy({ noveltyK: 5, ...config.insertion }),
          tamperLog: shared.tamperLog,
          checkpoints: shared.checkpoints,
          bus: shared.bus,
          sourceForker: async (files) => MemSourceStore.fromTree(files)
        },
        `proactive-${input.initiativeId}`
      )
      const summary = await loop.run({ proposalsPerIteration: 1 })

      /* No suite means no evaluation: an "accepted" variant would be an
         unmeasured claim, so it is refused instead of reported as success. */
      if (
        shared.registry.gateSuiteIds().length === 0 &&
        summary.iterations.some((iteration) => iteration.outcome === 'accepted')
      ) {
        throw new RsiralsBindingUnavailableError(
          'benchmark-executor',
          'the loop accepted a variant while no frozen benchmark suite is registered'
        )
      }
      if (summary.stoppedBecause === 'fatal-error') {
        const detail =
          summary.iterations.find((iteration) => iteration.outcome === 'error')?.detail ??
          'the evolution loop stopped on a fatal error'
        throw new RsiralsBindingUnavailableError('model-client', detail)
      }
      if (summary.stoppedBecause === 'budget-exhausted') {
        throw new RsiralsLoopFailureError(
          'budget-exhausted',
          `the initiative budget (${input.budgetMicros} micros) could not fund one iteration`
        )
      }
      if (summary.stoppedBecause === 'aborted') {
        throw new RsiralsLoopFailureError('aborted', 'the evolution run was aborted')
      }
      const last = summary.iterations[summary.iterations.length - 1]
      return {
        summary: `L4 evolution ${last ? `iteration ${last.iteration} ${last.outcome}` : 'run'} under approval ${input.approvalId}: ${last?.detail ?? summary.stoppedBecause}. Champion ${summary.championId ?? 'none'}.`
      }
    }
  }
}

async function buildL4World(options: L4EvolutionBindingOptions): Promise<L4World> {
  const paths = rsiralsBindingPaths(options.rootDir)
  const signingSecret = options.signingSecret ?? (await loadOrCreateSigningSecret(paths.l4SigningSecret))
  const bus = new EventBus({ validate: false })
  const archive = new VariantArchive({
    dir: paths.l4ArchiveDir,
    blobDir: paths.l4BlobDir,
    signingSecret,
    bus
  })
  const tamperLog = new MirroredTamperLog(
    paths.l4AuditLog,
    signingSecret,
    options.mirrorAudit ?? runtimeAuditMirror
  )
  await archive.init()
  if ((await archive.query({ limit: 1 })).length === 0) {
    await archive.registerRoot({
      name: 'selfimpulse-rsirals-harness',
      files: harnessToFiles(defaultHarness())
    })
  }
  return {
    archive,
    registry: new FrozenBenchmarkRegistry(),
    tamperLog,
    checkpoints: new CheckpointStore(paths.l4Checkpoints),
    bus,
    signingSecret
  }
}

/** A profile-local signing secret, created once with owner-only permissions. */
async function loadOrCreateSigningSecret(file: string): Promise<string> {
  try {
    const stored = (await readFile(file, 'utf8')).trim()
    if (stored.length >= 32) return stored
    throw new Error(`the RSIRALS signing secret at ${file} is too short; refusing to use it`)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const secret = randomBytes(32).toString('hex')
  await atomicWriteFile(file, secret, { mode: 0o600 })
  return secret
}

/* ── Unavailable engine dependencies ──────────────────────────────────── */

/** The engine ModelClient port with no backend: every completion refuses. */
export function unavailableModelClient(): L4ModelClient {
  return {
    id: 'rsirals-unavailable',
    model: 'unavailable',
    async complete() {
      throw new RsiralsBindingUnavailableError(
        'model-client',
        'no model client is adapted to the RSIRALS engine ports in this tree'
      )
    },
    async countTokens(text: string) {
      /* A real length-based estimate is honest; no provider is called. */
      return Math.ceil(text.length / 4)
    }
  }
}

/** The benchmark executor port with no harness: every task refuses. */
export function unavailableBenchmarkExecutor(): BenchmarkExecutor {
  const refuse = (): never => {
    throw new RsiralsBindingUnavailableError(
      'benchmark-executor',
      'no harness runner or frozen benchmark suite exists in this tree'
    )
  }
  return {
    id: 'rsirals-unavailable',
    async taskIds() {
      return refuse()
    },
    async runTask() {
      return refuse()
    }
  }
}
