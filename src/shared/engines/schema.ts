/**
 * Engine definitions: the declarative profile of capabilities and rules a
 * Coworker runs under.
 *
 * An Engine is data, not a fork. Which tools exist, which settings a person
 * may see, the default tone, the data boundary, approval rules, model rules
 * and logging all live in one validated object per engine. Code asks the
 * resolved definition what is allowed; it never checks an id directly.
 *
 * Two engines exist: `personal` (Home) and `work` (Work).
 * Display names live in the registry (`index.ts`) only; logic and storage use
 * the neutral ids.
 */
import { z } from 'zod'

/** The stable internal ids. Never a display name, never a storage path word. */
export const EngineIdSchema = z.enum(['personal', 'work'])
export type EngineId = z.infer<typeof EngineIdSchema>

export const ENGINE_IDS: readonly EngineId[] = ['personal', 'work']

/* ── Tool packs ────────────────────────────────────────────────────────────
 * One named group of tools (for example `messaging`, `documents`). Engines
 * allow or deny whole packs; per-tool metadata (`src/main/engines/toolPacks.ts`)
 * says which pack each tool belongs to.
 */

export const ToolPackIdSchema = z.enum([
  'core',
  'messaging',
  'calendar',
  'travel_search',
  'photos',
  'notes',
  'reminders',
  'documents',
  'data',
  'research',
  'briefing',
  'email_work',
  'browser',
  'terminal'
])
export type ToolPackId = z.infer<typeof ToolPackIdSchema>

/** Every pack id, in declaration order. A pack an engine does not name is off. */
export const TOOL_PACK_IDS: readonly ToolPackId[] = [
  'core',
  'messaging',
  'calendar',
  'travel_search',
  'photos',
  'notes',
  'reminders',
  'documents',
  'data',
  'research',
  'briefing',
  'email_work',
  'browser',
  'terminal'
]

/** An engine's stance on one pack. */
export const ToolPackPolicySchema = z
  .object({
    enabled: z.boolean(),
    /** False pins the pack: the person cannot turn it off for a coworker. */
    userCanDisable: z.boolean(),
    /** How outward work in this pack is held, when the pack restricts it. */
    mode: z.enum(['draft_only', 'allowlist', 'ask_first']).optional()
  })
  .strict()
export type ToolPackPolicy = z.infer<typeof ToolPackPolicySchema>

/** A pack the engine does not mention is off, and nothing about it is offered. */
export const DISABLED_PACK: ToolPackPolicy = { enabled: false, userCanDisable: false }

/* ── Tone / identity defaults ──────────────────────────────────────────── */

export const EngineToneSchema = z
  .object({
    /** Appended to the system prompt for this engine. */
    systemPromptFragment: z.string().min(1).max(4000),
    /** Pre-filled title for a new coworker (the Title field is never blank). */
    defaultTitle: z.string().min(1).max(120),
    defaultDescription: z.string().min(1).max(400)
  })
  .strict()
export type EngineTone = z.infer<typeof EngineToneSchema>

/* ── UI contract ───────────────────────────────────────────────────────── */

/** The settings sections an engine's panel renders, in order. */
export const EngineSettingsSectionSchema = z.enum([
  'identity',
  'brain',
  'personality',
  'chatColor',
  'voice',
  'workFolders',
  'connections',
  'approvals',
  'limits',
  'privacy',
  'activityLog'
])
export type EngineSettingsSection = z.infer<typeof EngineSettingsSectionSchema>

/**
 * A setting the engine hides. Hidden is not the same as disabled: the backend
 * rejects writes of a hidden setting with a clear error, so a hidden control
 * can never be changed through a raw IPC call.
 */
export const EngineHiddenSettingSchema = z.enum([
  'chatColor',
  'voice',
  'spokenReplies',
  'accentHue'
])
export type EngineHiddenSetting = z.infer<typeof EngineHiddenSettingSchema>

export const NewCoworkerCardSchema = z
  .object({
    /** One line shown on the engine choice card. */
    summary: z.string().min(1).max(300),
    /** Exactly the three bullets the card shows. */
    bullets: z.array(z.string().min(1).max(200)).length(3)
  })
  .strict()
