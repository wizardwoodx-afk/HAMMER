/**
 * The company control plane: org chart, goals, budgets, heartbeats and an
 * append-only activity trail, one durable document per organization.
 *
 * Production wiring lives here. Importing this module touches no filesystem:
 * the singleton resolves `<profile>/company` only when the app first asks for
 * it. Tests build a `CompanyService` around a `CompanyStore` with a temp
 * directory instead.
 */
import { join } from 'node:path'
import { getPaths } from '../paths'
import { CompanyStore } from './store'
import { CompanyService } from './service'
import type { CompanyRuntimePort } from './ports'

export * from './schemas'
export * from './tree'
export * from './heartbeat'
export * from './invariants'
export * from './ports'
export * from './store'
export * from './service'
export * from './runtimeAdapter'
export * from './tick'

/** Where company documents live in the profile. */
export function companyDirectory(): string {
  return join(getPaths().root, 'company')
}

let singleton: CompanyService | null = null
let runtimePort: CompanyRuntimePort | undefined

/** The one company service, rooted at the app profile. */
export function companyService(): CompanyService {
  if (!singleton) {
    singleton = new CompanyService({
      store: new CompanyStore({ dir: companyDirectory() }),
      runtime: runtimePort
    })
  }
  return singleton
}

/** Probe/test helper: replace the singleton. */
export function setCompanyService(service: CompanyService | null): void {
  singleton = service
}

/** Wire the agent runtime adapter (or remove it). This is the only exit from
 *  the control plane, and the adapter still answers to Nomos and approvals. */
export function setCompanyRuntime(port: CompanyRuntimePort | undefined): void {
  runtimePort = port
  singleton?.setRuntime(port)
}
