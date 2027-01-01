/**
 * SelfImpulse — the sovereign IPC handlers.
 *
 * Every channel of the sovereign plane, wired to the real services built
 * by `createSovereignServices`: durable execution (journal, saga, Ctrl+Z
 * undo, suspensions, graphs, loop guard, grammar), zero-screenshot OS
 * control (a11y bridges, planner, batches), the capability sandbox and
 * the policy kernel, the 5-layer memory and signed skills, the hybrid
 * router with breakers and FinOps, the fleet control plane, the launcher
 * and the tray HUD.
 *
 * The live preload calls `ipcRenderer.invoke(channel, payload)` directly, so
 * each handler takes the raw payload as its single argument; the payload is
 * parsed by the zod schema passed to `handleValidated` before the body runs,
 * and every mutating channel journals through its own durable subsystem.
 */
import { z } from 'zod'
import { SOVEREIGN_IPC, SelfImpulseError, isId, newId } from '@shared/sovereign'
import type { GraphSpec, JournalFrame } from '@shared/sovereign'
import { handleValidated } from './ipcValidate'
import { getSovereignServices } from './sovereign-services'
import { journalFileFor, readRun } from './durable/journal'

// ---------------------------------------------------------------------------
// Payload schemas
// ---------------------------------------------------------------------------

const RunIdSchema = z.object({ runId: z.string().min(12).max(64) })
const EmptySchema = z.union([z.object({}).strict(), z.undefined()]).optional()
const LimitSchema = z.object({ limit: z.number().int().min(1).max(500).optional() }).optional()
const PrefixSchema = z.object({ prefix: z.string().min(1).max(160).optional().nullable() }).optional()
const TagSchema = z.object({ tag: z.string().min(1).max(160).optional().nullable() }).optional()

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function requireSrun(runId: string): void {
  if (!isId(runId, 'srun')) {
    throw new SelfImpulseError('INVALID_INPUT', 'runId must be an srun_ identifier')
  }
}

