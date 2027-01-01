/**
 * The engine registry: the one place display names live.
 *
 * Internal ids (`personal`, `work`) are neutral and stable and are the only
 * names code logic or storage paths ever use. The words a person sees are
 * here, once, so renaming an engine is a one-line edit:
 *
 *   ENGINE_REGISTRY.personal.displayName = '...'
 *
 * `resolveEngine(id)` returns the effective definition: the engine's own data
 * with its `extends` chain applied (a future engine may inherit from an
 * existing one; no engine uses it yet).
 */
import type {
  CapabilityFamilyId,
  EngineBudgetDefaults,
  EngineDefinition,
  EngineDriftGuardDefaults,
  EngineDurablePolicy,
  EngineId,
  EngineKillSwitchScope,
  EngineLogging,
  EngineMemoryLayer,
  EngineMetadata,
  EngineOrchestration,
  EnginePermissionLaw,
  EngineRuntime,
  EngineToolAllowlist,
  ToolPackPolicy
} from './schema'
import {
  ENGINE_IDS,
  EngineIdSchema,
  engineDefinitionProblems,
  parseEngineMetadata,
  PERSONAL_CAPABILITY_FAMILIES,
  WORK_CAPABILITY_FAMILIES
} from './schema'
import { personalEngine } from './personal'
import { workEngine } from './work'

export * from './schema'
export { personalEngine } from './personal'
export { workEngine } from './work'

/**
 * What a person sees for one engine, plus its metadata. The only home of
 * these strings: display name, the one-line role, the composer's short word,
 * the role badge and the capability families.
 */
export interface EngineRegistryEntry extends EngineMetadata {
  id: EngineId
  displayName: string
  /** One line, shown beside the name. */
  role: string
}

export const ENGINE_REGISTRY: Readonly<Record<EngineId, EngineRegistryEntry>> = {
  personal: {
    id: 'personal',
    displayName: 'PersonalSpace',
    role: 'Private life & daily thinking',
    shortLabel: 'PersonalSpace',
    roleLabel: 'PersonalSpace',
    capabilityFamilies: [...PERSONAL_CAPABILITY_FAMILIES]
  },
  work: {
    id: 'work',
    displayName: 'WorkSpace',
    role: 'Governed execution & operations',
    shortLabel: 'WorkSpace',
    roleLabel: 'WorkSpace',
    capabilityFamilies: [...WORK_CAPABILITY_FAMILIES]
  }
}

/**
 * The display name for an engine id, for UI-facing strings only. An id this
 * build does not know resolves like every other read does - to the personal
 * default - instead of crashing on a missing registry entry.
 */
export function engineDisplayName(id: EngineId | string): string {
  return ENGINE_REGISTRY[resolveEngine(id).id].displayName
}

/** The composer's short word for an engine id: Home / Work. */
export function engineShortLabel(id: EngineId | string): string {
  return ENGINE_REGISTRY[resolveEngine(id).id].shortLabel
}

/** The role badge for an engine id: Home / Work. */
export function engineRoleLabel(id: EngineId | string): string {
  return ENGINE_REGISTRY[resolveEngine(id).id].roleLabel
}

/** The capability families an engine covers, in its own display order. */
export function engineCapabilityFamilies(id: EngineId | string): CapabilityFamilyId[] {
  return [...ENGINE_REGISTRY[resolveEngine(id).id].capabilityFamilies]
}

/** The metadata an engine id carries, copied from its registry entry. */
export function engineMetadata(id: EngineId | string): EngineMetadata {
  const entry = ENGINE_REGISTRY[resolveEngine(id).id]
  return {
    capabilityFamilies: [...entry.capabilityFamilies],
    shortLabel: entry.shortLabel,
    roleLabel: entry.roleLabel
  }
}

/**
 * One engine's definition with its registry metadata filled in. The registry
 * is the authority for these fields: definitions may state them, but for a
 * shipped engine the registry entry wins.
 */
function withRegistryMetadata(engine: EngineDefinition): EngineDefinition {
  const entry = ENGINE_REGISTRY[engine.id]
  return {
    ...engine,
    capabilityFamilies: [...entry.capabilityFamilies],
    shortLabel: entry.shortLabel,
    roleLabel: entry.roleLabel
  }
}

const DEFINITIONS: Readonly<Record<EngineId, EngineDefinition>> = {
  personal: withRegistryMetadata(personalEngine),
  work: withRegistryMetadata(workEngine)
}

/*
 * Validate the registry as one set at load. A definition parsed on its own
 * cannot see its parents, so a missing parent or an extends cycle is judged
 * here: a typo'd parent would otherwise silently resolve to personal, and a
 * cycle would recurse until the stack dies.
 */
