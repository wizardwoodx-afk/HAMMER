/**
 * Engine rules enforced in the core, not only drawn in the UI.
 *
 * Four narrow gates live here, each one a pure function so the IPC layer,
 * the coworker stores and the tests all call the same code:
 *
 * - `checkModelChoice`: the Work engine refuses free-tier models by default
 *   and refuses "I don't care" (no explicit model) entirely.
 * - `dataLeavesDevice`: whether the chosen model sends work off this machine,
 *   which is what the Work indicator shows.
 * - `assertEngineUnchanged`: the engine is chosen at creation; a write that
 *   would change it is *rejected* with a typed error, never silently pinned.
 * - `checkSettingsPatch`: a setting an engine hides is *rejected*, with a
 *   clear message, not silently ignored, and the engine itself can never be
 *   changed.
 */
import { engineDisplayName, resolveEngine, resolvedEngineId } from '@shared/engines'
import type {
  ApprovalHandling,
  EngineDefinition,
  EngineHiddenSetting,
  EngineId,
  ToolPackId,
  ToolPackPolicy
} from '@shared/engines'
import type { ModeCapability } from '../agent/tools/types'
import { actionClassOf, packOf, type ToolActionClass } from './toolPacks'

/* ── Models ───────────────────────────────────────────────────────────── */

/** The model facts the policy needs. Absent facts fail closed. */
export interface ModelFacts {
  id: string
  /** True when the provider bills this model as a free tier. */
  freeTier?: boolean
  /** True when requests leave this device (a cloud endpoint). */
  cloud?: boolean
}

export class ModelPolicyError extends Error {
  readonly code: 'model/free-tier' | 'model/choice-required' | 'model/unknown'
  constructor(code: ModelPolicyError['code'], message: string) {
    super(message)
    this.name = 'ModelPolicyError'
    this.code = code
  }
}

export function checkModelChoice(
  engine: EngineDefinition,
  choice: { model?: string | null; facts?: ModelFacts }
): void {
  if (engine.modelPolicy.requireExplicitModelChoice && !choice.model?.trim()) {
    throw new ModelPolicyError(
      'model/choice-required',
      `${engineDisplayName(engine.id)} needs an explicit model choice before a coworker can run. ` +
        'Pick a model in the coworker settings.'
    )
  }
  const facts = choice.facts
  if (!facts) return
  if (facts.freeTier === true && !engine.modelPolicy.allowFreeTierModels) {
    throw new ModelPolicyError(
      'model/free-tier',
      `The free tier of "${facts.id}" is not allowed for ${engineDisplayName(engine.id)} coworkers. ` +
        'Choose a paid or local model, or switch the coworker to a personal engine.'
    )
  }
}

/** Whether the data-leaves-device indicator should show for this choice. */
export function dataLeavesDevice(
  engine: EngineDefinition,
  facts: Pick<ModelFacts, 'cloud'> | undefined
): boolean {
  if (!engine.modelPolicy.showDataLeavesDeviceIndicator) return false
  return facts?.cloud === true
}

/** Convenience wrappers by id, for callers that only hold an EngineId. */
export function checkModelChoiceFor(engineId: EngineId, choice: { model?: string | null; facts?: ModelFacts }): void {
  checkModelChoice(resolveEngine(engineId), choice)
}

/* ── Engine immutability ──────────────────────────────────────────────── */

/**
 * The engine is chosen when a coworker is created and never changes after
 * that: switching would cross the data boundary (separate storage,
 * credentials, memory and toolbelt), so the product answer is a new
 * coworker on the other engine, with an explicit copy - never a silent
 * re-label of the existing one.
 */
export class EngineImmutableError extends Error {
  readonly code = 'engine/immutable'
  readonly current: EngineId
  /** What the caller asked to store; kept untyped because a patch is untyped. */
  readonly requested: unknown

  constructor(current: EngineId, requested: unknown) {
    super(
      `This coworker is on ${engineDisplayName(current)} and its engine cannot change to ` +
        `"${String(requested)}". Create a new coworker on the other engine instead.`
    )
    this.name = 'EngineImmutableError'
    this.current = current
    this.requested = requested
  }
}

/**
 * Refuse a write that would change an existing coworker's engine. An absent
 * field is not a change, and writing the same id back is harmless; anything
 * else throws `EngineImmutableError`.
 */
export function assertEngineUnchanged(current: EngineId, requested: unknown): void {
  if (requested === undefined || requested === current) return
  throw new EngineImmutableError(current, requested)
}

/**
 * Resolve a record's engine id and, when a pinned engine is supplied, assert
 * that the record has not drifted across the immutable engine boundary.
 */
export function resolveImmutableEngine(
  record: { engineId?: unknown; mode?: unknown } | undefined,
  pinnedEngineId?: EngineId
): EngineId {
  const engineId = resolvedEngineId(record)
  if (pinnedEngineId !== undefined) {
    assertEngineUnchanged(pinnedEngineId, engineId)
  }
  return engineId
}

/* ── Tool & permission policy ────────────────────────────────────────── */

export class ToolPolicyError extends Error {
  readonly code = 'tool/engine-denied'
  readonly engineId: EngineId
  readonly toolName: string

  constructor(engineId: EngineId, toolName: string, message: string) {
    super(message)
    this.name = 'ToolPolicyError'
    this.engineId = engineId
    this.toolName = toolName
  }
}

