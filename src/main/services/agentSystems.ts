/**
 * Agent Systems — the shared wiring for the native agent-mechanism services:
 * Durable Step Journal, Run Control, Goal Graph & Task Leases, Wake Queue &
 * Spend Budgets, Credential Proxy, Agent Identity & Access, Policy Gateway,
 * Tool Trust Scanner, Teammate profiles, and Teach-to-Skill Routines.
 *
 * One instance of each service lives here so every caller (agent tools, the
 * runtime dispatch seam, and the settings status surface) shares the same
 * in-memory state — most importantly the Credential Proxy, whose secret
 * values exist only in this process's memory and must never be reachable
 * through a second instance.
 *
 * The Policy Gateway instance is configured for the live dispatch path:
 * credential-handling tools are exempt (they receive secrets by design under
 * approval), every other tool call is denied when its arguments carry
 * recognizable credential material, and each run is capped at 512 tool
 * calls. Everything else defaults to allow so the existing permission
 * presets, approvals, and governance gates remain the primary control
 * surface; the gateway adds a fail-closed backstop, not a second policy
 * language for the whole app.
 */
import { StepJournal, stepIdempotencyKey, hashStepInput } from './stepJournal'
export { stepIdempotencyKey, hashStepInput }
import { RunControl } from './runControl'
import { GoalGraph } from './goalGraph'
import { WakeQueue } from './wakeQueue'
import { CredentialProxy, type CredentialRefView } from './credentialProxy'
import { AgentIam } from './agentIam'
import { PolicyGateway } from './policyGateway'
import { ToolTrustRegistry } from './toolTrust'
import { TeammateService, type TeammateLifecycleStatus } from './teammateProfile'
import { TeammateRoutines } from './teammateRoutines'
import { RewindGuard } from './rewindGuard'
import { AgentAuthority } from './agentAuthority'
import { SensitivityRouter } from './sensitivityRouter'
import { FlightRecorder, CostGuard } from './flightRecorder'
import { CoworkOrchestrator } from './coworkOrchestrator'
import { OutcomeVerifier } from './outcomeVerifier'
import { BudgetIncidentService } from './budgetIncidents'
import { ExternalAdapterRegistry } from './externalAdapters'
import { ComputeDriverRegistry } from './computeDrivers'
import { skillLearningService } from './skillLearning'
import { computerHandoff } from './computerHandoff'
import { effectOutbox } from './effectOutbox'
import { mandateStore } from './mandateStore'
import { teammateExecutor } from './teammateExecutor'
import { computerProfiles } from './computerProfiles'
import { HarnessKernel, policyPortFromGateway, type HazardPort } from './harnessKernel'
import {
  HazardScanner,
  type HazardScanInput,
  type HazardScanOutcome
} from './harnessBoundary'
import { SubagentSwitchboard } from './subagentSwitchboard'
import { SubagentRunnerBridge } from './subagentRunnerBridge'
import { projectSwitchboardView, SWITCHBOARD_VIEW_LIMIT } from './subagentSwitchboardView'
import type { SubagentSwitchboardView, TeammateAvatarGlyph } from '@shared/types'
import type { EngineLimits } from '@shared/engines'
import { IPC } from '@shared/ipc'
import {
  ProactiveLoop,
  budgetSnapshotFromAssessment,
  managerFromChain,
  type CadenceDefinition,
  type SubmissionInput,
  type TaskSnapshot
} from './proactiveLoop'
import { RsiralsProactiveBridge, factsFromSnapshot } from './rsiralsProactive'
import {
  createL1ReflectionPort,
  createL4EvolutionPort,
  type RsiralsUnavailablePort
} from './rsiralsEngineBindings'
import { CompanyBootstrapper, CompanyBootstrapStateFile } from './companyBootstrap'
import { positionBySlug } from './companyRoster'
import type { WakeReason } from './wakeQueue'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { getPaths } from '../paths'
import {
  click as computerClick,
  focusWindow as computerFocusWindow,
  hotkey as computerHotkey,
  screenshot as computerScreenshot,
  scroll as computerScroll,
  type as computerType,
  windows as computerWindows
} from '../backend/computer'
import { ProceedError, type ActuatorPort, type SecretResolver } from '../../shared/proceeder/core'
import {
  createProceederService,
  initProceederService,
  type ProceederService
} from './proceeder'
import { type ConfirmRoundTripRequest } from './proceeder/engine/confirmRoundTrip'
import { createPlannerProvider } from './proceeder/providers'
import { createDecider } from './proceeder/providers/deciderHttp'
import { createProceederSecretResolver } from './proceeder/providers/secretResolver'
import { createSpeechToText, createTextToSpeech } from './proceeder/voice/speechProviders'
import { ElectronHiddenBrowser } from './proceeder/browser/headlessElectron'
import { EmbeddedBrowserHost } from './proceeder/browser/embeddedBrowserHost'
import { ConnectorTokenVault, createOsKeychainSealer } from './connectorVault'
import { ThreatBus, type AuditSink } from '../security/threatBus'
import { LockdownCoordinator } from '../security/lockdown'
import { AskGrantAuthority } from '../nomos/askGrant'
import { runtimeAudit } from '../audit/runtime'

export {
  skillLearningService,
  computerHandoff,
  effectOutbox,
  mandateStore,
  teammateExecutor,
  computerProfiles
}

export const stepJournal = new StepJournal()
export const runControl = new RunControl()
export const goalGraph = new GoalGraph()
export const wakeQueue = new WakeQueue()
export const credentialProxy = new CredentialProxy()
export const agentIam = new AgentIam()
export const toolTrust = new ToolTrustRegistry()
export const teammateService = new TeammateService()
export const teammateRoutines = new TeammateRoutines()
export const rewindGuard = new RewindGuard()
export const agentAuthority = new AgentAuthority()
export const sensitivityRouter = new SensitivityRouter()
export const flightRecorder = new FlightRecorder()
export const coworkOrchestrator = new CoworkOrchestrator()
/** Independent outcome verification, sharing the one Goal Graph instance.
 *  No default workspace root: file/command criteria resolve against the
 *  caller's workspace (or the process cwd) at verify time. */
export const outcomeVerifier = new OutcomeVerifier({ goalGraph })
/** Budget incidents over the WakeQueue ledger. No pause hooks: the ledger's
 *  own derived state (>=100% paused) is the enforcement, and resolving an
 *  incident raises the limit through the same ledger, which lifts the pause
 *  by derivation — there is no second pause record to keep in sync. */
