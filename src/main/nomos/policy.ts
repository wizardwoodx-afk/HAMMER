/**
 * Nomos policy — deterministic, ordered, fail-closed.
 *
 * Rules are pure functions of (request, context). The first rule that
 * returns a verdict wins; if every rule abstains the default speaks. The
 * default is ALLOW only for actions that have already passed identity and
 * capability checks and are either low-risk or reversible — everything else is
 * steered to a human or denied outright.
 *
 * THE ORDER IS THE PRODUCT. Each permission mode is sold to the user by a name
 * ("Ask every time", "Full access"), so the rules are arranged so that the mode
 * decides what the mode says it decides. Two things a mode may never overrule:
 * the hard denials (kill switch, identity, capability, protected locations), and
 * the irreversible class — delete, send, publish, spend — which is why the
 * coarse `risk` label is no longer the thing that overrides a mode.
 *
 * FAIL-CLOSED IS LOAD-BEARING. If a rule throws, or returns a verdict that
 * is not a well-formed decision, evaluation returns a DENY naming the
 * failure. A governance layer that fails open is worse than none: it grants
 * authority precisely when its own machinery is broken.
 */
import type {
  AgentCapability,
  AgentRiskCeiling,
  AgentRole,
  GovernanceSettings
} from '@shared/governance'
import {
  autonomyCapabilityOf,
  resolveCapabilitySetting,
  type AutonomyCapability
} from '@shared/capabilityPolicy'
import type {
  Capability,
  GovernanceDecisionKind,
  GovernanceRequest,
  IrreversibleEffect,
  PermissionMode
} from './types'
import { isIrreversibleEffect } from './types'
import type { AgentIdentity } from './identity'
import type { TrustView } from './trust'
import { globAny } from './glob'
import { isDeniedPath, isWithin } from '../security'
import {
  evaluateModeAction,
  type ActionEvaluationInput,
  type ActionKind
} from '../agent/governance/modePermissions'
import { isAbsolute } from 'node:path'

/* ── the tool → capability table ─────────────────────────────────────────── */

/** What each built-in tool requires. Unknown tools (MCP servers, connectors)
 *  map to 'tool.other': only agents explicitly holding that scope (such as Captain, coder, or auditor) may call them. Holding 'tool.other' does not grant fs.delete or shell.exec. */
export const CAPABILITY_BY_TOOL: Record<string, Capability> = {
  list_files: 'fs.read',
  read_file: 'fs.read',
  search_files: 'fs.read',
  read_file_chunk: 'fs.read',
  outline_symbols: 'fs.read',
  read_document: 'fs.read',
  list_archive: 'fs.read',
  extract_archive: 'fs.write',
  list_library_pages: 'fs.read',
  read_library_page: 'fs.read',
  write_file: 'fs.write',
  edit_file: 'fs.write',
  apply_changes: 'fs.write',
  apply_code_patch: 'fs.write',
  make_directory: 'fs.write',
  move_path: 'fs.write',
  delete_path: 'fs.delete',
  run_command: 'shell.exec',
  web_fetch: 'net.fetch',
  web_search: 'net.fetch',
  browser_open: 'browser.control',
  browser_click: 'browser.control',
  browser_type: 'browser.control',
  browser_select: 'browser.control',
  browser_press: 'browser.control',
  browser_scroll: 'browser.control',
  browser_extract: 'browser.control',
  browser_screenshot: 'browser.control',
  browser_back: 'browser.control',
  browser_wait: 'browser.control',
  browser_show: 'browser.control',
  stage_act: 'browser.control',
  stage_observe: 'browser.control',
  stage_extract: 'browser.control',
  stage_navigate: 'browser.control',
  create_document: 'document.create',
  create_spreadsheet: 'document.create',
  create_presentation: 'document.create',
  create_pdf: 'document.create',
  convert_document: 'document.create',
  /* studio_commands spawns an external CLI too (to read its command
   * registry); it is not a filesystem read. Classifying it as shell.exec is
   * the truthful scope, and capabilityForTool() derives the same from its
   * 'execute' side effect. */
  studio_commands: 'shell.exec',
  studio_run: 'studio.run',
  studio_stage_scene: 'studio.run',
  studio_compose_image: 'studio.run',
  studio_spreadsheet_op: 'studio.run',
  studio_design_vector: 'studio.run',
  studio_sequence_video: 'studio.run',
  studio_mix_audio: 'studio.run',
  studio_draft_cad: 'studio.run',
  studio_manipulate_pdf: 'studio.run',
  remember: 'memory.write',
  recall_memory: 'memory.read',
  update_plan: 'tool.other',
  read_skill: 'tool.other'
}

/** The capability an action requires. The caller may override the table.
 *
 *  UNMAPPED TOOLS NO LONGER COLLAPSE TO `tool.other` FOR EFFECTFUL WORK.
 *  `tool.other` is held by the Captain, so an unmapped MCP or connector tool
 *  that declares `sideEffect: 'write'` used to pass the
 *  capability rule unconditionally — and because `irreversibleEffectOf` and
 *  `sensitiveLocationRule` key off capability, it escaped both the
 *  irreversibility rule and the protected-location rule. It could therefore run
 *  unsteered in `auto` and Full access.
 *
 *  The effect is now the capability: an unmapped writer requires `fs.write`, an
 *  unmapped network call requires `net.fetch`, an unmapped executor requires
 *  `shell.exec`. A pure read still maps to `tool.other`, so read-only MCP
 *  servers keep working untouched. */
