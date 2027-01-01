/**
 * Home engine service — the personal mode's engine, running in-process.
 *
 * The Home engine (at `src/main/cothink/**`) boots inside
 * SelfImpulse's main process, exactly as the standalone Home desktop app
 * booted its own. This module is the SelfImpulse-side glue:
 *
 * - `initCoThinkEngine()` builds the engine under SelfImpulse's data root and
 *   records recovery summaries from `startupEngine` (interrupted runs, uncertain
 *   actions) instead of dropping them.
 * - `dispatchCoThinkInvoke()` is the one door the renderer reaches: it re-parses
 *   the per-channel zod contract, runs the handler, and maps every failure to
 *   the contract's `{ ok: false, error }` shape. Sender trust and the outer
 *   shape are enforced by SelfImpulse's own IPC boundary (`ipcBoundary.ts`);
 *   this module never sees a payload that failed those.
 * - `setCoThinkEventTarget()` points the engine's `onEvent` push at the main
 *   window; `closeCoThinkEngine()` releases the coordinator lock and closes the
 *   database on quit.
 *
 * Model policy: the engine boots on the app's configured provider (the same
 * provider/key/model the main agent uses, resolved from the store by
 * `modelBinding.ts`) through `providerAdapter.ts`, which re-applies the air-gap
 * and sensitivity guards before every call. The engine's built-in model is a
 * deterministic FAKE (offline by construction); booting it silently in
 * production would make personal-mode surfaces look alive while answering from
 * a script, so the fake boots ONLY when no provider is configured AND
 * SELFIMPULSE_ALLOW_FAKE_MODEL=1 is set explicitly. Otherwise the engine
 * reports not-ready with the reason in its status. `provider:*` channels are
 * honest stubs that say so, not silent lies.
 */

import { dialog, ipcMain, type WebContents } from 'electron'
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { assertTrustedMainFrame } from '../ipcTrust'
import { getPaths } from '../paths'
import {COTHINK_API_VERSION,
  COTHINK_IPC,
  type CothinkInvokeRequest,
  type CothinkSystemsRequest,
  type CothinkSystemsResponse} from '@shared/cothink'
import { CothinkSystemsRequestSchema } from '@shared/cothinkSchemas'
import { getSharedRuntime, type SystemsRuntime } from './systemsRuntime'
import {
  ApprovalPolicySettingsSchema,
  CAPSULE_FORMAT_VERSION,
  IpcRequestSchemas,
  PLAN_SCHEMA_VERSION,
  nowIso,
  toCoWorkError,
  type ApiErrorShape,
  type ApprovalPolicySettings,
  type IpcChannel,
  type ModelConfig,
  type PushedEvent,
  type RunEventEnvelope
} from '@co-think/contracts'
import { isIpcChannel } from '@co-think/contracts'
import { buildEngine, startupEngine, type Engine } from '@co-think/agent-core'
import { InMemorySecretsResolver } from '@co-think/providers'
import { observeCoThinkEvent } from './liveBridge'
import { Provider } from '../backend/provider'
import type { SensitivityDecider } from '../backend/sensitivityGate'
import { resolveCoThinkModelBinding, type CoThinkModelBinding } from './modelBinding'
import { SelfImpulseProviderAdapter } from './providerAdapter'

/* ------------------------------------------------------------------ *
 * Paths — under SelfImpulse's data root, never the standalone app's.
 * ------------------------------------------------------------------ */

export interface CoThinkPaths {
  dbDir: string
  dbPath: string
  logDir: string
  backupDir: string
  handoffDir: string
}

export function coThinkPaths(root: string): CoThinkPaths {
  const base = join(root, 'cothink')
  const dbDir = join(base, 'engine')
  const logDir = join(base, 'logs')
  const backupDir = join(base, 'backups')
  const handoffDir = join(base, 'handoffs')
  for (const dir of [dbDir, logDir, backupDir, handoffDir]) {
    mkdirSync(dir, { recursive: true })
  }
  return { dbDir, dbPath: join(dbDir, 'cothink.db'), logDir, backupDir, handoffDir }
}

/* ------------------------------------------------------------------ *
 * Result helpers (contract shape)
 * ------------------------------------------------------------------ */

function okResult<T extends object>(payload: T): { ok: true } & T {
  return { ok: true, ...payload }
}

function errResult(code: string, message: string, retryable: boolean): { ok: false; error: ApiErrorShape } {
  return { ok: false, error: { code, message: message.slice(0, 2000), retryable } }
}

/* ------------------------------------------------------------------ *
 * Push channel (main -> renderer)
 * ------------------------------------------------------------------ */

let eventTarget: WebContents | null = null

export function setCoThinkEventTarget(target: WebContents | null): void {
  eventTarget = target
}

function pushToRenderer(event: PushedEvent): void {
  if (eventTarget === null || eventTarget.isDestroyed()) return
  try {
    eventTarget.send(COTHINK_IPC.event, event)
  } catch {
    // The window can be destroyed between the check and the send; a push
    // failure must never propagate into the engine's event handler.
  }
}

/**
 * One engine event feeds the shared systems runtime and then the renderer.
 * The observer is injectable so the ordering can be exercised in a test; a
 * failure in it (synchronous throw or rejected promise) is contained here and
 * must never stop the push below.
 */
