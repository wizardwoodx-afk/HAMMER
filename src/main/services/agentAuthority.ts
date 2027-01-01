/**
 * Agent Authority — the operator-facing layer above the identity and policy
 * services: per-agent identity registration, intent-scoped grants, an
 * approval queue, kill switches, and live activity visibility.
 *
 * Every agent that runs carries its own identity (id, label, named owner,
 * documented purpose, scoped permissions, explicit denies). An agent with
 * no identity does not run: unknown, revoked, or expired agents are denied
 * before anything else is considered, and a registered agent starts with
 * NO scopes at all (least privilege — nothing is allowed until an operator
 * scopes it).
 *
 * Authorization is intent-based. An operator mints a short-lived intent
 * grant that carries the original user intent with its delegation: the
 * granted tools (and optionally resources) narrow what the agent may do
 * for that intent, and a check presenting the intentId must stay inside
 * the grant. Grants expire (default one hour) and can be revoked; there is
 * no standing broad access.
 *
 * High-stakes tools (sending, messaging, posting, publishing, paying,
 * transferring, submitting, deleting, dropping, shell/command execution)
 * step up to human approval even when they are in scope. Approving mints a
 * one-use token for that agent + tool (+ resource), valid for five minutes;
 * the next matching check consumes it and is allowed, and the one after
 * that needs approval again. Pending approvals expire after thirty minutes
 * and are dropped fail-closed (treated as denied, never auto-approved).
 *
 * Kill switches revoke authority in real time: revokeAgent() stops one
 * agent (and revokes all of its intent grants), killSwitch() stops every
 * agent at once. While the global switch is active every check denies,
 * even one carrying a fresh approval token.
 *
 * check() order: (1) global kill switch, (2) unknown agent, (3) revoked
 * agent, (4) expired agent, (5) agent deny patterns, (6) expired/revoked/
 * mismatched intent grant, (7) high-stakes tool (approval token or a new
 * pending approval), (8) intent-grant tool/resource narrowing,
 * (9) agent scopes (in-scope allow, otherwise approval token or a new
 * pending approval). Expired grants, pending approvals, and tokens are
 * pruned lazily on access.
 *
 * Standalone in-memory implementation, deliberately not layered on the
 * durable stores below it: this is the operator's live control surface
 * (who is allowed to run what, right now), while persistence and tool-call
 * policy remain with the services underneath. State does not survive a
 * restart; re-registering agents and re-granting intents is the operator's
 * explicit act. The clock is injectable for deterministic tests.
 */
import { newId } from '../util'

export interface AgentIdentity {
  id: string
  label: string
  owner: string
  purpose: string
  scopes: string[]
  denies: string[]
  createdAt: string
  expiresAt?: string
  revoked: boolean
  revocationReason?: string
}

export interface IntentGrant {
  id: string
  agentId: string
  intent: string
  tools: string[]
  resources: string[]
  grantedBy: string
  grantedAt: string
  expiresAt: string
  revoked: boolean
}

export interface AuthorityCheckInput {
  agentId: string
  tool: string
  resource?: string
  intentId?: string
  intentText?: string
}

export type AuthorityVerdict = 'allow' | 'deny' | 'require_approval'

export interface AuthorityDecision {
  verdict: AuthorityVerdict
  reason: string
  agentId: string
  intentId?: string
  approvalId?: string
}

export interface PendingApproval {
  id: string
  agentId: string
  tool: string
  resource?: string
  intentText?: string
  requestedAt: string
  expiresAt: string
}

interface ApprovalToken {
  approvalId: string
  agentId: string
  tool: string
  resource?: string
  approvedBy: string
  expiresAt: string
}

export class AgentAuthorityError extends Error {
  override readonly name: string = 'AgentAuthorityError'
}

const DEFAULT_INTENT_TTL_MS = 60 * 60 * 1000
const APPROVAL_TOKEN_TTL_MS = 5 * 60 * 1000
const PENDING_APPROVAL_TTL_MS = 30 * 60 * 1000