export function capabilityForTool(
  tool: string,
  sideEffect: GovernanceRequest['sideEffect']
): Capability {
  if (sideEffect === 'execute') return 'shell.exec'
  const mapped = CAPABILITY_BY_TOOL[tool]
  if (mapped) return mapped
  switch (sideEffect) {
    case 'write':
      return 'fs.write'
    case 'network':
      return 'net.fetch'
    case 'read':
    case 'none':
      return 'tool.other'
    default:
      return 'tool.other'
  }
}

/* ── the irreversible class ──────────────────────────────────────────────── */

/** The built-in tools whose effect no one can put back. Same shape as
 *  CAPABILITY_BY_TOOL: the gate keeps its own answer, because a tool that
 *  wanted to run unattended under Full access could simply decline to declare
 *  it. Where a tool file also declares a class, the two agree by construction
 *  and the declaration is used for the per-call case; see irreversibleEffectOf. */
export const IRREVERSIBLE_BY_TOOL: Record<string, IrreversibleEffect> = {
  /* Deletes a file or folder. The tool's own copy says it cannot be undone, and
   * the snapshot guard only helps when it could read the original first. */
  delete_path: 'destructive',
  /* Upsert: saving over an existing site login replaces a password the agent
   * never held and cannot recover. The vault is the only copy of that secret. */
  vault_save_login: 'destructive',
  /* Submitting an ERP document posts it into the company's live ledger: other
   * people see it, and a submitted document is cancelled rather than edited. */
  erpnext_submit_doc: 'send',
  /* A cryptographically signed claim attributed to this agent, minted to be
   * shared. A retraction is a second record, never the disappearance of the
   * first one. */
  rsirals_publish_claim: 'publish'
}

/** What each class means in the words a person reads in an approval card. The
 *  rule's reason is a sentence, not a category name. */
export const IRREVERSIBLE_PLAIN_WORDS: Record<IrreversibleEffect, string> = {
  destructive: 'deletes or overwrites something for good',
  send: 'sends something out to another person or system',
  publish: 'publishes something where others can see and copy it',
  spend: 'spends money, credit or quota'
}

/** The class this action is judged in, or null when it is reversible.
 *  A caller that knows better than the table may say so on the request; the
 *  table covers the built-ins so a silent caller is still classified. A
 *  delete-scoped capability is destructive whatever the tool is called, because
 *  that scope exists precisely to remove things. */
export function irreversibleEffectOf(request: GovernanceRequest): IrreversibleEffect | null {
  if (isIrreversibleEffect(request.irreversible)) return request.irreversible
  const fromTable = IRREVERSIBLE_BY_TOOL[request.tool]
  if (fromTable) return fromTable
  const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  return capability === 'fs.delete' ? 'destructive' : null
}

/* ── what each mode grants ───────────────────────────────────────────────── */

/** `skip` is the mode the composer sells as "Full access". Named here once so
 *  no rule has to compare against a string it has to guess the meaning of. */
export function isFullAccessMode(mode: PermissionMode | undefined): boolean {
  return mode === 'skip'
}

/** A quiet read: the action changes nothing the person could notice as a
 *  difference. Plan mode lets these through; Ask-every-time mode does not count
 *  a network call as quiet, because "ask every time" was chosen by someone who
 *  wants to know when the agent reaches outside. */
function isQuietRead(request: GovernanceRequest, mode: PermissionMode | undefined): boolean {
  if (request.sideEffect === 'none' || request.sideEffect === 'read') return true
  return request.sideEffect === 'network' && mode === 'plan' && request.risk === 'low'
}

/* ── the rule engine ─────────────────────────────────────────────────────── */

export interface PolicyVerdict {
  decision: GovernanceDecisionKind
  /** Machine-readable rule id — this is what lands in the audit record. */
  rule: string
  /** Human-readable reason — this is what the user reads. */
  reason: string
}

export interface PolicyContext {
  /** The resolved agent identity, or null when the agent is unknown. */
  identity: AgentIdentity | null
  trust: TrustView
  killEngaged: boolean
}

export interface PolicyEvaluation {
  request: GovernanceRequest
  context: PolicyContext
}

export type PolicyRule = (evaluation: PolicyEvaluation) => PolicyVerdict | null

function verdict(decision: GovernanceDecisionKind, rule: string, reason: string): PolicyVerdict {
  return { decision, rule, reason }
}

/** Rule 1 — the kill switch. When engaged, nothing runs, for anyone. */
export const killSwitchRule: PolicyRule = ({ context }) =>
  context.killEngaged
    ? verdict('deny', 'nomos-kill-switch', 'the emergency kill switch is engaged — every action is refused until it is released')
    : null

/** Rule 2 — identity. Unknown, revoked or principal-less agents are denied. */
export const identityRule: PolicyRule = ({ request, context }) => {
  const identity = context.identity
  if (!identity) {
    return verdict('deny', 'nomos-identity-unknown', `agent "${request.ids.agentId}" has no registered identity — it cannot act`)
  }
  if (identity.status === 'revoked') {
    return verdict(
      'deny',
      'nomos-identity-revoked',
      `agent "${identity.displayName}" was revoked${identity.revokedReason ? ` (${identity.revokedReason})` : ''} — it cannot act`
    )
  }
  return null
}

/** Rule 3 — capability scope. The action's capability must be granted. */
export const capabilityRule: PolicyRule = ({ request, context }) => {
  const identity = context.identity
  if (!identity) return null // the identity rule already denied
  const required =
    request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  if (!identity.scopes.includes(required)) {
    return verdict(
      'deny',
      'nomos-capability-not-granted',
      `agent "${identity.displayName}" does not hold the "${required}" capability that "${request.tool}" requires`
    )
  }
  return null
}

