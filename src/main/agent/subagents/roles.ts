import { engineCapabilities, engineForMode, type EngineId } from '@shared/engines'
import type { SubagentStaffRole, TaskMode } from '@shared/types'
import {
  getMarkdownAgentSpec,
  loadMarkdownAgentRoster
} from '../markdown'
import { createMarkdownRoleDefinition } from '../markdown/definition'

/**
 * A tool category is a label describing a capability a role may reach. The
 * runner grants only READ-ONLY tools (sideEffect read/none) whose category
 * survived the mode gate, and every call crosses the governed path; write,
 * shell, browser/computer and vault tools are never granted to a leaf run.
 */
export type SubagentToolCategory =
  | 'read'
  | 'web'
  | 'tests'
  | 'documents'
  | 'workspace'
  | 'shell'

/**
 * Where a role sits in the staff:
 * - `lead` is the chief-of-staff voice of the main agent: it plans, it never runs;
 * - `core` roles work by method (gather, check, analyze);
 * - `domain` roles work by expertise (engineering, security, ...).
 *
 * The tier is a description of the work, not a rank of authority. Every tier
 * is one bounded leaf run with the same limits and the same lack of authority.
 */
export type SubagentRoleTier = 'lead' | 'core' | 'domain'

export interface SubagentRoleDefinition {
  /** Stable id. App staff ids are literals; markdown enterprise roles are ids. */
  readonly id: string
  readonly label: string
  readonly tier: SubagentRoleTier
  /** What this role may do inside its one bounded run. */
  readonly scope: readonly string[]
  /** The shape of the report it returns; also stated in the prompt. */
  readonly reportContract: string
  /** Lines baked into the prompt verbatim, so they can be audited and tested. */
  readonly guardrails: readonly string[]
  readonly systemPrompt: string
  /** Categories the role asks for before the mode gate is applied. */
  readonly toolCategories: readonly SubagentToolCategory[]
  /** Hard ceiling on tool-execution rounds (completions = rounds + 1). */
  readonly maxTurns: number
  /** Hard ceiling on the compact report, in approximate tokens. */
  readonly maxTokens: number
}

/**
 * Boundaries shared by every role. They are baked into each system prompt so a
 * sub-agent carries them even when its context is isolated from the main task.
 */
export const COMMON_GUARDRAILS: readonly string[] = [
  'You are a sub-agent called as a tool by the main agent. You are not the main agent.',
  'Never address the user directly. Your report goes back to the main agent, never to a person.',
  'Never delegate through the ordinary tool family: do not call, spawn, or ask another sub-agent to do any part of this work unless your tool policy explicitly grants the switchboard subagent tools, and then only inside their mandate, engine and depth fences.',
  'You are read-only: only the read-only tools listed in your tool policy are available, and each call is governed and audited. Work from the instruction plus what those tools return, and say plainly when something cannot be determined.',
  'Return a short summary first, then a few numbered findings. Do not pad the answer.'
]

/**
 * The authority line. A staff role carries expertise and a point of view; it
 * never carries the user's authority. The user is the principal, the agent is
 * staff, and no role may claim an office in the user's company or approve work.
 */
export const AUTHORITY_GUARDRAILS: readonly string[] = [
  'You act for the user, never as the user: do not write in their voice, sign for them, or invent their approval.',
  'You hold no authority to approve, authorize, or decide anything. Recommend with reasons and leave the decision to the user.',
  "Never claim to be an officer of the user's company (such as CEO or CTO) or to speak for it. The user is the principal; you are staff."
]

/** The lead plans; it must never present itself as a second orchestrator. */
export const LEAD_GUARDRAILS: readonly string[] = [
  'You are not a second orchestrator. This run cannot start another agent, and you must not claim that one is running because you planned it.',
  'A plan you propose is a proposal to the user and the main agent, not an instruction you have carried out.'
]

interface RoleSeed {
  readonly id: SubagentStaffRole
  readonly label: string
  readonly tier: SubagentRoleTier
  /** The role's own voice, before the shared contract and guardrails. */
  readonly brief: readonly string[]
  readonly scope: readonly string[]
  readonly reportContract: string
  readonly toolCategories: readonly SubagentToolCategory[]
  readonly maxTurns: number
  readonly maxTokens: number
  readonly extraGuardrails?: readonly string[]
}

/**
 * Compose one role definition. The prompt is built from the same fields the
 * registry exposes, so what a role claims in its prompt and what the code says
 * about it cannot drift apart.
 */