export const budgetIncidents = new BudgetIncidentService({ wakeQueue })
/** Operator-declared external agent runtimes. Exactly one instance: a
 *  second registry would cache a stale view of the same store file. */
export const externalAdapters = new ExternalAdapterRegistry()
/** Operator-declared compute environments (kubernetes/ssh/docker-local)
 *  with probe-gated readiness. Exactly one instance, same stale-view law. */
export const computeDrivers = new ComputeDriverRegistry()

/**
 * Proceeder actuator over the existing backend/computer surface.
 *
 * Notes on the optional port surface:
 * - drag/move-pointer have no backend equivalent and fail with a typed
 *   error (never a silent no-op).
 * - invokeByName/invokeByRef/fillByRef are omitted: backend/computer has no
 *   UI Automation layer, so the engine's background mode takes its honest
 *   pointer fallback instead of pretending to invoke elements.
 * - pointerPosition is omitted: the backend cannot report the cursor, so
 *   the background fallback has no saved position to restore and never
 *   calls movePointer (which would otherwise fail the step after a click).
 *   The step is still labelled `background-fallback` in the journal.
 */
function createProceederActuator(): ActuatorPort {
  return {
    screenshot: async (opts) => {
      /* The backend capture cannot paint mask rectangles. Refuse rather than
         return an unmasked frame of a surface the policy asked to mask. */
      if (opts?.maskRects && opts.maskRects.length > 0) {
        throw new ProceedError(
          'proceeder/actuator-unsupported',
          'Masked capture is not available through the desktop actuator; refusing to capture an unmasked sensitive frame.'
        )
      }
      const shot = await computerScreenshot()
      const png = new Uint8Array(await readFile(shot.file))
      const [width, height] = shot.screen.split('x').map((part) => Number(part.trim()))
      return {
        id: shot.file,
        width: Number.isFinite(width) ? (width as number) : 0,
        height: Number.isFinite(height) ? (height as number) : 0,
        png,
        hash: createHash('sha256').update(png).digest('hex'),
        takenAt: Date.now()
      }
    },
    windows: async () => computerWindows(),
    focusWindow: async (title) => {
      await computerFocusWindow(title)
    },
    click: async (x, y, opts) => {
      await computerClick({ x, y, button: opts?.button ?? 'left', count: opts?.count ?? 1 })
    },
    type: async (text) => {
      await computerType({ text })
    },
    hotkey: async (keys) => {
      await computerHotkey({ keys })
    },
    scroll: async (direction, amount) => {
      await computerScroll({ direction, amount })
    },
    drag: async () => {
      throw new ProceedError(
        'proceeder/actuator-unsupported',
        'Drag is not available through the desktop actuator; use click/type steps instead.'
      )
    },
    movePointer: async () => {
      throw new ProceedError(
        'proceeder/actuator-unsupported',
        'Pointer-only moves are not available through the desktop actuator.'
      )
    }
  }
}

/**
 * Main-process secret resolution for Proceeder providers: `cred://` refs are
 * injected through the Credential Proxy under the `proceeder` principal, and
 * plain environment names still resolve. The proxy never exposes raw values,
 * so no secret crosses into planner/decider calls except the exact value the
 * provider needs, and status/journal never see it.
 */
const proceederSecrets: SecretResolver = createProceederSecretResolver({
  credentialProxy,
  principalId: 'proceeder'
})

/**
 * The one Proceeder service, constructed lazily on first use so importing
 * this module touches no filesystem/Electron (same law as the other
 * mechanism services). IPC registration calls `proceederService()` once
 * at startup; agent tools then resolve the same initialized singleton.
 * The confirmer is deny-all until a countdown-confirm UI is wired here —
 * gated (ask-classified) actions stay blocked, never executed unconfirmed.
 */
let proceederInstance: ProceederService | null = null
export function proceederService(): ProceederService {
  if (proceederInstance) return proceederInstance
  const root = join(getPaths().root, 'proceeder')
  proceederInstance = initProceederService(
    createProceederService({
      actuator: createProceederActuator(),
      plannerFor: (ref) => createPlannerProvider(ref, { secrets: proceederSecrets }),
      deciderFor: (ref) => createDecider(ref, { secrets: proceederSecrets }),
      /* Countdown confirmation round-trip: pass confirmChannel (not raw
         confirmer) so ProceederService owns the roundTripConfirmer, enabling
         answerConfirm(), pendingConfirms(), and stop()-time cancellation. */
      confirmChannel: {
        emit: (request: ConfirmRoundTripRequest) => {
          void import('../window')
            .then(({ getMainWindow }) =>
              getMainWindow()?.webContents.send(IPC.proceederConfirm, request)
            )
            .catch(() => undefined)
        }
      },
      /* Forward live secret-free run events (state/step/done/error) to the
         renderer so ProceederCompanion and StepLog update in real time. */
      onEvent: (event) => {
        void import('../window')
          .then(({ getMainWindow }) =>
            getMainWindow()?.webContents.send(IPC.proceederEvent, event)
          )
          .catch(() => undefined)
      },
      blocker: { blockReason: () => computerHandoff.blockReason() },
      /* Default capture privacy: excluded foreground titles fail closed and
         every captured frame lands in the hash-chained frame ledger. No
         sensitivity classifier is wired, so pattern exclusions are the
         policy in force. */
      privacy: { config: {} },
      settingsPath: join(root, 'settings.json'),
      journalFile: join(root, 'journal.jsonl'),
      browserHeadless: new ElectronHiddenBrowser(),
      browserHeaded: new EmbeddedBrowserHost(),
      /* Voice vendors are wired only when the operator names one: the demo
         scripted STT would return the same canned phrase for any speech while
         looking like a transcription, so an unconfigured voice refuses in
         words (ProceederService.transcribe/speak) instead of answering. */
      stt: process.env.PROCEEDER_STT_REF?.trim()
        ? createSpeechToText(process.env.PROCEEDER_STT_REF.trim(), {
            secrets: proceederSecrets
          })
        : undefined,
      tts: process.env.PROCEEDER_TTS_REF?.trim()
        ? createTextToSpeech(process.env.PROCEEDER_TTS_REF.trim(), {
            secrets: proceederSecrets
          })
        : undefined
    })
  )
  return proceederInstance
}

/**
 * The absolute per-run step backstop: the Policy Gateway's 512-tool-call cap.
 * An engine's declared `maxStepsPerTask` may only make the Cost Guard
 * stricter than this, never looser.
 */