/** Rule 4 — locations the agent may never write or delete, whatever it was
 *  granted. A folder grant is permission to work somewhere, never permission
 *  to reach credentials or the operating system's installation. */
const REQUEST_PATH_KEYS = [
  'path',
  'paths',
  'target',
  'targets',
  'to',
  'from',
  'destination',
  'folder',
  'cwd'
] as const

function requestPaths(args: Record<string, unknown>): string[] {
  const out: string[] = []
  for (const key of REQUEST_PATH_KEYS) {
    const value = args[key]
    if (typeof value === 'string') out.push(value)
    else if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'string') out.push(item)
    }
  }
  return out
}

/* ── Role-based governance contracts ───────────────────────────────────── */

export interface PolicyTool {
  name: string
  sideEffect: 'none' | 'read' | 'write' | 'execute' | 'network'
  risk: 'low' | 'medium' | 'high'
}

export interface PolicyDecision {
  allowed: boolean
  role: AgentRole
  reason: string
  capability?: AgentCapability
}

const ROLE_RISK_RANK: Record<AgentRiskCeiling, number> = { low: 0, medium: 1, high: 2 }

const ROLE_PRESETS: Record<
  Exclude<AgentRole, 'custom'>,
  { capabilities: ReadonlySet<AgentCapability>; maxRisk: AgentRiskCeiling }
> = {
  executor: {
    capabilities: new Set(['read', 'write', 'execute', 'network', 'delegate']),
    maxRisk: 'high'
  },
  researcher: {
    capabilities: new Set(['read', 'network', 'delegate']),
    maxRisk: 'medium'
  },
  viewer: {
    capabilities: new Set(['read']),
    maxRisk: 'low'
  }
}

export function resolveTaskRole(
  assigned: AgentRole | undefined,
  settings?: GovernanceSettings
): AgentRole {
  return assigned ?? settings?.defaultRole ?? 'executor'
}

function matchesAny(patterns: readonly string[], value: string): boolean {
  /* `*` any run, `?` one character, everything else literal, case-insensitive
   * for tool names. A blank entry is not a rule and matches nothing. */
  return globAny(patterns, value)
}

function requiredRoleCapability(tool: PolicyTool): AgentCapability | null {
  return tool.sideEffect === 'none' ? null : tool.sideEffect
}

export function authorizeToolWithNomos(
  assignedRole: AgentRole | undefined,
  settings: GovernanceSettings,
  tool: PolicyTool
): PolicyDecision {
  const role = resolveTaskRole(assignedRole, settings)
  const profile =
    role === 'custom'
      ? {
          capabilities: new Set(settings.custom.capabilities),
          maxRisk: settings.custom.maxRisk
        }
      : ROLE_PRESETS[role]

  if (role === 'custom' && matchesAny(settings.custom.toolDenylist, tool.name)) {
    return {
      allowed: false,
      role,
      reason: `The Custom role explicitly denies ${tool.name}.`
    }
  }
  if (
    role === 'custom' &&
    settings.custom.toolAllowlist.length > 0 &&
    !matchesAny(settings.custom.toolAllowlist, tool.name)
  ) {
    return {
      allowed: false,
      role,
      reason: `${tool.name} is not in the Custom role's tool allowlist.`
    }
  }

  const capability = requiredRoleCapability(tool)
  if (capability && !profile.capabilities.has(capability)) {
    return {
      allowed: false,
      role,
      capability,
      reason: `${role === 'custom' ? 'Custom' : role[0].toUpperCase() + role.slice(1)} does not grant the ${capability} capability required by ${tool.name}.`
    }
  }
  if (ROLE_RISK_RANK[tool.risk] > ROLE_RISK_RANK[profile.maxRisk]) {
    return {
      allowed: false,
      role,
      capability: capability ?? undefined,
      reason: `${tool.name} is ${tool.risk} risk, above the ${profile.maxRisk}-risk ceiling for this role.`
    }
  }
  return {
    allowed: true,
    role,
    capability: capability ?? undefined,
    reason: `${role === 'custom' ? 'Custom' : role[0].toUpperCase() + role.slice(1)} grants this action.`
  }
}

export function permittedToolsWithNomos<T extends PolicyTool>(
  assignedRole: AgentRole | undefined,
  settings: GovernanceSettings,
  tools: readonly T[]
): T[] {
  return tools.filter((tool) => authorizeToolWithNomos(assignedRole, settings, tool).allowed)
}

/** Rule 4b — Role-based governance enforcement. */
export const roleGovernanceRule: PolicyRule = ({ request }) => {
  if (!request.agentRole && !request.governanceSettings) return null
  const tool: PolicyTool = {
    name: request.tool,
    sideEffect: request.sideEffect,
    risk: request.risk
  }
  const settings = request.governanceSettings ?? {
    defaultRole: request.agentRole ?? 'executor',
    custom: {
      capabilities: ['read', 'write', 'execute', 'network', 'delegate'],
      maxRisk: 'high',
      toolAllowlist: [],
      toolDenylist: []
    },
    dlp: { mode: 'off', categories: [] }
  }
  const decision = authorizeToolWithNomos(request.agentRole, settings, tool)
  if (!decision.allowed) {
    return verdict('deny', 'nomos-role-policy', decision.reason)
  }
  return null
}

