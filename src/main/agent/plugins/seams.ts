/**
 * Narrow host seams the first-party plugins attach to.
 *
 * Nothing here is wired into runtime.ts in this slice. Each interface is the
 * smallest surface a plugin needs, so adoption later is an adapter over the
 * existing subsystem rather than a rewrite:
 *
 * - `PluginToolRegistry` wraps the tool list `getBuiltinTools()` already
 *   assembles in src/main/agent/tools/index.ts.
 * - `PluginPanelRegistry` is new UI-descriptor data; the renderer would read
 *   it over the preload bridge when a Plugins settings page exists.
 * - `AuditTrail` is the demo observer's own store, published as a capability
 *   so another plugin can read it without importing the observer.
 *
 * The in-memory implementations are the real implementations for this slice
 * (and for tests); they are not placeholders.
 */
import type { AgentTool } from '../tools/types'
import type { Disposer } from './types'

/** Capability name for the tool registry seam. */
export const TOOL_REGISTRY_CAPABILITY = 'tools.registry'
/** Capability name for the settings-panel registry seam. */
export const PANEL_REGISTRY_CAPABILITY = 'panels.registry'
/** Capability name for the demo audit trail. */
export const AUDIT_TRAIL_CAPABILITY = 'audit.trail'
/** Capability name a policy plugin publishes. It is a marker only: the
 *  authority to register in a reserved hook band comes from the host's
 *  `policyAuthorities`, never from this string. */
export const SECURITY_POLICY_CAPABILITY = 'security.policy'

/**
 * The slice of the tool subsystem a plugin may touch.
 *
 * Registration is reversible and refuses duplicate names, so a plugin can
 * never shadow a built-in tool by loading later.
 */
export interface PluginToolRegistry {
  register(tool: AgentTool): Disposer
  list(): readonly AgentTool[]
  has(name: string): boolean
}

/**
 * A settings panel descriptor. Data only: the renderer owns what a panel
 * looks like, so a plugin cannot inject UI code through this seam.
 */
export interface SettingsPanelDescriptor {
  readonly id: string
  readonly title: string
  readonly section: 'agent' | 'tools' | 'security' | 'appearance'
  /** Lower shows first; ties keep registration order. */
  readonly order?: number
}

export interface PluginPanelRegistry {
  register(panel: SettingsPanelDescriptor): Disposer
  list(): readonly SettingsPanelDescriptor[]
  has(id: string): boolean
}

export interface AuditEntry {
  readonly at: string
  readonly pluginId: string
  readonly event: string
  readonly detail: string
}

/** What the demo event-hook plugin exposes to the rest of the kernel. */
export interface AuditTrail {
  entries(): readonly AuditEntry[]
  record(entry: Omit<AuditEntry, 'at'>): void
}

/** The marker value a policy plugin publishes for `security.policy`. */
export interface SecurityPolicyDescriptor {
  readonly hook: 'policy:decide'
  readonly order: number
}

export class ToolContributionRegistry implements PluginToolRegistry {
  private readonly tools = new Map<string, AgentTool>()

  register(tool: AgentTool): Disposer {
    if (this.tools.has(tool.name)) throw new Error(`tool "${tool.name}" is already registered`)
    this.tools.set(tool.name, tool)
    return () => {
      // Identity-checked: a late disposer must not remove a newer
      // registration that reused the name after this one was unregistered.
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name)
    }
  }

  list(): readonly AgentTool[] {
    return [...this.tools.values()]
  }

  has(name: string): boolean {
    return this.tools.has(name)
  }
}

export class PanelContributionRegistry implements PluginPanelRegistry {
  private readonly panels = new Map<string, SettingsPanelDescriptor>()

  register(panel: SettingsPanelDescriptor): Disposer {
    if (this.panels.has(panel.id)) throw new Error(`panel "${panel.id}" is already registered`)
    this.panels.set(panel.id, panel)
    return () => {
      if (this.panels.get(panel.id) === panel) this.panels.delete(panel.id)
    }
  }

  list(): readonly SettingsPanelDescriptor[] {
    // Array.prototype.sort is stable, so equal order values keep
    // registration order.
    return [...this.panels.values()].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  }

  has(id: string): boolean {
    return this.panels.has(id)
  }
}

export class InMemoryAuditTrail implements AuditTrail {
  private readonly log: AuditEntry[] = []
  /** Bound so a long-lived kernel does not grow without limit. */
  constructor(private readonly limit = 200) {}

  entries(): readonly AuditEntry[] {
    return [...this.log]
  }

  record(entry: Omit<AuditEntry, 'at'>): void {
    this.log.push({ ...entry, at: new Date().toISOString() })
    if (this.log.length > this.limit) this.log.splice(0, this.log.length - this.limit)
  }
}
