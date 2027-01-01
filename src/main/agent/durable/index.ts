/**
 * Public barrel for the durable agent execution subsystem:
 * - Preserves existing Atropos exports (`AtroposJournal`, `AtroposVirtualActor`,
 *   `AtroposAwakeableManager`, `awakeableManager`).
 * - Exports the 8-slide SQLite-backed Long-Running Agent Architecture.
 */
export * from './types'
export * from './stateMachine'
export * from './store'
export * from './toolGateway'
export * from './timers'
export * from './driftGuard'
export * from './budgets'
export * from './compensation'
export * from './telemetry'

// Existing Atropos exports preserved for backward compatibility
export { AtroposJournal } from './journal'
export { AtroposAwakeableManager, awakeableManager } from './awakeables'
export { AtroposVirtualActor } from './virtualActor'
