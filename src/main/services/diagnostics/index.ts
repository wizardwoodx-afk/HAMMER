/**
 * Public surface of the self-test harness.
 *
 * `createDefaultDiagnostics()` composes the built-in suites into a fresh
 * registry. Callers run `runAll()` on it and render the result with
 * `formatDiagnosticReport()`. Additional suites can be registered on the
 * returned instance without touching the built-ins.
 */

import { DiagnosticRegistry } from './registry'
import { toolRegistrySuite } from './suites/toolRegistry'

export * from './types'
export * from './registry'
export {
  toolRegistrySuite,
  createToolRegistrySuite,
  collectBuiltinCatalogs
} from './suites/toolRegistry'
export type { CatalogTool, ToolCatalogSnapshot } from './suites/toolRegistry'

/** A fresh registry with the built-in tool-registry suite registered. */
export function createDefaultDiagnostics(): DiagnosticRegistry {
  return new DiagnosticRegistry().register(toolRegistrySuite)
}
