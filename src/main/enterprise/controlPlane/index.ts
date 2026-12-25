/**
 * The control plane, wired to this profile.
 *
 * Importing this module touches no filesystem: the singleton resolves
 * `<profile>/enterprise/control-plane` only when the app first asks for it.
 * Tests build a `ControlPlaneService` around a `ControlPlaneStore` with a temp
 * directory instead, which is why the store takes an injected directory.
 */
import { join } from 'node:path'
import { getPaths } from '../../paths'
import { ControlPlaneService } from './service'
import { ControlPlaneStore } from './store'

export * from './schemas'
export * from './hash'
export * from './invariants'
export * from './rbac'
export * from './compute'
export * from './dataPlane'
export * from './store'
export * from './service'

/** Where control-plane documents live in the profile. */
export function controlPlaneDirectory(): string {
  return join(getPaths().root, 'enterprise', 'control-plane')
}

let singleton: ControlPlaneService | null = null

/** The one control-plane service, rooted at the app profile. */
export function controlPlaneService(): ControlPlaneService {
  if (!singleton) {
    singleton = new ControlPlaneService({
      store: new ControlPlaneStore({ dir: controlPlaneDirectory() })
    })
  }
  return singleton
}

/** Probe/test helper: replace the singleton. */
export function setControlPlaneService(service: ControlPlaneService | null): void {
  singleton = service
}