export const sensitiveLocationRule: PolicyRule = ({ request }) => {
  const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  if (capability !== 'fs.write' && capability !== 'fs.delete') return null
  const mode = capability === 'fs.delete' ? 'delete' : 'write'
  for (const candidate of requestPaths(request.args)) {
    if (!isAbsolute(candidate)) continue
    const reason = isDeniedPath(candidate, mode)
    if (reason) {
      return verdict(
        'deny',
        'nomos-sensitive-location',
        `"${request.tool}" targets a protected location: ${reason}`
      )
    }
  }
  return null
}

/* ── mode-permission invariants ─────────────────────────────────────────── */

/**
 * Extra request fields the mode-permission rule understands. They are
 * declared here, beside the rule that reads them, instead of widening the
 * core request type: a caller that KNOWS an action's origin, or that an
 * action edits the permission configuration itself, attaches them
 * structurally (`{ ...request, provenance: 'untrusted' }`). Every caller
 * that does not know them is unchanged, and the rule abstains for it.
 */
export interface ModePermissionRequestFields {
  /** Where the instruction behind this call came from. Accepts this app's
   *  taint vocabulary as well as plain words (USER_TRUSTED, LOCAL_PRIVATE,
   *  UNTRUSTED_WEB ... map onto user/local/untrusted). Absent or empty means
   *  "not known to be untrusted"; an origin label we do not recognize is
   *  treated as untrusted, because an unknown label is no reason to trust. */
  provenance?: string
  /** The action class, when the caller knows it better than the derivation. */
  actionKind?: ActionKind
}

export type ModeGovernedRequest = GovernanceRequest & ModePermissionRequestFields

/** Tools whose purpose is editing the permission configuration the runtime
 *  itself obeys. They are judged as `config_permission`, which the invariant
 *  refuses in every mode. Deliberately narrow: `agent_authority` also
 *  ENGAGES the kill switch and lists approvals, so it must stay reachable,
 *  and the permission rules a person writes live behind the human IPC
 *  surface, not an agent tool. */
const PERMISSION_CONFIG_TOOLS: ReadonlySet<string> = new Set(['rook_permission_mode'])

/** Capabilities whose actions change something, whatever side effect the
 *  tool declared. Used to widen the class, never to narrow it. */
const MUTATING_CAPABILITIES: ReadonlySet<Capability> = new Set([
  'fs.write',
  'fs.delete',
  'document.create',
  'studio.run',
  'memory.write'
])

function isPermissionConfigRequest(request: ModeGovernedRequest): boolean {
  if (request.actionKind === 'config_permission') return true
  if (!PERMISSION_CONFIG_TOOLS.has(request.tool)) return false
  /* The query form (no mode argument) inspects the regime; only setting it
   * is an edit of permission configuration. */
  return request.args.mode !== undefined
}

/** The action class of a Nomos request, in the mode-permission vocabulary. */
function actionKindOf(request: ModeGovernedRequest): ActionKind {
  if (request.actionKind) return request.actionKind
  if (isPermissionConfigRequest(request)) return 'config_permission'
  const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  if (request.sideEffect === 'execute' || capability === 'shell.exec') return 'exec'
  if (request.sideEffect === 'network' || capability === 'net.fetch' || capability === 'browser.control') {
    return 'network'
  }
  if (request.sideEffect === 'write' || MUTATING_CAPABILITIES.has(capability)) return 'write'
  return 'read'
}

/** Normalize a provenance label to the three words the invariant knows. */
function provenanceOf(request: ModeGovernedRequest): 'user' | 'local' | 'untrusted' | undefined {
  const raw = request.provenance
  if (typeof raw !== 'string' || raw.length === 0) return undefined
  const label = raw.toLowerCase()
  if (label === 'untrusted' || label.startsWith('untrusted_') || label.startsWith('untrusted-')) {
    return 'untrusted'
  }
  if (label === 'local' || label.startsWith('local_') || label.startsWith('local-')) return 'local'
  if (label === 'user' || label.startsWith('user_') || label.startsWith('user-')) return 'user'
  /* Fail closed: an origin label this rule does not understand is treated as
   * untrusted rather than silently promoted to the person's own authority. */
  return 'untrusted'
}

/**
 * Rule 4c - the mode-permission invariants, enforced on the one path every
 * action crosses.
 *
 * WHY THIS RULE EXISTS. The permission-mode evaluator (agent/governance/
 * modePermissions.ts) states two invariants the mode ladder may never
 * overrule: the agent runtime can never edit the permission configuration,
 * and content of untrusted origin can never trigger a mutating, network or
 * shell action. They used to live only in that module, with no caller, so the
 * gate never saw them. This rule is the caller: it derives the action class
 * from the request (or takes the caller's word for it), normalizes the
 * provenance label, and asks the evaluator. Only a DENY is adopted - an allow
 * or an ask abstains so every rule that already speaks keeps speaking.
 *
 * The preset passed is Full access on purpose: the two invariants are checked
 * BEFORE the preset ladder, and passing the most permissive preset guarantees
 * this rule can never manufacture a mode-flavoured denial that Nomos's own
 * rules already own (Plan mode has its rule, Manual has its, the capability
 * matrix has its). The workspace jail is not passed either - the request's
 * roots are the tool layer's containment, and re-judging them here would
 * change existing behaviour rather than add a denial.
 *
 * FAIL-CLOSED. If the evaluator throws, `evaluatePolicy` turns that into a
 * DENY naming the failure; this rule cannot turn it into an allow.
 */
