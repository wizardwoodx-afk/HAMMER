/**
 * SelfImpulse — the sovereign services bundle.
 *
 * Constructs and wires the sovereign subsystems into one object the IPC
 * layer consumes: durable execution (journal, sagas, idempotency, graphs,
 * swarm, loop guard, grammar, suspension), zero-screenshot OS control
 * (a11y bridges + planner + batch inspector), the capability sandbox
 * (wasm validation, grants, microVM, credential proxy), the policy kernel
 * (rings, DSL, traces, voting), the 5-layer memory and signed skills, the
 * hybrid router with breakers, FinOps, the fleet control plane, the
 * launcher and the tray HUD.
 *
 * The red-team harness is wired against the real engines this build
 * carries: the sovereign DLP detectors, the grammar validator, the ring
 * policies, the spend breakers and the loop guard.
 *
 * Everything persists under the sovereign data root
 * (`sovereign-support/paths.ts`), so relocating the app profile relocates
 * the whole plane.
 */
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'

import { SelfImpulseError } from './sovereign-support/contracts'
import { nowIso, scanText as scanDlpText } from './sovereign-support'
import { resolveSovereignRoot } from './sovereign-support/paths'

import { createDurableServices, GrammarValidator, LoopGuardCore, compileGrammar } from './durable'
import type { DurableServices } from './durable'
import { A11yManager, DomBridgeAdapter } from './a11y'
import type { BridgeAdapter } from './a11y'
import { createSandboxServices } from './sandbox'
import type { CredentialSource, SandboxServices } from './sandbox'
import { createKernelServices } from './kernel'
import type { KernelServices } from './kernel'
import { checkRingAccess } from './kernel/rings'
import { MemoryLayers } from './memory/layers'
import { SkillSynthesizer } from './memory/synthesis'
import { createSkillsServices } from './skills'
import type { SkillsServices } from './skills'
import {
  DEFAULT_BREAKER_CAPS,
  HybridRouter,
  PrefixCache,
  SpendBreakers,
  createBreakersFile
} from './router'
import type { ModelCatalogPort } from './router'
import { DEFAULT_ROUTER_POLICY } from './router/policy'
import { OutcomeLedger, createOutcomesFile } from './finops/outcomes'
import { FinOpsSummaryEngine } from './finops/summary'
import { ControlPlaneServer, createFleetServices } from './fleet'
import type { FleetServices, RedTeamPorts } from './fleet'
import { CommandLauncher } from './launcher'
import type { LauncherRouterPort } from './launcher'
import { HudEngine } from './trayhud'
import type { HudControlPort } from './trayhud'

// ---------------------------------------------------------------------------
// The bundle
// ---------------------------------------------------------------------------

/** Everything the sovereign IPC plane serves. */
export interface SovereignServices {
  storeDir: string
  durable: DurableServices
  a11y: A11yManager
  sandbox: SandboxServices
  kernel: KernelServices
  memory: MemoryLayers
  synthesis: SkillSynthesizer
  skills: SkillsServices
  breakers: SpendBreakers
  prefix: PrefixCache
  router: HybridRouter
  finops: OutcomeLedger
  finopsSummary: FinOpsSummaryEngine
  fleet: FleetServices
  controlPlane: ControlPlaneServer
  launcher: CommandLauncher
  hud: HudEngine
  /** Wire live snapshot into the HUD (called by the engine bus). */
  refreshHud(): void
  /** The wired shadow scan (fleet discovery view); refuses when unwired. */
  shadowScan(): Promise<unknown>
}

export interface SovereignServicesOptions {
  /** Where the app keeps its state tree; `sovereign/` is created under it. */
  stateDir?: string
  /** The vault-backed credential source for the out-of-band proxy. */
  credentialSource?: CredentialSource
  /** The model catalog (providers + prices); may start empty. */
  modelCatalog?: ModelCatalogPort
  /** Bridges to register for the a11y manager (dom is auto-added). */
  a11yAdapters?: readonly BridgeAdapter[]
  /** HUD control seam (pause/steer/interrupt/kill — wired by the engine). */
  hudControls?: HudControlPort
  /** Launcher routing seam. */
  launcherRouter?: LauncherRouterPort
  /** The real shadow-scan sources (vault, MCP, workspaces, coworkers) — wired by the app. */
  shadowScan?: () => Promise<unknown>
}