function assertRegistryValid(): void {
  const all = ENGINE_IDS.map((id) => DEFINITIONS[id])
  for (const id of ENGINE_IDS) {
    const engine = DEFINITIONS[id]
    if (!engine || engine.id !== id) {
      throw new Error(`Engine registry: "${id}" is registered under the wrong id.`)
    }
    const entry = ENGINE_REGISTRY[id]
    if (!entry || entry.id !== id) {
      throw new Error(`Engine registry: "${id}" has no display entry registered under its id.`)
    }
    /* Throws on an unknown family, a repeat, or a family from the other space. */
    parseEngineMetadata(
      {
        capabilityFamilies: entry.capabilityFamilies,
        shortLabel: entry.shortLabel,
        roleLabel: entry.roleLabel
      },
      id
    )
    const problems = engineDefinitionProblems(engine, all)
    if (problems.length > 0) throw new Error(problems.join(' '))
  }
}
assertRegistryValid()

function isEngineId(value: string): value is EngineId {
  return EngineIdSchema.safeParse(value).success
}

/** Every registered engine id, in declaration order. */
export function engineIds(): EngineId[] {
  return [...ENGINE_IDS]
}

/**
 * The effective definition for an engine id: the `extends` chain is applied
 * from the base outward, so a child's explicit values win and everything else
 * is inherited. An unknown id falls back to `personal`, the engine every
 * existing record starts as.
 */
export function resolveEngine(id: EngineId | string): EngineDefinition {
  const engineId = isEngineId(String(id)) ? (id as EngineId) : 'personal'
  const own = DEFINITIONS[engineId]
  if (own.extends === undefined) return own
  const parent = resolveEngine(own.extends)
  const packs: Partial<Record<keyof EngineDefinition['toolPacks'], ToolPackPolicy>> = {
    ...parent.toolPacks,
    ...own.toolPacks
  }
  return {
    ...parent,
    ...own,
    toolPacks: packs,
    ui: {
      ...own.ui,
      settingsSections: [...new Set([...parent.ui.settingsSections, ...own.ui.settingsSections])],
      hiddenSettings: [...new Set([...parent.ui.hiddenSettings, ...own.ui.hiddenSettings])]
    }
  }
}

/** Every definition, validated, in registry order. */
export function listEngines(): EngineDefinition[] {
  return ENGINE_IDS.map((id) => DEFINITIONS[id])
}

/* ── Task-mode compatibility ───────────────────────────────────────────── */

/**
 * The two values older tasks and older renderers still use. It is a
 * compatibility field now, never the source of capability truth: it is
 * derived from the engine on write and mapped back to one on read.
 */
export type LegacyTaskMode = 'chat' | 'cowork'

/** The engine a pre-engine mode maps to: chat → personal, cowork → work. */
export function engineForMode(mode: string | undefined): EngineId {
  return mode === 'cowork' ? 'work' : 'personal'
}

/** The compatibility mode an engine writes back, so older code paths keep working. */
export function modeForEngine(id: EngineId | string): LegacyTaskMode {
  return resolveEngine(id).id === 'work' ? 'cowork' : 'chat'
}

/**
 * The engine a persisted record resolves to: its own `engineId` first (even an
 * id this build does not know, which resolves to the personal default), then
 * the legacy mode, then personal. Records written before engines existed have
 * only a mode; they keep working and are never rewritten just by being read.
 */
export function resolvedEngineId(record: { engineId?: unknown; mode?: unknown } | undefined): EngineId {
  if (record && typeof record.engineId === 'string' && record.engineId) return resolveEngine(record.engineId).id
  return engineForMode(typeof record?.mode === 'string' ? record.mode : undefined)
}

/** The runtime capabilities an engine grants (tool gate, workspace, hands-off). */
export function engineCapabilities(id: EngineId | string): EngineDefinition['runtime'] {
  return resolveEngine(id).runtime
}

/** The approval posture an engine enforces per action class. */
export function engineApprovals(id: EngineId | string): EngineDefinition['approvals'] {
  return resolveEngine(id).approvals
}

/** The orchestration posture an engine allows (single-agent vs team/multi-agent). */
export function engineOrchestration(id: EngineId | string): EngineDefinition['orchestration'] {
  return resolveEngine(id).orchestration
}

/* ── IPC-facing views (what the renderer may see) ─────────────────────── */

/**
 * One engine as the UI receives it: display strings, the visible settings
 * sections, and what is hidden. No storage paths, no credentials, no
 * internal-only policy beyond the model rules the UI must state honestly.
 */