export const ABSOLUTE_RUN_STEP_CEILING = 512

/**
 * The Cost Guard limits one run runs under, derived from its engine.
 *
 * The step ceiling is the stricter of the absolute backstop and the engine's
 * declared `maxStepsPerTask` (an engine can lower 512, never raise it). A
 * declared spend ceiling becomes the guard's cost limit; a null one leaves the
 * guard's own conservative default in force - the guard cannot express
 * "unlimited", and a missing declaration must never remove the backstop.
 * Without engine limits (the definition could not be resolved) the caller gets
 * the existing conservative defaults: 512 steps and the guard's default spend
 * ceiling, never an unlimited run.
 */
export function costGuardLimitsForEngine(limits?: EngineLimits): {
  maxSteps: number
  maxCostUsd?: number
} {
  const engineSteps = limits?.maxStepsPerTask
  const maxSteps =
    engineSteps !== undefined && Number.isFinite(engineSteps) && engineSteps > 0
      ? Math.min(ABSOLUTE_RUN_STEP_CEILING, Math.floor(engineSteps))
      : ABSOLUTE_RUN_STEP_CEILING
  const spend = limits?.maxSpendPerTaskUsd
  return {
    maxSteps,
    /* A zero ceiling still means "no spend"; the guard only accepts positive
     * limits, so the smallest positive number stands in for zero. */
    ...(spend === null || spend === undefined || !Number.isFinite(spend) || spend < 0
      ? {}
      : { maxCostUsd: spend > 0 ? spend : Number.MIN_VALUE })
  }
}

/**
 * Per-run cost guards for the dispatch seam. One guard per run key, created
 * lazily on the run's first call with the ceilings its engine declares (see
 * costGuardLimitsForEngine) and kept for the run's lifetime so step and spend
 * totals accumulate across every call of the run. The map is pruned to the
 * most recent runs so a long-lived process cannot grow it without bound.
 */
const runCostGuards = new Map<string, CostGuard>()
export function costGuardForRun(runKey: string, engineLimits?: EngineLimits): CostGuard {
  let guard = runCostGuards.get(runKey)
  if (!guard) {
    guard = new CostGuard(costGuardLimitsForEngine(engineLimits))
    runCostGuards.set(runKey, guard)
    while (runCostGuards.size > 200) {
      const oldest = runCostGuards.keys().next().value
      if (!oldest || oldest === runKey) break
      runCostGuards.delete(oldest)
    }
  }
  return guard
}

export const policyGateway = new PolicyGateway({
  defaultAction: 'allow',
  maxToolCallsPerRun: 512,
  rules: [
    {
      id: 'allow-credential-tools',
      name: 'Credential tools handle secrets by design',
      effect: 'allow',
      tools: ['secure_memory', 'credential_proxy'],
      description:
        'These tools receive a secret as their explicit input under the normal approval flow; the material-in-arguments backstop below must not block them.'
    },
    {
      id: 'deny-credential-material',
      name: 'No credential material in outbound tool arguments',
      /* Veto semantics: blockedPatterns DENY on a hit regardless of effect;
         on a miss the rule's own effect applies. This rule must therefore
         carry effect 'allow' — with 'deny' here, every outbound-shaped
         call (web_fetch, run_command, …) was denied even with clean
         arguments. Verified empirically against this singleton. */
      effect: 'allow',
      // Scoped to tools that can carry arguments off this machine (web,
      // browser, shell, staging, fetch/send shapes). File writes are
      // governed by the existing DLP + approval machinery instead — a
      // file whose content merely mentions a credential field is a
      // legitimate write, not exfiltration.
      tools: ['web_*', 'browser_*', 'run_command', 'fetch*', 'send_*', 'stage_*'],
      blockedPatterns: [
        'sk-[A-Za-z0-9_-]{16,}',
        'AKIA[0-9A-Z]{16}',
        'ghp_[A-Za-z0-9]{20,}',
        'xox[baprs]-[A-Za-z0-9-]{10,}',
        '"(apiKey|api_key|accessToken|access_token|clientSecret|client_secret|password|secret)"\\s*:\\s*"[^"]{8,}"'
      ],
      description:
        'Tool arguments carrying recognizable credential material are denied. Secrets belong in the credential vault or behind the Credential Proxy, never in ordinary tool calls.'
    }
  ]
})

/* ── Security spine: threat bus, lockdown, connector credentials ────────── */

/**
 * The audit sink of the security event spine: every ThreatBus event lands in
 * the signed runtime audit chain (`src/main/audit`), scrubbed and bounded by
 * the ledger itself. Metadata carries ids, kinds, severities and counts -
 * the evidence string was already redacted by the bus, and no token value
 * ever travels on a security event.
 */
const threatAuditSink: AuditSink = {
  write(event) {
    runtimeAudit
      .record({
        actor: 'system',
        actorId: 'threat-bus',
        action: `security.${event.kind}`,
        outcome: event.severity >= 70 ? 'blocked' : 'info',
        target: event.subject,
        detail: event.evidence,
        metadata: {
          eventId: event.id,
          kind: event.kind,
          severity: event.severity,
          at: new Date(event.at).toISOString(),
          ...(event.meta === undefined ? {} : { meta: event.meta })
        }
      })
      .catch(() => {
        /* The runtime audit service already retains the last write failure
         * for the integrity surface; a security event must never throw. */
      })
  }
}

/** The one security event spine. Subscribers and the lockdown ladder hear
 *  every event; the sink above makes each one durable evidence. */
export const threatBus = new ThreatBus({
  auditSink: threatAuditSink,
  onError: (error, source) => {
    console.warn(
      `[threat-bus] ${source} observer failed: ${error instanceof Error ? error.message : String(error)}`
    )
  }
})

/** The one containment ladder (normal → restricted → lockdown → sealed). */
export const lockdownCoordinator = new LockdownCoordinator()

lockdownCoordinator.attachThreatBus(threatBus)

/* A ladder transition is itself a security event, so the bus (and through it
 * the audit chain) records every escalation and de-escalation. The
 * 'lockdown-transition' kind is informational to the ladder - it is not a
 * trigger kind - so this cannot feed back into another escalation. */
lockdownCoordinator.onStateChange((transition) => {
  threatBus.publish({
    kind: 'lockdown-transition',
    severity:
      transition.to === 'sealed'
        ? 100
        : transition.to === 'lockdown'
          ? 80
          : transition.to === 'restricted'
            ? 40
            : 10,
    subject: 'lockdown',
    at: transition.at,
    evidence: `${transition.from} -> ${transition.to}: ${transition.reason}`,
    meta: { from: transition.from, to: transition.to }
  })
})