export type NewCoworkerCard = z.infer<typeof NewCoworkerCardSchema>

export const EngineUiSchema = z
  .object({
    settingsSections: z.array(EngineSettingsSectionSchema).min(1).max(20),
    hiddenSettings: z.array(EngineHiddenSettingSchema).max(20),
    newCoworkerCard: NewCoworkerCardSchema
  })
  .strict()
export type EngineUi = z.infer<typeof EngineUiSchema>

/* ── Capability families and display metadata ─────────────────────────── */

/**
 * The named capability families an engine covers. The personal vocabulary
 * comes first, then the work vocabulary; `build` belongs to both, so an id
 * appears once and each engine lists it in its own order.
 */
export const CapabilityFamilyIdSchema = z.enum([
  'understand',
  'think',
  'learn',
  'grow',
  'manage',
  'thrive',
  'build',
  'connect',
  'discover',
  'decide',
  'market',
  'sell',
  'operate',
  'organize',
  'scale'
])
export type CapabilityFamilyId = z.infer<typeof CapabilityFamilyIdSchema>

/** Every capability family id, in declaration order. */
export const CAPABILITY_FAMILY_IDS: readonly CapabilityFamilyId[] = [
  'understand',
  'think',
  'learn',
  'grow',
  'manage',
  'thrive',
  'build',
  'connect',
  'discover',
  'decide',
  'market',
  'sell',
  'operate',
  'organize',
  'scale'
]

/** What a person sees for a family. The only home of these words. */
export const CAPABILITY_FAMILY_LABELS: Readonly<Record<CapabilityFamilyId, string>> = {
  understand: 'Understand',
  think: 'Think',
  learn: 'Learn',
  grow: 'Grow',
  manage: 'Manage',
  thrive: 'Thrive',
  build: 'Build',
  connect: 'Connect',
  discover: 'Discover',
  decide: 'Decide',
  market: 'Market',
  sell: 'Sell',
  operate: 'Operate',
  organize: 'Organize',
  scale: 'Scale'
}

/** The eight families the personal engine covers, in display order. */
export const PERSONAL_CAPABILITY_FAMILIES: readonly CapabilityFamilyId[] = [
  'understand',
  'think',
  'learn',
  'grow',
  'manage',
  'thrive',
  'build',
  'connect'
]

/** The eight families the work engine covers, in display order. */
export const WORK_CAPABILITY_FAMILIES: readonly CapabilityFamilyId[] = [
  'discover',
  'decide',
  'build',
  'market',
  'sell',
  'operate',
  'organize',
  'scale'
]

/** One engine's family list: known ids, no repeats, at most eight. */
export const EngineCapabilityFamiliesSchema = z
  .array(CapabilityFamilyIdSchema)
  .min(1)
  .max(8)
  .refine((families) => new Set(families).size === families.length, {
    message: 'A capability family may appear only once per engine.'
  })

/** A short display label (a composer word or a role badge). */
export const EngineLabelSchema = z.string().min(1).max(24)

/**
 * The metadata surface of one engine: the families it covers and the two
 * short labels other surfaces reuse. A definition carries it optionally (an
 * engine written before this surface existed stays valid); the registry
 * (`index.ts`) states it for every shipped engine.
 */
export const EngineMetadataSchema = z
  .object({
    capabilityFamilies: EngineCapabilityFamiliesSchema,
    shortLabel: EngineLabelSchema,
    roleLabel: EngineLabelSchema
  })
  .strict()
export type EngineMetadata = z.infer<typeof EngineMetadataSchema>

/** The families an engine id may claim: the personal or the work vocabulary. */
export function capabilityFamiliesFor(id: EngineId): readonly CapabilityFamilyId[] {
  return id === 'work' ? WORK_CAPABILITY_FAMILIES : PERSONAL_CAPABILITY_FAMILIES
}

/**
 * Validate one engine's metadata and refuse a family outside that engine's
 * vocabulary: a personal engine claiming sales (or a work engine claiming
 * habits) would blur the two spaces the data boundary keeps apart.
 */
