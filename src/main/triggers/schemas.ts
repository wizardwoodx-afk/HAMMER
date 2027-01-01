/**
 * Trigger workspace manifest: the typed shape of a `company.yaml`.
 *
 * A manifest is company-as-code: it declares the workspace, its agents, the
 * skills and connectors those agents may use, and the triggers that may wake
 * them. It grants nothing by itself. Connector operations resolve to
 * Allow / Ask / Block through `./policy`, and an admitted trigger only ever
 * becomes an agent run through the runtime port in `./ports`.
 *
 * Everything here is pure data and pure validation. Parsing YAML and keeping
 * revisions immutable lives in `./manifest`; filesystem state lives in
 * `./store`.
 */
import { z } from 'zod'
import { validateCronExpression } from '../coworkEngine/engine/flows/cron'

export const TRIGGER_MANIFEST_VERSION = 1

export const TRIGGER_LIMITS = {
  manifestBytes: 4 * 1024 * 1024,
  agents: 100,
  skills: 200,
  connectors: 100,
  triggers: 500,
  instructionsChars: 200_000,
  promptChars: 20_000,
  filterEntries: 50,
  filterValues: 64,
  policyRules: 200,
  toolsPerAgent: 128,
  queueEvents: 10_000,
  dedupeEntries: 50_000,
  webhookNonces: 20_000,
  leaseMs: 86_400_000
} as const

/** One path-safe segment: ids also become directory names under the profile. */
export const TriggerIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    'must be a path-safe identifier (letters, digits, ".", "_", "-")'
  )
export type TriggerId = z.infer<typeof TriggerIdSchema>

export const TriggerIsoDateSchema = z.iso.datetime({ offset: true })

/** A secret is named, never inlined: the manifest only holds the lookup key. */
export const SecretEnvNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'must be an environment variable name (letters, digits, "_")')

export const ProviderIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'must be a lowercase provider id')

export const ModelRefSchema = z
  .object({
    provider: ProviderIdSchema,
    name: z.string().trim().min(1).max(160)
  })
  .strict()
export type ModelRef = z.infer<typeof ModelRefSchema>

export const ToolNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, 'must be a tool name such as "files.read"')

/* ── deterministic pre-LLM filter ───────────────────────────────────────── */

const FilterScalarSchema = z.union([z.string(), z.number(), z.boolean()]).transform((value) => String(value))

const FilterValueListSchema = z
  .array(z.union([z.string(), z.number(), z.boolean()]))
  .min(1)
  .max(TRIGGER_LIMITS.filterValues)

/**
 * One path's condition. Exactly one operator:
 *   `in`, `not`, `exists`, `prefix`, `not_prefix`.
 * A bare scalar means equality.
 */
export const TriggerFilterConditionSchema = z
  .object({
    in: FilterValueListSchema.optional(),
    not: FilterValueListSchema.optional(),
    exists: z.boolean().optional(),
    prefix: z.array(z.string().min(1).max(200)).min(1).max(TRIGGER_LIMITS.filterValues).optional(),
    not_prefix: z.array(z.string().min(1).max(200)).min(1).max(TRIGGER_LIMITS.filterValues).optional()
  })
  .strict()
  .superRefine((value, ctx) => {
    const operators = (['in', 'not', 'exists', 'prefix', 'not_prefix'] as const).filter(
      (key) => value[key] !== undefined
    )
    if (operators.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: `a filter condition takes exactly one operator: in, not, exists, prefix, not_prefix (got ${operators.length})`
      })
    }
  })
export type TriggerFilterCondition = z.infer<typeof TriggerFilterConditionSchema>

export const TriggerFilterSchema = z
  .record(z.string().min(1).max(200), z.union([FilterScalarSchema, TriggerFilterConditionSchema]))
  .superRefine((value, ctx) => {
    if (Object.keys(value).length > TRIGGER_LIMITS.filterEntries) {
      ctx.addIssue({
        code: 'custom',
        message: `at most ${TRIGGER_LIMITS.filterEntries} filter paths`
      })
    }
  })
export type TriggerFilter = z.infer<typeof TriggerFilterSchema>

/* ── connector operation policy ─────────────────────────────────────────── */

export const ConnectorActionSchema = z.enum(['allow', 'ask', 'block'])
export type ConnectorAction = z.infer<typeof ConnectorActionSchema>

/** `match` is a glob over a tool path: `gmail.send*`, `*`, exact names. */
export const ConnectorPolicyRuleSchema = z
  .object({
    match: z.string().trim().min(1).max(200),
    action: ConnectorActionSchema
  })
  .strict()
export type ConnectorPolicyRule = z.infer<typeof ConnectorPolicyRuleSchema>

export const ConnectorBindingSchema = z
  .object({
    id: TriggerIdSchema,
    provider: ProviderIdSchema,
    /** Human account label. Never a credential. */
    account: z.string().trim().max(200).optional(),
    /** Name of the secret the connector reads at call time. */
    secretEnv: SecretEnvNameSchema.optional(),
    /** Connector-wide default; falls back to the workspace default. */
    defaultAction: ConnectorActionSchema.optional(),
    /** Rules match the operation only (`gmail.send_email`), slug implicit. */
    operations: z.array(ConnectorPolicyRuleSchema).max(TRIGGER_LIMITS.policyRules).default([])
  })
  .strict()