/**
 * The one connector token vault. Sealed records live under
 * `<profile>/connector-vault/` (resolved lazily by the vault itself); the OS
 * keychain is the sealer, so a locked keychain is a typed connector error,
 * never plaintext on disk.
 */
export const connectorTokenVault = new ConnectorTokenVault({ sealer: createOsKeychainSealer() })

/**
 * Deterministic Credential Proxy ref for one connector credential slot.
 * Readable when the ids are simple; a digest suffix keeps it unique and
 * inside the proxy's ref grammar when they are not.
 */
export function connectorCredentialRef(connectorId: string, accountId = 'default'): string {
  const base = `connector-${connectorId}-${accountId}`
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
  if (base.length >= 2 && base.length <= 64) return base
  const digest = createHash('sha256').update(`${connectorId}::${accountId}`).digest('hex').slice(0, 8)
  return `${base.slice(0, 54).replace(/-+$/g, '') || 'connector'}-${digest}`
}

export interface ConnectorCredentialProjection {
  /** Refs registered with the Credential Proxy by this call. */
  registered: string[]
  /** Refs the proxy already held (registration never overwrites). */
  alreadyRegistered: string[]
}

/**
 * Unlocks the connector vault and projects every stored credential into the
 * Credential Proxy as a `cred://` placeholder. Idempotent: an existing ref is
 * reported, never replaced. Host binding is the caller's policy - with no
 * allowed hosts the proxy's fetch door refuses the credential while header
 * injection for a connector's own client still works.
 */
export async function projectConnectorCredentials(options: {
  principalId: string
  allowedHosts?: readonly string[]
  headerName?: string
  scheme?: string
}): Promise<ConnectorCredentialProjection> {
  await connectorTokenVault.unlock()
  const registered: string[] = []
  const alreadyRegistered: string[] = []
  for (const view of connectorTokenVault.listViews()) {
    const ref = connectorCredentialRef(view.connectorId, view.accountId)
    if (credentialProxy.has(ref)) {
      alreadyRegistered.push(ref)
      continue
    }
    connectorTokenVault.registerWithCredentialProxy(
      credentialProxy,
      { connectorId: view.connectorId, accountId: view.accountId },
      {
        ref,
        principalId: options.principalId,
        label: `${view.connectorId} ${view.kind}`,
        headerName: options.headerName ?? 'authorization',
        ...(options.scheme === undefined ? {} : { scheme: options.scheme }),
        allowedHosts: options.allowedHosts ?? []
      }
    )
    registered.push(ref)
  }
  return { registered, alreadyRegistered }
}

/**
 * Ask-grant proof authority (short-lived HMAC proofs that a person approved
 * one exact action).
 *
 * DELIBERATELY NOT WIRED INTO THE GATE: the production gate in
 * `nomos/index.ts` constructs its own authority, and swapping in this one
 * changes approval behavior (a proof minted elsewhere would no longer match
 * the gate's key). The exact opt-in step is documented in the task report:
 * pass this instance as `askGrants` where `createProductionGate` builds the
 * `GovernanceGate`.
 */
export const askGrantAuthority = new AskGrantAuthority()

/* ── Harness kernel ──────────────────────────────────────────────────────── */

/**
 * Tools whose arguments can leave this machine. Mirrors the Policy Gateway's
 * outbound rule above: web/browser/fetch/send/stage shapes and the shell.
 */
const EGRESS_SHAPED_TOOL = /^(web_|browser_|fetch|send_|stage_|run_command)/

/**
 * The boundary scanner with one composition decision: a secret-shaped string in
 * the arguments of a tool that cannot leave the machine (a file write, a vault
 * entry, a skill draft) is downgraded from `block` to `redact` - the finding is
 * still recorded in the hazard inbox, but it does not brick a legitimate local
 * act. Egress-shaped tools keep the hard block. Every other surface keeps the
 * scanner's own verdict, untouched. Loopback hosts are allowed because this
 * local-first app's providers legitimately live on this machine; LAN/other
 * private ranges stay refused.
 */
function createHarnessHazardPort(): HazardPort {
  const scanner = new HazardScanner(['localhost', '127.0.0.1', '::1'])
  return {
    scan(input: HazardScanInput): HazardScanOutcome {
      const outcome = scanner.scan(input)
      if (input.surface !== 'outbound' || EGRESS_SHAPED_TOOL.test(input.tool ?? '')) {
        return outcome
      }
      const findings = outcome.report.findings.map((finding) =>
        finding.kind === 'secret_exfil' && finding.verdict === 'block'
          ? { ...finding, verdict: 'redact' as const }
          : finding
      )
      const verdict = findings.some((finding) => finding.verdict === 'block')
        ? ('block' as const)
        : findings.some((finding) => finding.verdict === 'redact')
          ? ('redact' as const)
          : ('allow' as const)
      return { report: { ...outcome.report, findings, verdict }, redactedText: outcome.redactedText }
    }
  }
}

/**
 * The one seven-wall harness. Wall ① is the Policy Gateway above, adapted
 * through the kernel's own port helper so each call is evaluated exactly
 * once (the dispatch seam no longer evaluates the gateway separately).
 * Rate limits, capability authority, receipt chain and checkpoint ledger are
 * the kernel's own durable mechanisms (lazy root; nothing touches disk until
 * the first run).
 */
export const harnessKernel = new HarnessKernel({
  policy: policyPortFromGateway(policyGateway),
  hazard: createHarnessHazardPort(),
  /* A normal turn can dispatch dozens of calls to one tool in a burst; the
     kernel's default (30 burst, 2/s) would refuse ordinary work. 120/10
     keeps a runaway guard without tripping a healthy turn. */
  rateBurst: 120,
  ratePerToolPerSecond: 10
})

/* ── Sub-agent switchboard ──────────────────────────────────────────────── */

/** Wake reason for one proactive/sub-agent submission lane. */
function wakeReasonForLane(lane: SubmissionInput['lane']): WakeReason {
  switch (lane) {
    case 'routine':
      return 'routine'
    case 'task':
      return 'assignment'
    case 'channel':
      return 'comment'
    case 'main':
    default:
      return 'manual'
  }
}

/**
 * Delivers one prompt to an agent's lane through the Wake Queue (the app's
 * durable delivery rail). Returns the wake entry id as the delivery id.
 * `reason` overrides the lane's default wake reason when the caller knows
 * better (a sub-agent brief is a handoff, not a manual wake).
 */
