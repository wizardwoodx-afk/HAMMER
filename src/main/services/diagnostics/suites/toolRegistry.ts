/**
 * Self-tests for the tool registries used by the application.
 *
 * Three registries are checked: the mode-gated agent tool catalog, the
 * versioned Work tool registry, and the Home builtin registry. Each
 * snapshot below is read from the real composition point, so a check fails
 * only when a contract of the running build is actually broken.
 */

import { z } from 'zod'
import { getBuiltinTools } from '../../../agent/tools/index'
import { createBuiltins } from '../../../coworkEngine/engine/tools/createBuiltins'
import type { ToolDeps } from '../../../coworkEngine/engine/tools/types'
import { parseSemver } from '../../../coworkEngine/engine/tools/semver'
import { buildBuiltinRegistry } from '../../../cothink/tools/src/index'
import {
  runDiagnosticCheck,
  type DiagnosticCheckSpec,
  type DiagnosticOutcome
} from '../registry'
import type { DiagnosticCheck, DiagnosticSuite } from '../types'

const CATEGORY = 'tools' as const

/** One tool reduced to the properties the checks need. */
export interface CatalogTool {
  readonly key: string
  readonly hasZodInput: boolean
  readonly hasInputContract: boolean
  readonly hasRisk: boolean
  readonly hasSideEffect: boolean
  readonly version?: string
}

/** A catalog snapshot gathered from one registry composition. */
export interface ToolCatalogSnapshot {
  readonly id: string
  readonly name: string
  /** How this registry represents an input schema. */
  readonly schemaKind: 'zod' | 'contract'
  /** Present when the registry declares semver versions per tool. */
  readonly versionFormat?: 'semver'
  readonly tools: readonly CatalogTool[]
}

/** Detect a zod schema without assuming a single module instance. */
function isZodSchema(value: unknown): boolean {
  if (value instanceof z.ZodType) return true
  if (value === null || typeof value !== 'object') return false
  const candidate = value as { safeParse?: unknown; _def?: unknown }
  return typeof candidate.safeParse === 'function' && candidate._def !== undefined
}

/** Agent tools expose a JSON-schema input contract derived from zod. */
function hasInputContract(value: unknown): boolean {
  return value !== null && typeof value === 'object' && Object.keys(value).length > 0
}

/** Minimal dependency bundle: registrations do not call the transports. */
function stubDeps(): ToolDeps {
  return {
    fs: {} as ToolDeps['fs'],
    process: {} as ToolDeps['process'],
    clock: () => new Date(0).toISOString()
  }
}

/** Read the four builtin catalogs from their composition points. */
export function collectBuiltinCatalogs(): readonly ToolCatalogSnapshot[] {
  const agentCatalog = (mode: 'chat' | 'cowork'): ToolCatalogSnapshot => ({
    id: `agent.${mode}`,
    name: `${mode} agent tool catalog`,
    schemaKind: 'contract',
    tools: getBuiltinTools(mode).map((tool) => ({
      key: tool.name,
      hasZodInput: isZodSchema(tool.schema),
      hasInputContract: hasInputContract(tool.inputSchema),
      hasRisk: typeof tool.risk === 'string' && tool.risk.length > 0,
      hasSideEffect: typeof tool.sideEffect === 'string' && tool.sideEffect.length > 0
    }))
  })

  const coworkTools = createBuiltins(stubDeps()).registry.list()
  const coworkCatalog: ToolCatalogSnapshot = {
    id: 'cowork',
    name: 'Work tool registry',
    schemaKind: 'zod',
    versionFormat: 'semver',
    tools: coworkTools.map((tool) => ({
      key: tool.name,
      hasZodInput: isZodSchema(tool.schema),
      hasInputContract: isZodSchema(tool.schema),
      hasRisk: typeof tool.riskLevel === 'string' && tool.riskLevel.length > 0,
      hasSideEffect: typeof tool.readOnly === 'boolean',
      version: tool.version
    }))
  }

  const cothinkRegistry = buildBuiltinRegistry({
    capabilities: [],
    networkFetchAllowed: false
  }).registry
  const cothinkCatalog: ToolCatalogSnapshot = {
    id: 'cothink',
    name: 'Home builtin tool registry',
    schemaKind: 'zod',
    tools: cothinkRegistry.allEnabled().map((tool) => {
      const description = tool.describe()
      return {
        key: description.id,
        hasZodInput: isZodSchema(tool.inputSchema),
        hasInputContract: isZodSchema(tool.inputSchema),
        hasRisk: typeof description.risk === 'string' && description.risk.length > 0,
        hasSideEffect: Array.isArray(description.sideEffects)
      }
    })
  }

  return [agentCatalog('chat'), agentCatalog('cowork'), coworkCatalog, cothinkCatalog]
}

/** Keys that occur more than once in a catalog. */
function duplicateKeys(snapshot: ToolCatalogSnapshot): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const tool of snapshot.tools) {
    if (seen.has(tool.key)) duplicates.add(tool.key)
    else seen.add(tool.key)
  }
  return [...duplicates].sort()
}