/**
 * Tool-name pattern match: exact name, a trailing-`*` prefix pattern
 * (e.g. `file_*`), or `*` for any tool. A `*` that is not trailing is a
 * literal character.
 */
export function toolMatches(pattern: string, tool: string): boolean {
  if (pattern.endsWith('*')) {
    return tool.startsWith(pattern.slice(0, -1))
  }
  return pattern === tool
}

/**
 * High-stakes tools — outward, irreversible, or process-executing actions
 * that step up to human approval even inside an agent's scope: send_*,
 * *email*, *message*, post_*, publish_*, pay_*, charge_*, transfer_*,
 * submit_*, delete_*, drop_*, shell_*, run_command, *exec*. Matching is
 * case-insensitive so a differently-cased spelling is still gated.
 */
export function isHighStakesTool(tool: string): boolean {
  const t = tool.toLowerCase()
  return (
    t.startsWith('send_') ||
    t.includes('email') ||
    t.includes('message') ||
    t.startsWith('post_') ||
    t.startsWith('publish_') ||
    t.startsWith('pay_') ||
    t.startsWith('charge_') ||
    t.startsWith('transfer_') ||
    t.startsWith('submit_') ||
    t.startsWith('delete_') ||
    t.startsWith('drop_') ||
    t.startsWith('shell_') ||
    t === 'run_command' ||
    t.includes('exec')
  )
}

function requireNonEmpty(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new AgentAuthorityError(`${field} must be a non-empty string`)
  }
  return value
}

function copyIdentity(identity: AgentIdentity): AgentIdentity {
  return { ...identity, scopes: [...identity.scopes], denies: [...identity.denies] }
}

function copyGrant(grant: IntentGrant): IntentGrant {
  return { ...grant, tools: [...grant.tools], resources: [...grant.resources] }
}

function copyPatternList(value: string[] | undefined, field: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) {
    throw new AgentAuthorityError(`${field} must be an array of tool patterns`)
  }
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new AgentAuthorityError(`${field} entries must be non-empty strings`)
    }
  }
  return [...value]
}

export class AgentAuthority {
  private readonly nowFn: () => Date
  private readonly agents = new Map<string, AgentIdentity>()
  private readonly grants = new Map<string, IntentGrant>()
  private readonly pending = new Map<string, PendingApproval>()
  private readonly tokens: ApprovalToken[] = []
  private killSwitchState: { active: boolean; reason?: string; at?: string; clearedBy?: string } =
    {
      active: false
    }

  constructor(opts?: { now?: () => Date }) {
    if (opts?.now !== undefined && typeof opts.now !== 'function') {
      throw new AgentAuthorityError('now must be a function returning a Date')
    }
    this.nowFn = opts?.now ?? (() => new Date())
  }

  /* ── Identity ────────────────────────────────────────────────────────── */

  /**
   * Register an agent. id, owner, and purpose are required (a named owner
   * and a documented purpose, or the agent does not exist). Ids are unique.
   * scopes default to [] — nothing is allowed until an operator scopes
   * the agent (least privilege). ttlMs, when given, sets an expiry after
   * which the agent is denied everything.
   */
  registerAgent(input: {
    id: string
    label?: string
    owner: string
    purpose: string
    scopes?: string[]
    denies?: string[]
    ttlMs?: number
  }): AgentIdentity {
    if (!input || typeof input !== 'object') {
      throw new AgentAuthorityError('registration input is required')
    }
    const id = requireNonEmpty(input.id, 'id')
    requireNonEmpty(input.owner, 'owner')
    requireNonEmpty(input.purpose, 'purpose')
    if (input.label !== undefined && typeof input.label !== 'string') {
      throw new AgentAuthorityError('label must be a string')
    }
    if (this.agents.has(id)) {
      throw new AgentAuthorityError(`agent id already registered: ${id}`)
    }
    const nowMs = this.nowMs()
    const identity: AgentIdentity = {
      id,
      label: input.label?.trim() ? input.label : id,
      owner: input.owner,
      purpose: input.purpose,
      scopes: copyPatternList(input.scopes, 'scopes'),
      denies: copyPatternList(input.denies, 'denies'),
      createdAt: new Date(nowMs).toISOString(),
      revoked: false
    }
    if (input.ttlMs !== undefined) {
      if (!Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
        throw new AgentAuthorityError('ttlMs must be a finite number greater than 0')
      }
      identity.expiresAt = new Date(nowMs + input.ttlMs).toISOString()
    }
    this.agents.set(id, identity)
    return copyIdentity(identity)
  }