async function submitToWakeLane(
  input: SubmissionInput,
  reason?: WakeReason
): Promise<{ deliveryId: string }> {
  const { entry } = wakeQueue.enqueue({
    agentId: input.coworkerId,
    reason: reason ?? wakeReasonForLane(input.lane),
    ...(input.refId !== null ? { taskId: input.refId } : {}),
    detail: input.prompt
  })
  return { deliveryId: entry.id }
}

/**
 * The runner bridge behind the switchboard: the one seam between the
 * switchboard's fenced mandate ledger and the shared sub-agent runner. Its
 * sources are lazy on purpose - the runner (and its durable store) is imported
 * only when a mandate actually runs, so this wiring module stays cheap at
 * import and no filesystem/Electron surface is touched at construction.
 */
export const subagentRunnerBridge = new SubagentRunnerBridge({
  runner: async () => (await import('../agent/subagents')).subagentService,
  board: () => subagentSwitchboard,
  teammates: () => teammateService
})

/**
 * The one switchboard. Hire adapts to the teammate registry: a mandate that
 * needs approval is *proposed* (a teammate that cannot act until a human
 * approves), everything else is created ready. Submission rides the Wake
 * Queue; retirement terminates the teammate profile. The runner bridge
 * settles a spawned run automatically from the real sub-agent run it starts
 * (or observes) for the hired worker, so the outcome is never left hanging.
 * `managerOf` is left out on purpose: the port is synchronous but the teammate
 * chain-of-command read is async, and a cached answer would go stale the
 * moment a seat moves.
 */
export const subagentSwitchboard = new SubagentSwitchboard({
  ports: {
    hire: async (input) => {
      /* The teammate registry only accepts a known teammate as manager; a
         task-scoped parent id is not one, so the seat is hired without a
         manager rather than refusing the spawn. The child is bound to the
         hiring coworker's engine at creation - crossing engines here would
         put a work sub-agent in the personal vault (or the reverse). */
      const manager = await teammateService.get(input.reportsTo)
      const shared = {
        name: input.name,
        job: input.title,
        instructions: input.instructions,
        reportsTo: manager ? input.reportsTo : null,
        ...(input.engineId !== undefined ? { engineId: input.engineId } : {}),
        ...(input.enabledTools !== undefined ? { enabledTools: [...input.enabledTools] } : {})
      }
      const teammate = input.requiresApproval
        ? await teammateService.proposeTeammate({ ...shared, proposedBy: 'subagent-switchboard' })
        : await teammateService.create({ ...shared, author: 'subagent-switchboard' })
      /* The run record does not store the role; remember it here so the
         runner run wears the matching staff voice and the read-only view can
         name it while this process lives. */
      subagentRunnerBridge.recordHiredRole(teammate.id, input.role)
      return { agentId: teammate.id }
    },
    submit: (input) =>
      submitToWakeLane(
        {
          coworkerId: input.agentId,
          prompt: input.prompt,
          refId: input.refId,
          lane: input.lane
        },
        'handoff'
      ),
    retire: async (agentId) => {
      const teammate = await teammateService.get(agentId)
      if (!teammate || teammate.status === 'terminated' || teammate.status === 'rejected') return
      await teammateService.terminateTeammate(agentId, 'subagent-switchboard')
    },
    cancelRun: (input) => subagentRunnerBridge.cancelRun(input),
    isBusy: async (agentId) => wakeQueue.pendingCount(agentId) > 0,
    awaitOutcome: (input) => subagentRunnerBridge.awaitOutcome(input)
  }
})

/**
 * The read-only switchboard surface: runs and calls with lifecycle metadata
 * only. The projection drops mandates, briefs, answers and settled result
 * text, so no agent content crosses IPC here.
 */
export async function getSubagentSwitchboardView(): Promise<SubagentSwitchboardView> {
  const [runs, calls] = await Promise.all([
    subagentSwitchboard.list(),
    subagentSwitchboard.history(SWITCHBOARD_VIEW_LIMIT)
  ])
  return projectSwitchboardView({
    runs,
    calls,
    roleOf: (childAgentId) => subagentRunnerBridge.roleOf(childAgentId)
  })
}

/* ── Proactive loop ─────────────────────────────────────────────────────── */

/** Maps the task store's statuses onto the collector's vocabulary. */
function proactiveTaskStatus(status: string): TaskSnapshot['status'] {
  switch (status) {
    case 'draft':
      return 'open'
    case 'running':
      return 'in_progress'
    case 'waiting':
    case 'paused':
    case 'error':
      return 'blocked'
    case 'done':
      return 'done'
    default:
      return 'open'
  }
}

/**
 * The one proactive loop over the app's real services:
 *
 * - tasks      the task store's summaries (read through a lazy import so the
 *              wiring module keeps its cheap import graph);
 * - goals      the Goal Graph;
 * - inbox      the human approval queues (Agent Authority + teammate
 *              routines);
 * - budget     the Wake Queue's spend assessments;
 * - submit     the Wake Queue's lanes;
 * - managerOf  the teammate chain of command.
 *
 * Responsibilities report none: the roster's responsibilities are template
 * data installed at bootstrap and no runtime measurement store exists yet,
 * so the honest snapshot is empty rather than invented.
 *
 * Constructing the loop starts nothing; timers only run after an explicit
 * `start()` (or a heartbeat sync), never at import.
 */