export function parseEngineMetadata(input: unknown, id: EngineId): EngineMetadata {
  const parsed = EngineMetadataSchema.parse(input)
  const allowed = capabilityFamiliesFor(id)
  const foreign = parsed.capabilityFamilies.filter((family) => !allowed.includes(family))
  if (foreign.length > 0) {
    throw new Error(`Engine "${id}" cannot claim capability families: ${foreign.join(', ')}.`)
  }
  return parsed
}

/* ── Data boundary ─────────────────────────────────────────────────────── */

export const EngineDataBoundarySchema = z
  .object({
    /** Folders a coworker starts with. Work starts with none (least privilege). */
    defaultRoots: z.array(z.string().min(1).max(4096)).max(50),
    /** Every root is granted by the person one by one. */
    rootsRequireExplicitGrant: z.boolean(),
    memoryStore: z.literal('per_coworker'),
    /**
     * Keychain namespace prefix; the coworker id is appended to it. One
     * key-safe segment: the vault key is `namespace:coworker:name`, so a
     * separator or control character inside the prefix would make two
     * namespaces addressable as one.
     */
    credentialNamespace: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Expected one key-safe namespace segment'),
    /** What another engine's coworker asking for this data gets. */
    crossEngineAccess: z.enum(['deny'])
  })
  .strict()
export type EngineDataBoundary = z.infer<typeof EngineDataBoundarySchema>

/* ── Model policy ──────────────────────────────────────────────────────── */

export const EngineModelPolicySchema = z
  .object({
    allowFreeTierModels: z.boolean(),
    requireExplicitModelChoice: z.boolean(),
    /** Drives the "data leaves this device" indicator for cloud models. */
    showDataLeavesDeviceIndicator: z.boolean()
  })
  .strict()
export type EngineModelPolicy = z.infer<typeof EngineModelPolicySchema>

/* ── Approvals ─────────────────────────────────────────────────────────── */

export const ApprovalHandlingSchema = z.enum(['auto', 'auto_notify', 'always_ask'])
export type ApprovalHandling = z.infer<typeof ApprovalHandlingSchema>

export const EngineApprovalsSchema = z
  .object({
    readOnly: ApprovalHandlingSchema,
    localReversible: ApprovalHandlingSchema,
    outboundOrIrreversible: ApprovalHandlingSchema,
    /** Whether "Allow always" may be offered for irreversible actions. */
    allowAlwaysForIrreversible: z.boolean()
  })
  .strict()
export type EngineApprovals = z.infer<typeof EngineApprovalsSchema>

/* ── Runtime capabilities ──────────────────────────────────────────────── */

/**
 * What the runtime may let a task do, stated by the engine itself.
 *
 * These five facts used to be read off the task mode (`chat` / `cowork`).
 * They are engine data now: the tool gate, the workspace resolution and the
 * hands-off controller ask the resolved engine instead of remembering a
 * string. `workspace` means file-mutating tool work against real folders;
 * `shell` means commands and terminal jobs; `handsOff` means the long-horizon
 * controller may run the task to completion without asking again.
 */
export const EngineRuntimeSchema = z
  .object({
    handsOff: z.boolean(),
    workspace: z.boolean(),
    shell: z.boolean(),
    browser: z.boolean(),
    artifacts: z.boolean(),
    coding: z.boolean()
  })
  .strict()
export type EngineRuntime = z.infer<typeof EngineRuntimeSchema>

/* ── Limits, orchestration, logging ─────────────────────────────────────── */

export const EngineLimitsSchema = z
  .object({
    maxStepsPerTask: z.number().int().min(1).max(10_000),
    /** null = no per-task spend ceiling. */
    maxSpendPerTaskUsd: z.number().min(0).max(1_000_000).nullable()
  })
  .strict()
export type EngineLimits = z.infer<typeof EngineLimitsSchema>

export const EngineOrchestrationSchema = z
  .object({
    /** Single agent is the only mode today; team mode is an extension point. */
    mode: z.enum(['single', 'team']),
    teamAllowed: z.boolean()
  })
  .strict()
export type EngineOrchestration = z.infer<typeof EngineOrchestrationSchema>