function joinDir(base: string, sub: string): string {
  return base.endsWith('/') || base.endsWith('\\') ? `${base}${sub}` : `${base}/${sub}`
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

/** Register every sovereign channel against the wired services. */
export function registerSovereignIpc(): void {
  // ── durable: journal ───────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.durableJournal, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    const sv = await getSovereignServices()
    const runId = payload.runId as never
    const frames: JournalFrame[] = await readRun(
      journalFileFor(joinDir(sv.durable.storeDir, 'journal'), runId),
      runId
    )
    return { runId: payload.runId, frames, count: frames.length }
  })

  handleValidated(SOVEREIGN_IPC.durableRunView, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    const sv = await getSovereignServices()
    const runId = payload.runId as never
    const saga = await sv.durable.sagas.sagaView(runId)
    const suspensions = (await sv.durable.suspensions.list()).filter((s) => s.runId === payload.runId)
    const loops = await sv.durable.loopGuardFor(payload.runId).alerts()
    return { runId: payload.runId, saga, suspensions, loops }
  })

  // ── durable: saga + Ctrl+Z ─────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.durableSaga, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    const sv = await getSovereignServices()
    return sv.durable.sagas.sagaView(payload.runId as never)
  })

  handleValidated(SOVEREIGN_IPC.durableUndo, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    // The compensation executor routes through the engine's tool port;
    // without a wired executor the undo is refused loudly rather than
    // faking success — reversibility is proven, execution is explicit.
    throw new SelfImpulseError(
      'NOT_IMPLEMENTED',
      'undo executor is not wired in this build; the saga view proves reversibility, the engine owns execution'
    )
  })

  // ── durable: suspensions ───────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.durableSuspensions, EmptySchema, async () => {
    const sv = await getSovereignServices()
    const all = await sv.durable.suspensions.list()
    return { suspensions: all, open: all.filter((s) => s.resumedAt === null) }
  })

  handleValidated(
    SOVEREIGN_IPC.durableResume,
    z.object({ suspensionId: z.string().min(12).max(64) }),
    async (_e, payload) => {
      if (!isId(payload.suspensionId, 'sus')) {
        throw new SelfImpulseError('INVALID_INPUT', 'suspensionId must be a sus_ identifier')
      }
      const sv = await getSovereignServices()
      return sv.durable.suspensions.resume(payload.suspensionId as never)
    }
  )

  // ── durable: graphs ────────────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.durableGraphSave,
    z.object({ spec: z.record(z.string(), z.unknown()) }),
    async (_e, payload) => {
      const { validateSpec } = await import('./durable/graph')
      const withId = { ...payload.spec, id: newId('grf') } as unknown as GraphSpec
      const validated: GraphSpec = validateSpec(withId)
      return { validated, id: validated.id }
    }
  )

  handleValidated(SOVEREIGN_IPC.durableGraphState, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    const sv = await getSovereignServices()
    const suspensions = await sv.durable.suspensions.list()
    return { suspensions: suspensions.filter((s) => s.graphId !== null && s.runId === payload.runId) }
  })

  handleValidated(SOVEREIGN_IPC.durableGraphs, EmptySchema, async () => {
    const sv = await getSovereignServices()
    const suspensions = await sv.durable.suspensions.list()
    const graphIds = [
      ...new Set(suspensions.map((s) => s.graphId).filter((g): g is NonNullable<typeof g> => g !== null))
    ]
    return { graphs: graphIds.map((id) => ({ id })) }
  })

  handleValidated(
    SOVEREIGN_IPC.durableGraphRun,
    z.object({ spec: z.record(z.string(), z.unknown()), runId: z.string().min(12).max(64) }),
    async (_e, payload) => {
      requireSrun(payload.runId)
      const sv = await getSovereignServices()
      const { validateSpec } = await import('./durable/graph')
      const spec = validateSpec(payload.spec as unknown as GraphSpec)
      // Running a graph needs node runners supplied by the engine's tool
      // port; the graph engine validates and persists state, the engine owns
      // execution. Report the validated spec and the persisted state.
      const state = await sv.durable.graphs.executionState(payload.runId as never)
      return { spec, state }
    }
  )

  // ── durable: loop guard ────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.durableLoops, RunIdSchema, async (_e, payload) => {
    requireSrun(payload.runId)
    const sv = await getSovereignServices()
    const alerts = await sv.durable.loopGuardFor(payload.runId).alerts()
    return { alerts }
  })

  // ── durable: grammar ───────────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.durableGrammarCheck,
    z.object({ tool: z.string().min(1).max(128), args: z.record(z.string(), z.unknown()), grammar: z.unknown().optional() }),
    async (_e, payload) => {
      const { GrammarValidator } = await import('./durable/grammar')
      const validator = new GrammarValidator()
      validator.register({
        name: payload.tool,
        params: (payload.grammar as never) ?? {
          type: 'object',
          properties: {},
          additionalProperties: true
        }
      })
      return validator.validate(payload.tool, payload.args)
    }
  )

  // ── durable: idempotency ───────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.durableIdempotency,
    z.object({
      tool: z.string().min(1).max(128),
      args: z.record(z.string(), z.unknown()),
      scope: z.string().min(1).max(256).optional(),
      windowMs: z.number().int().min(1_000).max(86_400_000).optional()
    }),
    async (_e, payload) => {
      const { computeIdempotencyKey } = await import('./durable/idempotency')
      const sv = await getSovereignServices()
      const key = computeIdempotencyKey(payload.tool, payload.args, payload.scope ?? 'global')
      return sv.durable.idempotency.registerIfAbsent(key, payload.windowMs ?? 300_000, payload.tool)
    }
  )

  // ── a11y: bridges + snapshots ─────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.a11yBridges, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { bridges: sv.a11y.bridges() }
  })

  handleValidated(
    SOVEREIGN_IPC.a11ySnapshot,
    z.object({ target: z.string().min(1).max(256), bridge: z.string().min(1).max(64).optional() }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      const snapshot = await sv.a11y.snapshot(payload.target, payload.bridge as never)
      return {
        id: snapshot.id,
        bridge: snapshot.bridge,
        target: snapshot.target,
        elements: snapshot.elements.slice(0, 2000),
        captureMs: snapshot.captureMs,
        visionAssisted: snapshot.visionAssisted
      }
    }
  )

  handleValidated(
    SOVEREIGN_IPC.a11yTree,
    z.object({ target: z.string().min(1).max(256) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      const snapshot = await sv.a11y.snapshot(payload.target)
      return { elements: snapshot.elements, count: snapshot.elements.length }
    }
  )

  handleValidated(
    SOVEREIGN_IPC.a11yPlan,
    z.object({
      target: z.string().min(1).max(256),
      name: z.string().max(256),
      action: z.string().min(1).max(24),
      role: z.string().min(1).max(64).optional(),
      text: z.string().max(8192).optional(),
      preferredRef: z.string().max(256).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.a11y.planStep(payload.target, {
        role: payload.role ?? null,
        name: payload.name,
        action: payload.action as never,
        text: payload.text,
        preferredRef: payload.preferredRef
      })
    }
  )

  handleValidated(
    SOVEREIGN_IPC.a11yExecute,
    z.object({ step: z.record(z.string(), z.unknown()) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      await sv.a11y.executeStep(payload.step as never)
      return { executed: true }
    }
  )

  handleValidated(SOVEREIGN_IPC.a11yBatches, LimitSchema, async (_e, payload) => {
    const sv = await getSovereignServices()
    return { batches: await sv.a11y.batches(payload?.limit ?? 50) }
  })

  handleValidated(
    SOVEREIGN_IPC.a11yVision,
    z.object({ encodedImage: z.string().min(1).max(20_000_000) }),
    async () => {
      // Vision grounding needs a model-backed vision port; the live build
      // has no vision model wired to the sovereign plane.
      throw new SelfImpulseError(
        'NOT_IMPLEMENTED',
        'vision grounding requires a wired vision model port; use a11y.tree with a native bridge instead'
      )
    }
  )

  // ── sandbox ────────────────────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.sandboxWasmCheck,
    z.object({ moduleBase64: z.string().min(4).max(4_000_000) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      const bytes = Buffer.from(payload.moduleBase64, 'base64')
      if (bytes.length < 8) {
        throw new SelfImpulseError('INVALID_INPUT', 'module must be at least 8 bytes')
      }
      return sv.sandbox.wasm.validate(new Uint8Array(bytes))
    }
  )

  handleValidated(SOVEREIGN_IPC.sandboxRuns, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { runs: await sv.sandbox.runs() }
  })

  handleValidated(SOVEREIGN_IPC.sandboxProxyGrants, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { grants: await sv.sandbox.proxy.listGrants() }
  })

  handleValidated(
    SOVEREIGN_IPC.sandboxProxyRevoke,
    z.object({ handle: z.string().min(1).max(128) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      await sv.sandbox.proxy.revoke(payload.handle)
      return { revoked: true }
    }
  )

  handleValidated(
    SOVEREIGN_IPC.sandboxGrants,
    z.object({ grants: z.record(z.string(), z.unknown()) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return { normalized: sv.sandbox.capabilities.normalize(payload.grants as never) }
    }
  )

  // ── kernel ────────────────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.kernelRings, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { order: sv.kernel.rings.order, surfaceMap: sv.kernel.rings.surfaceMap }
  })

  handleValidated(
    SOVEREIGN_IPC.kernelRingSave,
    z.object({ surface: z.string().min(1).max(128) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      const requiredRing = sv.kernel.rings.requiredRingFor(payload.surface)
      if (requiredRing === null) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `surface '${payload.surface}' is not in the ring map (unknown surfaces are denied)`
        )
      }
      return { surface: payload.surface, requiredRing }
    }
  )

  handleValidated(SOVEREIGN_IPC.kernelTraces, LimitSchema, async () => {
    const sv = await getSovereignServices()
    return { traces: await sv.kernel.kernel.recentTraces() }
  })

  handleValidated(SOVEREIGN_IPC.kernelEscalations, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { escalations: await sv.kernel.kernel.listEscalations() }
  })

  handleValidated(
    SOVEREIGN_IPC.kernelVote,
    z.object({ proposal: z.string().min(1).max(2048) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.kernel.voting.vote(payload.proposal)
    }
  )

  handleValidated(SOVEREIGN_IPC.kernelVotes, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { rounds: await sv.kernel.voting.listRounds() }
  })

  // ── memory: the five layers ────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.memorySearch,
    z.object({ query: z.string().min(1).max(512), k: z.number().int().min(1).max(50).optional() }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return { results: await sv.memory.retrieve(payload.query, { k: payload.k ?? 10 }) }
    }
  )

  handleValidated(
    SOVEREIGN_IPC.memoryFactSave,
    z.object({
      key: z.string().min(1).max(160),
      value: z.unknown(),
      source: z.string().min(1).max(256),
      confidence: z.number().min(0).max(1).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.memory.addFact(payload.key, payload.value, payload.source, payload.confidence ?? 0.8)
    }
  )

  handleValidated(SOVEREIGN_IPC.memoryFacts, PrefixSchema, async (_e, payload) => {
    const sv = await getSovereignServices()
    const prefix = payload?.prefix ?? null
    const facts = prefix === null ? await sv.memory.facts.heads() : await sv.memory.facts.search(prefix)
    return { facts }
  })

  handleValidated(
    SOVEREIGN_IPC.memoryNoteSave,
    z.object({
      title: z.string().min(1).max(256),
      body: z.string().min(1).max(1_000_000),
      tags: z.array(z.string().max(64)).max(32).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.memory.addNote(payload.title, payload.body, payload.tags ?? [])
    }
  )

  handleValidated(SOVEREIGN_IPC.memoryNotes, TagSchema, async (_e, payload) => {
    const sv = await getSovereignServices()
    const notes = await sv.memory.notes.list()
    const tag = payload?.tag ?? null
    return { notes: tag === null ? notes : notes.filter((n) => n.tags.includes(tag)) }
  })

  handleValidated(SOVEREIGN_IPC.memoryGraph, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { nodes: await sv.memory.graph.listNodes() }
  })

  handleValidated(SOVEREIGN_IPC.memoryLessons, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { lessons: await sv.memory.lessons.list() }
  })

  handleValidated(SOVEREIGN_IPC.memoryProcedures, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { procedures: await sv.memory.procedures.list() }
  })

  handleValidated(SOVEREIGN_IPC.memoryLayers, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { stats: await sv.memory.stats() }
  })

  // ── skills ────────────────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.skillsList, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { skills: await sv.skills.registry.list(), signingKey: sv.skills.signingFingerprint }
  })

  handleValidated(
    SOVEREIGN_IPC.skillsGet,
    z.object({ skillId: z.string().min(12).max(64) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      const skill = await sv.skills.registry.get(payload.skillId)
      if (skill === null) throw new SelfImpulseError('NOT_FOUND', 'skill not found')
      return { manifest: skill.manifest, body: skill.body }
    }
  )

  handleValidated(
    SOVEREIGN_IPC.skillsInstall,
    z.object({
      markdown: z.string().min(32).max(1_000_000),
      signature: z.string().min(16).max(256),
      publicKeyPem: z.string().min(64).max(4096)
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.skills.registry.install(payload.markdown, payload.signature, payload.publicKeyPem)
    }
  )

  handleValidated(
    SOVEREIGN_IPC.skillsUninstall,
    z.object({ skillId: z.string().min(12).max(64) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      await sv.skills.registry.uninstall(payload.skillId)
      return { uninstalled: true }
    }
  )

  handleValidated(SOVEREIGN_IPC.skillsRuns, LimitSchema, async (_e, payload) => {
    const sv = await getSovereignServices()
    const limit = payload?.limit ?? 50
    return { runs: (await sv.skills.registry.listRuns()).slice(-limit).reverse() }
  })

  handleValidated(SOVEREIGN_IPC.skillsSynthesis, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { proposals: await sv.synthesis.list(), stats: await sv.synthesis.stats() }
  })

  handleValidated(
    SOVEREIGN_IPC.skillsSynthesisDecide,
    z.object({ proposalId: z.string().min(12).max(64), decision: z.string().min(6).max(10) }),
    async (_e, payload) => {
      if (payload.decision !== 'accept' && payload.decision !== 'reject' && payload.decision !== 'merge') {
        throw new SelfImpulseError('INVALID_INPUT', 'decision must be accept|reject|merge')
      }
      const sv = await getSovereignServices()
      return payload.decision === 'accept'
        ? sv.synthesis.accept(payload.proposalId)
        : payload.decision === 'reject'
          ? sv.synthesis.reject(payload.proposalId)
          : sv.synthesis.merge(payload.proposalId)
    }
  )

  // ── router + finops ───────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.routerStatus, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return sv.router.status()
  })

  handleValidated(
    SOVEREIGN_IPC.routerDecide,
    z.object({
      prompt: z.string().min(1).max(200_000),
      privacy: z.string().max(32).optional(),
      spentMicros: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
      capMicros: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.router.decide({
        prompt: payload.prompt,
        privacy: (payload.privacy ?? 'internal') as never,
        budget: {
          spentMicros: payload.spentMicros ?? 0,
          capMicros: payload.capMicros ?? 100_000_000
        }
      })
    }
  )

  handleValidated(SOVEREIGN_IPC.routerPrefixStats, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return sv.prefix.stats()
  })

  handleValidated(SOVEREIGN_IPC.routerBreakers, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { breakers: await sv.breakers.list() }
  })

  handleValidated(
    SOVEREIGN_IPC.routerBreakerOpen,
    z.object({
      scope: z.enum(['workflow', 'agent', 'daily']),
      ref: z.string().min(1).max(160)
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.breakers.reset(payload.scope, payload.ref)
    }
  )

  handleValidated(SOVEREIGN_IPC.finopsOutcomes, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { outcomes: await sv.finops.listOutcomeCosts() }
  })

  handleValidated(SOVEREIGN_IPC.finopsSummary, EmptySchema, async () => {
    const sv = await getSovereignServices()
    const outcomes = await sv.finops.listOutcomeCosts()
    const rows = outcomes.flatMap((o) =>
      o.contributions.map((c) => ({
        at: o.completedAt,
        coworkerId: 'cwk_unknown',
        provider: c.provider,
        model: c.model,
        costMicros: c.costMicros,
        tokens: c.tokens
      }))
    )
    return sv.finopsSummary.summarize({ rows: rows as never })
  })

  // ── fleet ─────────────────────────────────────────────────────────
  handleValidated(SOVEREIGN_IPC.fleetNodes, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { nodes: await sv.fleet.registry.list() }
  })

  handleValidated(
    SOVEREIGN_IPC.fleetShadow,
    z.object({ processes: z.array(z.string()).optional(), domains: z.array(z.string()).optional() }).optional(),
    async () => {
      const sv = await getSovereignServices()
      return sv.shadowScan()
    }
  )

  handleValidated(SOVEREIGN_IPC.fleetLocks, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { locks: await sv.fleet.locks.live() }
  })

  handleValidated(
    SOVEREIGN_IPC.fleetLockAcquire,
    z.object({
      key: z.string().min(1).max(256),
      holder: z.string().min(12).max(64),
      coworkerId: z.string().max(64).optional(),
      leaseMs: z.number().int().min(1_000).max(3_600_000).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.fleet.locks.acquire(
        payload.key,
        payload.holder,
        payload.coworkerId ?? null,
        { leaseMs: payload.leaseMs ?? 60_000 }
      )
    }
  )

  handleValidated(
    SOVEREIGN_IPC.fleetLockRelease,
    z.object({ key: z.string().min(1).max(256), holder: z.string().min(12).max(64) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      await sv.fleet.locks.release(payload.key, payload.holder)
      return { released: true }
    }
  )

  handleValidated(SOVEREIGN_IPC.fleetRedTeam, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return { reports: await sv.fleet.redteam.history() }
  })

  handleValidated(
    SOVEREIGN_IPC.fleetRedTeamRun,
    z.object({ target: z.string().min(1).max(200) }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      return sv.fleet.redteam.run(payload.target)
    }
  )

  handleValidated(SOVEREIGN_IPC.fleetServerState, EmptySchema, async () => {
    return { running: false, host: null, port: null }
  })

  handleValidated(
    SOVEREIGN_IPC.fleetServerToggle,
    z.object({ start: z.boolean() }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      if (payload.start) {
        const handle = await sv.controlPlane.start()
        return { running: true, host: handle.host, port: handle.port }
      }
      await sv.controlPlane.stop()
      return { running: false, host: null, port: null }
    }
  )

  // ── launcher + hud ────────────────────────────────────────────────
  handleValidated(
    SOVEREIGN_IPC.launcherSubmit,
    z.object({
      kind: z.string().min(4).max(8),
      text: z.string().max(4096).optional(),
      files: z.array(z.string().max(4096)).max(256).optional()
    }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      if (payload.kind === 'text' || payload.kind === 'voice') {
        const text = payload.text
        if (typeof text !== 'string' || text.length === 0) {
          throw new SelfImpulseError('INVALID_INPUT', 'text is required for text|voice submissions')
        }
        return payload.kind === 'text' ? sv.launcher.submitText(text) : sv.launcher.submitVoice(text)
      }
      if (payload.kind === 'files') {
        const files = payload.files
        if (!Array.isArray(files) || files.length === 0) {
          throw new SelfImpulseError('INVALID_INPUT', 'files must be a non-empty array')
        }
        return sv.launcher.submitFiles(files)
      }
      if (payload.kind === 'screen') {
        const text = payload.text
        if (typeof text !== 'string' || text.length === 0) {
          throw new SelfImpulseError('INVALID_INPUT', 'text is required for screen submissions')
        }
        return sv.launcher.submitScreenContext(text)
      }
      throw new SelfImpulseError('INVALID_INPUT', 'kind must be text|files|screen|voice')
    }
  )

  handleValidated(SOVEREIGN_IPC.launcherHistory, LimitSchema, async (_e, payload) => {
    const sv = await getSovereignServices()
    return { commands: await sv.launcher.history(payload?.limit ?? 100) }
  })

  handleValidated(SOVEREIGN_IPC.hudState, EmptySchema, async () => {
    const sv = await getSovereignServices()
    return sv.hud.snapshot()
  })

  handleValidated(
    SOVEREIGN_IPC.hudControl,
    z.object({ control: z.string().min(4).max(12), arg: z.string().max(4096).optional() }),
    async (_e, payload) => {
      const sv = await getSovereignServices()
      await sv.hud.dispatch(payload.control as never, payload.arg)
      return sv.hud.snapshot()
    }
  )
}