  getIdentity(agentId: string): AgentIdentity | null {
    const identity = typeof agentId === 'string' ? this.agents.get(agentId) : undefined
    return identity ? copyIdentity(identity) : null
  }

  listAgents(): AgentIdentity[] {
    return [...this.agents.values()].map(copyIdentity)
  }

  /**
   * Per-agent kill switch: revokes the agent's authority immediately,
   * stores the reason, revokes all of its intent grants, and drops its
   * pending approvals and approval tokens. Unknown ids throw.
   */
  revokeAgent(agentId: string, reason: string): AgentIdentity {
    const identity = this.agents.get(agentId)
    if (!identity) {
      throw new AgentAuthorityError(`unknown agent: ${agentId}`)
    }
    identity.revoked = true
    identity.revocationReason =
      typeof reason === 'string' && reason.trim() !== '' ? reason : 'revoked by operator'
    for (const grant of this.grants.values()) {
      if (grant.agentId === agentId) grant.revoked = true
    }
    for (const [approvalId, approval] of this.pending) {
      if (approval.agentId === agentId) this.pending.delete(approvalId)
    }
    for (let i = this.tokens.length - 1; i >= 0; i -= 1) {
      if (this.tokens[i].agentId === agentId) this.tokens.splice(i, 1)
    }
    return copyIdentity(identity)
  }

  /* ── Global kill switch ──────────────────────────────────────────────── */

  /** Global kill switch: while active, every check denies. */
  killSwitch(reason: string): void {
    this.killSwitchState = {
      active: true,
      reason: typeof reason === 'string' && reason.trim() !== '' ? reason : 'kill switch activated',
      at: new Date(this.nowMs()).toISOString()
    }
  }

  clearKillSwitch(by: string): void {
    requireNonEmpty(by, 'by')
    this.killSwitchState = { active: false, clearedBy: by }
  }

  isKillSwitchActive(): { active: boolean; reason?: string; at?: string } {
    if (!this.killSwitchState.active) return { active: false }
    const result: { active: boolean; reason?: string; at?: string } = { active: true }
    if (this.killSwitchState.reason !== undefined) result.reason = this.killSwitchState.reason
    if (this.killSwitchState.at !== undefined) result.at = this.killSwitchState.at
    return result
  }

  /* ── Intent grants ───────────────────────────────────────────────────── */

