/**
 * Capability registry: typed registration, discovery and context-aware
 * selection. Selection is deliberately conservative - a capability is only
 * offered when it serves the context's mode and one of its execution
 * conditions is present in the request. Nothing is injected into every request.
 */
import type { CapabilityContext, CapabilityMode, ExecutableCapability } from './capability'

export class CapabilityRegistryError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CapabilityRegistryError'
  }
}

export class CapabilityRegistry {
  private readonly capabilities = new Map<string, ExecutableCapability>()

  register(capability: ExecutableCapability): void {
    if (!/^feat-[a-z0-9][a-z0-9-]*$/.test(capability.id)) throw new CapabilityRegistryError(`Invalid capability id ${capability.id}`)
    if (!/^ev-[a-z0-9][a-z0-9-]*$/.test(capability.researchId)) throw new CapabilityRegistryError(`${capability.id} has no research provenance`)
    if (capability.validationTests.length === 0) throw new CapabilityRegistryError(`${capability.id} declares no validation tests`)
    if (capability.modes.length === 0) throw new CapabilityRegistryError(`${capability.id} serves no mode`)
    if (this.capabilities.has(capability.id)) throw new CapabilityRegistryError(`Duplicate capability ${capability.id}`)
    this.capabilities.set(capability.id, capability)
  }

  get(id: string): ExecutableCapability | undefined {
    return this.capabilities.get(id)
  }

  list(mode?: CapabilityMode): ExecutableCapability[] {
    const all = [...this.capabilities.values()]
    return mode ? all.filter((capability) => capability.modes.includes(mode)) : all
  }

  /** Offer only capabilities whose stated conditions appear in the request. */
  select(context: CapabilityContext): ExecutableCapability[] {
    const text = context.requestText.toLowerCase()
    return this.list(context.mode).filter((capability) =>
      capability.executionConditions.some((condition) => text.includes(condition.toLowerCase())),
    )
  }

  /** Research paper -> capability traceability for the implementation report. */
  provenance(): Array<{ capabilityId: string; researchId: string; implementationType: ExecutableCapability['implementationType'] }> {
    return [...this.capabilities.values()].map((capability) => ({
      capabilityId: capability.id,
      researchId: capability.researchId,
      implementationType: capability.implementationType,
    }))
  }
}
