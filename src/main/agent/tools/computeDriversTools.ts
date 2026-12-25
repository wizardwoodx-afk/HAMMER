import { z } from 'zod'
import { defineTool, toolResultError, type AgentTool } from './types'
import type { ComputeDriverDescriptor } from '../../services/computeDrivers'

/**
 * compute_drivers — the agent's door onto operator-declared compute
 * environments: Kubernetes clusters, SSH hosts, and the local container
 * runtime.
 *
 * Registration is configuration, never execution: descriptors carry
 * endpoints and capability names only (no credentials, no kubeconfig
 * contents), are validated per kind, and persist locally. `probe` runs
 * the real bounded reachability check and records the outcome on the
 * descriptor. `assert_ready` is the gate execution paths call: it refuses
 * unless the driver exists, is enabled, and was probed OK within the
 * freshness window — configured fail-closed, replacing the old blanket
 * refusal for remote compute.
 *
 * The shared registry instance comes from services/agentSystems, imported
 * lazily inside execute() to keep this registry cycle-free.
 */
function renderDriver(driver: ComputeDriverDescriptor): string {
  return (
    `- ${driver.id} (${driver.label}) [${driver.kind}] ${driver.enabled ? 'enabled' : 'DISABLED'}` +
    `${driver.endpoint ? ` endpoint=${driver.endpoint}` : ''}` +
    `${driver.namespace ? ` namespace=${driver.namespace}` : ''}` +
    `${driver.contextName ? ` context=${driver.contextName}` : ''}` +
    ` capabilities=[${driver.capabilities.join(', ')}]` +
    ` probe=${driver.probeState}${driver.lastProbeAt ? ` at ${driver.lastProbeAt}` : ''}` +
    `${driver.lastProbeDetail ? ` (${driver.lastProbeDetail})` : ''}`
  )
}

export const computeDriversTool = defineTool({
  name: 'compute_drivers',
  title: 'Compute Drivers',
  description:
    'Operator-declared compute environments: Kubernetes clusters (https endpoint, optional kubectl context/namespace), SSH hosts (user@host), or the local container runtime (docker-local, no endpoint). Actions: register (validated descriptor; no credentials anywhere — contexts and ssh keys stay with the operator\'s own tooling), list, remove, probe (real bounded reachability check whose outcome is recorded on the driver), assert_ready (the readiness gate: exists + enabled + fresh successful probe, otherwise refused with the reason). Register a driver and probe it before routing any work to remote compute; unprobed or stale drivers stay refused.',
  schema: z.discriminatedUnion('action', [
    z.object({
      action: z.literal('register'),
      id: z.string().trim().min(1).max(200),
      label: z.string().trim().min(1).max(200),
      kind: z.enum(['kubernetes', 'ssh', 'docker-local']),
      endpoint: z
        .string()
        .trim()
        .min(1)
        .max(1000)
        .optional()
        .describe('https cluster URL (kubernetes) or user@host / host (ssh). Never credentials.'),
      namespace: z.string().trim().min(1).max(100).optional(),
      contextName: z.string().trim().min(1).max(200).optional().describe('kubectl context (kubernetes only).'),
      capabilities: z.array(z.string().trim().min(1).max(100)).min(1).max(50).optional(),
      enabled: z.boolean().optional()
    }),
    z.object({ action: z.literal('list') }),
    z.object({ action: z.literal('remove'), id: z.string().min(1).max(200) }),
    z.object({ action: z.literal('probe'), id: z.string().min(1).max(200) }),
    z.object({ action: z.literal('assert_ready'), id: z.string().min(1).max(200) })
  ]),
  sideEffect: 'write',
  risk: 'medium',
  approval: 'policy',
  execute: async (args) => {
    const { computeDrivers } = await import('../../services/agentSystems')
    try {
      switch (args.action) {
        case 'register': {
          const driver = computeDrivers.register({
            id: args.id,
            label: args.label,
            kind: args.kind,
            ...(args.endpoint ? { endpoint: args.endpoint } : {}),
            ...(args.namespace ? { namespace: args.namespace } : {}),
            ...(args.contextName ? { contextName: args.contextName } : {}),
            ...(args.capabilities ? { capabilities: args.capabilities } : {}),
            ...(args.enabled !== undefined ? { enabled: args.enabled } : {})
          })
          return {
            content:
              `Compute driver "${driver.label}" (${driver.id}, ${driver.kind}) registered. ` +
              `Probe it before use: readiness is refused until a fresh successful probe is on record.`
          }
        }
        case 'list': {
          const drivers = computeDrivers.list()
          if (!drivers.length) {
            return {
              content:
                'No compute drivers registered. Register a cluster, an ssh host, or the local container runtime to enable remote-capable execution.'
            }
          }
          return { content: drivers.map(renderDriver).join('\n') }
        }
        case 'remove': {
          const removed = computeDrivers.remove(args.id)
          return {
            content: removed
              ? `Compute driver "${args.id}" removed.`
              : `No compute driver registered as "${args.id}".`
          }
        }
        case 'probe': {
          const result = await computeDrivers.probe(args.id)
          return {
            content: `Probe ${result.id}: ${result.ok ? 'OK' : 'NOT OK'} — ${result.detail} (checked ${result.checkedAt}).`
          }
        }
        case 'assert_ready': {
          const driver = computeDrivers.assertReady(args.id)
          return {
            content: `${renderDriver(driver)}\nReady: exists, enabled, and probed OK within the freshness window.`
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
        return `Register compute driver "${args.label}" (${args.kind})`
      case 'remove':
        return `Remove compute driver ${args.id}`
      case 'probe':
        return `Probe compute driver ${args.id}`
      case 'assert_ready':
        return `Check compute driver ${args.id} readiness`
      default:
        return 'List compute drivers'
    }
  }
})

export const computeDriversTools: AgentTool[] = [computeDriversTool]
