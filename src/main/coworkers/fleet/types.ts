/**
 * SelfImpulse — the fleet profile contract (coworker fleet).
 *
 * A fleet profile is the *complete definition of a coworker*: who they
 * are, what they own, what they may touch, the skills (executable
 * workflows) they bring, how they are measured, when they escalate, and
 * how they make decisions. The registry instantiates employed coworkers
 * from these blueprints; the blueprints are static, reviewed, versioned
 * assets — the difference between "an agent with a prompt" and an
 * *operating company*.
 *
 * Every field is typed and validated (zod) because these profiles are
 * load-bearing: the policy engine consumes `permissions`, the budget
 * authority consumes `budget`, the delegation matrix consumes
 * `escalation`, and the verifier consumes each skill's `acceptance`.
 *
 * Zero-placeholder rule: every skill references real tool names from the
 * tool registry (`read_file`, `write_xlsx`, `http_fetch`, `browser_*`,
 * `exec_command`, `delegate_check`, …) and every step carries a concrete
 * `with` payload. A skill that cannot be executed is not shipped.
 *
 * Public surface: `FleetProfile`, `SkillSpec`, `WorkflowStep`,
 * `PermissionEnvelope`, `BudgetGrant`, `Kpi`, `EscalationRule`,
 * `DecisionRule`, `zFleetProfile`, `FLEET_PROFILE_VERSION`.
 */

import { z } from 'zod'
import { SelfImpulseError } from '@shared/contracts'

/** Fleet profile schema version. */
export const FLEET_PROFILE_VERSION = 2

/** Data sensitivity classes (mirror the enterprise data-governance set). */
export const DATA_CLASSES = [
  'public',
  'internal',
  'confidential',
  'restricted',
  'gdpr-sensitive',
  'financial',
  'health'
] as const

export type DataClass = (typeof DATA_CLASSES)[number]

/** Worker tier (model assignment hint for the provider layer). */
export type FleetTier = 'frontier' | 'economy' | 'micro'

/** One workflow step: a real tool call with real arguments. */
export interface WorkflowStep {
  /** Tool id from the registry (validated against the live registry at boot). */
  tool: string
  /** What this step accomplishes, in one imperative line. */
  instruction: string
  /** Arguments template for the tool call. */
  with: Record<string, unknown>
  /** When true a failed step fails the skill (else it is advisory). */
  critical?: boolean
}

/** A skill: a named, repeatable, verifiable procedure. */
export interface SkillSpec {
  id: string
  name: string
  purpose: string
  /** The steps, in order. */
  steps: WorkflowStep[]
  /** Machine-checkable completion contract. */
  acceptance: {
    requiredOutput: Record<string, 'string' | 'number' | 'boolean' | 'object' | 'array'>
    artifacts?: string[]
    check?: 'non-empty' | 'schema-valid' | 'file-exists' | 'digest-stable' | 'url-reachable'
  }
  /** How often the skill is expected to run (capacity planning). */
  cadence?: 'on-demand' | 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly'
  /** Requires an exact-bound approval before step 1 executes. */
  requiresApproval?: boolean
}

/** What a coworker may do. */
export interface PermissionEnvelope {
  /** Data classes readable / writable. */
  dataClasses: { read: DataClass[]; write: DataClass[] }
  /** Action verbs allowed in the policy engine. */
  actions: string[]
  /** Resource classes allowed. */
  resources: string[]
  /** Budget grant for this coworker. */
  budget: BudgetGrant
  /** Coworker ids this profile may spawn/delegate to. */
  canDelegateTo: string[]
  /** Tools this profile may call (subset of the registry). */
  tools: string[]
}

/** Budget grant. */
export interface BudgetGrant {
  /** Micro-USD per month. */
  monthlyMicros: number
  /** Max tool actions per day. */
  dailyActions: number
  /** Max delegated sub-tasks per week. */
  weeklyDelegations: number
}

/** A KPI with a formula the usage ledger can compute. */
export interface Kpi {
  id: string
  name: string
  /** How the metric is computed, in plain language tied to real events. */
  formula: string
  target: string
  unit: 'count' | 'micros' | 'ms' | 'ratio' | 'percent'
}

