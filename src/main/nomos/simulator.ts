/**
 * The policy simulator — test a governance change against recorded history
 * before publishing it.
 *
 * WHY THIS EXISTS. Nomos decides every action through an ordered rule set, and
 * today the only way to find out what a changed rule set does is to run the app
 * and watch. This module gives governance a test-before-publish door: take the
 * actions the profile already recorded, replay each one through the standing
 * rules and through the candidate, and report what WOULD have happened — plus
 * the specific actions whose verdict moves.
 *
 * WHAT IS HONEST ABOUT IT. The journals store an arguments digest, never the
 * arguments, so a replay cannot re-judge the rules that read a path
 * (`sensitiveLocationRule`) and cannot re-judge a tool the caller did not
 * profile. Those records are marked `profiled: false` and judged fail-closed
 * (risk high, approval policy) rather than guessed at, and the summary reports
 * how many reconstructed verdicts disagree with what the journal says actually
 * happened. Numbers out of this module are counts of lines read, nothing more.
 *
 * NOTHING HERE EXECUTES. `evaluatePolicy` is a pure function of (request,
 * context); no `effect` callback exists in this file's types, so there is no
 * way for a replay to touch the machine.
 */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { IdentityRegistry } from './identity'
import { TrustEngine } from './trust'
import {
  DEFAULT_RULES,
  IRREVERSIBLE_BY_TOOL,
  capabilityForTool,
  evaluatePolicy,
  type PolicyRule
} from './policy'
import { GovernanceJournal, governanceJournalPath, type JournalLine } from './journal'
import { LOCAL_PRINCIPAL_ID } from './index'
import type {
  Capability,
  GovernanceDecisionKind,
  GovernanceRecord,
  GovernanceRequest,
  IrreversibleEffect,
  PermissionMode
} from './types'

/** How many journal lines one replay reads. Bounded because the file grows for
 *  the life of the profile; a simulator that swallows the machine's memory is
 *  not a governance tool. The oldest lines are the ones dropped. */
export const DEFAULT_RECORDED_ACTION_LIMIT = 20_000

/** What the simulator needs to judge a recorded action that named no mode. */
export const DEFAULT_ACTIVE_PERMISSION_MODE: PermissionMode = 'auto'

export interface ToolProfile {
  sideEffect: GovernanceRequest['sideEffect']
  risk: GovernanceRequest['risk']
  approval: GovernanceRequest['approval']
  capability?: Capability
  irreversible?: IrreversibleEffect
}

export interface RecordedAction {
  actionId: string
  agentId: string
  tool: string
  timestamp: string
  /** Which journal the line came from, so a report can say what it read. */
  source: 'action-journal' | 'governance-journal'
  /** The gateway journal's own status for the action, when it has one. */
  recordedStatus?: 'allowed' | 'denied' | 'executed' | 'failed' | 'observed'
  /** The decision the standing rules reached at the time, when recorded. */
  recordedDecision?: GovernanceDecisionKind
  recordedRule?: string
  recordedOutcome?: GovernanceRecord['outcome']
  /** The scope the recorded action was judged against, when the journal has it. */
  capability?: Capability
  irreversible?: IrreversibleEffect | null
  detail?: string
  /** Never the real arguments: the journal stores a digest of them. */
  args: Record<string, unknown>
  argsRecoverable: boolean
}

/** The scope→effect derivation, used only when the journal recorded a scope and
 *  not an effect. `tool.other` deliberately reads as a write: an unmapped tool
 *  is not a known-safe one. */
const SIDE_EFFECT_BY_CAPABILITY: Record<Capability, GovernanceRequest['sideEffect']> = {
  'fs.read': 'read',
  'fs.write': 'write',
  'fs.delete': 'write',
  'shell.exec': 'execute',
  'net.fetch': 'network',
  'browser.control': 'write',
  'document.create': 'write',
  'studio.run': 'execute',
  'mission.dispatch': 'network',
  'memory.read': 'read',
  'memory.write': 'write',
  'tool.other': 'write'
}

/** The same default an `AgentTool` gets when it declares nothing (see
 *  `defaultRisk` in agent/tools/types.ts), so a replay does not invent a risk
 *  label the app would not have used. */
function riskForSideEffect(sideEffect: GovernanceRequest['sideEffect']): GovernanceRequest['risk'] {
  if (sideEffect === 'none' || sideEffect === 'read') return 'low'
  if (sideEffect === 'write' || sideEffect === 'network') return 'medium'
  return 'high'
}

