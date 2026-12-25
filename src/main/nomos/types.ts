import type { AgentRole, GovernanceSettings } from '@shared/governance'
/**
 * Nomos (νόμος, "law") — the shared governance layer of SelfImpulse.
 *
 * WHY THIS EXISTS. Before any tool touches the world it crosses ONE function:
 * `govern()` in ./gate.ts. Every route uses the same gate — the Captain loop,
 * durable missions, MCP tools, connectors and computer use — so "who is acting,
 * under whose authority, with which scoped capability, and what was decided"
 * has exactly one answer, recorded the same way everywhere.
 *
 * THE FOUR PARTS.
 *   identity.ts — principals (the human/org) and agents (the Captain, mission
 *                 runners), each holding a SCOPED capability set.
 *   trust.ts    — a trust SCORE per agent. It is one input to a decision and
 *                 never the decision: a highly trusted agent still cannot run
 *                 a high-risk action without a human, and a trusted agent can
 *                 still be denied.
 *   policy.ts   — deterministic, ordered rules. Unknown or high-risk actions
 *                 are denied by default; a rule that throws or returns a
 *                 malformed verdict fails CLOSED (deny), never open. The rules
 *                 read two independent axes on every action: `risk` (how likely
 *                 a mistake) and the irreversible class below (whether a mistake
 *                 can be put back), which is what lets a permission mode mean
 *                 what its label says.
 *   gate.ts     — the gate itself: kill switch, policy evaluation, the
 *                 governance decision record, and the approval/outcome
 *                 annotations that close the loop.
 *
 * This governance layer is implemented directly under SelfImpulse's own name;
 * no external runtime code is used.
 */

/** A scoped capability. Capabilities are the unit of authority: an agent may
 *  only attempt actions whose capability it holds. */
export type Capability =
  | 'fs.read'
  | 'fs.write'
  | 'fs.delete'
  | 'shell.exec'
  | 'net.fetch'
  | 'browser.control'
  | 'document.create'
  | 'studio.run'
  | 'mission.dispatch'
  | 'memory.read'
  | 'memory.write'
  | 'tool.other'

export const ALL_CAPABILITIES: readonly Capability[] = [
  'fs.read',
  'fs.write',
  'fs.delete',
  'shell.exec',
  'net.fetch',
  'browser.control',
  'document.create',
  'studio.run',
  'mission.dispatch',
  'memory.read',
  'memory.write',
  'tool.other'
]

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (ALL_CAPABILITIES as readonly string[]).includes(value)
}

/** The one stable ID schema. Every governed action — and every receipt and
 *  mission step that refers to it — carries these five ids, so a decision, an
 *  approval, a tool result and a signed receipt can always be joined. */
export interface ActionIds {
  /** The run this action belongs to (a task run, or a mission run). */
  runId: string
  /** The task inside the run, when the action belongs to one. */
  taskId: string
  /** The action itself — minted by the gate caller, unique per attempt. */
  actionId: string
  /** Which agent is acting (e.g. "Captain"). */
  agentId: string
  /** On whose authority the agent acts (the local owner, or an org). */
  principalId: string
}

export type GovernanceDecisionKind = 'allow' | 'steer' | 'deny'

/** The task's permission mode, and what each one actually grants. The composer
 *  sells these by name, so the meaning lives here next to the id:
 *    plan    — read only; the work product is the plan itself, nothing changes
 *    manual  — a person approves every action that changes something
 *    auto    — routine work runs on its own, risky or irreversible actions ask
 *    skip    — "Full access": nothing asks except the denials that are not
 *              negotiable (identity, capability, protected locations) and the
 *              irreversible class below, plus shell commands, which are
 *              approved one at a time in every mode. */
export type PermissionMode = 'plan' | 'manual' | 'auto' | 'skip'

/** The irreversible class — the short list a permission mode cannot wave
 *  through, because no one can put the state back afterwards.
 *
 *  WHY THIS EXISTS SEPARATELY FROM `risk`. `risk` says how likely an action is
 *  to go wrong; it says nothing about whether a mistake can be undone, and the
 *  two pull apart constantly: writing a file is riskier than a web fetch yet far
 *  more reversible, because the app snapshots the original first. A mode that
 *  wants to mean "act fully, ask only for what you cannot undo" therefore needs a
 *  second axis. Four values, deliberately the same four the owner named:
 *    destructive — the previous state is gone: a file or folder deleted for
 *                  good, a stored secret overwritten with one the person never
 *                  had. Snapshots cannot rescue it because the original was
 *                  never read into one.
 *    send        — it leaves this machine and lands on another person's or
 *                  system's record, where it can already have been acted on.
 *    publish     — it becomes visible outside, where copies are made and a
 *                  retraction reads as news, not as an erasure.
 *    spend       — it moves money, credits or a quota; the balance is the only
 *                  record and it does not come back.
 *  Anything not in the list is treated as reversible: the app can show it, undo
 *  it, or leave it alone, and a Full-access task may run it unattended. */
