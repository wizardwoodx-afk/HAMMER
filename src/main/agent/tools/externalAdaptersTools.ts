import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import {
  EXTERNAL_ADAPTER_OWNER_PRINCIPAL,
  isExternalAdapterUsableBy,
  type ExternalAdapterProbeTransport
} from '../../services/externalAdapters'
import { assertPublicHttpTarget } from '../../egressGuard'
import { buildExternalAdapterExecutor } from './externalAdapterRunner'

/**
 * external_adapters — the agent's door onto operator-declared external
 * agent runtimes (CLI programs, HTTP agent endpoints, MCP servers).
 *
 * Descriptors are data, not execution: registering one validates and
 * stores it (templates hold command lines / endpoint URLs, never secret
 * values — env is NAMES only), and `specs` derives the model-facing tool
 * declaration for a principal without leaking templates. Per-principal
 * scoping is enforced at list/spec/probe time: an empty usableBy means
 * owner-only, a non-empty list is exhaustive.
 *
 * Probing is real for HTTP adapters (a guarded GET). CLI/MCP probes are
 * reported honestly as not wired — never faked as healthy. The `run`
 * action executes through externalAdapterRunner (argv execFile for CLI,
 * guarded POST for HTTP) — the call itself still arrives through the
 * governed dispatch like every other tool.
 *
 * The shared registry instance comes from services/agentSystems, imported
 * lazily inside execute() to keep this registry cycle-free.
 */