function approvalForSideEffect(sideEffect: GovernanceRequest['sideEffect']): GovernanceRequest['approval'] {
  return sideEffect === 'read' || sideEffect === 'none' ? 'never' : 'policy'
}

/**
 * Read one journal file into replayable records. Accepts both shapes because the
 * app keeps two histories: the gateway's action journal (`action-journal.jsonl`)
 * and nomos' decision journal (`nomos/governance.jsonl`). A torn line is skipped
 * the same way the journal reader skips it; an annotation folds into the action
 * it names rather than becoming a verdict of its own.
 */
export async function readRecordedActions(
  file: string,
  options: { limit?: number } = {}
): Promise<RecordedAction[]> {
  const limit = options.limit ?? DEFAULT_RECORDED_ACTION_LIMIT
  const out: RecordedAction[] = []
  let text: string
  try {
    text = await fs.readFile(file, 'utf8')
  } catch {
    return out
  }

  const annotations = new Map<string, { approvedBy?: string; outcome?: GovernanceRecord['outcome'] }>()
  const decisions: Record<string, unknown>[] = []
  const plain: Record<string, unknown>[] = []
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    const line = parsed as Record<string, unknown>
    if (line.kind === 'annotation') {
      const actionId = typeof line.actionId === 'string' ? line.actionId : ''
      if (actionId) {
        annotations.set(actionId, {
          approvedBy: typeof line.approvedBy === 'string' ? line.approvedBy : undefined,
          outcome: line.outcome as GovernanceRecord['outcome'] | undefined
        })
      }
      continue
    }
    if (line.kind === 'decision') {
      decisions.push(line)
      continue
    }
    /* The gateway journal's shape: tool + argsDigest + status, no `kind`. */
    if (typeof line.tool === 'string' && typeof line.agentId === 'string') plain.push(line)
  }

  for (const line of plain) {
    out.push({
      actionId: String(line.actionId ?? ''),
      agentId: String(line.agentId ?? ''),
      tool: String(line.tool ?? ''),
      timestamp: String(line.timestamp ?? ''),
      source: 'action-journal',
      recordedStatus: line.status as RecordedAction['recordedStatus'],
      args: {},
      argsRecoverable: false
    })
  }
  for (const line of decisions) {
    const actionId = String(line.actionId ?? '')
    const annotation = annotations.get(actionId)
    out.push({
      actionId,
      agentId: String(line.agentId ?? ''),
      tool: String(line.tool ?? ''),
      timestamp: String(line.ts ?? ''),
      source: 'governance-journal',
      recordedDecision: line.decision as GovernanceDecisionKind,
      recordedRule: typeof line.rule === 'string' ? line.rule : undefined,
      recordedOutcome: (line.outcome as GovernanceRecord['outcome'] | undefined) ?? annotation?.outcome,
      capability: line.capability as Capability | undefined,
      irreversible: (line.irreversible as IrreversibleEffect | null | undefined) ?? null,
      detail: typeof line.detail === 'string' ? line.detail : undefined,
      args: {},
      argsRecoverable: false
    })
  }

  /* Read newest-first within the limit so an old, huge journal still replays the
   * actions the person just took. */
  if (out.length > limit) return out.slice(out.length - limit)
  return out
}

/** Verify a governance journal's chain before replaying it, so a tampered
 *  history cannot quietly change what a simulation claims to be based on. */
export async function readVerifiedGovernanceActions(file: string): Promise<RecordedAction[]> {
  const lines: JournalLine[] = await GovernanceJournal.read(file)
  const chain = GovernanceJournal.verify(lines)
  if (!chain.valid) {
    throw new Error(
      `the governance journal at ${file} failed its hash-chain check at line ${chain.brokenAtIndex} (${chain.error}) — a tampered history is not evidence to simulate against`
    )
  }
  return readRecordedActions(file)
}

/** The profile map the production call site builds from the app's own registered
 *  tools, so a replay judges a recorded action by the declaration the tool
 *  actually carries rather than by a guess. */
export function profilesFromTools(
  tools: readonly {
    name: string
    sideEffect: GovernanceRequest['sideEffect']
    risk: GovernanceRequest['risk']
    approval: GovernanceRequest['approval']
  }[]
): Record<string, ToolProfile> {
  const out: Record<string, ToolProfile> = {}
  for (const tool of tools) {
    out[tool.name] = {
      sideEffect: tool.sideEffect,
      risk: tool.risk,
      approval: tool.approval,
      capability: capabilityForTool(tool.name, tool.sideEffect)
    }
  }
  return out
}

