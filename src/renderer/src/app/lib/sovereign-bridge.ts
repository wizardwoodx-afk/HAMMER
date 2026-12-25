/* ============================================================================
   SELFIMPULSE — sovereign bridge
   ----------------------------------------------------------------------------
   The typed seam between the sovereign console views and the preload's
   per-channel sovereign methods (one fixed method per wire channel; the
   preload names a declared IPC constant for each). Channel names are
   copied verbatim from the sovereign IPC contract; responses arrive as
   `unknown` and are narrowed at the view boundary, never trusted here.

   Every call resolves to a result envelope instead of throwing:
     { ok: true, data }            the engine answered
     { ok: false, error }         the engine (or the bridge) refused
   A missing handler is an honest refusal, not a crash.
   ========================================================================= */

/** Channel names of the sovereign IPC plane (durable / a11y / sandbox /
 *  kernel / memory / skills / router / finops / fleet / launcher / hud). */
export const SOVEREIGN_CHANNELS = {
  // durable
  durableJournal: "durable.journal",
  durableRunView: "durable.runView",
  durableSaga: "durable.saga",
  durableUndo: "durable.undo",
  durableSuspensions: "durable.suspensions",
  durableResume: "durable.resume",
  durableGraphs: "durable.graphs",
  durableGraphSave: "durable.graphSave",
  durableGraphRun: "durable.graphRun",
  durableGraphState: "durable.graphState",
  durableLoops: "durable.loops",
  durableGrammarCheck: "durable.grammarCheck",
  durableIdempotency: "durable.idempotency",
  // a11y
  a11ySnapshot: "a11y.snapshot",
  a11yTree: "a11y.tree",
  a11yPlan: "a11y.plan",
  a11yExecute: "a11y.execute",
  a11yBatches: "a11y.batches",
  a11yVision: "a11y.vision",
  a11yBridges: "a11y.bridges",
  // sandbox
  sandboxWasmCheck: "sandbox.wasmCheck",
  sandboxRuns: "sandbox.runs",
  sandboxGrants: "sandbox.grants",
  sandboxProxyGrants: "sandbox.proxyGrants",
  sandboxProxyRevoke: "sandbox.proxyRevoke",
  // kernel
  kernelRings: "kernel.rings",
  kernelRingSave: "kernel.ringSave",
  kernelTraces: "kernel.traces",
  kernelEscalations: "kernel.escalations",
  kernelVotes: "kernel.votes",
  kernelVote: "kernel.vote",
  // memory + skills
  memoryFacts: "memory.facts",
  memoryFactSave: "memory.factSave",
  memoryNotes: "memory.notes",
  memoryNoteSave: "memory.noteSave",
  memorySearch: "memory.search",
  memoryGraph: "memory.graph",
  memoryLessons: "memory.lessons",
  memoryProcedures: "memory.procedures",
  memoryLayers: "memory.layers",
  skillsList: "skills.list",
  skillsGet: "skills.get",
  skillsInstall: "skills.install",
  skillsUninstall: "skills.uninstall",
  skillsRuns: "skills.runs",
  skillsSynthesis: "skills.synthesis",
  skillsSynthesisDecide: "skills.synthesisDecide",
  // router + finops
  routerStatus: "router.status",
  routerDecide: "router.decide",
  routerPrefixStats: "router.prefixStats",
  routerBreakers: "router.breakers",
  routerBreakerOpen: "router.breakerOpen",
  finopsOutcomes: "finops.outcomes",
  finopsSummary: "finops.summary",
  // fleet
  fleetNodes: "fleet.nodes",
  fleetShadow: "fleet.shadow",
  fleetLocks: "fleet.locks",
  fleetLockAcquire: "fleet.lockAcquire",
  fleetLockRelease: "fleet.lockRelease",
  fleetRedTeam: "fleet.redTeam",
  fleetRedTeamRun: "fleet.redTeamRun",
  fleetServerState: "fleet.serverState",
  fleetServerToggle: "fleet.serverToggle",
  // launcher + hud
  launcherSubmit: "launcher.submit",
  launcherHistory: "launcher.history",
  hudState: "hud.state",
  hudControl: "hud.control"
} as const