export function handleCoThinkEngineEvent(
  envelope: RunEventEnvelope,
  observe: (event: RunEventEnvelope) => void = observeCoThinkEvent
): void {
  try {
    const observed = observe(envelope) as unknown
    if (observed && typeof (observed as PromiseLike<unknown>).then === 'function') {
      // An async observer that rejects would otherwise surface as an
      // unhandled rejection: contain it like a synchronous throw.
      void Promise.resolve(observed).catch(() => {
        console.warn('[cothink] systems bridge failed')
      })
    }
  } catch {
    // Fixed text only: no event data is ever written to the console.
    console.warn('[cothink] systems bridge failed')
  }
  pushToRenderer({ kind: 'run-event', runId: envelope.runId, event: envelope as never })
}

function broadcast(kind: 'runs-changed' | 'approvals-changed' | 'grants-changed' | 'recovery-changed' | 'workspace-changed'): void {
  if (kind === 'approvals-changed') pushToRenderer({ kind: 'approvals-changed', runId: null })
  else if (kind === 'workspace-changed') pushToRenderer({ kind: 'workspace-changed', scope: 'workspace' })
  else pushToRenderer({ kind })
}

/* ------------------------------------------------------------------ *
 * Engine lifecycle
 * ------------------------------------------------------------------ */

let engineHandle: Engine | null = null
/** Reserved boot slot: concurrent init calls share this one boot. */
let engineBooting: Promise<CoThinkEngineStatus> | null = null
let engineProblem: string | null = null
let recoverySummary: string | null = null
/** Secret-free model config the running engine uses (for `provider:get`). */
let engineModelConfig: ModelConfig | null = null
/** Whether the running engine holds an API key. Never the key itself. */
let engineHasApiKey = false

export interface CoThinkEngineStatus {
  ready: boolean
  problem: string | null
  recovery: string | null
}

export function coThinkEngineStatus(): CoThinkEngineStatus {
  return { ready: engineHandle !== null, problem: engineProblem, recovery: recoverySummary }
}

export interface CoThinkEngineOptions {
  /**
   * Resolve the app's configured provider, or null when none is usable.
   * Defaults to reading the store (`resolveCoThinkModelBinding`).
   */
  readonly resolveModelBinding?: () => CoThinkModelBinding | null
  /**
   * Load the sensitivity router the outbound gate decides with. Defaults to
   * the shared agent-systems singleton; tests inject a stub.
   */
  readonly loadSensitivityRouter?: () => Promise<{
    router: SensitivityDecider | null
    error?: unknown
  }>
}

/**
 * The app's sensitivity router, loaded the same way `backend/provider.ts`
 * loads it at call time. A failure is carried into the gate, which falls back
 * to the pure assessment (S3 blocks, anything else warns and proceeds) - it
 * never disables the check.
 */
async function loadCoThinkSensitivityRouter(
  options: CoThinkEngineOptions
): Promise<{ router: SensitivityDecider | null; error?: unknown }> {
  if (options.loadSensitivityRouter !== undefined) return options.loadSensitivityRouter()
  try {
    const { sensitivityRouter } = await import('../services/agentSystems')
    return { router: sensitivityRouter }
  } catch (error) {
    return { router: null, error }
  }
}

/**
 * Boots the engine under SelfImpulse's data root. Never throws: a failed boot
 * is recorded in `engineProblem` so the Home surfaces can say so honestly,
 * and the rest of the app is unaffected.
 *
 * Concurrent callers share one boot: the first call reserves the boot slot
 * before any await, so two renderer/boot paths can never build two engines
 * (the second would overwrite the first, leaking its lock and database).
 *
 * Model precedence: the app's configured provider when one is usable, else the
 * deterministic fake only when SELFIMPULSE_ALLOW_FAKE_MODEL=1 asks for it, else
 * not-ready with the reason.
 */
export async function initCoThinkEngine(options: CoThinkEngineOptions = {}): Promise<CoThinkEngineStatus> {
  if (engineHandle !== null) return coThinkEngineStatus()
  if (engineBooting !== null) return engineBooting
  const booting = bootCoThinkEngine(options).finally(() => {
    if (engineBooting === booting) engineBooting = null
  })
  engineBooting = booting
  return booting
}

