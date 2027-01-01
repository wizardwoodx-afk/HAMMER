/**
 * Triggers: company-as-code manifests, trigger admission, connector policy
 * and the durable event queue.
 *
 * The path helpers resolve the profile only when called, so the rest of the
 * module can be used (and tested) without Electron.
 */
import { join } from 'node:path'
import { getPaths } from '../paths'
import { TriggerIdSchema } from './schemas'

export * from './schemas'
export * from './manifest'
export * from './filter'
export * from './policy'
export * from './webhook'
export * from './events'
export * from './state'
export * from './store'
export * from './triggerEngine'
export * from './ports'

/** Where trigger state lives in the profile. */
export function triggerDirectory(): string {
  return join(getPaths().root, 'triggers')
}

/** One tenant/workspace state directory under the profile. */
export function triggerWorkspaceDirectory(tenantId: string, workspaceId: string): string {
  const tenant = TriggerIdSchema.safeParse(tenantId)
  if (!tenant.success) {
    throw new Error(`Invalid trigger tenant id "${tenantId}": ${tenant.error.issues[0]?.message ?? 'invalid'}`)
  }
  const workspace = TriggerIdSchema.safeParse(workspaceId)
  if (!workspace.success) {
    throw new Error(
      `Invalid trigger workspace id "${workspaceId}": ${workspace.error.issues[0]?.message ?? 'invalid'}`
    )
  }
  return join(triggerDirectory(), tenant.data, workspace.data)
}