export const EngineLoggingSchema = z
  .object({
    level: z.enum(['light', 'standard', 'full']),
    format: z.enum(['jsonl', 'json']),
    retentionDays: z.number().int().min(1).max(3650)
  })
  .strict()
export type EngineLogging = z.infer<typeof EngineLoggingSchema>

/* ── Tool allowlist, permission law, memory layer, durable policy ─────── */

export const MemoryLayerIdSchema = z.enum(['personal_private_vault', 'work_scoped_store'])
export type MemoryLayerId = z.infer<typeof MemoryLayerIdSchema>

export const EngineMemoryLayerSchema = z
  .object({
    id: MemoryLayerIdSchema,
    label: z.string().min(1).max(80),
    dbFile: z.enum(['personal-memory.sqlite', 'work-memory.sqlite']),
    isolation: z.enum(['device_local_private', 'workspace_scoped_audited']),
    description: z.string().min(1).max(300),
    categories: z.array(z.string().min(1).max(40)).min(1).max(12),
    provenanceRequired: z.boolean(),
    auditLog: z.boolean(),
    crossEngineExport: z.literal('deny')
  })
  .strict()
export type EngineMemoryLayer = z.infer<typeof EngineMemoryLayerSchema>

export const EngineToolAllowlistSchema = z
  .object({
    label: z.string().min(1).max(120),
    allowedPacks: z.array(ToolPackIdSchema).min(1).max(20),
    deniedPacks: z.array(ToolPackIdSchema).max(20),
    highlights: z.array(z.string().min(1).max(120)).min(1).max(8),
    gatedPackModes: z.partialRecord(ToolPackIdSchema, z.enum(['draft_only', 'allowlist', 'ask_first']))
  })
  .strict()
export type EngineToolAllowlist = z.infer<typeof EngineToolAllowlistSchema>

export const EnginePermissionLawSchema = z
  .object({
    id: z.enum(['local_first_consent', 'rbac_hitl_drift_guarded']),
    label: z.string().min(1).max(120),
    summary: z.string().min(1).max(300),
    readOnly: ApprovalHandlingSchema,
    localReversible: ApprovalHandlingSchema,
    outboundOrIrreversible: ApprovalHandlingSchema,
    allowAlwaysForIrreversible: z.boolean(),
    requireApprovalForShell: z.boolean(),
    planModeReadOnly: z.boolean(),
    untrustedDataIsolation: z.boolean(),
    rules: z.array(z.string().min(1).max(180)).min(1).max(8)
  })
  .strict()
export type EnginePermissionLaw = z.infer<typeof EnginePermissionLawSchema>

export const CronOverlapPolicySchema = z.enum(['forbid', 'queue', 'cancel_previous'])
export type CronOverlapPolicy = z.infer<typeof CronOverlapPolicySchema>

export const CronMisfirePolicySchema = z.enum(['coalesce', 'skip', 'backfill'])
export type CronMisfirePolicy = z.infer<typeof CronMisfirePolicySchema>

export const EngineDurablePolicySchema = z
  .object({
    enabled: z.boolean(),
    workflowVersionPin: z.string().min(1).max(32),
    gatewayMode: z.enum(['local_guarded', 'serialized_wall2']),
    requiresIdempotencyKey: z.boolean(),
    wall1Fencing: z.boolean(),
    wall2MutationSerialization: z.boolean(),
    timerModel: z.enum(['foreground_only', 'durable_timers']),
    cronOverlap: CronOverlapPolicySchema,
    cronMisfire: CronMisfirePolicySchema,
    compensationMode: z.enum(['verify_then_halt', 'verify_then_compensate']),
    summary: z.string().min(1).max(300)
  })
  .strict()
export type EngineDurablePolicy = z.infer<typeof EngineDurablePolicySchema>

export const EngineDriftGuardDefaultsSchema = z
  .object({
    check1AtApproval: z.boolean(),
    check2AtExecution: z.boolean(),
    approvalTtlMs: z.number().int().min(60_000).max(7 * 24 * 60 * 60 * 1000),
    timeoutOutcome: z.enum(['expired_fail_closed', 'escalate_keep_deadline']),
    autoApproveOnTimeout: z.literal(false),
    bindArgsHash: z.boolean(),
    bindPolicyVersion: z.boolean(),
    singleUseApprovals: z.boolean()
  })
  .strict()