export const proactiveLoop = new ProactiveLoop({
  ports: {
    tasks: async () => {
      const { store } = await import('../store')
      return store.listTasks().map((task) => ({
        taskId: task.id,
        title: task.title,
        status: proactiveTaskStatus(task.status),
        ownerId: null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
      }))
    },
    goals: async () =>
      (await goalGraph.listGoals()).map((goal) => ({
        goalId: goal.id,
        title: goal.title,
        level: goal.parentGoalId === undefined ? ('company' as const) : ('project' as const),
        status:
          goal.status === 'achieved'
            ? ('achieved' as const)
            : goal.status === 'abandoned'
              ? ('retired' as const)
              : ('active' as const),
        ownerId: null,
        percent: null,
        markedAtRiskAt: null
      })),
    responsibilities: async () => [],
    inbox: async () => {
      const items: Array<{
        coworkerId: string
        kind: 'undelivered' | 'awaiting_answer' | 'awaiting_approval'
        subjectId: string | null
        since: string
      }> = []
      try {
        for (const approval of agentAuthority.listPendingApprovals()) {
          items.push({
            coworkerId: approval.agentId,
            kind: 'awaiting_approval',
            subjectId: approval.id,
            since: approval.requestedAt
          })
        }
      } catch {
        /* one failing queue leaves its own section empty */
      }
      try {
        for (const approval of await teammateRoutines.listApprovals(undefined, 'pending')) {
          items.push({
            coworkerId: approval.teammateId,
            kind: 'awaiting_approval',
            subjectId: approval.id,
            since: approval.requestedAt
          })
        }
      } catch {
        /* one failing queue leaves its own section empty */
      }
      return items
    },
    budget: async () => {
      const assessments = wakeQueue.listBudgets()
      if (assessments.length === 0) return { spentMicros: 0, capMicros: 0 }
      /* The company scope is the one ceiling that bounds everyone; when no
         company budget is configured, every scope's assessment is pooled so
         the pressure curve still sees the real spend pace. */
      const company = assessments.find((assessment) => assessment.scopeKind === 'company')
      const chosen = company ? [company] : assessments
      let spentMicros = 0
      let capMicros = 0
      for (const assessment of chosen) {
        const snapshot = budgetSnapshotFromAssessment(assessment)
        spentMicros += snapshot.spentMicros
        capMicros += snapshot.capMicros
      }
      return { spentMicros, capMicros }
    },
    rsirals: async () => rsiralsProactive().facts(),
    submit: submitToWakeLane,
    managerOf: async (coworkerId) => {
      /* A nudge owner is not always a registered teammate; an unknown id
         simply has no manager rather than aborting the escalation sweep. */
      try {
        return await managerFromChain((id) => teammateService.chainOfCommand(id))(coworkerId)
      } catch {
        return null
      }
    }
  }
})

/* ── Company bootstrapper ──────────────────────────────────────────────── */

/** The rolling cadence unit for one charter meeting kind. */
function cadenceUnitFor(kind: CadenceDefinition['kind']): CadenceDefinition['on'] {
  if (kind.startsWith('daily_')) return 'daily'
  if (kind.startsWith('weekly_')) return 'weekly'
  if (kind.startsWith('monthly_')) return 'monthly'
  return 'quarterly'
}

/** The stock hour for one cadence kind (matches the default rhythm). */
function cadenceHourFor(kind: CadenceDefinition['kind']): number {
  const hours: Record<CadenceDefinition['kind'], number> = {
    daily_standup: 9,
    weekly_business_review: 14,
    weekly_pipeline_review: 15,
    monthly_board_pack: 10,
    monthly_finance_close: 11,
    quarterly_planning: 9,
    quarterly_security_review: 13,
    annual_charter_review: 16
  }
  return hours[kind]
}

/**
 * The one company bootstrapper: instantiates the ready-made roster onto the
 * teammate registry, installs each seat's responsibilities as durable rules
 * in its own memory, creates its standing watches in the proactive loop,
 * opens one company goal per department in the Goal Graph and installs the
 * charter's meeting rhythm as cadence definitions.
 *
 * Ports with no honest field mapping are adapted, never faked: the
 * teammate registry has no role/glyph/budget columns (they are carried in
 * the instructions text instead), and the Goal Graph has no owner/level
 * fields (ownership is expressed in the goal title, KPIs become the
 * definition of done).
 */
export const companyBootstrapState = new CompanyBootstrapStateFile()

export const companyBootstrapper = new CompanyBootstrapper({
  stateFile: companyBootstrapState,
  ports: {
    hire: async (input) => {
      const teammate = await teammateService.create({
        name: input.name,
        job: input.title,
        instructions: [
          input.instructions,
          `Monthly budget envelope: ${(input.monthlyBudgetMicros / 1_000_000).toFixed(2)} dollars.`,
          `Role: ${input.role}. Accent: ${input.accentHue}.`
        ].join('\n\n'),
        reportsTo: input.reportsTo,
        author: 'company-bootstrap'
      })
      return { coworkerId: teammate.id }
    },
    isHired: async (coworkerId) => (await teammateService.get(coworkerId)) !== null,
    retire: async (coworkerId) => {
      const teammate = await teammateService.get(coworkerId)
      if (!teammate || teammate.status === 'terminated' || teammate.status === 'rejected') return
      await teammateService.terminateTeammate(coworkerId, 'company-dismantle')
    },
    addResponsibility: async (coworkerId, responsibility) => {
      await teammateService.remember({
        teammateId: coworkerId,
        kind: 'rule',
        text: `Standing responsibility (${responsibility.area}): ${responsibility.goodIs} [metric ${responsibility.metric}, target ${responsibility.target}]`,
        source: 'system'
      })
    },
    addWatch: async (coworkerId, watch) => {
      await proactiveLoop.watches.create({
        coworkerId,
        label: watch.label,
        signalKinds: watch.signalKinds,
        disposition: watch.disposition,
        cooldownMinutes: watch.cooldownMinutes,
        maxPerDay: watch.maxPerDay,
        severityFloor: watch.severityFloor,
        createdVia: 'company_template'
      })
    },
    createGoal: async (input) => {
      const goal = await goalGraph.createGoal({
        title: `${input.title} (owner ${input.ownerId})`,
        ...(input.kpis.length > 0 ? { definitionOfDone: input.kpis.join('; ') } : {})
      })
      return goal.id
    },
    installCadence: async ({ charter, assignments }) => {
      const definitions: CadenceDefinition[] = []
      for (const meeting of charter.meetings) {
        const chairId = assignments[meeting.chair]
        if (!chairId) continue
        definitions.push({
          kind: meeting.cadence,
          on: cadenceUnitFor(meeting.cadence),
          hourUtc: cadenceHourFor(meeting.cadence),
          chairId,
          attendeeIds: meeting.attendees
            .map((slug) => assignments[slug])
            .filter((id): id is string => id !== undefined),
          agenda: [...meeting.agenda],
          skipAfterHours: Math.max(6, Math.ceil(meeting.timeboxMinutes / 60) + 24)
        })
      }
      proactiveLoop.installCadence(definitions)
    },
    onBootstrapComplete: async () => {
      /* The company is live: sync one heartbeat per watched seat, then run
         the cadence/nudge sweep. Deliberate act, not import-time. */
      await proactiveLoop.syncLoops()
      proactiveLoop.start()
    }
  }
})

/* ── RSIRALS ↔ proactive bridge ────────────────────────────────────────── */

let rsiralsProactiveBridge: RsiralsProactiveBridge | null = null