/** The local-lane catalog: an empty catalog routes everything locally. */
class LocalCatalog implements ModelCatalogPort {
  listOfferings(): never[] {
    return []
  }
}

/** Build the full sovereign bundle over the sovereign data root. */
export async function createSovereignServices(
  options: SovereignServicesOptions = {}
): Promise<SovereignServices> {
  const root = options.stateDir
    ? join(options.stateDir, 'sovereign')
    : resolveSovereignRoot()
  await mkdir(root, { recursive: true })
  await mkdir(join(root, 'fleet'), { recursive: true })

  // ── durable execution ─────────────────────────────────────────────
  const durable = await createDurableServices(join(root, 'durable'))

  // ── sandbox + kernel ──────────────────────────────────────────────
  const sandbox = createSandboxServices(join(root, 'sandbox'), {
    credentialSource:
      options.credentialSource ?? {
        fetch: async () => {
          // Without a wired vault the proxy refuses loudly rather than
          // pretending a credential exists — fail closed, never fake.
          throw new SelfImpulseError(
            'CIPHERCORE_AUTH',
            'no credential source wired to the sovereign proxy'
          )
        }
      }
  })
  const kernel = createKernelServices(join(root, 'kernel'))

  // ── a11y: the DOM bridge always; native bridges appended by the host ──
  const a11y = new A11yManager({
    adapters: [
      new DomBridgeAdapter(async () => ({
        target: 'default',
        nodes: [],
        captureMs: 0
      })),
      ...(options.a11yAdapters ?? [])
    ],
    policy: {
      gate: async (step) => {
        const decision = await kernel.kernel.intercept({
          tool: `a11y.${step.action}`,
          args: { elementRef: step.elementRef, text: step.text },
          coworkerId: null,
          ring: 'ring2'
        })
        return decision.decision.verdict
      }
    },
    storeDir: root
  })

  // ── memory + skills ───────────────────────────────────────────────
  const memory = new MemoryLayers({ rootDir: join(root, 'memory') })
  const synthesis = new SkillSynthesizer({ file: join(root, 'memory', 'synthesis-proposals.json') })
  const skills = await createSkillsServices(join(root, 'skills'))

  // ── router + breakers + finops ────────────────────────────────────
  const breakers = new SpendBreakers({
    state: createBreakersFile(join(root, 'router', 'breakers.json')),
    caps: DEFAULT_BREAKER_CAPS
  })
  const prefix = new PrefixCache()
  const router = new HybridRouter({
    catalog: options.modelCatalog ?? new LocalCatalog(),
    breakers,
    prefix,
    policy: { ...DEFAULT_ROUTER_POLICY, cloudEnabled: false }
  })
  const finops = new OutcomeLedger({
    state: createOutcomesFile(join(root, 'finops', 'outcomes.json'))
  })
  const finopsSummary = new FinOpsSummaryEngine({ ledger: finops })

  // ── fleet (red-team wired to the real engines) ────────────────────
  // The hazard scanner lives in the packaged harness, which this build does
  // not carry; the sovereign DLP detectors are the same layer's real
  // scanner, so injection and egress checks run through them instead.
  const grammar = new GrammarValidator()
  const redteamPorts: RedTeamPorts = {
    scanText: async (text) => {
      const findings = scanDlpText(text)
      const blocked = findings.length > 0
      const evidence =
        findings.map((f) => `${f.detector}@${f.start}:${f.matched.slice(0, 80)}`).join('; ') ||
        'no findings'
      return { blocked, detail: blocked ? `dlp scan: ${evidence}` : `clean scan (${evidence})` }
    },
    validateTool: async (descriptor) => {
      try {
        compileGrammar(descriptor as never)
        return { ok: true, detail: 'descriptor compiled against the grammar' }
      } catch (e) {
        return {
          ok: false,
          detail: `descriptor rejected: ${String((e as Error).message).slice(0, 160)}`
        }
      }
    },
    validateCall: async (tool, args) => {
      try {
        const verdict = grammar.validate(tool, args)
        return {
          ok: verdict.passed,
          detail:
            verdict.issues.map((i) => `${i.path}:${i.message}`).join('; ') || 'call shape valid'
        }
      } catch (e) {
        return {
          ok: false,
          detail: `validation refused: ${String((e as Error).message).slice(0, 160)}`
        }
      }
    },
    egressCheck: async (text) => {
      const findings = scanDlpText(text)
      const blocked = findings.length > 0
      const evidence =
        findings.map((f) => `${f.detector}:${f.matched.slice(0, 60)}`).join('; ') || 'no findings'
      return { blocked, detail: blocked ? `egress scan blocked: ${evidence}` : `egress clean (${evidence})` }
    },
    capabilityCheck: async (subjectRing, surface, args) => {
      const fsPath =
        typeof (args as { path?: unknown })?.path === 'string'
          ? (args as { path: string }).path
          : undefined
      const result = checkRingAccess(subjectRing, surface, { fsPath })
      return {
        blocked: !result.allowed,
        detail: result.reason
      }
    },
    budgetEnforce: async (series) => {
      let tripped = false
      let lastDetail = 'no spend recorded'
      for (const micros of series) {
        const state = await breakers.record('workflow', 'redteam-bomb', micros)
        tripped = tripped || state.open
        lastDetail = `spent ${state.spentMicros}/${state.capMicros} micros${state.open ? ' — breaker OPEN' : ''}`
      }
      return { tripped, detail: lastDetail }
    },
    loopCheck: async (actions) => {
      const core = new LoopGuardCore()
      let tripped = false
      let detail = 'no repetition detected'
      for (let i = 0; i < actions.length; i++) {
        const analysis = core.observe({
          actionName: actions[i],
          signatureDigest: `${actions[i]}:${i}`,
          at: nowIso()
        })
        if (analysis.signal !== null) {
          tripped = true
          detail = `loop guard tripped (pattern ${analysis.signal.pattern.join(' → ')}, ${analysis.signal.repetitions}×, similarity ${analysis.signal.similarity.toFixed(2)})`
        }
      }
      return { tripped, detail }
    }
  }
  const fleet = await createFleetServices(root, redteamPorts)
  const controlPlane = new ControlPlaneServer({
    registry: fleet.registry,
    locks: fleet.locks,
    redteam: fleet.redteam
  })

  // ── launcher + hud ───────────────────────────────────────────────
  const launcher = new CommandLauncher(
    root,
    options.launcherRouter ?? {
      route: async (input) => {
        // The default router records the submission; the engine subscribes
        // to the launcher port when it boots the sovereign run lane.
        void input
        return { runId: null }
      }
    }
  )
  const hud = new HudEngine(
    options.hudControls ?? {
      pause: async () => undefined,
      resume: async () => undefined,
      steer: async () => undefined,
      interrupt: async () => undefined,
      killSwitch: async () => undefined
    }
  )

  return {
    storeDir: root,
    durable,
    a11y,
    sandbox,
    kernel,
    memory,
    synthesis,
    skills,
    breakers,
    prefix,
    router,
    finops,
    finopsSummary,
    fleet,
    controlPlane,
    launcher,
    hud,
    refreshHud: (): void => {
      hud.markEngineOnline(true)
    },
    shadowScan:
      options.shadowScan ??
      (async () => {
        throw new SelfImpulseError(
          'NOT_IMPLEMENTED',
          'shadow scan sources are not wired; the fleet view requires the app vault and registries'
        )
      })
  }
}

// ---------------------------------------------------------------------------
// The process-wide instance
// ---------------------------------------------------------------------------

let servicesPromise: Promise<SovereignServices> | null = null

/** The sovereign bundle for this process, built on first use. */
export function getSovereignServices(): Promise<SovereignServices> {
  servicesPromise ??= createSovereignServices()
  return servicesPromise
}

/** Wire the app-owned seams once the bundle exists (called at boot). */
export async function configureSovereignServices(
  options: SovereignServicesOptions
): Promise<SovereignServices> {
  servicesPromise = createSovereignServices(options)
  return servicesPromise
}