async function bootCoThinkEngine(options: CoThinkEngineOptions): Promise<CoThinkEngineStatus> {
  let binding: CoThinkModelBinding | null = null
  try {
    binding = (options.resolveModelBinding ?? resolveCoThinkModelBinding)()
  } catch {
    // An injected resolver that fails reads as "nothing configured": the
    // honest not-ready status below, never an exception out of init.
    binding = null
  }
  if (binding === null && process.env.SELFIMPULSE_ALLOW_FAKE_MODEL !== '1') {
    engineProblem =
      'Home engine not booted: no model provider is configured, and the deterministic fake model is disabled by default (it would answer from a script while looking live). Configure a provider in Settings, or set SELFIMPULSE_ALLOW_FAKE_MODEL=1 to boot the offline simulation explicitly.'
    return coThinkEngineStatus()
  }
  let engine: Engine | null = null
  try {
    const paths = coThinkPaths(getPaths().root)
    const modelConfig: ModelConfig =
      binding === null
        ? {
            provider: 'fake',
            model: 'fake-deterministic',
            apiKeyRef: null,
            baseUrl: null,
            temperature: 0,
            maxOutputTokens: 4096,
            timeoutMs: 120_000,
            maxRetries: 2,
            dataPolicy: { sendFileContents: true, redactionLevel: 'standard' }
          }
        : {
            provider: 'openai-compatible',
            model: binding.model,
            // The provider client holds the key; the engine never sees it.
            apiKeyRef: null,
            baseUrl: binding.baseUrl,
            temperature: null,
            maxOutputTokens: 4096,
            timeoutMs: 120_000,
            // The app provider owns bounded retry + failover.
            maxRetries: 0,
            dataPolicy: { sendFileContents: true, redactionLevel: 'standard' }
          }
    engine = buildEngine({
      dbOptions: { path: paths.dbPath },
      appVersion: app.getVersion(),
      modelConfig: () => modelConfig,
      secrets: new InMemorySecretsResolver(),
      handoffDir: paths.handoffDir,
      onEvent: (envelope) => {
        handleCoThinkEngineEvent(envelope)
      }
    })
    if (binding !== null) {
      const router = await loadCoThinkSensitivityRouter(options)
      engine.gateway.registerOverride(
        'openai-compatible',
        new SelfImpulseProviderAdapter({
          chat: new Provider({
            providerId: binding.providerId,
            baseUrl: binding.baseUrl,
            apiKey: binding.apiKey,
            model: binding.model,
            kind: binding.kind
          }),
          baseUrl: binding.baseUrl,
          providerKind: binding.kind,
          sensitivityRouter: router.router,
          sensitivityRouterError: router.error
        })
      )
    }
    const summary = startupEngine(engine)
    engineHandle = engine
    engineProblem = null
    // Secret-free metadata for the provider surface: the config the engine
    // actually runs on, plus whether a key is held (never the key itself).
    engineModelConfig = modelConfig
    engineHasApiKey = binding !== null && binding.apiKey.length > 0
    if (summary.interruptedRuns.length > 0 || summary.uncertainActions.length > 0) {
      recoverySummary = `${summary.interruptedRuns.length} interrupted run(s), ${summary.uncertainActions.length} uncertain action(s) recovered at startup`
    }
  } catch (error) {
    // A boot that got as far as opening the database must not leave its
    // coordinator lock (or file handle) behind: the next boot in this
    // process would see its own abandoned lock as held for the stale window.
    if (engine !== null) {
      try {
        engine.lock.release()
      } catch {
        /* the lock may never have been acquired */
      }
      try {
        engine.db.close()
      } catch {
        /* the database may already be closed */
      }
    }
    // The renderer only ever sees the safe, generic message; log the real cause
    // here so a failed boot is diagnosable from the main-process console.
    console.error('[cothink] engine boot failed:', error)
    const coError = toCoWorkError(error, 'common/internal')
    engineProblem = `${coError.code}: ${coError.userSafeMessage}`
    engineHandle = null
    engineModelConfig = null
    engineHasApiKey = false
  }
  return coThinkEngineStatus()
}

export function closeCoThinkEngine(): void {
  if (engineHandle === null) return
  try {
    engineHandle.lock.release()
  } catch {
    /* the lock file may already be gone */
  }
  try {
    engineHandle.db.close()
  } catch {
    /* the database may already be closed */
  }
  engineHandle = null
  engineModelConfig = null
  engineHasApiKey = false
}

/**
 * Settle every run parked on an unanswered question before the engine goes
 * away. A question is a wait with no timeout of its own: if the window closes
 * while one is open, nobody is left who can answer it, so the run would be
 * resumed by nothing and stay parked across restarts. Cancelling is the only
 * outcome that resolves; it is the same thing the surface does on a timeout.
 */
export function cancelPendingCoThinkQuestions(engine: Engine | null = engineHandle): number {
  if (engine === null) return 0
  let cancelled = 0
  try {
    const parked = engine.runs
      .list(500, false)
      .filter((run) => run.status === 'awaiting-user-input')
    for (const run of parked) {
      try {
        engine.coordinator.cancel(run.id, 'the question went unanswered when the app closed')
        cancelled += 1
      } catch {
        /* a run that cannot be cancelled is already settling */
      }
    }
  } catch {
    /* the engine is already tearing down; nothing is left to settle */
  }
  return cancelled
}

function requireEngine(): Engine {
  if (engineHandle === null) {
    throw toCoWorkError(new Error('Home engine not started'), 'common/internal')
  }
  return engineHandle
}

/* ------------------------------------------------------------------ *
 * Typed dispatch — the one door
 * ------------------------------------------------------------------ */

type Handler = (payload: unknown) => Promise<unknown> | unknown

/** UI approval-policy values mapped onto the engine's write-policy enum. */
const WRITE_POLICY_BY_UI: Readonly<Record<ApprovalPolicySettings['reversibleWrite'], 'draft-first' | 'preview-approve' | 'strict'>> = {
  'auto-run': 'draft-first',
  'preview-then-run': 'preview-approve',
  'always-ask': 'strict'
}

const UI_BY_WRITE_POLICY: Readonly<Record<string, ApprovalPolicySettings['reversibleWrite']>> = {
  'draft-first': 'auto-run',
  'preview-approve': 'preview-then-run',
  strict: 'always-ask'
}