/** When to escalate, to whom. */
export interface EscalationRule {
  when: string
  to: string
  channel: 'message' | 'approval' | 'incident'
}

/** A standing decision rule (the coworker's operating judgment). */
export interface DecisionRule {
  when: string
  then: string
  rationale: string
}

/** The complete profile. */
export interface FleetProfile {
  /** Stable id (used in delegation, escalation, RACI). */
  id: string
  /** Display name. */
  name: string
  /** Display title. */
  title: string
  /** Department id. */
  department: string
  /** Fleet id this profile reports to (null = the CEO). */
  reportsTo: string | null
  /** Glyph (single character) and accent hue (0-360) for the UI. */
  glyph: string
  accentHue: number
  tier: FleetTier
  /** One-line mission. */
  mission: string
  /** What this coworker owns, 5-8 concrete statements. */
  responsibilities: string[]
  /** Full skill set. */
  skills: SkillSpec[]
  /** Permission envelope (least privilege by design). */
  permissions: PermissionEnvelope
  /** Measurement. */
  kpis: Kpi[]
  /** Escalation ladder. */
  escalation: EscalationRule[]
  /** Standing decision rules. */
  decisionRules: DecisionRule[]
  /** How this coworker works (style notes for the prompt composer). */
  workingStyle: string
  /** The brief a new hire reads on day one. */
  onboarding: string
  /** Standing routines this coworker owns (validated by the routine engine). */
  routines?: Array<{
    name: string
    trigger: string
    skillId: string
    owner: string
    staleData: string
    failureDestination: string
    partial: 'percentage' | 'node-list' | 'artifact-list'
  }>
}

const zDataClass = z.enum(DATA_CLASSES)

/** zod schema: full validation for profiles loaded from disk. */
export const zWorkflowStep: z.ZodType<WorkflowStep> = z.object({
  tool: z.string().min(1).max(64),
  instruction: z.string().min(1).max(500),
  with: z.record(z.string(), z.unknown()),
  critical: z.boolean().optional()
})

export const zSkillSpec: z.ZodType<SkillSpec> = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
  name: z.string().min(1).max(120),
  purpose: z.string().min(1).max(500),
  steps: z.array(zWorkflowStep).min(1).max(24),
  acceptance: z.object({
    requiredOutput: z.record(z.string(), z.enum(['string', 'number', 'boolean', 'object', 'array'])),
    artifacts: z.array(z.string()).optional(),
    check: z.enum(['non-empty', 'schema-valid', 'file-exists', 'digest-stable', 'url-reachable']).optional()
  }),
  cadence: z.enum(['on-demand', 'daily', 'weekly', 'monthly', 'quarterly', 'yearly']).optional(),
  requiresApproval: z.boolean().optional()
})

export const zPermissionEnvelope: z.ZodType<PermissionEnvelope> = z.object({
  dataClasses: z.object({
    read: z.array(zDataClass).min(1),
    write: z.array(zDataClass)
  }),
  actions: z.array(z.string().min(1)).min(1).max(48),
  resources: z.array(z.string().min(1)).min(1).max(48),
  budget: z.object({
    monthlyMicros: z.number().int().min(0).max(10_000_000_000),
    dailyActions: z.number().int().min(1).max(100_000),
    weeklyDelegations: z.number().int().min(0).max(10_000)
  }),
  canDelegateTo: z.array(z.string()),
  tools: z.array(z.string().min(1)).min(1).max(64)
})