export interface ToolPolicySubject {
  name: string
  requiresCapability?: ModeCapability
  allowAlways?: boolean
}

export interface ToolPolicyDecision {
  allowed: boolean
  engineId: EngineId
  pack: ToolPackId
  packMode?: ToolPackPolicy['mode']
  actionClass: ToolActionClass
  approval: ApprovalHandling
  allowAlways: boolean
  reason?: string
}

/** Map a tool action class to the engine's approval handling and allow-always rule. */
export function approvalPolicyForAction(
  engine: EngineDefinition,
  actionClass: ToolActionClass
): { approval: ApprovalHandling; allowAlways: boolean } {
  const approval: ApprovalHandling =
    actionClass === 'read'
      ? engine.approvals.readOnly
      : actionClass === 'local_reversible'
        ? engine.approvals.localReversible
        : engine.approvals.outboundOrIrreversible
  const allowAlways =
    actionClass === 'irreversible' ? engine.approvals.allowAlwaysForIrreversible : true
  return { approval, allowAlways }
}

/**
 * Evaluate whether an engine permits a tool and what approval posture applies.
 * Both the tool's pack (`engine.toolPacks`) and any runtime capability
 * (`engine.runtime`) must be enabled by the engine.
 */
export function evaluateToolPolicy(
  engine: EngineDefinition,
  tool: ToolPolicySubject
): ToolPolicyDecision {
  const pack = packOf(tool.name)
  const actionClass = actionClassOf(tool.name)
  const packPolicy = engine.toolPacks[pack]
  const { approval, allowAlways: engineAllowAlways } = approvalPolicyForAction(engine, actionClass)
  const allowAlways = tool.allowAlways === false ? false : engineAllowAlways

  if (!packPolicy?.enabled) {
    return {
      allowed: false,
      engineId: engine.id,
      pack,
      packMode: packPolicy?.mode,
      actionClass,
      approval,
      allowAlways,
      reason: `${engineDisplayName(engine.id)} does not allow the "${pack}" tool pack for "${tool.name}".`
    }
  }

  if (tool.requiresCapability && !engine.runtime[tool.requiresCapability]) {
    return {
      allowed: false,
      engineId: engine.id,
      pack,
      packMode: packPolicy.mode,
      actionClass,
      approval,
      allowAlways,
      reason: `${engineDisplayName(engine.id)} does not grant the "${tool.requiresCapability}" capability required by "${tool.name}".`
    }
  }

  return {
    allowed: true,
    engineId: engine.id,
    pack,
    packMode: packPolicy.mode,
    actionClass,
    approval,
    allowAlways
  }
}

export function evaluateToolPolicyFor(
  engineId: EngineId,
  tool: ToolPolicySubject
): ToolPolicyDecision {
  return evaluateToolPolicy(resolveEngine(engineId), tool)
}

export function checkToolPermission(
  engine: EngineDefinition,
  tool: ToolPolicySubject
): ToolPolicyDecision {
  const decision = evaluateToolPolicy(engine, tool)
  if (!decision.allowed) {
    throw new ToolPolicyError(engine.id, tool.name, decision.reason ?? `Tool "${tool.name}" denied.`)
  }
  return decision
}

export function checkToolPermissionFor(
  engineId: EngineId,
  tool: ToolPolicySubject
): ToolPolicyDecision {
  return checkToolPermission(resolveEngine(engineId), tool)
}

/* ── Hidden settings ─────────────────────────────────────────────────── */

/** The settings a hidden-setting guard knows by name. */
const HIDDEN_SETTING_KEYS: Record<EngineHiddenSetting, readonly string[]> = {
  chatColor: ['chatColor', 'color', 'accentColor', 'accentHue'],
  voice: ['voice', 'voiceId', 'voiceEnabled'],
  spokenReplies: ['spokenReplies', 'speakReplies', 'tts'],
  accentHue: ['accentHue']
}

export class HiddenSettingError extends Error {
  readonly code = 'settings/hidden'
  readonly setting: string
  constructor(engineId: EngineId, setting: string) {
    super(
      `${engineDisplayName(engineId)} coworkers do not have the "${setting}" setting, ` +
        'so it cannot be changed. Remove it from the request.'
    )
    this.name = 'HiddenSettingError'
    this.setting = setting
  }
}

/** Every key name an engine hides, including aliases the UI used historically. */
export function hiddenSettingKeys(engine: EngineDefinition): string[] {
  return engine.ui.hiddenSettings.flatMap((setting) => HIDDEN_SETTING_KEYS[setting] ?? [setting])
}

/**
 * Refuse a settings patch that tries to write something the engine hides.
 * `patch` is any plain object of settings; unknown keys pass through (other
 * layers own them), hidden ones throw.
 */
export function checkSettingsPatch(engine: EngineDefinition, patch: Record<string, unknown>): void {
  // The engine is not a setting: it is fixed when the coworker is created.
  assertEngineUnchanged(engine.id, patch.engineId)
  const hidden = new Set(hiddenSettingKeys(engine).map((key) => key.toLowerCase()))
  for (const key of Object.keys(patch)) {
    if (hidden.has(key.toLowerCase()) && patch[key] !== undefined) {
      throw new HiddenSettingError(engine.id, key)
    }
  }
}

export function checkSettingsPatchFor(engineId: EngineId, patch: Record<string, unknown>): void {
  checkSettingsPatch(resolveEngine(engineId), patch)
}