/** The approval-policy view the settings surface reads and writes. */
function approvalSettingsView(engine: Engine): ApprovalPolicySettings {
  const writePolicy = String(engine.settings.get('writePolicy') ?? 'preview-approve')
  return {
    reversibleWrite: UI_BY_WRITE_POLICY[writePolicy] ?? 'preview-then-run',
    externalWrite: 'always-ask',
    destructive: 'deny',
    approvalTtlSeconds: 900,
    allowRememberRoot: true
  }
}

/**
 * The longest prefix of `content` that is at most `maxBytes` UTF-8 bytes and
 * ends on a code-point boundary (never a replacement character from a split
 * multibyte sequence).
 *
 * Only the final, possibly-partial code point needs trimming (UTF-8 sequences
 * are at most 4 bytes), so a genuine U+FFFD in the content is preserved and
 * the work is O(1) beyond the final decode.
 */
function utf8Prefix(content: Buffer, maxBytes: number): string {
  const cap = Math.max(0, Math.min(Math.floor(maxBytes), content.length))
  // Walk back over at most 3 continuation bytes to the lead of the last
  // (possibly incomplete) code point.
  let lead = cap - 1
  let back = 0
  while (lead >= 0 && back < 3 && (content[lead]! & 0xc0) === 0x80) {
    lead -= 1
    back += 1
  }
  let end = cap
  if (lead >= 0) {
    const byte = content[lead]!
    const expected =
      byte < 0x80 ? 1 : (byte & 0xe0) === 0xc0 ? 2 : (byte & 0xf0) === 0xe0 ? 3 : (byte & 0xf8) === 0xf0 ? 4 : 1
    if (cap - lead < expected) end = lead
  }
  return content.subarray(0, end).toString('utf8')
}

/**
 * Step counts for a run, derived from what was persisted for it: the latest
 * plan fixes the step set, and `step.status` events say where each step
 * actually landed (the last event for a step wins). A run with no plan still
 * counts the steps that emitted status events.
 */
function stepCountsFor(
  engine: Engine,
  runId: string
): { total: number; verified: number; failed: number } {
  const latest = new Map<string, string>()
  for (const event of engine.events.readAll(runId)) {
    if (event.type !== 'step.status') continue
    const payload = event.payload as { stepId: string; to: string }
    latest.set(payload.stepId, payload.to)
  }

  const planned = new Set<string>()
  const plan = engine.plans.getLatest(runId)
  if (plan !== null) {
    try {
      const definition = JSON.parse(plan.planJson) as { steps?: { id?: unknown }[] }
      for (const step of definition.steps ?? []) {
        if (typeof step.id === 'string' && step.id) planned.add(step.id)
      }
    } catch {
      /* an unreadable plan adds no steps; the event log still counts */
    }
  }

  let verified = 0
  let failed = 0
  for (const status of latest.values()) {
    if (status === 'verified') verified += 1
    else if (status === 'failed') failed += 1
  }

  return { total: new Set([...planned, ...latest.keys()]).size, verified, failed }
}