export const modePermissionRule: PolicyRule = ({ request }) => {
  const modeRequest = request as ModeGovernedRequest
  const evaluation: ActionEvaluationInput = {
    preset: 'full_autonomy',
    engineId: 'work',
    actionKind: actionKindOf(modeRequest),
    toolName: request.tool,
    provenance: provenanceOf(modeRequest)
  }
  const result = evaluateModeAction(evaluation)
  if (result.verdict !== 'deny') return null
  return verdict('deny', 'nomos-mode-permission-invariant', result.reason)
}

/* ── adopted behavioural policies ────────────────────────────────────────── */

/** The scope a binding policy was authored for. `global` applies everywhere;
 *  `personal` and `work` are the isolated vaults and never cross: a personal
 *  policy is not even consulted while the process acts in work. */
export type AdoptedPolicyScope = 'global' | 'personal' | 'work'

/** The rule kind of a binding policy, mirroring the evidence registry
 *  (src/main/evidence/types.ts). */
export type AdoptedPolicyKind = 'product' | 'behavioural' | 'prohibited' | 'safety'

/** An explicit, machine-readable applicability clause, parsed from a policy
 *  statement by evidence/policyAdapter.ts. */
export interface AdoptedPolicyDenyCondition {
  /** Tool-name globs (the glob.ts syntax: `*`, `?`). */
  tools?: readonly string[]
  /** Capabilities the action requires. */
  capabilities?: readonly Capability[]
}

/** One reviewed policy, shaped for enforcement. Built by
 *  evidence/policyAdapter.ts from an approved PolicyRecord - never from raw
 *  research. */
export interface AdoptedPolicy {
  id: string
  scope: AdoptedPolicyScope
  rule: AdoptedPolicyKind
  statement: string
  /** Higher speaks first when several policies match; equal ties are refused
   *  by the adapter. */
  precedence: number
  /** The approved principles this policy was promoted from. */
  principleIds: readonly string[]
  /** The explicit deny clause, when the statement carries one. */
  deny?: AdoptedPolicyDenyCondition
}

/** Where the process's adopted policies come from. `policies` may throw when
 *  the registry cannot be read; the rule then fails closed. */
export interface AdoptedPolicySource {
  policies: () => readonly AdoptedPolicy[]
  /** The vault this process acts in. Personal and work policies never cross;
   *  when absent only `global` policies are consulted. */
  scope?: 'personal' | 'work'
}

let adoptedPolicySource: AdoptedPolicySource | null = null

/** Install (or clear) the process-wide adopted-policy source. Returns a
 *  restore function, the same seam style as the kill-switch anchor. */
export function setAdoptedPolicySource(source: AdoptedPolicySource | null): () => void {
  const previous = adoptedPolicySource
  adoptedPolicySource = source
  return () => {
    adoptedPolicySource = previous
  }
}

/** Does this policy's vault scope cover the active one? `global` always does;
 *  a personal/work policy only in its own vault, never in an unknown one. */
export function adoptedPolicyInScope(
  policy: AdoptedPolicy,
  scope: 'personal' | 'work' | undefined
): boolean {
  if (policy.scope === 'global') return true
  return scope !== undefined && policy.scope === scope
}

/** Does the request fall under this policy? A deny clause matches by tool glob
 *  or by capability. Without a clause a prohibited/safety policy is an
 *  absolute prohibition, while a behavioural/product policy is context only
 *  and never blocks. */
export function adoptedPolicyMatches(policy: AdoptedPolicy, request: GovernanceRequest): boolean {
  const condition = policy.deny
  if (!condition) return policy.rule === 'prohibited' || policy.rule === 'safety'
  if (condition.tools?.length && globAny(condition.tools, request.tool)) return true
  if (!condition.capabilities?.length) return false
  const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  return condition.capabilities.includes(capability)
}

/** The one verdict an adopted policy can produce. Deny-only by construction:
 *  a policy that allowed or steered could weaken a standing rule, so no code
 *  path returns anything else. */
export function adoptedPolicyVerdict(policy: AdoptedPolicy): PolicyVerdict {
  return verdict(
    'deny',
    'nomos-adopted-policy',
    `adopted policy ${policy.id} (${policy.rule}, precedence ${policy.precedence}) forbids this action: ${policy.statement}`
  )
}

/**
 * Rule 4d - adopted behavioural policies, enforced in code.
 *
 * The evidence runtime turns reviewed research into PolicyRecords; this rule is
 * where an adopted record becomes binding. It sits after the standing hard
 * rules (a kill switch or capability denial keeps its own reason) and before
 * every rule that can allow or steer, so a policy denial is never softened by a
 * permission mode - Full access included. It can only ever return DENY or
 * abstain, so installing it never weakens a rule that already speaks.
 *
 * NOT EVERY POLICY BLOCKS. A prohibited or safety policy is binding. A
 * behavioural or product policy is context for the prompt unless it carries an
 * explicit deny clause; it never manufactures a denial out of prose.
 *
 * FAIL-CLOSED. If the source is installed but cannot be read (it throws, or
 * hands back no list), the binding half cannot be ruled out, so the action is
 * refused with `nomos-adopted-policy-unavailable`. An EMPTY registry is not a
 * failure: it abstains and every existing verdict stands.
 */
export function createAdoptedPolicyRule(
  getSource: () => AdoptedPolicySource | null = () => adoptedPolicySource
): PolicyRule {
  return ({ request }) => {
    try {
      const source = getSource()
      if (!source) return null
      const policies = source.policies()
      if (!Array.isArray(policies)) throw new Error('the adopted-policy source returned no policy list')
      const applicable = policies
        .filter((policy) => adoptedPolicyInScope(policy, source.scope))
        .sort((a, b) => b.precedence - a.precedence || a.id.localeCompare(b.id))
      for (const policy of applicable) {
        if (adoptedPolicyMatches(policy, request)) return adoptedPolicyVerdict(policy)
      }
      return null
    } catch (error) {
      return verdict(
        'deny',
        'nomos-adopted-policy-unavailable',
        `the adopted policy registry could not be read (${error instanceof Error ? error.message : String(error)}) - a prohibited or safety policy may apply, so the action is refused until it can be checked`
      )
    }
  }
}