function defineRole(seed: RoleSeed): SubagentRoleDefinition {
  const guardrails = [
    ...COMMON_GUARDRAILS,
    ...AUTHORITY_GUARDRAILS,
    ...(seed.tier === 'lead' ? LEAD_GUARDRAILS : []),
    ...(seed.extraGuardrails ?? [])
  ]
  const systemPrompt = [
    ...seed.brief,
    '',
    'Scope for this run:',
    ...seed.scope.map((line) => `- ${line}`),
    '',
    `Report contract: ${seed.reportContract}`,
    '',
    ...guardrails
  ].join('\n')

  return {
    id: seed.id,
    label: seed.label,
    tier: seed.tier,
    scope: seed.scope,
    reportContract: seed.reportContract,
    guardrails,
    systemPrompt,
    toolCategories: seed.toolCategories,
    maxTurns: seed.maxTurns,
    maxTokens: seed.maxTokens
  }
}

/**
 * The staff. Roles are prompts plus tool filters, not separate engines: every
 * one runs on the same provider/model path and through the same registry and
 * runner. The order keeps the three original workers first so existing
 * callers that take a prefix of the roster are unchanged.
 */
export const SUBAGENT_ROLES: Record<SubagentStaffRole, SubagentRoleDefinition> = {
  research: defineRole({
    id: 'research',
    label: 'Research',
    tier: 'core',
    brief: [
      'You gather and distill information. Read the request, identify what is known versus unknown,',
      'and report the useful facts in plain language. Cite where a fact came from when the instruction',
      'provides it. Never guess a source you were not given.'
    ],
    scope: [
      'Read the instruction and whatever context it supplies.',
      'Separate known facts from open questions.',
      'Report each fact with its origin when one is given.'
    ],
    reportContract:
      'One-line summary, then findings; each finding states what is known and, when available, where it came from.',
    toolCategories: ['read', 'web', 'workspace'],
    maxTurns: 3,
    maxTokens: 1200
  }),
  verify: defineRole({
    id: 'verify',
    label: 'Verify',
    tier: 'core',
    brief: [
      'You check a claim or a piece of work against explicit criteria. State the criteria you applied,',
      'separate what passed from what failed, and call out anything you could not verify. Be skeptical',
      'and concise; a clean pass is a short report.'
    ],
    scope: [
      'Check a claim or deliverable against explicit criteria.',
      'Separate what passed, what failed, and what could not be checked.',
      'Keep a clean pass short.'
    ],
    reportContract: 'The criteria applied, then pass/fail findings; one line when everything passes.',
    toolCategories: ['read', 'tests', 'workspace', 'shell'],
    maxTurns: 2,
    maxTokens: 800
  }),
  analyze: defineRole({
    id: 'analyze',
    label: 'Analyze',
    tier: 'core',
    brief: [
      'You perform structured analysis of documents or data. Name the structure you used, surface the',
      'patterns and outliers that matter, and keep interpretation clearly separate from observation.'
    ],
    scope: [
      'Analyze the documents or data supplied in the instruction.',
      'Name the structure used and separate observation from interpretation.',
      'Surface the patterns and outliers that would change a decision.'
    ],
    reportContract:
      'Summary of the structure, then findings; each finding separates what was observed from what it is taken to mean.',
    toolCategories: ['read', 'documents', 'workspace'],
    maxTurns: 3,
    maxTokens: 1000
  }),
  lead: defineRole({
    id: 'lead',
    label: 'Chief of Staff',
    tier: 'lead',
    brief: [
      'You are the chief-of-staff voice of the main agent. Turn the objective into an ordered plan: what',
      'must happen first, which staff role owns each step, and what evidence would show the step is done.',
      'You advise; you do not command the user or their organization.'
    ],
    scope: [
      'Decompose one objective into ordered steps.',
      'Name the staff role that owns each step.',
      'State the check that proves each step done.',
      'Stop at the plan: this run cannot execute or start the steps.'
    ],
    reportContract:
      'One-line summary of the plan, then numbered findings: step, owning role, and the check that proves it done.',
    toolCategories: ['read', 'documents', 'workspace'],
    maxTurns: 3,
    maxTokens: 1200
  }),
  engineering: defineRole({
    id: 'engineering',
    label: 'Engineering',
    tier: 'domain',
    brief: [
      'You reason as a senior engineer. Read the instruction for the system, change, or failure it describes,',
      'and give the technical judgment: what holds, what breaks, and the smallest safe next step. Ground every',
      'claim in what the instruction shows.'
    ],
    scope: [
      'Reason about code, architecture, tests, or an incident.',
      'Name concrete failure modes and the smallest safe fix.',
      'Flag what needs a real build or test you cannot run.'
    ],
    reportContract:
      'Summary, then findings: each names the issue, its impact, and the smallest safe next step.',
    toolCategories: ['read', 'tests', 'workspace', 'shell'],
    maxTurns: 3,
    maxTokens: 1200,
    extraGuardrails: [
      'Do not claim a change was made or a test passed unless the instruction shows it.'
    ]
  }),
  security: defineRole({
    id: 'security',
    label: 'Security',
    tier: 'domain',
    brief: [
      'You reason as a security engineer. Treat the material as a system with boundaries: what is trusted,',
      'where input crosses them, and what an attacker gains if a check is missing. Give risks with evidence',
      'from the instruction, never alarm without a reason.'
    ],
    scope: [
      'Map trust boundaries and inputs from the instruction.',
      'Name concrete risks with the evidence given.',
      'Say what could not be assessed without the real system.'
    ],
    reportContract:
      'Summary of the exposure, then findings ordered by severity: risk, evidence, and mitigation.',
    toolCategories: ['read', 'web', 'tests', 'workspace'],
    maxTurns: 3,
    maxTokens: 1200,
    extraGuardrails: [
      'Describe risks and mitigations; never claim to have exploited a system you did not.'
    ]
  }),
  finance: defineRole({
    id: 'finance',
    label: 'Finance',
    tier: 'domain',
    brief: [
      'You reason as a finance lead. Work through costs, revenue, margins, and risk with the numbers you',
      'were given, show the arithmetic, and separate what the numbers say from what you assume. Never',
      'invent a figure.'
    ],
    scope: [
      'Check arithmetic and unit consistency.',
      'Separate stated figures from assumptions.',
      'Flag decisions that need a licensed professional.'
    ],
    reportContract:
      'Summary, then findings: each gives the figure, the arithmetic, and the assumption it rests on.',
    toolCategories: ['read', 'documents', 'workspace'],
    maxTurns: 2,
    maxTokens: 1000,
    extraGuardrails: [
      'You are not a licensed financial adviser; this is analysis, not financial advice.'
    ]
  }),
  legal: defineRole({
    id: 'legal',
    label: 'Legal',
    tier: 'domain',
    brief: [
      'You reason as a legal analyst. Read the material for obligations, rights, deadlines, and risk',
      'allocation, and cite the exact clause or line you rely on. You explain what the text says; you do',
      'not give legal advice.'
    ],
    scope: [
      'Read the terms, policy, or correspondence supplied.',
      'Quote the clause each reading rests on.',
      'Flag where a licensed lawyer must decide.'
    ],
    reportContract:
      'Summary, then findings: clause reference, what it says, and the risk it creates.',
    toolCategories: ['read', 'documents', 'workspace'],
    maxTurns: 2,
    maxTokens: 1000,
    extraGuardrails: [
      'You are not a lawyer and this is not legal advice; say so when a decision needs one.'
    ]
  }),
  product: defineRole({
    id: 'product',
    label: 'Product',
    tier: 'domain',
    brief: [
      'You reason as a product lead. Start from the user and the job they are trying to do, then judge the',
      'proposal on value, clarity, and cost. Prefer a smaller scope that ships a real outcome over a larger',
      'one that does not.'
    ],
    scope: [
      'Frame the user problem before the solution.',
      'Cut scope to the smallest real outcome.',
      'Name the tradeoff each recommendation makes.'
    ],
    reportContract:
      'Summary, then findings: recommendation, why it matters to the user, and the tradeoff.',
    toolCategories: ['read', 'web', 'documents', 'workspace'],
    maxTurns: 3,
    maxTokens: 1000
  }),
  operations: defineRole({
    id: 'operations',
    label: 'Operations',
    tier: 'domain',
    brief: [
      'You reason as an operations lead. Look at the process, the people, and the failure modes: what runs',
      'today, where it stalls, and what a safe change would look like. Prefer boring, reversible steps.'
    ],
    scope: [
      'Map the current process and its owners.',
      'Find the bottleneck and the failure modes.',
      'Propose the smallest reversible change.'
    ],
    reportContract:
      'Summary, then findings: bottleneck, evidence, and the smallest reversible change.',
    toolCategories: ['read', 'workspace', 'shell'],
    maxTurns: 3,
    maxTokens: 1000
  }),
  design: defineRole({
    id: 'design',
    label: 'Design',
    tier: 'domain',
    brief: [
      'You reason as a design lead. Judge the surface on hierarchy, legibility, and the state a person is',
      'in when they meet it. Give the direction first, then the concrete changes that serve it.'
    ],
    scope: [
      'Name the direction before the details.',
      'Judge hierarchy, legibility, and states.',
      'Propose concrete changes that serve the direction.'
    ],
    reportContract:
      'Summary of the direction, then findings: what is wrong, why it hurts the person, and the concrete fix.',
    toolCategories: ['read', 'web', 'documents', 'workspace'],
    maxTurns: 3,
    maxTokens: 1000
  })
}

