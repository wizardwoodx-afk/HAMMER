/**
 * Executable intelligence kernel: the shared capability contract and registry.
 * Personal, work and evaluation capabilities live in their own subtrees and
 * register here at boot through their exported arrays.
 */
export type { CapabilityContext, CapabilityCheck, CapabilityOutcome, CapabilityMode, WorkProfile, ExecutableCapability } from './capability'
export { CapabilityRegistry, CapabilityRegistryError } from './registry'