/** The process-wide instance. It is in DEFAULT_RULES after the standing hard
 *  rules and abstains while no source is installed, so DEFAULT_RULES decides
 *  exactly as it did before any policy was adopted. */
export const adoptedPolicyRule: PolicyRule = createAdoptedPolicyRule()

/** Rule 5 — Plan mode denies rather than asks, and it names the work it wants
 *  instead. A task the user set to plan has said "decide nothing yet", so
 *  offering an approve button on the way to the plan would undo that. Quiet
 *  reads and plain browsing pass; anything that changes the machine, a page or
 *  an outside system does not, and neither does anything in the irreversible
 *  class — a plan-mode action cannot be undone later, because it never runs.
 *  The positive duty is in the reason: Plan mode is not "no", it is "answer with
 *  a plan", and `update_plan` is the tool that puts it in front of the user. */
export const planModeRule: PolicyRule = ({ request }) => {
  if (request.permissionMode !== 'plan') return null
  if (isQuietRead(request, 'plan') && request.approval !== 'always' && !irreversibleEffectOf(request)) {
    return null
  }
  return verdict(
    'deny',
    'nomos-plan-mode-is-read-only',
    `"${request.tool}" changes something, and this task is in Plan mode, which changes nothing. Do not offer to try anyway: answer with the plan itself — call update_plan with the ordered steps, naming for each the files and commands it touches and the open questions the user must settle — then say plainly that switching the mode lets you carry it out.`
  )
}

/** Rule 6 — the irreversible class: delete, send, publish, spend. This is the
 *  one approval a Full-access task does not switch off, because the cost of
 *  getting it wrong is paid after the fact. It speaks before the risk rule so
 *  the person reads "this deletes files for good", not a category name. */
export const irreversibleActionRule: PolicyRule = ({ request }) => {
  const effect = irreversibleEffectOf(request)
  if (!effect) return null
  return verdict(
    'steer',
    'nomos-irreversible-action',
    `"${request.tool}" ${IRREVERSIBLE_PLAIN_WORDS[effect]} — the four things that cannot be put back (delete, send, publish, spend) are asked of a person in every permission mode, Full access included`
  )
}

/** Rule 7 — high risk asks a human, in every mode except the one whose name
 *  says otherwise.
 *
 *  WHY THE MODE NOW MATTERS HERE. `risk` is a coarse stamp for "likely to go
 *  wrong", and it was overriding the mode for actions that are plainly put
 *  back: a rename inside a granted folder, a click in a browser tab, a rendered
 *  image. The originals are snapshotted before those tools touch them, so a
 *  Full-access task that stopped for every high stamp was a task that never got
 *  finished unattended while its label promised it would. Outside Full access —
 *  including a caller that named no mode at all, like the mission runner — high
 *  risk still asks, and inside Full access anything genuinely irreversible was
 *  already caught by Rule 6. */
export const highRiskRule: PolicyRule = ({ request }) => {
  if (request.risk !== 'high') return null
  if (isFullAccessMode(request.permissionMode)) return null
  return verdict(
    'steer',
    'nomos-high-risk-requires-human',
    `"${request.tool}" is a high-risk action — it runs only with a human's approval, whatever the agent's trust score. Switch this task to Full access to let reversible high-risk steps through`
  )
}

/** Rule 8 — a shell command is approved one at a time, in every permission
 *  mode, Full access included.
 *
 *  THIS IS THE ONE PLACE WHERE "FULL ACCESS" IS NOT LITERAL, ON PURPOSE. A
 *  command here runs through cmd.exe with the person's own privileges, and the
 *  only thing standing between the agent and the disk is a pattern list that its
 *  own file header calls "defence in depth, not a security boundary" — it can be
 *  evaded. A useful standing shell would have to allow the project's own
 *  toolchain (npm, npx, python, a repo's scripts), and any of those runs
 *  arbitrary code that can delete, send or install, so no allowlist over the
 *  words makes a command provably safe. Rather than sell a false promise, the
 *  mode keeps its name for everything the gate can reason about and this stays a
 *  per-command ask. */
export const shellApprovalRule: PolicyRule = ({ request }) => {
  const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
  if (capability !== 'shell.exec') return null
  return verdict(
    'steer',
    'nomos-shell-requires-human',
    `"${request.tool}" runs a command on this machine, as you, with your own permissions — a person approves each command, in every permission mode including Full access`
  )
}

/** Rule 9 — the tool's own always-approval contract.
 *
 *  HONOURED IN EVERY MODE, FULL ACCESS INCLUDED. `approval: 'always'` is not the
 *  gate being nervous about an action; it is the tool promising the person that
 *  they will see it — `review_library_page` returns the human's verdict as its
 *  own result, and `marketspace_apply` overwrites only what a person just agreed
 *  to overwrite. Running those silently would break what the tool is for, not
 *  merely skip a formality, so a mode cannot waive it. Anything genuinely
 *  irreversible that declares `always` is already named by Rule 6. */
export const alwaysApprovalRule: PolicyRule = ({ request }) =>
  request.approval === 'always'
    ? verdict('steer', 'nomos-tool-requires-approval', `"${request.tool}" always requires approval before it runs`)
    : null