export type EngineDriftGuardDefaults = z.infer<typeof EngineDriftGuardDefaultsSchema>

export const EngineBudgetDefaultsSchema = z
  .object({
    maxRunDeadlineMs: z.number().int().min(60_000).max(30 * 24 * 60 * 60 * 1000),
    maxStepsPerTask: z.number().int().min(1).max(10_000),
    repeatedActionLoopLimit: z.number().int().min(1).max(50),
    maxTokensPerRun: z.number().int().min(1_000).max(50_000_000),
    maxSpendPerTaskUsd: z.number().min(0).max(1_000_000),
    maxRetriesPerStep: z.number().int().min(0).max(20),
    warnAtRatio: z.number().min(0.1).max(0.99)
  })
  .strict()
export type EngineBudgetDefaults = z.infer<typeof EngineBudgetDefaultsSchema>

export const KillSwitchScopeIdSchema = z.enum(['pause_run', 'freeze_schedule', 'halt_mutations'])
export type KillSwitchScopeId = z.infer<typeof KillSwitchScopeIdSchema>

export const EngineKillSwitchScopeSchema = z
  .object({
    id: KillSwitchScopeIdSchema,
    label: z.string().min(1).max(60),
    description: z.string().min(1).max(220),
    supported: z.boolean(),
    defaultActive: z.literal(false)
  })
  .strict()
export type EngineKillSwitchScope = z.infer<typeof EngineKillSwitchScopeSchema>

/* ── The engine definition ─────────────────────────────────────────────── */

/**
 * One engine, fully specified.
 *
 * `extends` is an extension point only: a future engine may inherit from an
 * existing one, and `resolveEngine` resolves the chain. No engine uses it yet.
 */
export const EngineDefinitionSchema = z
  .object({
    id: EngineIdSchema,
    /** The internal id of the engine this one inherits from, if any. */
    extends: EngineIdSchema.optional(),
    version: z.number().int().min(1),
    tagline: z.string().min(1).max(300),
    tone: EngineToneSchema,
    ui: EngineUiSchema,
    /** Every pack this engine knows about. Unlisted packs are off. */
    toolPacks: z.partialRecord(ToolPackIdSchema, ToolPackPolicySchema),
    toolAllowlist: EngineToolAllowlistSchema,
    permissionLaw: EnginePermissionLawSchema,
    memoryLayer: EngineMemoryLayerSchema,
    durablePolicy: EngineDurablePolicySchema,
    driftGuardDefaults: EngineDriftGuardDefaultsSchema,
    budgetDefaults: EngineBudgetDefaultsSchema,
    killSwitchScopes: z.array(EngineKillSwitchScopeSchema).length(3),
    dataBoundary: EngineDataBoundarySchema,
    runtime: EngineRuntimeSchema,
    modelPolicy: EngineModelPolicySchema,
    approvals: EngineApprovalsSchema,
    limits: EngineLimitsSchema,
    orchestration: EngineOrchestrationSchema,
    logging: EngineLoggingSchema,
    /**
     * Display metadata, optional so a definition written before this surface
     * existed stays valid. The registry (`index.ts`) populates it for every
     * shipped engine from its registry entry.
     */
    capabilityFamilies: EngineCapabilityFamiliesSchema.optional(),
    shortLabel: EngineLabelSchema.optional(),
    roleLabel: EngineLabelSchema.optional()
  })
  .strict()
export type EngineDefinition = z.infer<typeof EngineDefinitionSchema>

/** A definition that may inherit; the raw shape before `extends` is resolved. */
export type EngineDefinitionInput = EngineDefinition

/**
 * Validate one definition and refuse a map that could never run: an unknown
 * pack name, a hidden setting also listed as a visible section, a pack the
 * engine enables but that nothing can use, an extends cycle.
 *
 * `known` is the rest of the registry. Without it only problems local to the
 * one definition can be judged (a definition cannot know its parents); the
 * registry validates the whole set at load, so a missing parent or a cycle is
 * still caught before anything runs.
 */
