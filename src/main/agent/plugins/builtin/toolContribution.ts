/**
 * Demo plugin: contributes one model-facing tool through the tool-registry
 * seam.
 *
 * The tool is real, read-only, and its body reads the live registry and audit
 * trail at call time - disposing this plugin removes the tool, so the closure
 * can never outlive its registrations. It depends on the event-hook plugin
 * because it needs `audit.trail`; the kernel loads the provider first.
 */
import type { AgentTool, ToolContext } from '../../tools/types'
import {
  AUDIT_TRAIL_CAPABILITY,
  TOOL_REGISTRY_CAPABILITY,
  type AuditTrail,
  type PluginToolRegistry
} from '../seams'
import type { Plugin } from '../types'
import { EVENT_HOOKS_PLUGIN_ID } from './eventHooks'

export const TOOL_CONTRIBUTION_PLUGIN_ID = 'selfimpulse.builtin.tool-contribution'
export const SURFACE_SUMMARY_TOOL = 'plugin_surface_summary'

export function toolContributionPlugin(): Plugin {
  return {
    manifest: {
      id: TOOL_CONTRIBUTION_PLUGIN_ID,
      version: '0.1.0',
      dependencies: [EVENT_HOOKS_PLUGIN_ID],
      requires: [TOOL_REGISTRY_CAPABILITY, AUDIT_TRAIL_CAPABILITY]
    },
    setup(ctx) {
      const tools = ctx.require<PluginToolRegistry>(TOOL_REGISTRY_CAPABILITY)
      const trail = ctx.require<AuditTrail>(AUDIT_TRAIL_CAPABILITY)

      const summary: AgentTool = {
        name: SURFACE_SUMMARY_TOOL,
        title: 'Plugin Surface Summary',
        description:
          'Reports the tools and recent plugin activity currently loaded through the plugin kernel. Read-only.',
        inputSchema: {
          type: 'object',
          properties: {
            auditLimit: {
              type: 'number',
              description: 'How many audit entries to include (default 10, max 50).'
            }
          },
          additionalProperties: false
        },
        sideEffect: 'read',
        risk: 'low',
        approval: 'never',
        execute: async (args: { auditLimit?: number } | undefined, _ctx: ToolContext) => {
          const limit = Math.max(0, Math.min(50, args?.auditLimit ?? 10))
          const entries = trail.entries().slice(-limit)
          const lines = [
            `Contributed tools (${tools.list().length}): ${tools.list().map((tool) => tool.name).join(', ') || 'none'}`,
            `Recent plugin activity (${entries.length} of ${trail.entries().length}):`,
            ...entries.map((entry) => `- ${entry.at} ${entry.pluginId} ${entry.event}: ${entry.detail}`)
          ]
          return { content: lines.join('\n') }
        }
      }

      ctx.effect(() => tools.register(summary))
    }
  }
}