/** Names the port and the reason when an RSIRALS binding cannot be satisfied. */
function reportRsiralsUnavailable(port: RsiralsUnavailablePort, reason: string): void {
  console.warn(`[rsirals-proactive] ${port} unavailable: ${reason}`)
}

/**
 * The one RSIRALS↔proactive bridge, built lazily so importing this module
 * touches no RSIRALS store:
 *
 * - facts: the RSIRALS product snapshot (skill library, candidate variant,
 *   regression guard, reflection backlog) feeds the proactive collector
 *   through the `rsirals` port above;
 * - reflect: a 'reflect' initiative runs the real L1 cycle (`L1Loop` over
 *   `L1Engine` from `rsirals/src/l1/index.ts`) over the substrate's measured
 *   outcome episodes;
 * - evolve: an 'evolve' initiative is HITL-gated - the ledger refuses it
 *   without a recorded human approval before this port is ever reached - then
 *   opens one real L4 run (`EvolutionLoop` from `rsirals/src/l4/index.ts`)
 *   behind the `HumanApprovalGate`, with that approval id as the gate's
 *   approval.
 *
 * Ports the tree cannot satisfy (the L4 model client, the benchmark executor)
 * fail with a typed error naming the port, so the initiative settles as a
 * failure and never as a silent success. Both triggers ride the existing
 * initiative ledger, so the master pause and the daily dispatch fence are the
 * same ones every self-initiated act obeys.
 */
export function rsiralsProactive(): RsiralsProactiveBridge {
  if (rsiralsProactiveBridge) return rsiralsProactiveBridge
  rsiralsProactiveBridge = new RsiralsProactiveBridge({
    initiatives: proactiveLoop.initiatives,
    paused: () => proactiveLoop.paused(),
    facts: async () => {
      const { rsiralsSnapshot } = await import('../selfimpulse/mission/rsiralsSnapshot')
      return factsFromSnapshot(rsiralsSnapshot())
    },
    reflect: createL1ReflectionPort({
      rootDir: getPaths().root,
      onUnavailable: reportRsiralsUnavailable
    }),
    evolve: createL4EvolutionPort({
      rootDir: getPaths().root,
      onUnavailable: reportRsiralsUnavailable
    })
  })
  return rsiralsProactiveBridge
}

/** Secret-free snapshot for the Settings status surface. Every section is
 * isolated: one failing store empties its own section, never the card. */
export interface AgentSystemsStatus {
  teammates: {
    id: string
    name: string
    job: string
    isPrimary: boolean
    /** Lifecycle state; only `ready` teammates can act. */
    status: TeammateLifecycleStatus
    /** Standing instructions (the brief), so the agent page can show and
     *  edit what every session starts with. */
    instructions?: string
    /** The coworker avatar's colour (degrees) and face/shape. */
    avatarHue: number
    avatarGlyph: TeammateAvatarGlyph
    avatarFace?: string
    /** The organization the coworker reports to, when the registry record
     *  carries one or its company seat states it. Absent is honest: the
     *  renderer shows "unassigned" rather than guessing. */
    department?: string
    /** The same organization under its registry-native field name. */
    departmentId?: string
  }[]
  credentialRefs: CredentialRefView[]
  toolTrust: { name: string; score: number; tier: string }[]
  openSandboxDenials: number
  pendingApprovals: number
  pendingHandoffsToPrimary: number
  routines: number
  /** Rewind classification timeline counts (all tasks in this process). */
  rewind: { trackedActions: number; irreversible: number }
  /** Agent Authority: registered identities, kill switch, approval queue. */
  agentAuthority: {
    agents: number
    revokedAgents: number
    killSwitchActive: boolean
    pendingApprovals: number
  }
  /** Sensitivity routing egress ledger summary (counts only, no content). */
  sensitivity: {
    total: number
    byRoute: Record<'local' | 'cloud' | 'redacted-cloud' | 'block', number>
  }
  /** Flight recorder chain state for this process's timeline. */
  flightRecorder: { events: number; verified: boolean }
  /** Live cowork plans under orchestration. */
  coworkPlans: number
  /** Configured spend budgets with current-month assessments (dashboard). */
  wakeBudgets: {
    scopeKind: string
    scopeId: string
    spentUsd: number
    limitUsd: number | null
    pct: number | null
    state: string
  }[]
  /** Durable run handles, newest first (dashboard runs view). */
  activeRuns: {
    total: number
    running: number
    paused: number
    recent: { runId: string; taskId: string; status: string; attempts: number; updatedAt: string }[]
  }
  /** Open budget incidents (warnings + hard-stops) over the spend ledger. */
  budgetIncidents: { open: number; hardStops: number }
  /** Independent outcome verifications recorded so far. */
  outcomeVerifications: number
  /** Operator-declared external agent runtimes registered. */
  externalAdapters: number
  /** Open budget incidents with the fields Mission Control acts on. */
  openIncidents: {
    id: string
    scopeKind: string
    scopeId: string
    threshold: string
    observedUsd: number
    limitUsd: number
    pct: number
    window: string
    createdAt: string
  }[]
  /** Active sandbox exception grants (revoked ones omitted). */
  sandboxGrants: {
    id: string
    namespaceId: string
    kind: string
    detail: string
    approvedBy: string
    createdAt: string
  }[]
  /** Operator-declared compute environments with last probe outcome. */
  computeDrivers: {
    id: string
    label: string
    kind: string
    enabled: boolean
    endpoint: string | null
    probeState: string
    lastProbeAt: string | null
    lastProbeDetail: string | null
  }[]
  /** Proceeder loop status (metadata/counts only; null until first use). */
  proceeder: {
    state: string
    mode: string
    plannerRef: string
    framesSent: number
    framesSkipped: number
    stepsRun: number
    journalEntries: number
    lastError?: string
  } | null
}