function buildHandlers(requireEngine: () => Engine): Partial<Record<IpcChannel, Handler>> {
  return {
    'app:info': () => {
      let engineReady = false
      try {
        requireEngine()
        engineReady = true
      } catch {
        /* engine not started — reported honestly below */
      }
      return okResult({
        appVersion: app.getVersion(),
        platform: `${process.platform}-${process.arch}`,
        policyVersion: 3,
        planSchemaVersion: PLAN_SCHEMA_VERSION,
        capsuleFormatVersion: CAPSULE_FORMAT_VERSION,
        engineReady,
        engineProblem
      })
    },

    'runs:list': (payload) => {
      const { limit, activeOnly } = payload as { limit: number; activeOnly: boolean }
      const engine = requireEngine()
      const runs = engine.runs.list(limit, activeOnly)
      return okResult({
        runs: runs.map((run) => ({
          id: run.id,
          title: run.title,
          goal: run.goal,
          status: run.status,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
          stepCounts: stepCountsFor(engine, run.id)
        }))
      })
    },

    'runs:get': (payload) => {
      const { runId } = payload as { runId: string }
      const engine = requireEngine()
      const run = engine.runs.get(runId)
      const latest = engine.plans.getLatest(runId)
      let planSnapshot: unknown = null
      if (latest !== null && run !== null) {
        const definition = JSON.parse(latest.planJson) as { steps: { id: string }[] }
        planSnapshot = {
          revision: latest.revision,
          definition,
          steps: definition.steps.map((step) => ({ ...step, status: 'planned', blockedReason: null })),
          createdAt: latest.meta.createdAt
        }
      }
      return okResult({ run, planSnapshot, contract: null })
    },

    'runs:create': (payload) => {
      const { goal } = payload as { goal: string }
      const run = requireEngine().coordinator.createRun(goal)
      broadcast('runs-changed')
      return okResult({ runId: run.id })
    },

    'runs:start': async (payload) => {
      const { runId } = payload as { runId: string }
      await requireEngine().coordinator.startRun(runId)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:pause': async (payload) => {
      const { runId } = payload as { runId: string }
      // pause() is async (it waits for the drive loop to unwind): an
      // unawaited rejection would be unhandled and the reply would lie.
      await requireEngine().coordinator.pause(runId, 'user')
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:resume': (payload) => {
      const { runId } = payload as { runId: string }
      requireEngine().coordinator.resume(runId)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:cancel': (payload) => {
      const { runId, note } = payload as { runId: string; note: string | null }
      requireEngine().coordinator.cancel(runId, note)
      broadcast('runs-changed')
      broadcast('approvals-changed')
      return okResult({})
    },

    'runs:answer': (payload) => {
      const { runId, text } = payload as { runId: string; text: string }
      requireEngine().coordinator.answerUser(runId, text)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:approvePlan': (payload) => {
      const { runId, revision } = payload as { runId: string; revision: number }
      requireEngine().coordinator.approvePlan(runId, revision)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:rejectPlan': async (payload) => {
      const { runId, feedback } = payload as { runId: string; revision: number; feedback: string }
      await requireEngine().coordinator.rejectPlan(runId, feedback)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:revisePlan': async (payload) => {
      const { runId, instruction } = payload as { runId: string; instruction: string }
      await requireEngine().coordinator.revisePlan(runId, instruction)
      broadcast('runs-changed')
      return okResult({})
    },

    'runs:approveAction': async (payload) => {
      const { approvalId } = payload as { approvalId: string }
      await requireEngine().coordinator.approveAction(approvalId)
      broadcast('runs-changed')
      broadcast('approvals-changed')
      return okResult({})
    },

    'runs:rejectAction': (payload) => {
      const { approvalId, feedback } = payload as { approvalId: string; feedback: string | null }
      requireEngine().coordinator.rejectAction(approvalId, feedback)
      broadcast('runs-changed')
      broadcast('approvals-changed')
      return okResult({})
    },

    'runs:extendContract': (payload) => {
      const { runId, contract } = payload as {
        runId: string
        contract: import('@co-think/contracts').PlanContract
      }
      requireEngine().coordinator.extendContract(runId, contract)
      broadcast('runs-changed')
      broadcast('workspace-changed')
      return okResult({})
    },

    'plans:versions': (payload) => {
      const { runId } = payload as { runId: string }
      const versions = requireEngine().plans.listAll(runId)
      return okResult({ versions: [...versions] })
    },

    'approvals:pending': () =>
      okResult({ approvals: requireEngine().approvalBroker.pending(nowIso()) }),

    'approvals:history': (payload) => {
      const { runId, limit } = payload as { runId: string | null; limit: number }
      const engine = requireEngine()
      const all = runId !== null ? engine.approvals.listForRun(runId) : engine.approvals.listAll()
      const decided = all
        .filter((approval) => approval.decision !== 'pending')
        .sort((a, b) => (b.decidedAt ?? b.createdAt).localeCompare(a.decidedAt ?? a.createdAt))
        .slice(0, limit)
      return okResult({ approvals: [...decided] })
    },

    'events:list': (payload) => {
      const { runId, afterSeq, limit } = payload as { runId: string; afterSeq: number; limit: number }
      const events = requireEngine().events.read(runId, afterSeq, limit)
      const nextSeq = events.length > 0 ? events[events.length - 1]!.seq + 1 : afterSeq
      return okResult({ events, nextSeq })
    },

    'artifacts:list': (payload) => {
      const { runId } = payload as { runId: string }
      return okResult({ artifacts: requireEngine().artifacts.listForRun(runId) })
    },

    'artifact:get': (payload) => {
      const { artifactId } = payload as { artifactId: string }
      const engine = requireEngine()
      return okResult({
        artifact: engine.artifacts.get(artifactId),
        provenance: engine.provenance.get(artifactId),
        verification: engine.verifications.get(artifactId)
      })
    },

    'artifact:content': (payload) => {
      const { artifactId, maxBytes } = payload as { artifactId: string; maxBytes: number }
      const artifact = requireEngine().artifacts.get(artifactId)
      if (artifact === null) {
        return errResult('common/not-found', 'That artifact no longer exists.', false)
      }
      try {
        // Truncation is a byte bound, so measure bytes, not UTF-16 code units:
        // slicing a multibyte string by maxBytes code units can return several
        // times the cap and split surrogate pairs.
        const content = readFileSync(artifact.pathOrUri)
        const truncated = content.length > maxBytes
        return okResult({
          text: utf8Prefix(content, maxBytes),
          hash: artifact.contentHash,
          truncated
        })
      } catch {
        return errResult('common/not-found', 'The file is not available.', false)
      }
    },

    'grants:list': () => okResult({ grants: requireEngine().grants.list() }),

    'grants:pickFolder': async () => {
      const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'dontAddToRecent'] })
      const picked: string[] = result.filePaths
      return okResult({ path: result.canceled || picked.length === 0 ? null : picked[0]! })
    },

    'grants:add': (payload) => {
      const { path, operations } = payload as { path: string; operations: string[] }
      const engine = requireEngine()
      engine.grants.add({ path, operations: operations as never })
      broadcast('grants-changed')
      return okResult({ grant: engine.grants.findByRoot(realpathSync(path)) })
    },

    'grants:revoke': (payload) => {
      const { grantId } = payload as { grantId: string }
      requireEngine().grants.revoke(grantId, nowIso())
      broadcast('grants-changed')
      return okResult({})
    },

    'provider:get': () => okResult({ config: engineModelConfig, hasApiKey: engineHasApiKey }),

    'provider:set': () => okResult({}),

    'provider:test': () => {
      // Report reality instead of a canned success: a live probe is not
      // performed here, and the old fake-model message was a lie whenever
      // the engine runs on a real provider. The result contract reserves
      // `ok: true` for a performed test, so an untested provider is an
      // explicit failure, not a pass.
      if (engineModelConfig === null) {
        return errResult(
          'provider/not-running',
          'The Home engine is not running, so there is no provider to test.',
          false
        )
      }
      return errResult(
        'provider/not-tested',
        `No live provider probe is performed by this integration. The engine runs on ` +
          `${engineModelConfig.provider} (${engineModelConfig.model}) through the app provider ` +
          `configured in Settings.`,
        false
      )
    },

    'skills:list': () => okResult({ skills: requireEngine().skills.listDescriptors() }),

    'skills:reload': () =>
      okResult({ count: requireEngine().skills.listDescriptors().length }),

    'capsule:exportPreview': (payload) => {
      const { runId, artifactIds } = payload as { runId: string; artifactIds: string[] }
      const preview = requireEngine().capsules.previewExport(runId, artifactIds)
      return okResult({
        artifactCount: preview.artifactCount,
        eventCount: preview.eventCount,
        estimatedBytes: preview.estimatedBytes,
        excluded: preview.excluded as never
      })
    },

    'capsule:exportRun': (payload) => {
      const { runId, artifactIds } = payload as { runId: string; artifactIds: string[] }
      const paths = coThinkPaths(getPaths().root)
      // The run id reaches a file name here; keep it to one path segment.
      const runSlug = runId.slice(4, 12).replace(/[^A-Za-z0-9_-]/gu, '_')
      const outputPath = join(paths.backupDir, `capsule-${runSlug}-${Date.now()}.zip`)
      const result = requireEngine().capsules.exportCapsule({
        runId,
        artifactIds,
        outputPath,
        redactionLevel: 'standard'
      })
      return okResult({
        capsuleId: result.capsuleId,
        outputPath: result.outputPath,
        entryCount: result.entryCount,
        totalBytes: result.totalBytes
      })
    },

    'capsule:importPreview': (payload) => {
      const { path } = payload as { path: string }
      const preview = requireEngine().capsules.previewImport(path)
      return okResult({ manifest: preview.manifest, problem: preview.problem })
    },

    'capsule:importRun': (payload) => {
      const { path } = payload as { path: string }
      const result = requireEngine().capsules.importCapsule(path)
      broadcast('runs-changed')
      return okResult({
        importedRunId: result.importedRunId,
        artifactCount: result.artifactCount,
        eventCount: result.eventCount,
        warnings: result.warnings
      })
    },

    'recovery:list': () => {
      const cards = requireEngine().cards.listOpen()
      return okResult({
        cards: cards.map((card) => ({
          actionId: card.actionId,
          runId: card.runId,
          runTitle: card.runTitle,
          kind: card.kind,
          detail: card.detail,
          toolId: card.toolId,
          targetSummary: card.targetSummary,
          options: card.options
        }))
      })
    },

    'recovery:resolve': (payload) => {
      const { actionId, choice } = payload as { actionId: string; choice: 'retry' | 'abandon' | 'reconcile' | 'ask-user' }
      requireEngine().cards.resolve(actionId, choice, nowIso())
      broadcast('recovery-changed')
      return okResult({})
    },

    'settings:get': () =>
      okResult({ settings: approvalSettingsView(requireEngine()) }),

    'settings:set': (payload) => {
      const { patch } = payload as { patch: Record<string, unknown> }
      // The settings surface owns the approval-policy keys only. Writing an
      // arbitrary key into the engine's settings store would let a renderer
      // flip runtime authorization switches (networkFetchAllowed, mcpAllowed,
      // writePolicy) that this channel never displays.
      const parsed = ApprovalPolicySettingsSchema.partial().safeParse(patch)
      if (!parsed.success) {
        return errResult('ipc/invalid-payload', 'Invalid settings patch.', false)
      }
      const engine = requireEngine()
      const next = parsed.data
      if (next.reversibleWrite !== undefined) {
        engine.settings.set('writePolicy', WRITE_POLICY_BY_UI[next.reversibleWrite])
      }
      for (const [key, value] of Object.entries(next)) {
        if (key === 'reversibleWrite') continue
        engine.settings.set(key, value)
      }
      return okResult({ settings: approvalSettingsView(engine) })
    },

    'home:overview': () => okResult({ overview: requireEngine().workspace.homeOverview(nowIso()) }),

    'goals:list': () => okResult({ goals: [...requireEngine().workspace.listGoals()] }),

    'goals:create': (payload) => {
      const input = payload as {
        title: string
        description: string
        priority: number
        deadline: string | null
        tags: string[]
      }
      const goal = requireEngine().workspace.createGoal(input, nowIso())
      broadcast('workspace-changed')
      return okResult({ goal })
    },

    'goals:update': (payload) => {
      const { goalId, patch } = payload as { goalId: string; patch: Record<string, unknown> }
      const goal = requireEngine().workspace.updateGoal(goalId, patch as never, nowIso())
      broadcast('workspace-changed')
      return okResult({ goal })
    },

    'opportunities:list': (payload) => {
      const { status } = payload as {
        status: 'new' | 'accepted' | 'dismissed' | 'snoozed' | 'expired' | null
      }
      const opportunities = requireEngine().workspace.listOpportunities(status ?? undefined)
      return okResult({ opportunities: [...opportunities] })
    },

    'opportunities:decide': (payload) => {
      const { opportunityId, decision, reason } = payload as {
        opportunityId: string
        decision: 'accepted' | 'dismissed' | 'snoozed'
        reason: string | null
      }
      const opportunity = requireEngine().workspace.decideOpportunity(
        opportunityId,
        decision,
        nowIso(),
        reason
      )
      broadcast('workspace-changed')
      return okResult({ opportunity })
    },

    'knowledge:list': (payload) => {
      const { includeQuarantined, limit } = payload as { includeQuarantined: boolean; limit: number }
      const claims = requireEngine().workspace.listClaims({ includeQuarantined, limit })
      return okResult({ claims: [...claims] })
    },

    'knowledge:add': (payload) => {
      const input = payload as {
        statement: string
        subject: string
        trust: 'user-stated' | 'verified' | 'inferred' | 'untrusted'
        confidence: number
        source: import('@co-think/contracts').WorkspaceProvenance
        tags: string[]
        expiresAt: string | null
      }
      const result = requireEngine().workspace.addClaim(input, nowIso())
      broadcast('workspace-changed')
      return okResult(result)
    },

    'knowledge:forget': (payload) => {
      const { claimId } = payload as { claimId: string }
      const forgotten = requireEngine().workspace.forgetClaim(claimId, nowIso())
      broadcast('workspace-changed')
      return okResult({ forgotten })
    },

    'commitments:list': (payload) => {
      const { status } = payload as { status: 'open' | 'done' | 'missed' | 'cancelled' | null }
      return okResult({
        commitments: [...requireEngine().workspace.listCommitments(status ?? undefined)]
      })
    },

    'commitments:create': (payload) => {
      const input = payload as {
        title: string
        detail: string
        dueAt: string
        remindAt: string | null
        goalId: string | null
      }
      const commitment = requireEngine().workspace.createCommitment(input, nowIso())
      broadcast('workspace-changed')
      return okResult({ commitment })
    },

    'commitments:complete': (payload) => {
      const { commitmentId, note } = payload as { commitmentId: string; note: string | null }
      const commitment = requireEngine().workspace.completeCommitment(commitmentId, nowIso(), note)
      broadcast('workspace-changed')
      return okResult({ commitment })
    },

    'drift:acknowledge': (payload) => {
      const { signalId } = payload as { signalId: string }
      const acknowledged = requireEngine().workspace.acknowledgeDrift(signalId, nowIso())
      broadcast('workspace-changed')
      return okResult({ acknowledged })
    },

    'attention:policy': () => okResult({ policy: requireEngine().workspace.attentionPolicy() }),

    'attention:setPolicy': (payload) => {
      const { policy } = payload as { policy: import('@co-think/contracts').AttentionPolicy }
      requireEngine().workspace.setAttentionPolicy(policy)
      broadcast('workspace-changed')
      return okResult({ policy: requireEngine().workspace.attentionPolicy() })
    },

    'attention:profile': () =>
      okResult({ profile: requireEngine().workspace.receptivityProfile(nowIso()) }),

    'attention:forget': () => {
      requireEngine().workspace.forgetLearning()
      broadcast('workspace-changed')
      return okResult({ forgotten: true })
    },

    'report:trend': (payload) => {
      const { days } = payload as { days: number }
      return okResult({ trend: requireEngine().workspace.trendReport(nowIso(), days) })
    },

    'playbooks:list': () => okResult({ playbooks: [...requireEngine().workspace.listPlaybooks()] }),

    'playbooks:run': async (payload) => {
      const { playbookId, inputs, goalOverride } = payload as {
        playbookId: string
        inputs: Record<string, string>
        goalOverride: string | null
      }
      const result = await requireEngine().workspace.startPlaybook(
        playbookId,
        inputs,
        nowIso(),
        goalOverride ?? undefined
      )
      broadcast('runs-changed')
      broadcast('workspace-changed')
      return okResult({ runId: result.run.id, playbookId: result.playbook.id })
    },

    'routines:list': () => okResult({ routines: [...requireEngine().workspace.listRoutines()] }),

    'routines:create': (payload) => {
      const input = payload as {
        playbookId: string
        name: string
        cron: string
        goalTemplate: string
        timezone: string
      }
      const routine = requireEngine().workspace.createRoutine(input, nowIso())
      broadcast('workspace-changed')
      return okResult({ routine })
    },

    'routines:toggle': (payload) => {
      const { routineId, enabled } = payload as { routineId: string; enabled: boolean }
      const toggled = requireEngine().workspace.setRoutineEnabled(routineId, enabled, nowIso())
      broadcast('workspace-changed')
      return okResult({ toggled })
    },

    'connectors:list': () => {
      const connectors = requireEngine().connectorService.catalog()
      return okResult({
        connectors: connectors.map((entry) => ({
          connectorId: entry.definition.connectorId,
          name: entry.definition.name,
          kind: entry.definition.kind,
          description: entry.definition.description,
          scopes: [...entry.definition.scopes],
          account: entry.account
        }))
      })
    },

    'connectors:add': (payload) => {
      const { connectorId, displayName } = payload as { connectorId: string; displayName: string }
      const account = requireEngine().connectorService.addAccount({
        connectorId,
        displayName,
        now: nowIso()
      })
      broadcast('workspace-changed')
      return okResult({ account })
    },

    'connectors:sync': async (payload) => {
      const { accountId, payload: body, consentScope } = payload as {
        accountId: string
        payload: string
        consentScope: string
      }
      const engine = requireEngine()
      const synced = await engine.connectorService.sync(accountId, body, consentScope, nowIso())
      const scan = await engine.workspace.scan(synced.signals, nowIso(), [consentScope])
      broadcast('workspace-changed')
      return okResult({
        account: synced.account,
        signalCount: synced.signals.length,
        opportunities: [...scan.created]
      })
    },

    'report:daily': (payload) => {
      const { days } = payload as { days: number }
      return okResult({ report: requireEngine().workspace.dailyReport(nowIso(), days) })
    },

    'handoff:create': (payload) => {
      const input = payload as {
        title: string
        summary: string
        surface: import('@co-think/contracts').SurfaceId
        runId: string | null
        goalId: string | null
        openQuestions: string[]
      }
      const capsule = requireEngine().workspace.createHandoff(input, nowIso())
      broadcast('workspace-changed')
      return okResult({ capsule })
    },

    'handoff:latest': () => okResult({ capsule: requireEngine().workspace.latestHandoff() })
  }
}

