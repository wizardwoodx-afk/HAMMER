/**
 * The assembled executable intelligence registry.
 *
 * Personal and work capabilities are declared in their own subtrees; this is
 * the single place where they are registered, so the runtime has one registry
 * and one provenance view. Capabilities grant no authority - the runtime keeps
 * permissions, approvals and memory isolation.
 */
import { CapabilityRegistry } from './registry'
import { personalCapabilities } from './personal'
import { workCapabilities } from './work'
import type { CapabilityContext, ExecutableCapability } from './capability'

export function buildIntelligenceRegistry(): CapabilityRegistry {
  const registry = new CapabilityRegistry()
  for (const capability of [...personalCapabilities, ...workCapabilities]) registry.register(capability)
  return registry
}

/** Lazily built so importing this module never throws at boot. */
let singleton: CapabilityRegistry | undefined
export function intelligenceRegistry(): CapabilityRegistry {
  singleton ??= buildIntelligenceRegistry()
  return singleton
}

export function selectCapabilities(context: CapabilityContext): ExecutableCapability[] {
  return intelligenceRegistry().select(context)
}

/** Paper -> capability traceability used by the implementation report. */
export function capabilityProvenance() {
  return intelligenceRegistry().provenance()
}