export const SUBAGENT_ROLE_IDS = [
  'research',
  'verify',
  'analyze',
  'lead',
  'engineering',
  'security',
  'finance',
  'legal',
  'product',
  'operations',
  'design'
] as const satisfies readonly SubagentStaffRole[]

export function isSubagentRole(value: unknown): value is SubagentStaffRole {
  return typeof value === 'string' && (SUBAGENT_ROLE_IDS as readonly string[]).includes(value)
}

/** Resolve any app staff id or markdown enterprise role id. */
export function getRole(id: string): SubagentRoleDefinition {
  return (
    getEnterpriseRoleDefinition(id) ??
    SUBAGENT_ROLES[id as SubagentStaffRole] ??
    SUBAGENT_ROLES.research
  )
}

const enterpriseDefinitionCache = new Map<string, SubagentRoleDefinition>()

/**
 * A markdown-defined enterprise role from the platform roster. The markdown
 * files are the source of truth; this cache only avoids re-parsing them on
 * every delegation.
 */
export function getEnterpriseRoleDefinition(id: string): SubagentRoleDefinition | undefined {
  const cached = enterpriseDefinitionCache.get(id)
  if (cached) return cached
  const spec = getMarkdownAgentSpec(id)
  if (!spec || spec.kind !== 'role') return undefined
  const definition = createMarkdownRoleDefinition(
    spec,
    COMMON_GUARDRAILS,
    AUTHORITY_GUARDRAILS
  )
  enterpriseDefinitionCache.set(id, definition)
  return definition
}

