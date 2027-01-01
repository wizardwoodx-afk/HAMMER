/// <reference types="vite/client" />

import { parseMarkdownAgent } from './parse'
import type { MarkdownAgentSpec, MarkdownAgentSummary } from './types'

type RawModules = Record<string, string>

/**
 * The roster is loaded from the markdown files at build time by Vite's glob
 * import, so the `.md` files remain the source of truth and the app never
 * needs a runtime filesystem path into the source tree. A parse failure
 * throws at startup with the offending file, rather than silently dropping
 * a governed role.
 */
const roleFiles = import.meta.glob('./agents/*.md', {
  eager: true,
  query: '?raw',
  import: 'default'
}) as RawModules
const rootFiles = import.meta.glob('./system/*.md', {
  eager: true,
  query: '?raw',
  import: 'default'
}) as RawModules
const workflowFiles = import.meta.glob('./workflows/*.md', {
  eager: true,
  query: '?raw',
  import: 'default'
}) as RawModules

export interface MarkdownAgentRoster {
  readonly roles: readonly MarkdownAgentSpec[]
  readonly root: MarkdownAgentSpec | null
  readonly workflows: readonly MarkdownAgentSpec[]
  readonly byId: ReadonlyMap<string, MarkdownAgentSpec>
}

/** True when the id names a leaf role spec (not a workflow or the root). */
export function isMarkdownAgentId(id: string): boolean {
  return getMarkdownAgentSpec(id)?.kind === 'role'
}

let cache: MarkdownAgentRoster | null = null

function buildRoster(): MarkdownAgentRoster {
  const parseAll = (files: RawModules): MarkdownAgentSpec[] =>
    Object.entries(files)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([filePath, source]) => parseMarkdownAgent(source, filePath))

  const roles = parseAll(roleFiles)
  const roots = parseAll(rootFiles)
  const workflows = parseAll(workflowFiles)

  const root = roots.length === 0 ? null : roots[0]!
  if (roots.length > 1) {
    throw new Error(`Expected one root agent spec in system/, found ${roots.length}`)
  }

  const byId = new Map<string, MarkdownAgentSpec>()
  for (const spec of [...roles, ...(root ? [root] : []), ...workflows]) {
    if (byId.has(spec.id)) {
      throw new Error(`Duplicate markdown agent id "${spec.id}"`)
    }
    byId.set(spec.id, spec)
  }

  for (const role of roles) {
    if (role.kind !== 'role') {
      throw new Error(`Enterprise role spec ${role.id} has kind ${role.kind}, expected "role"`)
    }
  }

  return { roles, root, workflows, byId }
}

/** Load and validate the roster. Throws on malformed or duplicate specs. */
export function loadMarkdownAgentRoster(): MarkdownAgentRoster {
  if (!cache) cache = buildRoster()
  return cache
}

/** Clear the cache; useful in tests and when specs are edited in dev. */
export function reloadMarkdownAgentRoster(): MarkdownAgentRoster {
  cache = null
  return loadMarkdownAgentRoster()
}

export function getMarkdownAgentSpec(id: string): MarkdownAgentSpec | undefined {
  return loadMarkdownAgentRoster().byId.get(id)
}

/** Roles and the root spec, excluding workflow documents. */
export function listMarkdownRoleSummaries(): MarkdownAgentSummary[] {
  const roster = loadMarkdownAgentRoster()
  return [...roster.roles, ...(roster.root ? [roster.root] : [])].map((spec) => ({
    id: spec.id,
    title: spec.title,
    department: spec.department,
    kind: spec.kind,
    tools: spec.tools,
    mission: spec.mission,
    autonomy: spec.autonomy,
    riskCeiling: spec.riskCeiling,
    filePath: spec.filePath
  }))
}