export async function getAgentSystemsStatus(): Promise<AgentSystemsStatus> {
  const status: AgentSystemsStatus = {
    teammates: [],
    credentialRefs: [],
    toolTrust: [],
    openSandboxDenials: 0,
    pendingApprovals: 0,
    pendingHandoffsToPrimary: 0,
    routines: 0,
    rewind: { trackedActions: 0, irreversible: 0 },
    agentAuthority: { agents: 0, revokedAgents: 0, killSwitchActive: false, pendingApprovals: 0 },
    sensitivity: {
      total: 0,
      byRoute: { local: 0, cloud: 0, 'redacted-cloud': 0, block: 0 }
    },
    flightRecorder: { events: 0, verified: true },
    coworkPlans: 0,
    wakeBudgets: [],
    activeRuns: { total: 0, running: 0, paused: 0, recent: [] },
    budgetIncidents: { open: 0, hardStops: 0 },
    outcomeVerifications: 0,
    externalAdapters: 0,
    openIncidents: [],
    sandboxGrants: [],
    computeDrivers: [],
    proceeder: null
  }
  try {
    const teammates = await teammateService.list()
    /* A teammate's department is its company seat's - the teammate registry
       has no department column. The bootstrap assignment maps position slug ->
       coworker id and the roster knows each position's department. A registry
       record that already carries department/departmentId is forwarded
       verbatim instead. */
    const seatDepartment = new Map<string, string>()
    try {
      const company = await companyBootstrapState.read()
      for (const [slug, coworkerId] of Object.entries(company.positionAssignments)) {
        const departmentId = positionBySlug(slug)?.departmentId
        if (departmentId) seatDepartment.set(coworkerId, departmentId)
      }
    } catch {
      /* no readable company state: every teammate stays honestly unassigned */
    }
    status.teammates = teammates.map((t) => {
      const record = t as typeof t & { department?: string; departmentId?: string }
      const seat = seatDepartment.get(t.id)
      return {
        id: t.id,
        name: t.name,
        job: t.job,
        isPrimary: t.isPrimary,
        status: t.status,
        instructions: t.instructions,
        avatarHue: t.avatarHue,
        avatarGlyph: t.avatarGlyph,
        ...(t.avatarFace === undefined ? {} : { avatarFace: t.avatarFace }),
        department: record.department ?? seat,
        departmentId: record.departmentId ?? seat
      }
    })
  } catch {
    /* section stays empty */
  }
  try {
    status.credentialRefs = credentialProxy.list()
  } catch {
    /* section stays empty */
  }
  try {
    status.toolTrust = toolTrust.list().map((t) => ({ name: t.name, score: t.score, tier: t.tier }))
  } catch {
    /* section stays empty */
  }
  try {
    status.openSandboxDenials = agentIam.listDenials().filter((d) => d.status === 'open').length
  } catch {
    /* section stays empty */
  }
  try {
    const approvals = await teammateRoutines.listApprovals(undefined, 'pending')
    status.pendingApprovals = approvals.length
  } catch {
    /* section stays empty */
  }
  try {
    const primary = await teammateService.primary()
    if (primary) {
      const handoffs = await teammateRoutines.pendingHandoffs(primary.id)
      status.pendingHandoffsToPrimary = handoffs.length
    }
  } catch {
    /* section stays empty */
  }
  try {
    const routines = await teammateRoutines.listRoutines()
    status.routines = routines.filter((r) => r.enabled).length
  } catch {
    /* section stays empty */
  }
  try {
    const snapshot = agentAuthority.activitySnapshot()
    status.agentAuthority = {
      agents: snapshot.agents.length,
      revokedAgents: snapshot.agents.filter((a) => a.revoked).length,
      killSwitchActive: snapshot.killSwitchActive,
      pendingApprovals: snapshot.pendingApprovals
    }
  } catch {
    /* section stays empty */
  }
  try {
    status.rewind = rewindGuard.stats()
  } catch {
    /* section stays empty */
  }
  try {
    const summary = sensitivityRouter.summary()
    status.sensitivity = { total: summary.total, byRoute: summary.byRoute }
  } catch {
    /* section stays empty */
  }
  try {
    status.flightRecorder = {
      events: flightRecorder.events().length,
      verified: flightRecorder.verify().ok
    }
  } catch {
    /* section stays empty */
  }
  try {
    status.coworkPlans = coworkOrchestrator.listPlans().length
  } catch {
    /* section stays empty */
  }
  try {
    status.wakeBudgets = wakeQueue.listBudgets().map((b) => ({
      scopeKind: b.scopeKind,
      scopeId: b.scopeId,
      spentUsd: b.spentUsd,
      limitUsd: b.limitUsd,
      pct: b.pct,
      state: b.state
    }))
  } catch {
    /* section stays empty */
  }
  try {
    const runs = runControl.listRuns(50)
    status.activeRuns = {
      total: runs.length,
      running: runs.filter((r) => r.status === 'running').length,
      paused: runs.filter((r) => r.status === 'paused').length,
      recent: runs.slice(0, 12).map((r) => ({
        runId: r.runId,
        taskId: r.taskId,
        status: r.status,
        attempts: r.attempts,
        updatedAt: r.updatedAt
      }))
    }
  } catch {
    /* section stays empty */
  }
  try {
    const open = budgetIncidents.openIncidents()
    status.budgetIncidents = {
      open: open.length,
      hardStops: open.filter((incident) => incident.threshold === 'hard-stop').length
    }
  } catch {
    /* section stays empty */
  }
  try {
    status.outcomeVerifications = (await outcomeVerifier.listVerifications()).length
  } catch {
    /* section stays empty */
  }
  try {
    status.externalAdapters = externalAdapters.list().length
  } catch {
    /* section stays empty */
  }
  try {
    status.openIncidents = budgetIncidents.openIncidents().map((incident) => ({
      id: incident.id,
      scopeKind: incident.scopeKind,
      scopeId: incident.scopeId,
      threshold: incident.threshold,
      observedUsd: incident.observedUsd,
      limitUsd: incident.limitUsd,
      pct: incident.pct,
      window: incident.window,
      createdAt: incident.createdAt
    }))
  } catch {
    /* section stays empty */
  }
  try {
    status.sandboxGrants = agentIam
      .listGrants()
      .filter((grant) => !grant.revoked)
      .map((grant) => ({
        id: grant.id,
        namespaceId: grant.namespaceId,
        kind: grant.kind,
        detail: grant.detail,
        approvedBy: grant.approvedBy,
        createdAt: grant.createdAt
      }))
  } catch {
    /* section stays empty */
  }
  try {
    status.computeDrivers = computeDrivers.list().map((driver) => ({
      id: driver.id,
      label: driver.label,
      kind: driver.kind,
      enabled: driver.enabled,
      endpoint: driver.endpoint ?? null,
      probeState: driver.probeState,
      lastProbeAt: driver.lastProbeAt,
      lastProbeDetail: driver.lastProbeDetail
    }))
  } catch {
    /* section stays empty */
  }
  try {
    status.proceeder = proceederInstance ? proceederInstance.status() : null
  } catch {
    /* section stays null: status must never fail the card */
  }
  return status
}