/** Rule 9b - the capability matrix: what the mode (plus Advanced permissions)
 *  permits per capability, enforced underneath the mode's promise.
 *
 *  A `block` is never lifted by a mode. An `ask` becomes a person's approval,
 *  except in Manual mode where Rule 10 already asks in its own words. An
 *  `allow` settles the call before the mode-flavoured ask rules, but it still
 *  cannot settle: a tool's own always-approval contract (Rule 9, earlier), a
 *  measured low trust (Rule 11), a high-risk action outside Full access
 *  (Rule 7), a command that can destroy the machine (the ruin guard below), or
 *  a command whose working directory leaves the task's granted folders. */
const RUINOUS_COMMAND_RE =
  /\b(format\s+[a-z]:|diskpart|rm\s+-rf\s+[/\\](\s|$)|\bdel\s+\/[sqf]\b|shutdown\b|taskkill\s+\/f\s+\/im\s+(explorer|winlogon|csrss|lsass)|cipher\s+\/w|bcdedit|reg\s+delete\s+hklm)/i

export const capabilityPolicyRule: PolicyRule = ({ request, context }) => {
  const mode = request.permissionMode
  if (mode === 'plan') return null // Rule 5 is the read-only law
  const capability: AutonomyCapability = autonomyCapabilityOf(request.tool, request.sideEffect)
  const setting = resolveCapabilitySetting(
    mode,
    capability,
    request.governanceSettings?.capabilityOverrides
  )

  if (setting === 'block') {
    return verdict(
      'deny',
      'nomos-capability-blocked',
      `"${request.tool}" needs the "${capability}" capability, which Advanced permissions blocks - a mode never lifts a block. Change it in Settings > Policies if this should run.`
    )
  }

  if (setting === 'ask') {
    if (mode === 'manual' || mode === undefined) return null // Rule 10 (or the default) already decides
    return verdict(
      'steer',
      'nomos-capability-asks',
      `"${request.tool}" needs the "${capability}" capability, which is set to Ask in this mode - approve it, or change it under Advanced permissions.`
    )
  }

  /* allow */
  if (context.trust.band === 'low') return null // Rule 11 still speaks for measured low trust
  if (request.approval === 'always') return null // Rule 9 is the tool's own contract
  if (capability === 'read-files') return null // reads are never what needs settling
  if (request.risk === 'high' && !isFullAccessMode(mode)) return null // Rule 7 decides
  /* NOTE: the irreversible (Rule 6) / shell.exec (Rule 8) abstentions sit
   * at the END of the allow branch below, after the terminal ruin-guard and
   * outside-workspace steers — those two reasons are more specific than the
   * generic shell ask, so they keep speaking first. */

  if (capability === 'terminal') {
    const command = typeof request.args.command === 'string' ? request.args.command : ''
    if (RUINOUS_COMMAND_RE.test(command)) {
      return verdict(
        'steer',
        'nomos-ruin-guard',
        `"${request.tool}" runs a command that can destroy this machine or this session (${command.slice(0, 120)}) - a person approves it, whatever the mode.`
      )
    }
    const cwd = typeof request.args.cwd === 'string' ? request.args.cwd : undefined
    if (
      cwd &&
      request.workspaceRoots?.length &&
      !request.workspaceRoots.some((root) => isWithin(root, cwd))
    ) {
      return verdict(
        'steer',
        'nomos-terminal-outside-workspace',
        `"${request.tool}" would run outside the folders granted to this task - approve it, or add the folder to the task first.`
      )
    }
  }

  /* Final-allow abstentions: the irreversible class (Rule 6) and
   * per-command shell approval (Rule 8) are asked in EVERY mode, Full
   * access included, but sit AFTER this rule. Settling here as `allow`
   * used to short-circuit both (a low-risk-labelled publish tool, or any
   * plain in-workspace shell command, ran unsteered in Full access).
   * Abstain so those rules speak. Block/ask above are unaffected. */
  if (irreversibleEffectOf(request)) return null
  if ((request.capability ?? capabilityForTool(request.tool, request.sideEffect)) === 'shell.exec')
    return null

  return verdict(
    'allow',
    'nomos-capability-allowed',
    `"${request.tool}" runs because the "${capability}" capability is allowed in this task's mode.`
  )
}

/** Rule 10 - Ask-every-time mode. "Manual" promised to ask for every effectful
 *  action, and it only ever asked for the ones that declared `policy`: a tool
 *  that said nothing could reach the disk unnoticed. Effect decides here, exactly
 *  as Plan mode decides by effect, and the gate's own normalisation (./gate.ts)
 *  has already widened the tool's silence into `policy` for writes and commands. */
export const manualApprovalRule: PolicyRule = ({ request }) => {
  if (request.permissionMode !== 'manual') return null
  if (isQuietRead(request, 'manual')) return null
  return verdict(
    'steer',
    'nomos-manual-mode-asks',
    `"${request.tool}" changes something, and this task asks before every change — approve it, or switch the task to Auto or Full access to stop being asked`
  )
}

/** Rule 11 — a low-trust agent is asked about policy tools whatever the mode
 *  says, because the score is measured fact about this agent's recent behaviour
 *  and the mode was chosen before it was measured. Manual mode is no longer this
 *  rule's business: Rule 10 answers it with a truer reason. */
export const policyApprovalRule: PolicyRule = ({ request, context }) => {
  if (request.approval !== 'policy') return null
  if (context.trust.band !== 'low') return null
  return verdict(
    'steer',
    'nomos-policy-approval',
    `"${request.tool}" needs approval — this agent's trust is low (${context.trust.score.toFixed(2)})`
  )
}