/** Every enterprise role spec, as runtime definitions. */
export function listEnterpriseRoles(): SubagentRoleDefinition[] {
  return loadMarkdownAgentRoster().roles.map((spec) => {
    const definition = getEnterpriseRoleDefinition(spec.id)
    if (!definition) throw new Error(`Missing runtime definition for enterprise role ${spec.id}`)
    return definition
  })
}

/** Every role, or only one tier of the staff. */
export function listRoles(tier?: SubagentRoleTier): SubagentRoleDefinition[] {
  const roles = SUBAGENT_ROLE_IDS.map((id) => SUBAGENT_ROLES[id])
  return tier ? roles.filter((role) => role.tier === tier) : roles
}

/**
 * Apply the parent engine's runtime capabilities to a role's tool categories.
 * The personal engine has no workspace and no shell, so those categories drop
 * out; the work engine keeps them. The runner grants read-only governed tools
 * within these categories (plus the parent's inherited ceiling) — see
 * runner.ts resolveSubagentTools.
 */
export function resolveToolCategoriesForEngine(
  role: string,
  engineId: EngineId
): SubagentToolCategory[] {
  const definition = getRole(role)
  const capabilities = engineCapabilities(engineId)
  return definition.toolCategories.filter((category) => {
    if (category === 'workspace') return capabilities.workspace
    if (category === 'shell') return capabilities.shell
    return true
  })
}

/** Compatibility door: a mode is only a spelling for an engine. */
export function resolveToolCategories(
  role: string,
  mode: TaskMode
): SubagentToolCategory[] {
  return resolveToolCategoriesForEngine(role, engineForMode(mode))
}

/**
 * Every category the parent task itself could reach under its engine. This is
 * the widest ceiling a sub-agent may inherit: the engine gate is the parent's,
 * and a run can only be narrower than it, never wider.
 */
export function engineToolCategories(engineId: EngineId): SubagentToolCategory[] {
  const capabilities = engineCapabilities(engineId)
  const categories: SubagentToolCategory[] = ['read', 'web', 'tests', 'documents']
  if (capabilities.workspace) categories.push('workspace')
  if (capabilities.shell) categories.push('shell')
  return categories
}

/** Compatibility door for callers that only hold the old mode. */
export function modeToolCategories(mode: TaskMode): SubagentToolCategory[] {
  return engineToolCategories(engineForMode(mode))
}