export type ConnectorBinding = z.infer<typeof ConnectorBindingSchema>

export const AgentPermissionsSchema = z
  .object({
    /** Per-connector default for this agent. Overrides the connector default. */
    connectors: z.record(TriggerIdSchema, ConnectorActionSchema).default({}),
    /** Rules match the fully-qualified path (`gmail.send_email`). */
    operations: z.array(ConnectorPolicyRuleSchema).max(TRIGGER_LIMITS.policyRules).default([])
  })
  .strict()
export type AgentPermissions = z.infer<typeof AgentPermissionsSchema>

export const WorkspacePermissionsSchema = z
  .object({
    defaultAction: ConnectorActionSchema.default('ask'),
    /** Rules match the fully-qualified path (`gmail.send_email`). */
    operations: z.array(ConnectorPolicyRuleSchema).max(TRIGGER_LIMITS.policyRules).default([])
  })
  .strict()
export type WorkspacePermissions = z.infer<typeof WorkspacePermissionsSchema>

/* ── agents, skills, connectors, triggers ──────────────────────────────── */

export const SkillSchema = z
  .object({
    id: TriggerIdSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional(),
    instructions: z.string().max(TRIGGER_LIMITS.instructionsChars).optional(),
    tools: z.array(ToolNameSchema).max(TRIGGER_LIMITS.toolsPerAgent).default([])
  })
  .strict()
export type TriggerSkill = z.infer<typeof SkillSchema>

export const AgentSchema = z
  .object({
    id: TriggerIdSchema,
    name: z.string().trim().min(1).max(120),
    instructions: z.string().max(TRIGGER_LIMITS.instructionsChars).default(''),
    model: ModelRefSchema,
    skills: z.array(TriggerIdSchema).max(64).default([]),
    connectors: z.array(TriggerIdSchema).max(64).default([]),
    tools: z.array(ToolNameSchema).max(TRIGGER_LIMITS.toolsPerAgent).default([]),
    triggers: z.array(TriggerIdSchema).max(128).default([]),
    permissions: AgentPermissionsSchema.prefault({})
  })
  .strict()
export type TriggerAgent = z.infer<typeof AgentSchema>

const TriggerBaseShape = {
  id: TriggerIdSchema,
  agent: TriggerIdSchema,
  enabled: z.boolean().default(true),
  /** Prompt handed to the agent run; the runtime may template the payload in. */
  prompt: z.string().max(TRIGGER_LIMITS.promptChars).optional(),
  filter: TriggerFilterSchema.optional(),
  /** EDAO condition expression evaluated in addition to (after) the static filter. */
  condition: z.string().trim().min(1).max(2000).optional(),
  /** Runs of this trigger allowed at once. */
  concurrency: z.number().int().min(1).max(32).default(1),
  /** Minimum gap between two admitted events of this trigger. */
  cooldownSeconds: z.number().int().min(0).max(86_400).default(0),
  /** How long an admitted fingerprint blocks a repeat event. */
  dedupeWindowSeconds: z.number().int().min(1).max(2_592_000).default(86_400)
} as const

export const ScheduleTriggerSchema = z
  .object({
    ...TriggerBaseShape,
    type: z.literal('schedule'),
    /** Six-field cron (seconds, UTC) - the dialect of the app's cron engine. */
    cron: z.string().trim().min(1).max(120)
  })
  .strict()

export const WebhookTriggerSchema = z
  .object({
    ...TriggerBaseShape,
    type: z.literal('webhook'),
    /** Name of the HMAC secret; the value never appears in the manifest. */
    secretEnv: SecretEnvNameSchema,
    maxBodyBytes: z.number().int().min(1).max(1_048_576).default(262_144),
    timestampToleranceSeconds: z.number().int().min(1).max(3600).default(300)
  })
  .strict()

export const ConnectorEventTriggerSchema = z
  .object({
    ...TriggerBaseShape,
    type: z.literal('connector_event'),
    connector: TriggerIdSchema,
    /** Event name or glob, e.g. `message.received` or `pull_request.*`. */
    event: z.string().trim().min(1).max(200)
  })
  .strict()

export const AppEventTriggerSchema = z
  .object({
    ...TriggerBaseShape,
    type: z.literal('app_event'),
    app: TriggerIdSchema,
    event: z.string().trim().min(1).max(200)
  })
  .strict()

export const ChangeRequestTriggerSchema = z
  .object({
    ...TriggerBaseShape,
    type: z.literal('change_request'),
    /** Only merges into this base branch fire; any branch when absent. */
    base: z.string().trim().min(1).max(200).optional()
  })
  .strict()