let handlers: Partial<Record<IpcChannel, Handler>> | null = null

async function dispatchWith(
  table: Partial<Record<IpcChannel, Handler>>,
  input: CothinkInvokeRequest
): Promise<unknown> {
  const channel = typeof input?.channel === 'string' ? input.channel : ''
  if (!isIpcChannel(channel)) {
    return errResult('ipc/unknown-channel', `Unknown Home channel: ${String(input?.channel)}.`, false)
  }
  const parsed = IpcRequestSchemas[channel].safeParse(input.payload)
  if (!parsed.success) {
    return errResult('ipc/invalid-payload', `Invalid request for ${channel}.`, false)
  }
  const handler = table[channel]
  if (handler === undefined) {
    return errResult('ipc/unknown-channel', `No Home handler for ${channel}.`, false)
  }
  try {
    return await handler(parsed.data)
  } catch (error) {
    const coError = toCoWorkError(error, 'common/internal')
    return errResult(coError.code, coError.userSafeMessage, coError.retryable)
  }
}

/**
 * The single door the renderer's `cothink.invoke` reaches. Enforces the
 * per-channel zod contract (the outer `{ channel, payload }` shape and sender
 * trust are SelfImpulse's own IPC boundary), runs the handler, and maps every
 * failure to the contract's error shape — the renderer never sees a raw throw.
 */