/** Rule 12 — Full access names its own grant.
 *
 *  It exists so the audit trail tells the truth: without it a high-risk rename
 *  that Full access let through would be journalled as "low-risk action with no
 *  approval contract", which is not why it ran. A low-trust ask (Rule 11) speaks
 *  first, so this rule never waives a measured failure. */
export const fullAccessGrantRule: PolicyRule = ({ request }) =>
  isFullAccessMode(request.permissionMode) && request.risk === 'high'
    ? verdict(
        'allow',
        'nomos-full-access-grant',
        `"${request.tool}" carries a high-risk label but is not in the irreversible class, so this task's Full access runs it without asking`
      )
    : null

/** The ordered rule set. Order is part of the policy: the kill switch and
 *  identity speak before anything else, a protected location is refused before
 *  risk or approval can soften it, and Plan mode speaks before the approval
 *  rules — a plan-mode action that reached an approval rule would be offered for
 *  approval, which is exactly what Plan mode refuses. After that the asks are
 *  ordered by how much the person needs to know: what cannot be undone (6), what
 *  is merely likely to go wrong (7), what runs code as them (8), what the tool
 *  itself promised to show them (9), and what the mode asked for (10-11).
 *  The mode-permission invariants (4c) sit right after the protected locations:
 *  a permission-config edit or an untrusted-origin mutation is refused before
 *  any approval or mode rule could soften it. Full access is honoured, not
 *  overridden, by every rule before Rule 12. */
export const DEFAULT_RULES: readonly PolicyRule[] = [
  killSwitchRule,
  identityRule,
  capabilityRule,
  sensitiveLocationRule,
  modePermissionRule,
  roleGovernanceRule,
  planModeRule,
  /* Adopted evidence policies bind after the hard rules and before anything
   * that can allow or steer. */
  adoptedPolicyRule,
  capabilityPolicyRule,
  irreversibleActionRule,
  highRiskRule,
  shellApprovalRule,
  alwaysApprovalRule,
  manualApprovalRule,
  policyApprovalRule,
  fullAccessGrantRule
]

const VALID_DECISIONS: readonly GovernanceDecisionKind[] = ['allow', 'steer', 'deny']

function isVerdict(value: unknown): value is PolicyVerdict {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    typeof v.decision === 'string' &&
    VALID_DECISIONS.includes(v.decision as GovernanceDecisionKind) &&
    typeof v.rule === 'string' &&
    v.rule.length > 0 &&
    typeof v.reason === 'string' &&
    v.reason.length > 0
  )
}

const ENGINE_FAILURE = (rule: string, reason: string): PolicyVerdict =>
  verdict('deny', rule, reason)

/** The tool name for a failure message. The fail-closed path must not throw:
 *  a hostile request object (a throwing getter) would otherwise escape the
 *  DENY it is owed, so the name is read defensively and degrades to ''. */
function safeRequestTool(request: GovernanceRequest): string {
  try {
    return typeof request.tool === 'string' ? request.tool : ''
  } catch {
    return ''
  }
}

/**
 * Evaluate one proposed action. Deterministic, total, and fail-closed:
 * every path returns a well-formed verdict, and every failure path denies.
 */
export function evaluatePolicy(
  evaluation: PolicyEvaluation,
  rules: readonly PolicyRule[] = DEFAULT_RULES
): PolicyVerdict {
  for (const rule of rules) {
    let result: PolicyVerdict | null
    try {
      result = rule(evaluation)
    } catch (error) {
      return ENGINE_FAILURE(
        'nomos-policy-engine-unavailable',
        `the policy engine failed while deciding "${safeRequestTool(evaluation.request)}" (${error instanceof Error ? error.message : String(error)}) — the action is refused, not allowed`
      )
    }
    if (result === null) continue
    if (!isVerdict(result)) {
      return ENGINE_FAILURE(
        'nomos-policy-malformed-decision',
        `the policy engine returned a malformed decision for "${safeRequestTool(evaluation.request)}" — the action is refused, not allowed`
      )
    }
    return result
  }
  /* Every rule abstained: the action passed identity and capability checks, is
   * not in the irreversible class, and asked for nothing — either because it is
   * low-risk with no approval contract, or because the mode (or the tool's own
   * `never`) said it needs none. Allow it, but name the rule that allowed it so
   * the audit trail never shows an anonymous allow. */
  return verdict(
    'allow',
    'nomos-default-allow',
    'identity and capability verified; nothing in the irreversible class, no approval contract, no rule that asks'
  )
}

/** The default decision for an action whose mode needs no approval and whose
 *  risk is low. Exported for tests and for the mission runner, which has no
 *  interactive approval surface. */
export function allowVerdict(reason = 'nomos-default-allow'): PolicyVerdict {
  return verdict('allow', reason, 'identity and capability verified; nothing in the irreversible class, no approval contract, no rule that asks')
}

/** True when the mode says the agent may act without asking for the ordinary
 *  case. It is a much narrower promise than it looks: the irreversible class,
 *  shell commands and a tool's own always-contract are asked about regardless,
 *  and low trust asks too. Callers use it to decide whether to WAIT for a human
 *  at all (a mission runner has no approval surface, so a steer there parks the
 *  step rather than prompting). `skip` is the composer's "Full access". */
export function permissionModeAllowsAuto(mode: PermissionMode | undefined): boolean {
  return mode === 'auto' || mode === 'skip'
}