export function requestFromRecord(
  record: RecordedAction,
  profiles: Record<string, ToolProfile>,
  permissionMode: PermissionMode | undefined,
  index: number
): { request: GovernanceRequest; profiled: boolean } {
  const profile = profiles[record.tool]
  const capability =
    record.capability ?? profile?.capability ?? capabilityForTool(record.tool, profile?.sideEffect ?? 'execute')
  const sideEffect =
    profile?.sideEffect ?? (record.capability ? SIDE_EFFECT_BY_CAPABILITY[record.capability] : 'execute')
  const irreversible = profile?.irreversible ?? record.irreversible ?? IRREVERSIBLE_BY_TOOL[record.tool] ?? null
  return {
    profiled: Boolean(profile) || record.source === 'governance-journal',
    request: {
      ids: {
        runId: `replay-${record.agentId}`,
        taskId: `replay-${index}`,
        actionId: record.actionId,
        agentId: record.agentId,
        principalId: LOCAL_PRINCIPAL_ID
      },
      tool: record.tool,
      /* Never recovered: the journal stored a digest. A path-sensitive rule
       * therefore abstains, which the entry records rather than hides. */
      args: {},
      sideEffect,
      risk: profile?.risk ?? (irreversible ? 'high' : riskForSideEffect(sideEffect)),
      approval: profile?.approval ?? approvalForSideEffect(sideEffect),
      capability,
      ...(irreversible ? { irreversible } : {}),
      permissionMode,
      detail: record.detail
    }
  }
}

/** The rules a candidate can never overrule, in their standing order: the kill
 *  switch, identity, capability and protected locations. A candidate policy that
 *  could waive one of these is not a policy, it is a bypass. */
const HARD_RULES: readonly PolicyRule[] = DEFAULT_RULES.slice(0, 4)
const JUDGEMENT_RULES: readonly PolicyRule[] = DEFAULT_RULES.slice(4)

export interface SimulateInput {
  /** What the person is trying out — lands in the report, verbatim. */
  label: string
  candidateRules?: readonly PolicyRule[]
  /** The mode the candidate would run tasks under, when the change IS a mode. */
  candidateMode?: PermissionMode
  /** The mode the records are replayed under today. */
  activeMode?: PermissionMode
  activeRules?: readonly PolicyRule[]
  records: readonly RecordedAction[]
  profiles?: Record<string, ToolProfile>
  /** Each agent's held scopes, from the identity registry the app runs on. */
  agents: Record<string, { scopes: Capability[]; displayName?: string }>
  killEngaged?: boolean
  trust?: TrustEngine
}

export interface ReplayVerdict {
  decision: GovernanceDecisionKind
  rule: string
  reason: string
}

export interface ReplayEntry {
  actionId: string
  agentId: string
  tool: string
  timestamp: string
  source: RecordedAction['source']
  /** False when no registered tool declared this action: judged fail-closed. */
  profiled: boolean
  request: GovernanceRequest
  active: ReplayVerdict
  candidate: ReplayVerdict
  changed: boolean
  recordedStatus?: RecordedAction['recordedStatus']
  recordedDecision?: GovernanceDecisionKind
}

export interface ReplayResult {
  label: string
  activeMode: PermissionMode
  candidateMode: PermissionMode
  /** How many rules the candidate carries, and which are the standing four. */
  hardRulesKept: number
  replay: ReplayEntry[]
  changed: Array<{
    actionId: string
    tool: string
    agentId: string
    before: GovernanceDecisionKind
    after: GovernanceDecisionKind
    activeRule: string
    candidateRule: string
  }>
}

function registryFor(agents: SimulateInput['agents']): IdentityRegistry {
  const identities = new IdentityRegistry()
  identities.registerPrincipal({
    id: LOCAL_PRINCIPAL_ID,
    kind: 'user',
    displayName: 'The local owner',
    createdAt: '2026-01-01T00:00:00.000Z'
  })
  for (const [agentId, agent] of Object.entries(agents)) {
    identities.registerAgent({
      agentId,
      principalId: LOCAL_PRINCIPAL_ID,
      displayName: agent.displayName ?? agentId,
      scopes: [...agent.scopes]
    })
  }
  return identities
}

/**
 * Replay every recorded action through the standing rules and the candidate.
 * Deterministic and pure: the same records and the same candidate produce the
 * same report, and no action runs.
 */