export interface EngineSummaryView {
  id: EngineId
  displayName: string
  role: string
  /** The composer's short word: Home / Work. */
  shortLabel: string
  /** The role badge: Home / Work. */
  roleLabel: string
  /** The capability families this engine covers, in display order. */
  capabilityFamilies: CapabilityFamilyId[]
  tagline: string
  settingsSections: string[]
  hiddenSettings: string[]
  newCoworkerCard: EngineDefinition['ui']['newCoworkerCard']
  defaultTitle: string
  defaultDescription: string
  modelPolicy: EngineDefinition['modelPolicy']
}

/** One tool the engine allows, as the UI can list it. */
export interface EngineEffectiveToolView {
  id: string
  pack: string
  actionClass: 'read' | 'local_reversible' | 'stageable' | 'irreversible'
}

export interface EngineEffectiveToolsView {
  engineId: EngineId
  tools: EngineEffectiveToolView[]
  refused: Array<{ requested: string; reason: 'unknown' | 'pack_not_allowed' | 'engine_denied' }>
}

/** The answer to a settings or model check, before anything is saved. */
export interface EnginePolicyCheckView {
  ok: true
  /** Only on the model check: whether the chosen model sends data off-device. */
  dataLeavesDevice?: boolean
}

/** A stored coworker's engine field, read from the one registry. */
export function engineSummary(id: EngineId): EngineSummaryView {
  const engine = resolveEngine(id)
  const entry = ENGINE_REGISTRY[engine.id]
  return {
    id: engine.id,
    displayName: entry.displayName,
    role: entry.role,
    shortLabel: entry.shortLabel,
    roleLabel: entry.roleLabel,
    capabilityFamilies: [...entry.capabilityFamilies],
    tagline: engine.tagline,
    settingsSections: engine.ui.settingsSections,
    hiddenSettings: engine.ui.hiddenSettings,
    newCoworkerCard: engine.ui.newCoworkerCard,
    defaultTitle: engine.tone.defaultTitle,
    defaultDescription: engine.tone.defaultDescription,
    modelPolicy: engine.modelPolicy
  }
}

/**
 * Full renderer-safe, backend-bound specification for an engine.
 * New Agent Studio and Agent Settings render straight from this contract —
 * no hardcoded capability prose or fake policy numbers.
 */
export interface EngineSpec extends EngineSummaryView {
  version: number
  toolAllowlist: EngineToolAllowlist
  permissionLaw: EnginePermissionLaw
  memoryLayer: EngineMemoryLayer
  durablePolicy: EngineDurablePolicy
  driftGuardDefaults: EngineDriftGuardDefaults
  budgetDefaults: EngineBudgetDefaults
  killSwitchScopes: EngineKillSwitchScope[]
  runtime: EngineRuntime
  orchestration: EngineOrchestration
  logging: EngineLogging
  crossEngineAccess: 'deny'
  engineImmutableAfterCreate: true
}

/** Build the authoritative, renderer-safe spec for an engine id. */
export function engineSpec(id: EngineId | string): EngineSpec {
  const engine = resolveEngine(id)
  const summary = engineSummary(engine.id)
  return {
    ...summary,
    version: engine.version,
    toolAllowlist: {
      ...engine.toolAllowlist,
      allowedPacks: [...engine.toolAllowlist.allowedPacks],
      deniedPacks: [...engine.toolAllowlist.deniedPacks],
      highlights: [...engine.toolAllowlist.highlights],
      gatedPackModes: { ...engine.toolAllowlist.gatedPackModes }
    },
    permissionLaw: {
      ...engine.permissionLaw,
      rules: [...engine.permissionLaw.rules]
    },
    memoryLayer: {
      ...engine.memoryLayer,
      categories: [...engine.memoryLayer.categories]
    },
    durablePolicy: { ...engine.durablePolicy },
    driftGuardDefaults: { ...engine.driftGuardDefaults },
    budgetDefaults: { ...engine.budgetDefaults },
    killSwitchScopes: engine.killSwitchScopes.map((scope) => ({ ...scope })),
    runtime: { ...engine.runtime },
    orchestration: { ...engine.orchestration },
    logging: { ...engine.logging },
    crossEngineAccess: engine.dataBoundary.crossEngineAccess,
    engineImmutableAfterCreate: true
  }
}

/** Every engine spec, in registry order. */
export function engineSpecs(): EngineSpec[] {
  return ENGINE_IDS.map((id) => engineSpec(id))
}

/**
 * Every engine summary, in registry order. The IPC listing and any other
 * caller use this instead of repeating the id list, so a new engine appears
 * everywhere at once.
 */
export function engineSummaries(): EngineSummaryView[] {
  return ENGINE_IDS.map((id) => engineSummary(id))
}
