/**
 * The live plugin host: one kernel for the app, started at boot and disposed on
 * quit.
 *
 * The kernel itself is inert until `startPluginHost()` runs. `getBuiltinTools()`
 * reads `pluginTools()` at assembly time, so a test or a process that never
 * started the host sees exactly the tool list it saw before this module
 * existed. A plugin can only ever ADD a tool here; the governed execution path
 * still checks every call.
 */
import { PluginKernel } from './kernel'
import {
  PanelContributionRegistry,
  ToolContributionRegistry,
  PANEL_REGISTRY_CAPABILITY,
  TOOL_REGISTRY_CAPABILITY,
  type SettingsPanelDescriptor
} from './seams'
import { EVENT_HOOKS_PLUGIN_ID, builtinPlugins } from './builtin'
import type { AgentTool } from '../tools/types'
import type { LoadReport } from './types'

interface PluginHost {
  kernel: PluginKernel
  tools: ToolContributionRegistry
  panels: PanelContributionRegistry
}

export interface PluginHostReport {
  loaded: readonly string[]
  failed: LoadReport['failed']
  skipped: LoadReport['skipped']
}

let host: PluginHost | null = null

/**
 * Load the first-party plugin set. Idempotent; a validation failure leaves the
 * host unloaded and is returned instead of taking boot down.
 */
export function startPluginHost(): PluginHostReport {
  if (host) {
    return { loaded: host.kernel.loadOrder(), failed: [], skipped: [] }
  }
  const tools = new ToolContributionRegistry()
  const panels = new PanelContributionRegistry()
  const kernel = new PluginKernel({
    hostCapabilities: {
      [TOOL_REGISTRY_CAPABILITY]: tools,
      [PANEL_REGISTRY_CAPABILITY]: panels
    },
    /* The event-hooks plugin owns the demo policy layer and registers in the
       reserved Security band. The grant is by plugin id and lives here, in the
       host - never in a manifest. */
    policyAuthorities: [EVENT_HOOKS_PLUGIN_ID]
  })
  for (const plugin of builtinPlugins()) kernel.register(plugin)
  try {
    const report = kernel.load()
    host = { kernel, tools, panels }
    return { loaded: report.loaded, failed: report.failed, skipped: report.skipped }
  } catch (error) {
    kernel.dispose()
    return {
      loaded: [],
      failed: [
        {
          id: 'plugin-host',
          error: error instanceof Error ? error.message : String(error)
        }
      ],
      skipped: []
    }
  }
}

/** Tools contributed by loaded plugins, or none when the host never started. */
export function pluginTools(): AgentTool[] {
  return host ? [...host.tools.list()] : []
}

/** Panel descriptors contributed by loaded plugins. */
export function pluginPanels(): readonly SettingsPanelDescriptor[] {
  return host ? host.panels.list() : []
}

/** Unload every plugin in reverse order and forget the host. */
export function stopPluginHost(): void {
  if (!host) return
  host.kernel.dispose()
  host = null
}
