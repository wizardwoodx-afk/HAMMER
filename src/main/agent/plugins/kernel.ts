/**
 * A small first-party plugin kernel.
 *
 * The kernel owns exactly four things: the plugin registry, the capability
 * table, the hook bus and the lifecycle. A plugin contributes through the
 * context it receives in `setup()`, and every contribution is an effect that
 * returns a disposer. That gives one rule for both success and failure:
 * unloading is running the effects backwards.
 *
 * - Validation happens before any setup runs: duplicate ids (already at
 *   `register`), missing dependencies, dependency cycles and unresolvable
 *   capabilities refuse the whole load with nothing started.
 * - A plugin whose setup throws is rolled back on the spot and reported; its
 *   dependents are skipped, independent plugins still load.
 * - `dispose()` unloads active plugins in reverse load order and every
 *   plugin's effects in reverse registration order.
 */
import { HookBus } from './events'
import { PluginKernelError, errorMessage } from './errors'
import {
  type Disposer,
  type KernelEventMap,
  type KernelLogger,
  type LoadReport,
  type Plugin,
  type PluginContext,
  type PluginKernelOptions,
  type PluginManifest,
  type PluginRecord,
  type PolicyDecision,
  type PolicyRequest,
  type ToolCall,
  type ToolDecision,
  type ToolResultView
} from './types'

export type KernelState = 'idle' | 'loading' | 'ready' | 'disposed'

interface PluginSlot {
  readonly plugin: Plugin
  readonly record: PluginRecord
  /** Every live effect, in registration order. Disposal walks it backwards. */
  readonly effects: Disposer[]
}

const CONSOLE_LOGGER: KernelLogger = {
  info: (message) => console.info(message),
  warn: (message) => console.warn(message),
  error: (message, detail) => console.error(message, detail ?? '')
}

/** Freeze a manifest once: a plugin must not be able to change its declared
 *  dependencies after the kernel validated the load order. */
function freezeManifest(manifest: PluginManifest): PluginManifest {
  return Object.freeze({
    ...manifest,
    dependencies: Object.freeze([...(manifest.dependencies ?? [])]),
    provides: Object.freeze([...(manifest.provides ?? [])]),
    requires: Object.freeze([...(manifest.requires ?? [])])
  })
}

export class PluginKernel {
  private readonly slots = new Map<string, PluginSlot>()
  private readonly capabilities = new Map<string, { value: unknown; owner: string }>()
  private readonly hostCapabilities: Readonly<Record<string, unknown>>
  private readonly policyAuthorities: ReadonlySet<string>
  private readonly logger: KernelLogger
  private readonly hooks: HookBus
  /** Resolved dependency order; set by `load()`. */
  private order: string[] = []
  private lifecycle: KernelState = 'idle'

  constructor(options: PluginKernelOptions = {}) {
    this.logger = options.logger ?? CONSOLE_LOGGER
    this.hostCapabilities = options.hostCapabilities ?? {}
    this.policyAuthorities = new Set(options.policyAuthorities ?? [])
    for (const [capability, value] of Object.entries(this.hostCapabilities)) {
      this.capabilities.set(capability, { value, owner: 'host' })
    }
    this.hooks = new HookBus({ logger: this.logger, policyAuthorities: this.policyAuthorities })
  }

  get state(): KernelState {
    return this.lifecycle
  }

