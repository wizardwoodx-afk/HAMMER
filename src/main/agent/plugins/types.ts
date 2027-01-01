/**
 * Vocabulary shared by the plugin kernel and the plugins it hosts.
 *
 * The kernel follows the microkernel shape a plugin host needs
 * (docs/plugin-kernel.md records the design): a plugin owns no global
 * state, every registration is an effect that returns its own disposer, and
 * capabilities are looked up by name instead of imported as concrete
 * singletons. This slice keeps only what one Electron main process needs:
 * manifests with dependency ordering, one capability table, ordered hooks and
 * lifecycle disposal. There is no hot reload, isolation realm or loader here.
 */

/** A cleanup function. Every kernel registration returns one; running it
 *  twice is a no-op by contract. */
export type Disposer = () => void

/** Where kernel diagnostics go. Tests collect them; the default writes to
 *  the console. Logging never throws. */
export interface KernelLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string, detail?: unknown): void
}

/** Static description of one plugin. */
export interface PluginManifest {
  /** Stable unique id, namespaced in practice (`selfimpulse.builtin.settings-panel`). */
  id: string
  /** Semver of the plugin; informational in this slice. */
  version: string
  /** Plugin ids that must load before this one. Load order is derived from
   *  these, never from registration order. */
  dependencies?: readonly string[]
  /** Named capabilities this plugin contributes while it is loaded. */
  provides?: readonly string[]
  /** Named capabilities this plugin reads. Each must come from the host or
   *  from a plugin in this plugin's dependency closure; a plugin can never
   *  satisfy its own requirement. */
  requires?: readonly string[]
}

/** A plugin is a manifest plus one setup function. */
export interface Plugin {
  manifest: PluginManifest
  /** Runs once per load. Everything it registers must go through `ctx` so
   *  the kernel can unwind it if setup throws or the kernel disposes. */
  setup(ctx: PluginContext): void
}

export type PluginState =
  | 'registered'
  | 'loading'
  | 'active'
  | 'failed'
  | 'skipped'
  | 'disposed'

/** The kernel's view of one registered plugin. */
export interface PluginRecord {
  readonly manifest: PluginManifest
  state: PluginState
  /** Position in the resolved dependency order, once loading started. */
  loadIndex?: number
  /** Human-readable setup failure, when state is 'failed'. */
  error?: string
}

/**
 * Reserved hook order bands. Lower runs first. The bands below
 * `HookOrder.Default` are reserved for ids the host trusts
 * (`PluginKernelOptions.policyAuthorities`): a manifest's own `provides` list
 * is a claim, never an authority.
 */
export const HookOrder = {
  Security: -1000,
  Governance: -500,
  Default: 0,
  Enrichment: 500,
  Observer: 1000
} as const

export interface HookOptions {
  /** Lower runs earlier; defaults to `HookOrder.Default`. Ties keep
   *  registration order. */
  order?: number
}

/** One tool invocation, as hooks see it. */
export interface ToolCall {
  readonly tool: string
  readonly args: Readonly<Record<string, unknown>>
}

/** The request a policy decision is made about. */
export interface PolicyRequest extends ToolCall {
  readonly risk: 'low' | 'medium' | 'high'
}

/** A policy handler's answer. Absence means "no opinion". */
export type PolicyVerdict = 'allow' | 'escalate' | 'deny'

export interface PolicyFinding {
  readonly pluginId: string
  readonly verdict: PolicyVerdict
  readonly reason?: string
}

/**
 * The folded policy result. `verdict` is the strictest finding: a later
 * handler can raise it but never lower it (allow < escalate < deny).
 */
export interface PolicyDecision {
  readonly verdict: PolicyVerdict
  readonly findings: readonly PolicyFinding[]
}

/** The gate's answer for one tool call. */
export interface ToolDecision {
  readonly allowed: boolean
  /** A person must confirm before the call may run. */
  readonly escalate: boolean
  readonly reasons: readonly string[]
}

/**
 * What a `tool:before-execute` hook may change. Restrictions only: the gate
 * merges with AND/OR, so `allow: true` cannot lift an earlier denial and
 * `escalate: false` cannot clear an earlier escalation.
 */
export interface ToolDecisionAdjustment {
  readonly allow?: boolean
  readonly escalate?: boolean
  readonly reason?: string
}

/** A tool result as observers see it; frozen before dispatch. */
export interface ToolResultView {
  readonly content: string
  readonly isError: boolean
}

/**
 * The hook surface. Parameter lists are the dispatch contract:
 * `policy:decide` and `tool:before-execute` are secured (see events.ts); the
 * rest are observer events whose handler failures are isolated and reported.
 */
export interface KernelEventMap {
  'plugin:loaded': (record: PluginRecord) => void
  'plugin:failed': (record: PluginRecord) => void
  'plugin:disposed': (record: PluginRecord) => void
  /** Secured. Handlers return a verdict; the aggregate is monotonic. */
  'policy:decide': (request: PolicyRequest) => PolicyVerdict | void
  /** Secured. Runs only after policy allowed the call; adjustments can only
   *  restrict further. */
  'tool:before-execute': (request: PolicyRequest, decision: ToolDecision) => ToolDecisionAdjustment | void
  /** Observer. The result is frozen before dispatch. */
  'tool:after-execute': (call: ToolCall, result: ToolResultView) => void
}

/** What a plugin receives from the kernel during setup. */
export interface PluginContext {
  readonly id: string
  readonly manifest: PluginManifest
  /**
   * Register a reversible effect. `setup` runs now and its disposer is owned
   * by the kernel (and also returned to the caller). On unload the kernel runs
   * every effect in reverse registration order.
   */
  effect(setup: () => Disposer | void): Disposer
  /** Register an ordered hook handler; shorthand for `effect(() => ...)`. */
  hook<K extends keyof KernelEventMap>(
    event: K,
    handler: KernelEventMap[K],
    options?: HookOptions
  ): Disposer
  /** Publish a capability for plugins loaded later. Duplicate names are refused. */
  provide<T>(capability: string, value: T): Disposer
  /** Read a capability. Throws when it is not provided in this kernel. */
  require<T>(capability: string): T
  /** Namespaced diagnostics; never throws. */
  log(level: 'info' | 'warn' | 'error', message: string, detail?: unknown): void
}

export interface PluginKernelOptions {
  /** Capabilities supplied by the host rather than by a plugin. */
  hostCapabilities?: Readonly<Record<string, unknown>>
  /** Plugin ids allowed to register hooks below `HookOrder.Default`. */
  policyAuthorities?: readonly string[]
  logger?: KernelLogger
}

/** Outcome of one `PluginKernel.load()` call. */
export interface LoadReport {
  /** Plugin ids in the order they became active. */
  loaded: readonly string[]
  /** Plugins whose setup threw; each was rolled back before being recorded. */
  failed: readonly { id: string; error: string }[]
  /** Plugins that never ran because a dependency failed or was skipped. */
  skipped: readonly { id: string; reason: string }[]
}
