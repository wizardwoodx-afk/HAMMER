import { describe, expect, it } from 'vitest'
import { PluginKernel } from './kernel'
import {
  AUDIT_TRAIL_CAPABILITY,
  PANEL_REGISTRY_CAPABILITY,
  SECURITY_POLICY_CAPABILITY,
  TOOL_REGISTRY_CAPABILITY,
  PanelContributionRegistry,
  ToolContributionRegistry
} from './seams'
import type { Plugin, PluginContext } from './types'
import type { ToolContext } from '../tools/types'
import {
  EVENT_HOOKS_PLUGIN_ID,
  PLUGINS_PANEL_ID,
  SETTINGS_PANEL_PLUGIN_ID,
  SURFACE_SUMMARY_TOOL,
  TOOL_CONTRIBUTION_PLUGIN_ID,
  builtinPlugins
} from './builtin'

const quietLogger = { info: () => {}, warn: () => {}, error: () => {} }

function plugin(id: string, setup: (ctx: PluginContext) => void): Plugin {
  return { manifest: { id, version: '1.0.0' }, setup }
}

function demoKernel(options: { authorize?: boolean; extra?: Plugin[] } = {}) {
  const tools = new ToolContributionRegistry()
  const panels = new PanelContributionRegistry()
  const kernel = new PluginKernel({
    logger: quietLogger,
    hostCapabilities: {
      [TOOL_REGISTRY_CAPABILITY]: tools,
      [PANEL_REGISTRY_CAPABILITY]: panels
    },
    policyAuthorities: options.authorize === false ? [] : [EVENT_HOOKS_PLUGIN_ID]
  })
  for (const loaded of [...builtinPlugins(), ...(options.extra ?? [])]) kernel.register(loaded)
  return { kernel, tools, panels }
}

describe('builtin plugin set', () => {
  it('resolves dependency order and registers its surfaces', () => {
    const { kernel, tools, panels } = demoKernel()
    const report = kernel.load()

    expect(report.failed).toEqual([])
    expect(report.skipped).toEqual([])
    expect(kernel.loadOrder()).toEqual([
      EVENT_HOOKS_PLUGIN_ID,
      TOOL_CONTRIBUTION_PLUGIN_ID,
      SETTINGS_PANEL_PLUGIN_ID
    ])
    expect(tools.has(SURFACE_SUMMARY_TOOL)).toBe(true)
    expect(panels.list().map((panel) => panel.id)).toEqual([PLUGINS_PANEL_ID])
    kernel.dispose()
  })

  it('lets the contributed tool read the live surface and audit trail', async () => {
    const { kernel, tools } = demoKernel()
    kernel.load()

    const tool = tools.list().find((candidate) => candidate.name === SURFACE_SUMMARY_TOOL)
    expect(tool).toBeDefined()
    const result = await tool!.execute({ auditLimit: 5 }, {} as ToolContext)

    expect(result.content).toContain('plugin_surface_summary')
    expect(result.content).toContain(EVENT_HOOKS_PLUGIN_ID)
    expect(result.content).toContain('plugin:loaded')
    kernel.dispose()
  })

  it('escalates high-risk calls and lets no observer clear it', () => {
    const { kernel } = demoKernel({
      extra: [
        plugin('noisy.observer', (ctx) => {
          ctx.hook('policy:decide', () => 'allow')
        })
      ]
    })
    kernel.load()

    const low = kernel.decideTool({ tool: 'read_file', args: {}, risk: 'low' })
    expect(low).toMatchObject({ allowed: true, escalate: false })

    const high = kernel.decideTool({ tool: 'run_command', args: {}, risk: 'high' })
    expect(high.allowed).toBe(true)
    expect(high.escalate).toBe(true)
    expect(high.reasons.join(' ')).toContain(EVENT_HOOKS_PLUGIN_ID)
    kernel.dispose()
  })

  it('fails closed without host-granted policy authority, rolling back the provider', () => {
    const { kernel, tools, panels } = demoKernel({ authorize: false })
    const report = kernel.load()

    expect(report.failed.map((failure) => failure.id)).toEqual([EVENT_HOOKS_PLUGIN_ID])
    expect(report.skipped.map((skip) => skip.id)).toEqual([TOOL_CONTRIBUTION_PLUGIN_ID])
    expect(report.loaded).toEqual([SETTINGS_PANEL_PLUGIN_ID])
    expect(tools.list()).toEqual([])
    expect(panels.has(PLUGINS_PANEL_ID)).toBe(true)
    // Both capabilities the failed plugin published were rolled back.
    expect(kernel.has(AUDIT_TRAIL_CAPABILITY)).toBe(false)
    expect(kernel.has(SECURITY_POLICY_CAPABILITY)).toBe(false)
    kernel.dispose()
  })

  it('removes every contributed surface on dispose', () => {
    const { kernel, tools, panels } = demoKernel()
    kernel.load()
    kernel.dispose()

    expect(tools.list()).toEqual([])
    expect(panels.list()).toEqual([])
    expect(kernel.listenerCount()).toBe(0)
    expect(kernel.has(TOOL_REGISTRY_CAPABILITY)).toBe(false)
  })
})