const probeTransport: ExternalAdapterProbeTransport = async (req) => {
  if (req.kind !== 'http' || !req.urlTemplate) {
    return {
      ok: false,
      detail: `Probing ${req.kind} adapters is not wired yet; "${req.adapterId}" stays registered but unprobed.`
    }
  }
  try {
    // Same egress law as every other door: public hosts only, no redirect
    // chasing into private space.
    const target = await assertPublicHttpTarget(req.urlTemplate)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 10_000)
    try {
      const response = await fetch(target.url, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal
      })
      return {
        ok: response.status < 500,
        detail: `HTTP ${response.status} ${response.statusText} from ${new URL(target.url).hostname}.`
      }
    } finally {
      clearTimeout(timer)
    }
  } catch (error) {
    return {
      ok: false,
      detail: `Probe failed: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}

export const externalAdaptersTool = defineTool({
  name: 'external_adapters',
  title: 'External Agent Adapters',
  description:
    'Operator-declared external agent runtimes (CLI program, HTTP endpoint, or MCP server) registered as validated descriptors. Actions: register (id/label/kind + exactly one command or URL template, capabilities, optional env variable NAMES — never values), list (only adapters the principal may use; empty usableBy means owner-only), specs (the model-facing tool declarations for a principal, template-free), remove, probe (a real guarded reachability check for HTTP adapters; other kinds report honestly as unwired), run (execute one adapter now: CLI adapters spawn the declared command argv — never a shell — with {prompt}/{model}/{tool} substituted and only the declared env names passed through; HTTP adapters POST JSON to the declared endpoint under the egress guard; MCP adapters refuse and point at the MCP tool surface). Every run arrives through the same governed dispatch as any other tool call. Registration is configuration the operator owns — declare runtimes here so specialists can be routed to them deliberately.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('register'),
      id: z.string().trim().min(1).max(200),
      label: z.string().trim().min(1).max(200),
      kind: z.enum(['cli', 'http', 'mcp']),
      commandTemplate: z.string().max(2000).optional(),
      urlTemplate: z.string().max(2000).optional(),
      description: z.string().max(2000).optional(),
      capabilities: z.array(z.string().trim().min(1).max(100)).min(1).max(50),
      defaultModel: z.string().max(200).optional(),
      envBindings: z.array(z.string().trim().min(1).max(100)).max(50).optional().describe('Environment variable NAMES only, never values.'),
      usableBy: z.array(z.string().trim().min(1).max(200)).max(100).optional().describe('Principals allowed to use this adapter. Omitted/empty = owner-only.'),
      enabled: z.boolean().optional()
    }),
    z.object({
      action: z.literal('list'),
      principalId: z.string().trim().min(1).max(200).optional().describe('Default "owner".')
    }),
    z.object({ action: z.literal('remove'), id: z.string().min(1).max(200) }),
    z.object({
      action: z.literal('specs'),
      principalId: z.string().trim().min(1).max(200).optional().describe('Default "owner".')
    }),
    z.object({
      action: z.literal('probe'),
      id: z.string().min(1).max(200),
      principalId: z.string().trim().min(1).max(200).optional().describe('Default "owner".')
    }),
    z.object({
      action: z.literal('run'),
      id: z.string().min(1).max(200),
      prompt: z.string().trim().min(1).max(20000),
      model: z.string().trim().min(1).max(200).optional(),
      tool: z.string().trim().min(1).max(200).optional(),
      principalId: z.string().trim().min(1).max(200).optional().describe('Calling principal (default "owner"). Must be usableBy the adapter.')
    })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args, ctx) => {
    const { externalAdapters } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'register': {
          const descriptor = externalAdapters.register({
            id: args.id,
            label: args.label,
            kind: args.kind,
            ...(args.commandTemplate ? { commandTemplate: args.commandTemplate } : {}),
            ...(args.urlTemplate ? { urlTemplate: args.urlTemplate } : {}),
            ...(args.description ? { description: args.description } : {}),
            capabilities: args.capabilities,
            ...(args.defaultModel ? { defaultModel: args.defaultModel } : {}),
            ...(args.envBindings ? { envBindings: args.envBindings } : {}),
            ...(args.usableBy ? { usableBy: args.usableBy } : {}),
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {})
          })
          return {
            content:
              `External adapter "${descriptor.label}" (${descriptor.id}, ${descriptor.kind}) registered ` +
              `with capabilities [${descriptor.capabilities.join(', ')}]` +
              `${descriptor.defaultModel ? `, default model ${descriptor.defaultModel}` : ''}. ` +
              `${descriptor.usableBy.length ? `Usable by: ${descriptor.usableBy.join(', ')}.` : 'Owner-only until usableBy says otherwise.'}`
          }
        }
        case 'list': {
          const principalId = args.principalId ?? EXTERNAL_ADAPTER_OWNER_PRINCIPAL
          const descriptors = externalAdapters.listForPrincipal(principalId)
          if (!descriptors.length) {
            return { content: `No external adapters are available to principal "${principalId}".` }
          }
          return {
            content: descriptors
              .map(
                (d) =>
                  `- ${d.id} (${d.label}) [${d.kind}] capabilities=[${d.capabilities.join(', ')}]` +
                  `${d.defaultModel ? ` model=${d.defaultModel}` : ''}${d.enabled ? '' : ' DISABLED'}` +
                  `${d.envBindings.length ? ` env=[${d.envBindings.join(', ')}]` : ''}`
              )
              .join('\n')
          }
        }
        case 'remove': {
          const removed = externalAdapters.remove(args.id)
          return {
            content: removed
              ? `External adapter "${args.id}" removed.`
              : `No external adapter registered as "${args.id}".`
          }
        }
        case 'specs': {
          const principalId = args.principalId ?? EXTERNAL_ADAPTER_OWNER_PRINCIPAL
          const specs = externalAdapters.specsForPrincipal(principalId)
          if (!specs.length) {
            return { content: `No external adapter tool specs for principal "${principalId}".` }
          }
          return {
            content: specs.map((s) => `- ${s.name}: ${s.description}`).join('\n')
          }
        }
        case 'probe': {
          const result = await externalAdapters.probeAdapter(args.id, probeTransport, {
            principalId: args.principalId ?? EXTERNAL_ADAPTER_OWNER_PRINCIPAL
          })
          return {
            content: `Probe ${result.adapterId}: ${result.ok ? 'OK' : 'NOT OK'} — ${result.detail} (checked ${result.checkedAt}).`
          }
        }
        case 'run': {
          const principalId = args.principalId ?? EXTERNAL_ADAPTER_OWNER_PRINCIPAL
          const descriptor = externalAdapters.get(args.id)
          if (!descriptor) {
            throw new Error(`No external adapter registered as "${args.id}". Register it first.`)
          }
          if (!isExternalAdapterUsableBy(descriptor, principalId)) {
            return {
              content: `Principal "${principalId}" may not use external adapter "${descriptor.id}".`,
              isError: true
            }
          }
          const executor = buildExternalAdapterExecutor({ cwd: ctx.workspace })
          const result = await executor({
            descriptor,
            prompt: args.prompt,
            ...(args.model ? { model: args.model } : {}),
            ...(args.tool ? { tool: args.tool } : {}),
            principalId
          })
          const text = typeof result === 'string' ? result : result.content
          return {
            content: `Adapter "${descriptor.id}" result:\n${text}`,
            ...(typeof result === 'object' && result.isError ? { isError: true } : {})
          }
        }
      }
    } catch (error) {
      return toolResultError(error)
    }
  },
  summarize: (args) => {
    switch (args.action) {
      case 'register':
        return `Register external adapter "${args.label}" (${args.kind})`
      case 'remove':
        return `Remove external adapter ${args.id}`
      case 'probe':
        return `Probe external adapter ${args.id}`
      default:
        return `External adapters ${args.action.replaceAll('_', ' ')}`
    }
  }
})

export const externalAdaptersTools: AgentTool[] = [externalAdaptersTool]