export const TriggerSchema = z.discriminatedUnion('type', [
  ScheduleTriggerSchema,
  WebhookTriggerSchema,
  ConnectorEventTriggerSchema,
  AppEventTriggerSchema,
  ChangeRequestTriggerSchema
])
export type Trigger = z.infer<typeof TriggerSchema>
export type TriggerType = Trigger['type']

export const WorkspaceSchema = z
  .object({
    id: TriggerIdSchema,
    tenant: TriggerIdSchema,
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(2000).optional()
  })
  .strict()
export type TriggerWorkspace = z.infer<typeof WorkspaceSchema>

/* ── the manifest ───────────────────────────────────────────────────────── */

function addIssue(ctx: z.RefinementCtx, path: string, message: string): void {
  ctx.addIssue({ code: 'custom', path: path === '' ? [] : path.split('.'), message })
}

function checkDuplicateIds(
  ctx: z.RefinementCtx,
  ids: readonly string[],
  basePath: string,
  label: string
): void {
  const seen = new Map<string, number>()
  ids.forEach((id, index) => {
    const previous = seen.get(id)
    if (previous !== undefined) {
      addIssue(
        ctx,
        `${basePath}.${index}.id`,
        `duplicate ${label} id "${id}" (already declared at ${basePath}.${previous}.id)`
      )
      return
    }
    seen.set(id, index)
  })
}

function crossCheckManifest(manifest: TriggerManifest, ctx: z.RefinementCtx): void {
  checkDuplicateIds(ctx, manifest.agents.map((agent) => agent.id), 'agents', 'agent')
  checkDuplicateIds(ctx, manifest.skills.map((skill) => skill.id), 'skills', 'skill')
  checkDuplicateIds(
    ctx,
    manifest.connectors.map((connector) => connector.id),
    'connectors',
    'connector'
  )
  checkDuplicateIds(ctx, manifest.triggers.map((trigger) => trigger.id), 'triggers', 'trigger')

  const agentIds = new Set(manifest.agents.map((agent) => agent.id))
  const skillIds = new Set(manifest.skills.map((skill) => skill.id))
  const connectorIds = new Set(manifest.connectors.map((connector) => connector.id))
  const triggerIds = new Set(manifest.triggers.map((trigger) => trigger.id))

  manifest.agents.forEach((agent, index) => {
    agent.skills.forEach((skillId, position) => {
      if (!skillIds.has(skillId)) {
        addIssue(
          ctx,
          `agents.${index}.skills.${position}`,
          `agent "${agent.id}" references unknown skill "${skillId}"; declare it under skills`
        )
      }
    })
    agent.connectors.forEach((connectorId, position) => {
      if (!connectorIds.has(connectorId)) {
        addIssue(
          ctx,
          `agents.${index}.connectors.${position}`,
          `agent "${agent.id}" references unknown connector "${connectorId}"; declare it under connectors`
        )
      }
    })
    agent.triggers.forEach((triggerId, position) => {
      if (!triggerIds.has(triggerId)) {
        addIssue(
          ctx,
          `agents.${index}.triggers.${position}`,
          `agent "${agent.id}" references unknown trigger "${triggerId}"; declare it under triggers`
        )
      }
    })
    for (const connectorId of Object.keys(agent.permissions.connectors)) {
      if (!connectorIds.has(connectorId)) {
        addIssue(
          ctx,
          `agents.${index}.permissions.connectors.${connectorId}`,
          `agent "${agent.id}" sets a permission for unknown connector "${connectorId}"`
        )
      }
    }
  })

  manifest.triggers.forEach((trigger, index) => {
    if (!agentIds.has(trigger.agent)) {
      addIssue(
        ctx,
        `triggers.${index}.agent`,
        `trigger "${trigger.id}" references unknown agent "${trigger.agent}"`
      )
    }
    if (trigger.type === 'connector_event' && !connectorIds.has(trigger.connector)) {
      addIssue(
        ctx,
        `triggers.${index}.connector`,
        `trigger "${trigger.id}" references unknown connector "${trigger.connector}"`
      )
    }
    if (trigger.type === 'schedule') {
      const problem = validateCronExpression(trigger.cron)
      if (problem !== null) {
        addIssue(ctx, `triggers.${index}.cron`, `trigger "${trigger.id}" has an invalid cron: ${problem}`)
      }
    }
  })
}

export const TriggerManifestSchema = z
  .object({
    version: z.literal(TRIGGER_MANIFEST_VERSION),
    workspace: WorkspaceSchema,
    agents: z.array(AgentSchema).min(1).max(TRIGGER_LIMITS.agents),
    skills: z.array(SkillSchema).max(TRIGGER_LIMITS.skills).default([]),
    connectors: z.array(ConnectorBindingSchema).max(TRIGGER_LIMITS.connectors).default([]),
    triggers: z.array(TriggerSchema).max(TRIGGER_LIMITS.triggers).default([]),
    permissions: WorkspacePermissionsSchema.prefault({})
  })
  .strict()
  .superRefine(crossCheckManifest)
export type TriggerManifest = z.infer<typeof TriggerManifestSchema>