/** Tools missing the input-schema representation their registry uses. */
function toolsWithoutInputSchema(snapshot: ToolCatalogSnapshot): string[] {
  return snapshot.tools
    .filter((tool) =>
      snapshot.schemaKind === 'zod' ? !tool.hasZodInput : !tool.hasInputContract
    )
    .map((tool) => tool.key)
}

/** Tools with no declared risk or no declared side-effect contract. */
function toolsWithoutRiskOrSideEffect(snapshot: ToolCatalogSnapshot): string[] {
  return snapshot.tools
    .filter((tool) => !tool.hasRisk || !tool.hasSideEffect)
    .map((tool) => tool.key)
}

/** Malformed or repeated version contracts in semver-versioned catalogs. */
function versionProblems(snapshots: readonly ToolCatalogSnapshot[]): string[] {
  const problems: string[] = []
  for (const snapshot of snapshots) {
    if (snapshot.versionFormat !== 'semver') continue
    const seen = new Set<string>()
    for (const tool of snapshot.tools) {
      const pair = `${tool.key}@${tool.version ?? ''}`
      if (seen.has(pair)) problems.push(`duplicate version ${pair}`)
      else seen.add(pair)
      if (tool.version === undefined || parseSemver(tool.version) === null) {
        problems.push(`invalid version ${pair}`)
      }
    }
  }
  return problems
}

/** One check per invariant per catalog, plus a version-policy check. */
function checkSpecs(snapshots: readonly ToolCatalogSnapshot[]): DiagnosticCheckSpec[] {
  const specs: DiagnosticCheckSpec[] = []
  for (const snapshot of snapshots) {
    const prefix = `tools.${snapshot.id}`
    const schemaLabel =
      snapshot.schemaKind === 'zod' ? 'zod input schema' : 'input-schema contract'

    specs.push({
      id: `${prefix}.uniqueNames`,
      name: `${snapshot.name}: tool names are unique`,
      category: CATEGORY,
      run: (): DiagnosticOutcome => {
        const duplicates = duplicateKeys(snapshot)
        if (duplicates.length > 0) {
          throw new Error(`duplicate tool names: ${duplicates.join(', ')}`)
        }
        return {
          detail: `${snapshot.tools.length} tool names are unique`,
          metrics: { tools: snapshot.tools.length }
        }
      }
    })

    specs.push({
      id: `${prefix}.inputSchema`,
      name: `${snapshot.name}: every tool declares ${schemaLabel}`,
      category: CATEGORY,
      run: (): DiagnosticOutcome => {
        const missing = toolsWithoutInputSchema(snapshot)
        if (missing.length > 0) {
          throw new Error(`missing ${schemaLabel}: ${missing.join(', ')}`)
        }
        return {
          detail: `${snapshot.tools.length} tools declare a ${schemaLabel}`,
          metrics: { tools: snapshot.tools.length }
        }
      }
    })

    specs.push({
      id: `${prefix}.riskSideEffect`,
      name: `${snapshot.name}: every tool declares risk and side effect`,
      category: CATEGORY,
      run: (): DiagnosticOutcome => {
        const missing = toolsWithoutRiskOrSideEffect(snapshot)
        if (missing.length > 0) {
          throw new Error(`missing risk or side-effect declaration: ${missing.join(', ')}`)
        }
        return {
          detail: `${snapshot.tools.length} tools declare risk and side effect`,
          metrics: { tools: snapshot.tools.length }
        }
      }
    })
  }

  specs.push({
    id: 'tools.versionPolicy',
    name: 'Versioned tool contracts are valid and unique',
    category: CATEGORY,
    run: (): DiagnosticOutcome => {
      const problems = versionProblems(snapshots)
      if (problems.length > 0) throw new Error(problems.join('; '))
      const versioned = snapshots.reduce(
        (total, snapshot) =>
          total + (snapshot.versionFormat === 'semver' ? snapshot.tools.length : 0),
        0
      )
      return {
        detail: `${versioned} versioned tool contracts are valid and unique`,
        metrics: { versioned }
      }
    }
  })

  return specs
}

/**
 * Build the tool-registry suite. A catalog provider can be supplied to run
 * the same invariants against other registries or controlled test data.
 */
export function createToolRegistrySuite(
  catalogs: () => readonly ToolCatalogSnapshot[] = collectBuiltinCatalogs
): DiagnosticSuite {
  return {
    id: 'toolRegistry',
    name: 'Tool registry matrix',
    category: CATEGORY,
    async checks(): Promise<readonly DiagnosticCheck[]> {
      let snapshots: readonly ToolCatalogSnapshot[]
      try {
        snapshots = catalogs()
      } catch (error) {
        return [
          {
            id: 'tools.collect',
            name: 'Tool catalogs could be read',
            category: CATEGORY,
            status: 'fail',
            durationMs: 0,
            detail: error instanceof Error ? error.message : String(error)
          }
        ]
      }
      const checks: DiagnosticCheck[] = []
      for (const spec of checkSpecs(snapshots)) {
        checks.push(await runDiagnosticCheck(spec))
      }
      return checks
    }
  }
}

/** The suite wired to the builtin catalogs of this build. */
export const toolRegistrySuite: DiagnosticSuite = createToolRegistrySuite()