export function parseEngineDefinition(input: unknown, known?: readonly EngineDefinition[]): EngineDefinition {
  const parsed = EngineDefinitionSchema.parse(input)
  const problems =
    known === undefined
      ? localEngineDefinitionProblems(parsed)
      : engineDefinitionProblems(parsed, known)
  if (problems.length > 0) throw new Error(problems.join(' '))
  return parsed
}

/** Problems judged from one definition alone, without the rest of the registry. */
function localEngineDefinitionProblems(engine: EngineDefinition): string[] {
  const problems: string[] = []
  if (engine.extends === engine.id) {
    problems.push(`Engine "${engine.id}" has an extends cycle through "${engine.id}".`)
  }
  if (engine.ui.hiddenSettings.some((setting) => (engine.ui.settingsSections as readonly string[]).includes(setting))) {
    problems.push(`Engine "${engine.id}" hides a setting it also lists as a visible section.`)
  }
  if (!engine.toolPacks.core?.enabled) {
    problems.push(`Engine "${engine.id}" must enable the core tool pack.`)
  }
  const enabledPacks = TOOL_PACK_IDS.filter((pack) => engine.toolPacks[pack]?.enabled === true)
  const allowedSet = new Set(engine.toolAllowlist.allowedPacks)
  const deniedSet = new Set(engine.toolAllowlist.deniedPacks)
  for (const pack of enabledPacks) {
    if (!allowedSet.has(pack)) {
      problems.push(`Engine "${engine.id}" enables pack "${pack}" but omits it from toolAllowlist.allowedPacks.`)
    }
    if (deniedSet.has(pack)) {
      problems.push(`Engine "${engine.id}" lists enabled pack "${pack}" in toolAllowlist.deniedPacks.`)
    }
  }
  for (const pack of allowedSet) {
    if (!engine.toolPacks[pack]?.enabled) {
      problems.push(`Engine "${engine.id}" lists disabled pack "${pack}" in toolAllowlist.allowedPacks.`)
    }
  }
  if (
    engine.permissionLaw.readOnly !== engine.approvals.readOnly ||
    engine.permissionLaw.localReversible !== engine.approvals.localReversible ||
    engine.permissionLaw.outboundOrIrreversible !== engine.approvals.outboundOrIrreversible ||
    engine.permissionLaw.allowAlwaysForIrreversible !== engine.approvals.allowAlwaysForIrreversible
  ) {
    problems.push(`Engine "${engine.id}" permissionLaw must match its approvals policy.`)
  }
  if (engine.budgetDefaults.maxStepsPerTask !== engine.limits.maxStepsPerTask) {
    problems.push(`Engine "${engine.id}" budgetDefaults.maxStepsPerTask must match limits.maxStepsPerTask.`)
  }
  if (
    engine.limits.maxSpendPerTaskUsd !== null &&
    engine.budgetDefaults.maxSpendPerTaskUsd !== engine.limits.maxSpendPerTaskUsd
  ) {
    problems.push(`Engine "${engine.id}" budgetDefaults.maxSpendPerTaskUsd must match limits.maxSpendPerTaskUsd.`)
  }
  const killIds = new Set(engine.killSwitchScopes.map((scope) => scope.id))
  if (killIds.size !== engine.killSwitchScopes.length) {
    problems.push(`Engine "${engine.id}" killSwitchScopes contains duplicate scope ids.`)
  }
  return problems
}

/** The problems one definition has, given the engines it may extend. */
export function engineDefinitionProblems(
  engine: EngineDefinition,
  known: readonly EngineDefinition[]
): string[] {
  const problems = localEngineDefinitionProblems(engine)
  const seen = new Set<string>([engine.id])
  let nextId: EngineId | undefined = engine.extends
  while (nextId !== undefined) {
    if (seen.has(nextId)) {
      problems.push(`Engine "${engine.id}" has an extends cycle through "${nextId}".`)
      break
    }
    seen.add(nextId)
    const parent = known.find((candidate) => candidate.id === nextId)
    if (!parent) {
      problems.push(`Engine "${engine.id}" extends "${nextId}", which does not exist.`)
      break
    }
    nextId = parent.extends
  }
  return problems
}
