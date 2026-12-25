/**
 * Demo plugin: an event observer that also owns the demo policy layer.
 *
 * It publishes two capabilities - the audit trail other plugins read, and a
 * marker that a policy layer is installed - and registers hooks in three
 * bands. The policy hook sits in the reserved Security band, which only works
 * because the host listed this plugin id in `policyAuthorities`; without that
 * grant the hook registration throws and this whole plugin is rolled back.
 */
import {
  AUDIT_TRAIL_CAPABILITY,
  InMemoryAuditTrail,
  SECURITY_POLICY_CAPABILITY,
  type SecurityPolicyDescriptor
} from '../seams'
import { HookOrder, type Plugin } from '../types'

export const EVENT_HOOKS_PLUGIN_ID = 'selfimpulse.builtin.event-hooks'

export function eventHooksPlugin(): Plugin {
  return {
    manifest: {
      id: EVENT_HOOKS_PLUGIN_ID,
      version: '0.1.0',
      provides: [AUDIT_TRAIL_CAPABILITY, SECURITY_POLICY_CAPABILITY]
    },
    setup(ctx) {
      const trail = new InMemoryAuditTrail()
      ctx.provide(AUDIT_TRAIL_CAPABILITY, trail)
      ctx.provide<SecurityPolicyDescriptor>(SECURITY_POLICY_CAPABILITY, {
        hook: 'policy:decide',
        order: HookOrder.Security
      })

      ctx.hook(
        'policy:decide',
        (request) => {
          trail.record({
            pluginId: ctx.id,
            event: 'policy:decide',
            detail: `${request.tool} risk=${request.risk}`
          })
          // The one policy rule in the slice: a high-risk call needs a
          // person. Returning 'allow' elsewhere could not clear this
          // escalation - the fold only raises severity.
          if (request.risk === 'high') return 'escalate'
          return undefined
        },
        { order: HookOrder.Security }
      )

      ctx.hook(
        'tool:before-execute',
        (request) => {
          trail.record({ pluginId: ctx.id, event: 'tool:before-execute', detail: request.tool })
        },
        { order: HookOrder.Observer }
      )

      ctx.hook('plugin:loaded', (record) => {
        trail.record({ pluginId: ctx.id, event: 'plugin:loaded', detail: record.manifest.id })
      })
    }
  }
}