export async function dispatchCoThinkInvoke(input: CothinkInvokeRequest): Promise<unknown> {
  if (handlers === null) {
    handlers = buildHandlers(requireEngine)
  }
  return dispatchWith(handlers, input)
}

/**
 * Test seam: a dispatcher bound to a specific engine instance, so the door can
 * be exercised under vitest without Electron's app paths.
 */
export function createCoThinkDispatcher(engine: Engine): (input: CothinkInvokeRequest) => Promise<unknown> {
  const table = buildHandlers(() => engine)
  return (input) => dispatchWith(table, input)
}

/* ------------------------------------------------------------------ *
 * The systems door — one channel, strict operations, shared runtime
 * ------------------------------------------------------------------ */

/**
 * The renderer's request has already passed the IPC boundary. This re-parses
 * the strict operation union so no caller can skip the contract, runs the
 * operation on the supplied runtime, and returns only the bounded response.
 */
export function createSystemsDispatcher(
  runtime: SystemsRuntime
): (input: CothinkSystemsRequest) => Promise<CothinkSystemsResponse> {
  return async (input) => {
    const parsed = CothinkSystemsRequestSchema.safeParse(input)
    if (!parsed.success) {
      return {
        ok: false,
        error: { code: 'ipc/invalid-payload', message: 'Invalid system request.', retryable: false }
      }
    }
    try {
      return await runtime.run(parsed.data)
    } catch (error) {
      const coError = toCoWorkError(error, 'common/internal')
      return {
        ok: false,
        error: { code: coError.code, message: coError.userSafeMessage, retryable: coError.retryable }
      }
    }
  }
}