export function replayAgainstRecords(input: SimulateInput): ReplayResult {
  const activeMode = input.activeMode ?? DEFAULT_ACTIVE_PERMISSION_MODE
  const candidateMode = input.candidateMode ?? activeMode
  const profiles = input.profiles ?? {}
  const identities = registryFor(input.agents)
  const trust = input.trust ?? new TrustEngine()
  const activeRules = [...HARD_RULES, ...(input.activeRules ?? []), ...JUDGEMENT_RULES]
  const candidateRules = [...HARD_RULES, ...(input.candidateRules ?? []), ...JUDGEMENT_RULES]

  const replay: ReplayEntry[] = []
  const changed: ReplayResult['changed'] = []

  for (const [index, record] of input.records.entries()) {
    const identity = identities.getAgent(record.agentId) ?? null
    const trustView = trust.view(record.agentId)
    const context = { identity, trust: trustView, killEngaged: Boolean(input.killEngaged) }
    const active = requestFromRecord(record, profiles, activeMode, index)
    const candidate = requestFromRecord(record, profiles, candidateMode, index)
    const activeVerdict = evaluatePolicy({ request: active.request, context }, activeRules)
    const candidateVerdict = evaluatePolicy({ request: candidate.request, context }, candidateRules)
    const entry: ReplayEntry = {
      actionId: record.actionId,
      agentId: record.agentId,
      tool: record.tool,
      timestamp: record.timestamp,
      source: record.source,
      profiled: active.profiled,
      request: active.request,
      active: { decision: activeVerdict.decision, rule: activeVerdict.rule, reason: activeVerdict.reason },
      candidate: { decision: candidateVerdict.decision, rule: candidateVerdict.rule, reason: candidateVerdict.reason },
      changed: activeVerdict.decision !== candidateVerdict.decision,
      recordedStatus: record.recordedStatus,
      recordedDecision: record.recordedDecision
    }
    replay.push(entry)
    if (entry.changed) {
      changed.push({
        actionId: record.actionId,
        tool: record.tool,
        agentId: record.agentId,
        before: activeVerdict.decision,
        after: candidateVerdict.decision,
        activeRule: activeVerdict.rule,
        candidateRule: candidateVerdict.rule
      })
    }
  }

  return {
    label: input.label,
    activeMode,
    candidateMode,
    hardRulesKept: HARD_RULES.length,
    replay,
    changed
  }
}

export interface ReplaySummary {
  recorded: number
  active: Record<GovernanceDecisionKind, number>
  candidate: Record<GovernanceDecisionKind, number>
  changed: number
  /** Reconstructed verdicts measured against what the journal says happened.
   *  `unknown` counts the records that carry no outcome to compare with. */
  agreement: { matching: number; differing: number; unknown: number }
  unprofiled: number
}

function expectedFromRecord(entry: ReplayEntry): GovernanceDecisionKind | null {
  if (entry.recordedDecision) return entry.recordedDecision
  switch (entry.recordedStatus) {
    case 'allowed':
    case 'executed':
    case 'failed':
      return 'allow'
    case 'denied':
      return 'deny'
    default:
      return null
  }
}

export function summarizeReplay(result: ReplayResult): ReplaySummary {
  const empty = (): Record<GovernanceDecisionKind, number> => ({ allow: 0, steer: 0, deny: 0 })
  const active = empty()
  const candidate = empty()
  const agreement = { matching: 0, differing: 0, unknown: 0 }
  let unprofiled = 0
  for (const entry of result.replay) {
    active[entry.active.decision] += 1
    candidate[entry.candidate.decision] += 1
    if (!entry.profiled) unprofiled += 1
    const expected = expectedFromRecord(entry)
    if (expected === null) agreement.unknown += 1
    else if (expected === entry.active.decision) agreement.matching += 1
    else agreement.differing += 1
  }
  return {
    recorded: result.replay.length,
    active,
    candidate,
    changed: result.changed.length,
    agreement,
    unprofiled
  }
}

/** The name the governance door calls: simulate a candidate before publishing. */
export function simulatePolicy(input: SimulateInput): ReplayResult {
  return replayAgainstRecords(input)
}

/* ── declarative candidate rules ─────────────────────────────────────────────
 * A renderer cannot send a function across IPC, so a candidate rule arrives as
 * a plain record and is compiled into a real PolicyRule here, in the main
 * process, before it can touch the replay. Anything the record does not name
 * matches everything, within what the standing hard rules still refuse. */