  /** Register a plugin. Refused after loading began or for a duplicate id. */
  register(plugin: Plugin): PluginRecord {
    if (this.lifecycle !== 'idle') {
      throw new PluginKernelError(
        'kernel-state',
        `cannot register a plugin after load started (state: ${this.lifecycle})`
      )
    }
    const raw = plugin?.manifest
    if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) {
      throw new PluginKernelError('invalid-manifest', 'every plugin needs a non-empty manifest id')
    }
    if (typeof raw.version !== 'string' || !raw.version.trim()) {
      throw new PluginKernelError('invalid-manifest', `plugin "${raw.id}" needs a non-empty version`)
    }
    if (typeof plugin.setup !== 'function') {
      throw new PluginKernelError('invalid-manifest', `plugin "${raw.id}" needs a setup function`)
    }
    if (this.slots.has(raw.id)) {
      throw new PluginKernelError('duplicate-plugin', `plugin "${raw.id}" is already registered`, {
        plugin: raw.id
      })
    }
    const manifest = freezeManifest(raw)
    if (manifest.dependencies?.includes(manifest.id)) {
      throw new PluginKernelError('dependency-cycle', `plugin "${manifest.id}" depends on itself`, {
        cycle: [manifest.id, manifest.id]
      })
    }
    const record: PluginRecord = { manifest, state: 'registered' }
    this.slots.set(manifest.id, { plugin, record, effects: [] })
    return { ...record }
  }

  /**
   * Validate the registered set and load it in dependency order.
   *
   * Validation errors throw before anything runs. Setup failures are reported
   * in the returned report instead, because the kernel is still usable without
   * the failed subtree.
   */
  load(): LoadReport {
    if (this.lifecycle !== 'idle') {
      throw new PluginKernelError('kernel-state', `load() needs an idle kernel (state: ${this.lifecycle})`)
    }
    this.order = this.resolveOrder()
    this.assertCapabilities(this.order)

    this.lifecycle = 'loading'
    const loaded: string[] = []
    const failed: { id: string; error: string }[] = []
    const skipped: { id: string; reason: string }[] = []

    for (const [index, id] of this.order.entries()) {
      const slot = this.slots.get(id)
      if (!slot) continue
      const blockedBy = (slot.record.manifest.dependencies ?? []).filter((dependency) => {
        const state = this.slots.get(dependency)?.record.state
        return state === 'failed' || state === 'skipped'
      })
      if (blockedBy.length) {
        slot.record.state = 'skipped'
        skipped.push({ id, reason: `dependency ${blockedBy.join(', ')} did not load` })
        continue
      }

      slot.record.loadIndex = index
      slot.record.state = 'loading'
      try {
        slot.plugin.setup(this.contextFor(slot))
        slot.record.state = 'active'
        loaded.push(id)
        this.hooks.emit('plugin:loaded', slot.record)
      } catch (error) {
        const message = errorMessage(error)
        slot.record.state = 'failed'
        slot.record.error = message
        failed.push({ id, error: message })
        // Roll back what the failed setup already registered. The setup error
        // is the one that gets reported; disposal errors only reach the log.
        this.disposeEffects(slot)
        this.hooks.emit('plugin:failed', slot.record)
      }
    }

    this.lifecycle = 'ready'
    return { loaded, failed, skipped }
  }

  /**
   * Unload every active plugin in reverse load order, then clear the hook bus
   * and capability table.
   *
   * Every disposer is attempted even when one throws; the failures are
   * collected into one AggregateError afterwards. Calling dispose twice is a
   * no-op.
   */
  dispose(): void {
    if (this.lifecycle === 'disposed') return
    const errors: unknown[] = []
    for (const id of [...this.order].reverse()) {
      const slot = this.slots.get(id)
      if (!slot || slot.record.state !== 'active') continue
      errors.push(...this.disposeEffects(slot))
      slot.record.state = 'disposed'
      this.hooks.emit('plugin:disposed', slot.record)
    }
    this.hooks.clear()
    this.capabilities.clear()
    this.lifecycle = 'disposed'
    if (errors.length) {
      throw new AggregateError(
        errors,
        `plugin disposal failed for ${errors.length} effect(s): ${errors
          .map((error) => errorMessage(error))
          .join('; ')}`
      )
    }
  }

  /** Register a kernel-owned hook (the host is trusted for every band). */
  on<K extends keyof KernelEventMap>(
    event: K,
    handler: KernelEventMap[K],
    options: { order?: number } = {}
  ): Disposer {
    return this.hooks.on(event, handler, { order: options.order, pluginId: 'kernel' })
  }

  /** Dispatch an observer event. Secured events are refused; use the
   *  decision methods below. */
  emit<K extends keyof KernelEventMap>(event: K, ...args: Parameters<KernelEventMap[K]>): void {
    this.hooks.emit(event, ...args)
  }

  /** Fold the policy hooks into one authoritative decision. */
  decidePolicy(request: PolicyRequest): PolicyDecision {
    return this.hooks.decidePolicy(request)
  }

  /** Policy first, then tool hooks that may only add restrictions. */
  decideTool(request: PolicyRequest): ToolDecision {
    return this.hooks.decideTool(request)
  }

  /** Notify observers that a tool call finished. */
  notifyToolResult(call: ToolCall, result: ToolResultView): void {
    this.hooks.notifyToolResult(call, result)
  }

  /** Live hook count, for one event or the whole bus - diagnostics only. */
  listenerCount(event?: keyof KernelEventMap): number {
    return this.hooks.listenerCount(event)
  }

  get<T>(capability: string): T | undefined {
    return this.capabilities.get(capability)?.value as T | undefined
  }

  has(capability: string): boolean {
    return this.capabilities.has(capability)
  }

  require<T>(capability: string): T {
    const entry = this.capabilities.get(capability)
    if (!entry) {
      throw new PluginKernelError('unknown-capability', `capability "${capability}" is not provided`, {
        capability
      })
    }
    return entry.value as T
  }

  /** Snapshot of one record, or undefined. */
  record(id: string): PluginRecord | undefined {
    const record = this.slots.get(id)?.record
    return record ? { ...record } : undefined
  }

  /** Snapshot of every record, in registration order. */
  records(): PluginRecord[] {
    return [...this.slots.values()].map((slot) => ({ ...slot.record }))
  }

  /** Resolved load order from the last `load()` call. */
  loadOrder(): readonly string[] {
    return [...this.order]
  }

  private contextFor(slot: PluginSlot): PluginContext {
    const id = slot.record.manifest.id
    return {
      id,
      manifest: slot.record.manifest,
      effect: (setup) => {
        const disposer = setup()
        if (typeof disposer !== 'function') return () => {}
        return this.trackEffect(slot, disposer)
      },
      hook: (event, handler, options) =>
        this.registerEffect(slot, () =>
          this.hooks.on(event, handler, { order: options?.order, pluginId: id })
        ),
      provide: (capability, value) =>
        this.registerEffect(slot, () => this.provideCapability(capability, value, id)),
      require: <T>(capability: string) => this.requireCapability<T>(capability, id),
      log: (level, message, detail) => {
        const line = `[plugin ${id}] ${message}`
        if (level === 'info') this.logger.info(line)
        else if (level === 'warn') this.logger.warn(line)
        else this.logger.error(line, detail)
      }
    }
  }

  /** Run an effect body now and own the disposer it returns. Unlike
   *  `trackEffect`, the body runs immediately - a registration that never
   *  happened must not look like one that can be undone later. */
  private registerEffect(slot: PluginSlot, setup: () => Disposer): Disposer {
    return this.trackEffect(slot, setup())
  }

  /** Own one disposer: remember it for unload and hand back an idempotent
   *  wrapper that also forgets it, so a manual call cannot be run twice. */
  private trackEffect(slot: PluginSlot, disposer: Disposer): Disposer {
    slot.effects.push(disposer)
    let active = true
    return () => {
      if (!active) return
      active = false
      const index = slot.effects.indexOf(disposer)
      if (index >= 0) slot.effects.splice(index, 1)
      disposer()
    }
  }

  /** Run a slot's effects backwards. Failures are logged and returned; they
   *  never stop the remaining disposers. */
  private disposeEffects(slot: PluginSlot): unknown[] {
    const errors: unknown[] = []
    for (const disposer of slot.effects.splice(0).reverse()) {
      try {
        disposer()
      } catch (error) {
        errors.push(error)
        this.logger.error(`[plugin ${slot.record.manifest.id}] disposer failed: ${errorMessage(error)}`, error)
      }
    }
    return errors
  }

  private provideCapability(capability: string, value: unknown, owner: string): Disposer {
    const existing = this.capabilities.get(capability)
    if (existing) {
      throw new PluginKernelError(
        'duplicate-capability',
        `capability "${capability}" is already provided by ${existing.owner}`,
        { capability, owner, existingOwner: existing.owner }
      )
    }
    this.capabilities.set(capability, { value, owner })
    let active = true
    return () => {
      if (!active) return
      active = false
      if (this.capabilities.get(capability)?.owner === owner) this.capabilities.delete(capability)
    }
  }

  private requireCapability<T>(capability: string, pluginId: string): T {
    const entry = this.capabilities.get(capability)
    if (!entry) {
      throw new PluginKernelError(
        'unknown-capability',
        `plugin "${pluginId}" requires capability "${capability}", which is not provided`,
        { capability, plugin: pluginId }
      )
    }
    return entry.value as T
  }

  /**
   * Depth-first topological order over declared dependencies.
   *
   * Missing dependencies are refused before the walk, so a cycle report is
   * never confused with a dangling id. Ties keep registration order, which
   * makes the order deterministic for tests and logs.
   */
  private resolveOrder(): string[] {
    const ids = [...this.slots.keys()]
    const missing: string[] = []
    for (const id of ids) {
      for (const dependency of this.slots.get(id)?.record.manifest.dependencies ?? []) {
        if (!this.slots.has(dependency)) missing.push(`${id} -> ${dependency}`)
      }
    }
    if (missing.length) {
      throw new PluginKernelError(
        'missing-dependency',
        `unresolved plugin dependencies: ${missing.join(', ')}`,
        { missing }
      )
    }

    const order: string[] = []
    const marks = new Map<string, 'visiting' | 'done'>()
    const stack: string[] = []
    const visit = (id: string): void => {
      const mark = marks.get(id)
      if (mark === 'done') return
      if (mark === 'visiting') {
        const cycle = [...stack.slice(stack.indexOf(id)), id]
        throw new PluginKernelError('dependency-cycle', `plugin dependency cycle: ${cycle.join(' -> ')}`, {
          cycle
        })
      }
      marks.set(id, 'visiting')
      stack.push(id)
      for (const dependency of this.slots.get(id)?.record.manifest.dependencies ?? []) visit(dependency)
      stack.pop()
      marks.set(id, 'done')
      order.push(id)
    }
    for (const id of ids) visit(id)
    return order
  }

  /**
   * Check every `requires` against the host plus the dependency closure that
   * actually loads earlier. Runs before setup, so a missing capability is a
   * refusal with zero side effects.
   */
  private assertCapabilities(order: readonly string[]): void {
    const available = new Set(Object.keys(this.hostCapabilities))
    for (const id of order) {
      const manifest = this.slots.get(id)?.record.manifest
      if (!manifest) continue
      for (const requirement of manifest.requires ?? []) {
        if (!available.has(requirement)) {
          throw new PluginKernelError(
            'missing-capability',
            `plugin "${id}" requires capability "${requirement}", which no host or earlier plugin provides`,
            { plugin: id, capability: requirement }
          )
        }
      }
      for (const provided of manifest.provides ?? []) {
        if (available.has(provided)) {
          throw new PluginKernelError(
            'duplicate-capability',
            `plugin "${id}" provides "${provided}", which is already provided`,
            { plugin: id, capability: provided }
          )
        }
        available.add(provided)
      }
    }
  }
}