export type SovereignChannel =
  (typeof SOVEREIGN_CHANNELS)[keyof typeof SOVEREIGN_CHANNELS]

/** The serializable failure half of a sovereign call. */
export interface SovereignError {
  code: string
  message: string
}

/** The result envelope every sovereign call resolves to. */
export type SovereignResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: SovereignError }

/** The minimal bridge surface the views rely on: one fixed method per
 *  sovereign wire channel (the preload names a declared IPC constant for
 *  each, so the renderer can never reach an undeclared channel). */
interface SovereignBridgeApi {
  [channel: string]: ((payload?: unknown) => Promise<unknown>) | undefined
}

function bridge(): SovereignBridgeApi | null {
  if (typeof window === "undefined") return null
  const api = window.selfimpulse as
    | { sovereign?: SovereignBridgeApi }
    | undefined
  return api?.sovereign ?? null
}

/** Normalize anything the bridge returned into the result envelope. */
function toResult(raw: unknown): SovereignResult<unknown> {
  if (typeof raw === "object" && raw !== null && (raw as { ok?: unknown }).ok === false) {
    const error = (raw as { error?: unknown }).error
    const record =
      typeof error === "object" && error !== null
        ? (error as { code?: unknown; message?: unknown })
        : {}
    return {
      ok: false,
      error: {
        code: typeof record.code === "string" ? record.code : "unknown",
        message:
          typeof record.message === "string"
            ? record.message
            : "the sovereign engine refused the call"
      }
    }
  }
  if (typeof raw === "object" && raw !== null && (raw as { ok?: unknown }).ok === true) {
    return { ok: true, data: (raw as { data?: unknown }).data }
  }
  /* A bare value (an older handler that returns its payload directly). */
  return { ok: true, data: raw }
}

/**
 * Invoke a sovereign channel through the preload door.
 * Never throws: bridge absence, transport faults and engine refusals all
 * come back as `{ ok: false, error }`.
 */
export async function invokeSovereign(
  channel: SovereignChannel | string,
  payload: unknown = {}
): Promise<SovereignResult<unknown>> {
  const api = bridge()
  const call = api?.[channel]
  if (typeof call !== "function") {
    return {
      ok: false,
      error: {
        code: api === null ? "bridge_missing" : "unknown_channel",
        message:
          api === null
            ? "The sovereign bridge is not exposed in this window — run inside the desktop shell."
            : `The sovereign bridge has no method for ${channel}.`,
      },
    }
  }
  try {
    return toResult(await call.call(api, payload ?? {}))
  } catch (e) {
    return {
      ok: false,
      error: {
        code: "transport_error",
        message: e instanceof Error ? e.message : String(e)
      }
    }
  }
}

/** Invoke a channel and unwrap the envelope, throwing on refusal. */
export async function invokeSovereignOrThrow(
  channel: SovereignChannel | string,
  payload: unknown = {}
): Promise<unknown> {
  const result = await invokeSovereign(channel, payload)
  if (!result.ok) {
    throw new Error(result.error.message)
  }
  return result.data
}

/* ----------------------------------------------------------------------------
   Structural guards shared by every view (the wire is never trusted)
   ------------------------------------------------------------------------- */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback
}

export function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback
}

export function bool(value: unknown): boolean {
  return value === true
}

export function optStr(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null
}

export function optNum(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null
}

/* ----------------------------------------------------------------------------
   Formatting helpers
   ------------------------------------------------------------------------- */

/** ISO instant → locale string; `—` for null. */
export function fmtDate(iso: string | null): string {
  if (iso === null) return "—"
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

/** Relative time ("just now", "4m ago", "3h ago", "2d ago"). */
export function relTime(iso: string, nowMs = Date.now()): string {
  const then = new Date(iso).getTime()
  if (!Number.isFinite(then)) return iso.length > 0 ? iso : "—"
  const seconds = Math.max(0, Math.round((nowMs - then) / 1000))
  if (seconds < 45) return "just now"
  if (seconds < 3600) return `${Math.round(seconds / 60)}m ago`
  if (seconds < 86_400) return `${Math.round(seconds / 3600)}h ago`
  return `${Math.round(seconds / 86_400)}d ago`
}

/** Error text that survives non-Error rejections. */
export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