export type IrreversibleEffect = 'destructive' | 'send' | 'publish' | 'spend'

export const IRREVERSIBLE_EFFECTS: readonly IrreversibleEffect[] = [
  'destructive',
  'send',
  'publish',
  'spend'
]

export function isIrreversibleEffect(value: unknown): value is IrreversibleEffect {
  return (
    typeof value === 'string' &&
    (IRREVERSIBLE_EFFECTS as readonly string[]).includes(value)
  )
}

/** Everything the gate needs to judge one proposed action. Pure data: the
 *  gate holds no hidden state beyond the registries it was built with. */
export interface GovernanceRequest {
  ids: ActionIds
  /** The tool/action name as the caller knows it. */
  tool: string
  /** Validated arguments (the caller has already schema-checked them). */
  args: Record<string, unknown>
  sideEffect: 'none' | 'read' | 'write' | 'execute' | 'network'
  risk: 'low' | 'medium' | 'high'
  /** The irreversible class, when the caller knows it for THIS call. The gate
   *  does not rely on the caller's honesty: it keeps its own table of built-in
   *  tools (see IRREVERSIBLE_BY_TOOL in ./policy.ts) and takes the declared
   *  class when there is one, so a tool that says nothing is still judged by
   *  what the gate knows about it. */
  irreversible?: IrreversibleEffect
  /** The tool's own approval contract. */
  approval: 'never' | 'policy' | 'always'
  /** The task's permission mode, when the action belongs to a task. */
  permissionMode?: PermissionMode
  /** Human-readable summary of what this specific call does — the arguments
   *  as a sentence. The rule's reason says WHY a decision was reached; this
   *  says WHAT was proposed, and it is what an auditor reads first. */
  detail?: string
  /** Explicit capability, when the caller knows better than the tool table. */
  capability?: Capability
  /** The durable mission this action belongs to, when it belongs to one. */
  missionId?: string,
  agentRole?: AgentRole,
  governanceSettings?: GovernanceSettings,
  /** The folders this task is granted; the capability matrix uses it to keep
   *  "terminal: allow" scoped to the workspace. */
  workspaceRoots?: string[]
  /** A proof that a person already approved this exact action, minted by the
   *  gate's approval surface (see ./askGrant.ts). Checked only when the policy
   *  says `steer`: a grant can turn an ask into an allow, never a deny. It is
   *  consumed on use, so one approval authorizes one retry. */
  askGrant?: string
}

/** The decision, as returned to the caller. `rule` is the machine-readable
 *  name of the rule that decided; `reason` is what a human reads. */
export interface GovernanceDecision {
  decision: GovernanceDecisionKind
  rule: string
  reason: string
  actionId: string
  ts: string
  /** The agent's trust score AT DECISION TIME — evidence, not authority. */
  trust: number
  capability: Capability
  /** The irreversible class the gate judged this action in, when it holds one.
   *  Carried so an approval card can name what it is asking about. */
  irreversible: IrreversibleEffect | null
}

/** The decision record — the audit artefact. Approval and outcome are null
 *  until the corresponding annotation lands; the record is never rewritten,
 *  only annotated (see gate.ts). */
export interface GovernanceRecord {
  actionId: string
  ts: string
  decision: GovernanceDecisionKind
  rule: string
  reason: string
  /** What was proposed, in words. Empty when the caller said nothing. */
  detail: string
  tool: string
  agentId: string
  principalId: string
  trust: number
  capability: Capability
  missionId: string | null
  /** The irreversible class this action was judged in. Absent on lines written
   *  before the class existed — a journal line is evidence of what was known at
   *  the time, so the field is optional rather than back-filled with a guess. */
  irreversible?: IrreversibleEffect | null
  approvedBy: string | null
  approvedAt: string | null
  outcome: 'success' | 'failure' | 'denied' | 'unknown' | null
}

/** Where decision records go. The gate appends; the sink decides where.
 *
 *  `append` may return a promise. `governAwait()` awaits it and treats a
 *  rejection as a REFUSAL: a decision that could not be persisted cannot
 *  authorise an effect. The file-backed sink (./journal.ts) resolves only
 *  after the line is durably written and rejects when it is not.
 *
 *  `annotate` is the correction channel: a decision is never rewritten, so an
 *  approval or an outcome that lands afterwards is a new line naming the
 *  action it belongs to. It is optional because a sink that only keeps the
 *  decisions is still a valid sink — the in-memory ring already holds the
 *  annotation, and the gate calls it defensively. */
export interface GovernanceJournalSink {
  append(record: GovernanceRecord): void | Promise<void>
  annotate?(
    actionId: string,
    patch: { approvedBy?: string; approvedAt?: string; outcome?: GovernanceRecord['outcome'] }
  ): void | Promise<void>
}