/** The single door the renderer's `cothink:systems` call reaches. */
export function dispatchCoThinkSystems(input: CothinkSystemsRequest): Promise<CothinkSystemsResponse> {
  return createSystemsDispatcher(getSharedRuntime())(input)
}

/**
 * The sync handshake (`ipcRenderer.sendSync` in the preload). Answers the
 * preload's API-version pin before renderer code runs; a version mismatch is
 * refused there, not here.
 */
export function registerCoThinkAppInfo(): void {
  ipcMain.on(COTHINK_IPC.appInfo, (event) => {
    try {
      assertTrustedMainFrame(event)
    } catch {
      /* Never answer an untrusted frame: leaving returnValue unset makes the
       * preload's handshake read as unsupported instead of handing a rogue
       * frame a reply it can act on. */
      console.warn('[cothink] Ignored app-info handshake from an untrusted frame.')
      return
    }
    event.returnValue = { apiVersion: COTHINK_API_VERSION }
  })
}

/** Test seam: the paths the service would boot under, without booting. */
export function coThinkPathsFor(root: string): CoThinkPaths {
  return coThinkPaths(root)
}

/** Whether a db file already exists under the given root (upgrade diagnostics). */
export function coThinkDbExists(root: string): boolean {
  return existsSync(coThinkPaths(root).dbPath)
}