export const zFleetProfile: z.ZodType<FleetProfile> = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/),
  name: z.string().min(2).max(64),
  title: z.string().min(2).max(96),
  department: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
  reportsTo: z.string().regex(/^[a-z][a-z0-9-]{1,47}$/).nullable(),
  glyph: z.string().length(1),
  accentHue: z.number().int().min(0).max(360),
  tier: z.enum(['frontier', 'economy', 'micro']),
  mission: z.string().min(10).max(400),
  responsibilities: z.array(z.string().min(8).max(300)).min(5).max(8),
  skills: z.array(zSkillSpec).min(2).max(10),
  permissions: zPermissionEnvelope,
  kpis: z
    .object({
      id: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
      name: z.string().min(1).max(120),
      formula: z.string().min(10).max(400),
      target: z.string().min(1).max(60),
      unit: z.enum(['count', 'micros', 'ms', 'ratio', 'percent'])
    })
    .array()
    .min(2)
    .max(8),
  escalation: z
    .object({
      when: z.string().min(5).max(300),
      to: z.string().min(1).max(64),
      channel: z.enum(['message', 'approval', 'incident'])
    })
    .array()
    .min(2)
    .max(8),
  decisionRules: z
    .object({
      when: z.string().min(5).max(300),
      then: z.string().min(5).max(300),
      rationale: z.string().min(5).max(300)
    })
    .array()
    .min(2)
    .max(10),
  workingStyle: z.string().min(20).max(1200),
  onboarding: z.string().min(40).max(2400),
  routines: z
    .object({
      name: z.string().min(1).max(120),
      trigger: z.string().min(3).max(120),
      skillId: z.string().regex(/^[a-z][a-z0-9-]{1,63}$/),
      owner: z.string(),
      staleData: z.string().min(2).max(60),
      failureDestination: z.string().max(120),
      partial: z.enum(['percentage', 'node-list', 'artifact-list'])
    })
    .array()
    .optional()
})

/**
 * Validate a profile at boot. The registry refuses to instantiate an
 * invalid profile — a malformed coworker is a misconfigured company.
 */
export function validateFleetProfile(profile: unknown): FleetProfile {
  const parsed = zFleetProfile.safeParse(profile)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new SelfImpulseError(
      'INVALID_INPUT',
      `fleet: profile invalid at ${issue?.path.join('.') || 'root'} — ${issue?.message ?? 'unknown'}`
    )
  }
  return parsed.data
}

/** Known tool ids (the boot check cross-references the live registry). */
export const KNOWN_TOOL_IDS: ReadonlySet<string> = new Set([
  'ask_session_log', 'base64_decode', 'base64_encode', 'browser_click', 'browser_close',
  'browser_drag', 'browser_extract', 'browser_fill_fields', 'browser_hover', 'browser_launch',
  'browser_navigate', 'browser_observe', 'browser_press', 'browser_screenshot', 'browser_scroll',
  'browser_select', 'browser_set_checked', 'browser_snapshot', 'browser_type', 'browser_upload',
  'browser_wait_for', 'calendar_math', 'chart_render', 'close_task', 'cron_explain',
  'delegate_check', 'delete_path', 'disk_usage', 'dns_lookup', 'edit_file', 'env_get',
  'exec_command', 'extract_links', 'extract_tables', 'file_search', 'file_stats', 'glob_files',
  'grep_files', 'hash_text', 'heic_convert', 'http_fetch', 'image_render', 'image_resize',
  'image_stats', 'jwt_decode', 'kill_process', 'list_coworkers', 'list_dir', 'list_processes',
  'make_dir', 'memory_list', 'memory_read', 'memory_search', 'memory_write', 'message_task',
  'move_path', 'pdf_info', 'process_tree', 'qr_render', 'random_id', 'read_docx', 'read_file',
  'read_own_instructions', 'read_pdf', 'read_xlsx', 'regex_test', 'scrape_page', 'send_message',
  'session_note', 'skill_create', 'skill_list', 'sleep_ms', 'start_task', 'string_distance',
  'system_info', 'time_now', 'url_decode', 'url_encode', 'url_parse', 'uuid_v4', 'write_docx',
  'write_file', 'write_markdown', 'write_own_instructions', 'write_pptx', 'write_xlsx',
  'zip_create', 'zip_extract'
])

/** Assert every tool referenced by a profile exists in the registry set. */
export function assertProfileToolsKnown(profile: FleetProfile, registry: ReadonlySet<string>): void {
  for (const tool of profile.permissions.tools) {
    if (!registry.has(tool)) {
      throw new SelfImpulseError(
        'INVALID_INPUT',
        `fleet: profile ${profile.id} references unknown tool "${tool}"`
      )
    }
  }
  for (const skill of profile.skills) {
    for (const step of skill.steps) {
      if (!registry.has(step.tool)) {
        throw new SelfImpulseError(
          'INVALID_INPUT',
          `fleet: profile ${profile.id} skill ${skill.id} references unknown tool "${step.tool}"`
        )
      }
    }
  }
}