  /**
   * Mint a short-lived, task-scoped intent grant for a live agent. The
   * grant carries the original user intent (`intent`) with the tools (and
   * optionally resources) the delegation covers; checks presenting this
   * intentId must stay inside them. Default lifetime is one hour.
   */
  grantIntent(
    agentId: string,
    input: { intent: string; tools: string[]; resources?: string[]; grantedBy: string; ttlMs?: number }
  ): IntentGrant {
    const identity = this.agents.get(agentId)
    if (!identity) {
      throw new AgentAuthorityError(`unknown agent: ${agentId}`)
    }
    if (identity.revoked) {
      throw new AgentAuthorityError(`agent is revoked: ${agentId}`)
    }
    const nowMs = this.nowMs()
    if (this.isExpiredAt(identity.expiresAt, nowMs)) {
      throw new AgentAuthorityError(`agent is expired: ${agentId}`)
    }
    if (!input || typeof input !== 'object') {
      throw new AgentAuthorityError('intent grant input is required')
    }
    requireNonEmpty(input.intent, 'intent')
    requireNonEmpty(input.grantedBy, 'grantedBy')
    const tools = copyPatternList(input.tools, 'tools')
    if (tools.length === 0) {
      throw new AgentAuthorityError('tools must name at least one tool pattern')
    }
    const resources = copyPatternList(input.resources, 'resources')
    const ttlMs = input.ttlMs === undefined ? DEFAULT_INTENT_TTL_MS : input.ttlMs
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
      throw new AgentAuthorityError('ttlMs must be a finite number greater than 0')
    }
    let id = newId('intent')
    while (this.grants.has(id)) id = newId('intent')
    const grant: IntentGrant = {
      id,
      agentId,
      intent: input.intent,
      tools,
      resources,
      grantedBy: input.grantedBy,
      grantedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
      revoked: false
    }
    this.grants.set(id, grant)
    return copyGrant(grant)
  }

  /** Revoke one intent grant. Returns false when there was nothing to revoke. */
  revokeIntent(intentId: string): boolean {
    const grant = this.grants.get(intentId)
    if (!grant || grant.revoked) return false
    grant.revoked = true
    return true
  }

  /** Live (non-expired, non-revoked) grants for an agent; expired ones are pruned. */
  activeGrants(agentId: string): IntentGrant[] {
    this.pruneExpiredGrants()
    return [...this.grants.values()]
      .filter((grant) => grant.agentId === agentId && !grant.revoked)
      .map(copyGrant)
  }

  /* ── Authorization ───────────────────────────────────────────────────── */

  check(input: AuthorityCheckInput): AuthorityDecision {
    const agentId = input?.agentId
    const intentId = input?.intentId

    const decide = (verdict: AuthorityVerdict, reason: string, approvalId?: string): AuthorityDecision => {
      const decision: AuthorityDecision = { verdict, reason, agentId }
      if (intentId !== undefined) decision.intentId = intentId
      if (approvalId !== undefined) decision.approvalId = approvalId
      return decision
    }

    // (1) Global kill switch denies everything, tokens included.
    if (this.killSwitchState.active) {
      return decide('deny', 'kill_switch_active')
    }
    if (typeof input?.tool !== 'string' || input.tool.trim() === '') {
      return decide('deny', 'invalid_tool')
    }
    const tool = input.tool
    // A broken clock must fail closed: with NaN flowing into the expiry
    // comparisons below, `nowMs >= expiresAt` is always false and expired
    // agents/grants would look live forever.
    let nowMs: number
    try {
      nowMs = this.nowMs()
    } catch {
      return decide('deny', 'invalid_clock')
    }

    // (2)-(4) The agent must exist, be live, and be unexpired.
    const identity = typeof agentId === 'string' ? this.agents.get(agentId) : undefined
    if (!identity) {
      return decide('deny', 'unknown_agent')
    }
    if (identity.revoked) {
      return decide('deny', 'agent_revoked')
    }
    if (this.isExpiredAt(identity.expiresAt, nowMs)) {
      return decide('deny', 'agent_expired')
    }

    // (5) Explicit agent denies always win.
    if (identity.denies.some((pattern) => toolMatches(pattern, tool))) {
      return decide('deny', 'agent_denied')
    }

    // (6) A presented intent must be a live grant belonging to this agent.
    let grant: IntentGrant | undefined
    if (intentId !== undefined) {
      grant = this.grants.get(intentId)
      if (!grant) {
        return decide('deny', 'intent_not_found')
      }
      if (grant.revoked) {
        return decide('deny', 'intent_revoked')
      }
      if (this.isExpiredAt(grant.expiresAt, nowMs)) {
        this.grants.delete(grant.id)
        return decide('deny', 'intent_expired')
      }
      if (grant.agentId !== agentId) {
        return decide('deny', 'intent_agent_mismatch')
      }
    }

    // (7) High-stakes tools step up to human approval even inside scope,
    // unless a fresh one-use approval token covers this exact call.
    if (isHighStakesTool(tool)) {
      if (this.consumeApproval(agentId, tool, input.resource)) {
        return decide('allow', 'approval_token_consumed')
      }
      const approval = this.createApproval({
        agentId,
        tool,
        resource: input.resource,
        intentText: input.intentText ?? grant?.intent
      })
      return decide('require_approval', 'high_stakes_tool', approval.id)
    }

    // (8) With an intent, the grant's tools/resources are the authority.
    if (grant) {
      if (!grant.tools.some((pattern) => toolMatches(pattern, tool))) {
        return decide('deny', 'intent_tool_not_granted')
      }
      if (
        grant.resources.length > 0 &&
        (input.resource === undefined ||
          !grant.resources.some((pattern) => toolMatches(pattern, input.resource as string)))
      ) {
        return decide('deny', 'intent_resource_not_granted')
      }
      return decide('allow', 'intent_granted')
    }

    // (9) Without an intent, the agent's own scopes are the authority. An
    // in-scope call needs no token; an approved token human-overrides an
    // out-of-scope call instead of queueing a new approval.
    if (identity.scopes.some((pattern) => toolMatches(pattern, tool))) {
      return decide('allow', 'in_scope')
    }
    if (this.consumeApproval(agentId, tool, input.resource)) {
      return decide('allow', 'approval_token_consumed')
    }
    const approval = this.createApproval({
      agentId,
      tool,
      resource: input.resource,
      intentText: input.intentText
    })
    return decide('require_approval', 'out_of_scope', approval.id)
  }

  /* ── Approvals ───────────────────────────────────────────────────────── */

  /**
   * Queue a pending approval standalone (the same queue check() feeds).
   * The pending approval expires after thirty minutes; afterwards it is
   * dropped fail-closed and can no longer be decided.
   */
  requestApproval(input: {
    agentId: string
    tool: string
    resource?: string
    intentText?: string
  }): { approvalId: string } {
    const approval = this.createApproval(input)
    return { approvalId: approval.id }
  }

  listPendingApprovals(): PendingApproval[] {
    this.pruneExpiredApprovals()
    this.pruneExpiredTokens()
    return [...this.pending.values()].map((approval) => ({ ...approval }))
  }

  /**
   * Decide a pending approval. Approving mints a one-use token (five
   * minutes) for that agent + tool (+ resource); denying simply closes the
   * request and the call stays gated. Unknown or expired ids throw.
   */
  decideApproval(approvalId: string, approved: boolean, approver: string): PendingApproval {
    requireNonEmpty(approver, 'approver')
    this.pruneExpiredApprovals()
    this.pruneExpiredTokens()
    const approval = this.pending.get(approvalId)
    if (!approval) {
      throw new AgentAuthorityError(`unknown or expired approval: ${approvalId}`)
    }
    this.pending.delete(approvalId)
    if (approved) {
      const token: ApprovalToken = {
        approvalId: approval.id,
        agentId: approval.agentId,
        tool: approval.tool,
        approvedBy: approver,
        expiresAt: new Date(this.nowMs() + APPROVAL_TOKEN_TTL_MS).toISOString()
      }
      if (approval.resource !== undefined) token.resource = approval.resource
      this.tokens.push(token)
    }
    return { ...approval }
  }

  /**
   * Consume a matching approval token, if a fresh one exists. A token
   * matches one agent + one exact tool; a token scoped to a resource only
   * matches that resource, while an unscoped token matches any resource.
   * Each token is consumed exactly once. Exported for the integrator;
   * check() consults it on the high-stakes and out-of-scope paths.
   */
  consumeApproval(agentId: string, tool: string, resource?: string): boolean {
    this.pruneExpiredTokens()
    const index = this.tokens.findIndex(
      (token) =>
        token.agentId === agentId &&
        token.tool === tool &&
        (token.resource === undefined || token.resource === resource)
    )
    if (index === -1) return false
    this.tokens.splice(index, 1)
    return true
  }

  /* ── Visibility ──────────────────────────────────────────────────────── */

  /** Live snapshot for the operator surface: kill switch, per-agent pending approvals and active grants. */
  activitySnapshot(): {
    killSwitchActive: boolean
    agents: { id: string; label: string; revoked: boolean; pendingApprovals: number; activeGrants: number }[]
    pendingApprovals: number
  } {
    this.pruneExpiredApprovals()
    this.pruneExpiredGrants()
    this.pruneExpiredTokens()
    const pendingCounts = new Map<string, number>()
    for (const approval of this.pending.values()) {
      pendingCounts.set(approval.agentId, (pendingCounts.get(approval.agentId) ?? 0) + 1)
    }
    const grantCounts = new Map<string, number>()
    for (const grant of this.grants.values()) {
      if (!grant.revoked) {
        grantCounts.set(grant.agentId, (grantCounts.get(grant.agentId) ?? 0) + 1)
      }
    }
    return {
      killSwitchActive: this.killSwitchState.active,
      agents: [...this.agents.values()].map((identity) => ({
        id: identity.id,
        label: identity.label,
        revoked: identity.revoked,
        pendingApprovals: pendingCounts.get(identity.id) ?? 0,
        activeGrants: grantCounts.get(identity.id) ?? 0
      })),
      pendingApprovals: this.pending.size
    }
  }

  /* ── Internals ───────────────────────────────────────────────────────── */

  private nowMs(): number {
    const value = this.nowFn()
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new AgentAuthorityError('now must return a valid Date')
    }
    return value.getTime()
  }

  private isExpiredAt(expiresAt: string | undefined, nowMs: number): boolean {
    return expiresAt !== undefined && nowMs >= Date.parse(expiresAt)
  }

  private createApproval(input: {
    agentId: string
    tool: string
    resource?: string
    intentText?: string
  }): PendingApproval {
    if (!input || typeof input !== 'object') {
      throw new AgentAuthorityError('approval input is required')
    }
    requireNonEmpty(input.agentId, 'agentId')
    requireNonEmpty(input.tool, 'tool')
    this.pruneExpiredApprovals()
    // Coalesce repeats for the same call: check() runs on every attempt, so
    // queueing a fresh pending approval per attempt let a retrying agent
    // flood the operator queue with duplicates for one action.
    for (const pending of this.pending.values()) {
      if (
        pending.agentId === input.agentId &&
        pending.tool === input.tool &&
        pending.resource === input.resource
      ) {
        return { ...pending }
      }
    }
    const nowMs = this.nowMs()
    let id = newId('approval')
    while (this.pending.has(id)) id = newId('approval')
    const approval: PendingApproval = {
      id,
      agentId: input.agentId,
      tool: input.tool,
      requestedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + PENDING_APPROVAL_TTL_MS).toISOString()
    }
    if (input.resource !== undefined) approval.resource = input.resource
    if (input.intentText !== undefined) approval.intentText = input.intentText
    this.pending.set(id, approval)
    return { ...approval }
  }

  private pruneExpiredGrants(): void {
    const nowMs = this.nowMs()
    for (const [id, grant] of this.grants) {
      if (this.isExpiredAt(grant.expiresAt, nowMs)) this.grants.delete(id)
    }
  }

  private pruneExpiredApprovals(): void {
    const nowMs = this.nowMs()
    for (const [id, approval] of this.pending) {
      if (this.isExpiredAt(approval.expiresAt, nowMs)) this.pending.delete(id)
    }
  }

  private pruneExpiredTokens(): void {
    const nowMs = this.nowMs()
    for (let i = this.tokens.length - 1; i >= 0; i -= 1) {
      if (this.isExpiredAt(this.tokens[i].expiresAt, nowMs)) this.tokens.splice(i, 1)
    }
  }
}