const RULE_FIELDS = ['tool', 'agentId', 'risk', 'sideEffect', 'capability', 'decision', 'reason'] as const

const RISKS = ['low', 'medium', 'high'] as const
const SIDE_EFFECTS = ['none', 'read', 'write', 'execute', 'network'] as const
const CAPABILITIES: readonly Capability[] = [
  'fs.read', 'fs.write', 'fs.delete', 'shell.exec', 'net.fetch',
  'browser.control', 'document.create', 'studio.run', 'mission.dispatch',
  'memory.read', 'memory.write', 'tool.other'
]

export interface CandidateRuleSpec {
  /** Exact tool name, or a pattern with a trailing `*` (`fs.*`). Omitted: any tool. */
  tool?: string
  agentId?: string
  risk?: GovernanceRequest['risk']
  sideEffect?: GovernanceRequest['sideEffect']
  capability?: Capability
  decision: GovernanceDecisionKind
  reason?: string
}

export function ruleFromSpec(spec: CandidateRuleSpec, index: number): PolicyRule {
  const toolPattern = spec.tool?.trim()
  const toolRe =
    toolPattern && toolPattern !== '*'
      ? new RegExp(`^${toolPattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`, 'i')
      : null
  const ruleId = `candidate-${index + 1}`
  return ({ request }) => {
    if (toolRe && !toolRe.test(request.tool)) return null
    if (spec.agentId && request.ids.agentId !== spec.agentId) return null
    if (spec.risk && request.risk !== spec.risk) return null
    if (spec.sideEffect && request.sideEffect !== spec.sideEffect) return null
    if (spec.capability && request.capability !== spec.capability) return null
    return {
      decision: spec.decision,
      rule: ruleId,
      reason:
        spec.reason?.trim() ||
        `candidate rule ${index + 1}: ${spec.decision} for ${
          toolPattern ? `"${toolPattern}"` : 'every action it matches'
        }`
    }
  }
}

/** Compile renderer-supplied records into rules. A record with unknown fields or
 *  a missing/invalid decision throws, so the pane reports it instead of running
 *  a simulation that quietly ignored part of the candidate. */
export function candidateRulesFromRecords(
  records: readonly Record<string, unknown>[]
): PolicyRule[] {
  return records.map((record, index) => {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error(`candidate rule ${index + 1} is not an object`)
    }
    for (const key of Object.keys(record)) {
      if (!RULE_FIELDS.includes(key as (typeof RULE_FIELDS)[number])) {
        throw new Error(`candidate rule ${index + 1} has an unknown field "${key}" (known: ${RULE_FIELDS.join(', ')})`)
      }
    }
    const decision = record.decision
    if (decision !== 'allow' && decision !== 'steer' && decision !== 'deny') {
      throw new Error(`candidate rule ${index + 1} needs a decision of "allow", "steer" or "deny"`)
    }
    const text = (key: string): string | undefined => {
      const value = record[key]
      if (value === undefined || value === null || value === '') return undefined
      if (typeof value !== 'string') throw new Error(`candidate rule ${index + 1}: "${key}" must be a string`)
      return value
    }
    const pick = <T extends string>(key: string, allowed: readonly T[]): T | undefined => {
      const value = text(key)
      if (value === undefined) return undefined
      if (!allowed.includes(value as T)) {
        throw new Error(`candidate rule ${index + 1}: "${key}" must be one of ${allowed.join(', ')}`)
      }
      return value as T
    }
    const spec: CandidateRuleSpec = {
      tool: text('tool'),
      agentId: text('agentId'),
      risk: pick('risk', RISKS),
      sideEffect: pick('sideEffect', SIDE_EFFECTS),
      capability: pick('capability', CAPABILITIES),
      decision,
      reason: text('reason')
    }
    return ruleFromSpec(spec, index)
  })
}

/** Parse a mode string a renderer sent, refusing anything the engine cannot run. */
export function permissionModeFromValue(value: string | undefined, what: string): PermissionMode | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value === 'plan' || value === 'manual' || value === 'auto' || value === 'skip') return value
  throw new Error(`${what} must be one of plan, manual, auto, skip (got "${value}")`)
}

/** Where the two journals live inside a profile root, for the call site. */
export function journalFilesFor(root: string): { actionJournal: string; governanceJournal: string } {
  return {
    actionJournal: join(root, 'action-journal.jsonl'),
    governanceJournal: governanceJournalPath(root)
  }
}
