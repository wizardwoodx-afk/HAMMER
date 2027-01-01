/**
 * The Nomos gate — the ONE place an action is judged.
 *
 * `govern()` is called by every effectful path in the app: the Captain loop,
 * Crew sub-agents, durable mission steps, MCP tools, connectors and computer
 * use. It resolves the acting agent's identity, evaluates policy against it,
 * consults the kill switch first of all, records the decision, and returns
 * allow / steer / deny. Nothing else in the codebase may decide whether an
 * action may run.
 *
 * The gate is synchronous by design: a decision must not depend on I/O.
 * `govern()` is fire-and-forget and is NOT durable evidence; every effectful
 * caller must use `governAwait()`, which resolves only after the decision
 * record is on disk and REFUSES the action (deny) when that write fails.
 */
import { randomBytes } from 'node:crypto'
import { IdentityRegistry } from './identity'
import { TrustEngine } from './trust'
import {
  KillSwitch,
  type KillReleaseAuthorization,
  type KillSwitchState
} from './kill'
import { DEFAULT_RULES, capabilityForTool, evaluatePolicy, irreversibleEffectOf, type PolicyRule, type PolicyVerdict } from './policy'
import { askGrantArgsDigest, AskGrantAuthority, type AskGrantTarget } from './askGrant'
import type {
  ActionIds,
  Capability,
  GovernanceDecision,
  GovernanceJournalSink,
  GovernanceRecord,
  GovernanceRequest,
  IrreversibleEffect
} from './types'

/** How many decision records the in-memory ring keeps for the UI. */
const RECORD_RING = 500

export interface GovernOptions {
  /** Extra rules, evaluated before the defaults (trusted startup only). */
  rules?: readonly PolicyRule[]
  /** Mint the actionId when the caller did not. */
  now?: () => string
}

/**
 * Proof that a fresh, explicit decision to disengage was made. The gate mints
 * the single-use authorization from this; the chain-backed store refuses a
 * release that carries no such authorization. In this single-user build the
 * trusted main-frame IPC handler is the authenticated principal. A host that
 * needs a stricter re-auth prompt (OS biometrics / password) supplies its own
 * function here, returning `null` until that prompt succeeds — the gate then
 * refuses to mint an authorization.
 */
export interface KillReleaseProof {
  by: string
  at: string
}

export class GovernanceGate {
  readonly identities: IdentityRegistry
  readonly trust: TrustEngine
  readonly kill: KillSwitch

  private records: GovernanceRecord[] = []
  private journal: GovernanceJournalSink | null
  private now: () => string
  private extraRules: readonly PolicyRule[]
  private killReleaseProof: (() => KillReleaseProof | null) | null
  private allowUnprovenKillRelease: boolean
  private askGrants: AskGrantAuthority | null

  constructor(deps: {
    identities?: IdentityRegistry
    trust?: TrustEngine
    kill?: KillSwitch
    journal?: GovernanceJournalSink | null
    now?: () => string
    rules?: readonly PolicyRule[]
    /** The authority that mints and checks approval proofs. When absent, a
     *  request's `askGrant` is ignored and every ask stays an ask. */
    askGrants?: AskGrantAuthority
    killReleaseProof?: () => KillReleaseProof | null
    /**
     * Explicit opt-in for gates that may mint a release authorization
     * WITHOUT a re-auth proof (unit tests, ephemeral dev gates). Defaults
     * to false: a production gate with no proof function configured
     * refuses to mint — the emergency stop cannot be disengaged by a bare
     * trusted-frame call alone.
     */
    allowUnprovenKillRelease?: boolean
  } = {}) {
    this.identities = deps.identities ?? new IdentityRegistry()
    this.trust = deps.trust ?? new TrustEngine()
    this.kill = deps.kill ?? new KillSwitch()
    this.journal = deps.journal ?? null
    this.now = deps.now ?? (() => new Date().toISOString())
    this.extraRules = deps.rules ?? []
    this.askGrants = deps.askGrants ?? null
    this.killReleaseProof = deps.killReleaseProof ?? null
    this.allowUnprovenKillRelease = deps.allowUnprovenKillRelease ?? false
  }

  /** Judge one proposed action. Records the decision in memory and starts the
   *  journal write, but does NOT wait for it. Fire-and-forget: a caller that
   *  is about to touch the world must use `governAwait()` instead. */
  govern(request: GovernanceRequest): GovernanceDecision {
    const { decision } = this.judge(request)
    void Promise.resolve(this.journal?.append(decision.record)).catch(() => {
      /* Not durable by contract; governAwait() is the durable door. */
    })
    return decision.public
  }

  /** Judge and wait for the decision record to be durably appended. The
   *  runtime uses this so an executed action always has its decision on disk
   *  BEFORE the side effect happens — and FAILS CLOSED: when the record
   *  cannot be persisted, the returned decision is a deny, so no effectful
   *  caller can proceed past a broken journal. */
  async governAwait(request: GovernanceRequest): Promise<GovernanceDecision> {
    const { decision } = this.judge(request)
    try {
      await this.journal?.append(decision.record)
    } catch (error) {
      return this.refuseUnrecorded(decision, error)
    }
    return decision.public
  }

  /** Turn a decision whose record could not be written into a denial. The
   *  provisional in-memory record is corrected too (it was never durable, so
   *  correcting it is not rewriting evidence) — the UI and the trust signal
   *  must agree with what the caller was told. */
  private refuseUnrecorded(
    decision: { public: GovernanceDecision; record: GovernanceRecord },
    error: unknown
  ): GovernanceDecision {
    const detail = error instanceof Error ? error.message : String(error)
    const reason = `the governance decision for "${decision.record.tool}" could not be written to the journal (${detail}) — the action is refused, not run unrecorded`
    decision.record.decision = 'deny'
    decision.record.rule = 'governance-journal-unavailable'
    decision.record.reason = reason
    decision.record.outcome = 'denied'
    return {
      decision: 'deny',
      rule: 'governance-journal-unavailable',
      reason,
      actionId: decision.record.actionId,
      ts: decision.record.ts,
      trust: decision.record.trust,
      capability: decision.record.capability,
      irreversible: decision.record.irreversible ?? null
    }
  }

  /** Annotate the decision with WHO approved a steered action, and when. */
  recordApproval(actionId: string, by: string): void {
    const record = this.records.find((entry) => entry.actionId === actionId)
    if (!record) return
    record.approvedBy = by
    record.approvedAt = this.now()
    void Promise.resolve(
      this.journal?.annotate?.(actionId, { approvedBy: by, approvedAt: record.approvedAt })
    ).catch(() => {
      /* Annotations are corrections to a record that is already durable; a
       * failed annotation degrades the trail, it does not reopen the action. */
    })
  }

  /** Annotate the decision with the measured outcome; feeds the trust engine.
   *  'denied' is recorded when the action never ran because it was refused. */
  recordOutcome(actionId: string, outcome: 'success' | 'failure' | 'denied' | 'unknown'): void {
    const record = this.records.find((entry) => entry.actionId === actionId)
    if (record) {
      record.outcome = outcome
      void Promise.resolve(this.journal?.annotate?.(actionId, { outcome })).catch(() => {
        /* see recordApproval */
      })
    }
    /* Only a resolvable agent moves the trust signal. An evicted record (or
     * an id-less one) must not create a phantom '' entry that would follow
     * every unknown action around forever. */
    const agentId = record?.agentId
    if (!agentId) return
    if (outcome === 'success') this.trust.recordSuccess(agentId)
    else if (outcome === 'failure' || outcome === 'denied') this.trust.recordFailure(agentId)
  }

  /* ── kill switch ─────────────────────────────────────────────────────── */

  engageKill(reason: string, by = 'local-user'): KillSwitchState {
    return this.kill.engage(reason, by)
  }

  /**
   * Mint a fresh, single-use authorization to disengage. Only the gate mints
   * these; it is never accepted from a tool or an agent. When a re-auth proof
   * function is configured and it has not succeeded, no authorization is
   * minted and the caller cannot release the switch.
   */
  authorizeKillRelease(by = 'local-user'): KillReleaseAuthorization {
    if (this.killReleaseProof) {
      const proof = this.killReleaseProof()
      if (!proof) {
        throw new Error(
          'A fresh, explicit re-authentication is required to disengage the kill switch.'
        )
      }
      return {
        by: proof.by || by,
        at: proof.at || this.now(),
        nonce: randomBytes(16).toString('hex')
      }
    }
    /* No proof function configured. Fail closed by default: minting on the
     * strength of a bare caller assertion would let any renderer-reachable
     * path disengage the emergency control with two IPC calls. Only a gate
     * explicitly constructed with allowUnprovenKillRelease (tests/dev)
     * mints here — production wiring always installs a proof function. */
    if (!this.allowUnprovenKillRelease) {
      throw new Error(
        'A fresh, explicit re-authentication is required to disengage the kill switch, and no re-authentication proof verifier is configured on this gate.'
      )
    }
    return { by, at: this.now(), nonce: randomBytes(16).toString('hex') }
  }

  /**
   * Release the emergency control. An optional externally minted authorization
   * (from `authorizeKillRelease`) lets the trusted IPC layer pair a re-auth
   * prompt with the release; otherwise the gate mints one here from the
   * authenticated local decision. The chain-backed store refuses to persist a
   * release that has no fresh authorization, so a bare file write cannot
   * disarm the switch.
   */
  releaseKill(by = 'local-user', authorization?: KillReleaseAuthorization): KillSwitchState {
    return this.kill.release(by, authorization ?? this.authorizeKillRelease(by))
  }

  killState(): KillSwitchState {
    return this.kill.getState()
  }

  /* ── records ─────────────────────────────────────────────────────────── */

  /** The most recent decisions, newest last. */
  recent(limit = 50): GovernanceRecord[] {
    return this.records.slice(-limit)
  }

  /** This session's decision counts. Honest by construction: it counts what
   *  this process decided, not what some log claims. */
  summary(): {
    allow: number
    steer: number
    deny: number
    approved: number
    outcomes: { success: number; failure: number; denied: number; unknown: number }
    killEngaged: boolean
    agents: number
  } {
    let allow = 0
    let steer = 0
    let deny = 0
    let approved = 0
    const outcomes = { success: 0, failure: 0, denied: 0, unknown: 0 }
    for (const record of this.records) {
      if (record.decision === 'allow') allow += 1
      else if (record.decision === 'steer') steer += 1
      else deny += 1
      if (record.approvedBy) approved += 1
      if (record.outcome) outcomes[record.outcome] += 1
    }
    return {
      allow,
      steer,
      deny,
      approved,
      outcomes,
      killEngaged: this.kill.engaged,
      agents: this.identities.activeAgents().length
    }
  }

  /** Test/probe helper: forget this session's records. */
  resetRecords(): void {
    this.records = []
  }

  private judge(request: GovernanceRequest): {
    decision: { public: GovernanceDecision; record: GovernanceRecord }
  } {
    const identity = this.identities.getAgent(request.ids.agentId) ?? null
    const trustView = this.trust.view(request.ids.agentId)
    const capability: Capability =
      request.capability ?? capabilityForTool(request.tool, request.sideEffect)
    /* The irreversible class is resolved once, here, so the decision, the
     * record and the reason the person reads all name the same thing. */
    const irreversible = irreversibleEffectOf(request)

    /* A tool cannot both change the world and promise the user nothing to see.
     * Silence is the default here in both directions: most tools never set
     * `approval` at all, and the rest that do say `never`, so before this rule
     * a write or a command reached the disk with no ask in any permission mode
     * — the journal proved it (168 allowed, 0 asked). Anything that writes or
     * executes is decided by policy, which is what makes the task's permission
     * mode mean something; a tool that already demands approval keeps its say. */
    const touchesTheWorld = request.sideEffect === 'write' || request.sideEffect === 'execute'
    const scoped: GovernanceRequest =
      touchesTheWorld && request.approval !== 'always' ? { ...request, approval: 'policy' } : request

    /* The kill switch is checked here, before policy, so its reason is exact
     * even if the policy rule set is ever replaced. The policy engine also
     * carries a kill rule: two doors, one answer. */
    if (this.kill.engaged) {
      const state = this.kill.getState()
      return {
        decision: this.finalize(scoped, {
          decision: 'deny',
          rule: 'nomos-kill-switch',
          reason: `the emergency kill switch is engaged${state.reason ? ` (${state.reason})` : ''} — every action is refused until it is released`,
          trust: trustView.score,
          capability,
          irreversible
        })
      }
    }

    const verdict = evaluatePolicy(
      { request: scoped, context: { identity, trust: trustView, killEngaged: false } },
      [...this.extraRules, ...defaultRuleSet()]
    )
    /* A person's recorded approval can settle an ask, never a denial. */
    const settled = this.settleWithAskGrant(scoped, capability, verdict)
    return {
      decision: this.finalize(scoped, {
        ...(settled ?? verdict),
        trust: trustView.score,
        capability,
        irreversible
      })
    }
  }

  /** The exact tuple an approval proof is bound to for this request. */
  private askGrantTargetOf(request: GovernanceRequest, capability: Capability): AskGrantTarget {
    return {
      agentId: request.ids.agentId,
      principalId: request.ids.principalId,
      tool: request.tool,
      capability,
      resource: askGrantArgsDigest(request.args)
    }
  }

  /**
   * Mint a proof that a person approved this exact action. Only the trusted
   * approval surface (the IPC layer behind a human decision) should call it:
   * the proof is what lets the SAME call retry past an ask, so whoever can
   * mint one can speak for the approver.
   */
  mintAskGrant(request: GovernanceRequest, ttlMs?: number): string {
    if (!this.askGrants) {
      throw new Error('this gate has no ask-grant authority configured, so it cannot mint approval proofs')
    }
    const capability = request.capability ?? capabilityForTool(request.tool, request.sideEffect)
    return this.askGrants.mint(this.askGrantTargetOf(request, capability), ttlMs)
  }

  /**
   * Turn a `steer` into an `allow` when the request carries a valid, unspent
   * approval proof for exactly this action. Deliberately narrow:
   *
   *   - only a steer is settled (a deny is never lifted by a proof);
   *   - the tool's own always-approval contract is exempt, because that
   *     contract promises the person will SEE the action each time and a
   *     reusable proof would silently break that promise;
   *   - any failure (expired, forged, wrong target, already used, no
   *     authority) leaves the original steer exactly as it was.
   */
  private settleWithAskGrant(
    request: GovernanceRequest,
    capability: Capability,
    verdict: PolicyVerdict
  ): PolicyVerdict | null {
    if (verdict.decision !== 'steer' || !this.askGrants || !request.askGrant) return null
    if (verdict.rule === 'nomos-tool-requires-approval') return null
    try {
      const check = this.askGrants.consume(
        request.askGrant,
        this.askGrantTargetOf(request, capability)
      )
      if (!check.ok) return null
      return {
        decision: 'allow',
        rule: 'nomos-ask-grant',
        reason: `"${request.tool}" runs because a person already approved this exact action; the approval proof expires at ${new Date(check.expiresAt).toISOString()} and this call spends it`
      }
    } catch {
      /* A proof that cannot be checked is not a proof. */
      return null
    }
  }

  /** Record the decision in the ring, adjust trust, and return both the
   *  public decision and the record. Appending to the journal is the
   *  caller's choice (fire-and-forget in govern(), awaited in governAwait()). */
  private finalize(
    request: GovernanceRequest,
    verdict: {
      decision: GovernanceDecision['decision']
      rule: string
      reason: string
      trust: number
      capability: Capability
      irreversible: IrreversibleEffect | null
    }
  ): { public: GovernanceDecision; record: GovernanceRecord } {
    const ts = this.now()
    const record: GovernanceRecord = {
      actionId: request.ids.actionId,
      ts,
      decision: verdict.decision,
      rule: verdict.rule,
      reason: verdict.reason,
      detail: request.detail ?? '',
      tool: request.tool,
      agentId: request.ids.agentId,
      principalId: request.ids.principalId,
      trust: verdict.trust,
      capability: verdict.capability,
      missionId: request.missionId ?? null,
      approvedBy: null,
      approvedAt: null,
      outcome: verdict.decision === 'deny' ? 'denied' : null,
      irreversible: verdict.irreversible
    }
    this.records.push(record)
    if (this.records.length > RECORD_RING) {
      this.records.splice(0, this.records.length - RECORD_RING)
    }
    if (verdict.decision === 'deny') {
      /* The agent attempted something it should not: that is a measured
       * fact about the agent, and it moves the trust signal down. */
      this.trust.recordDenial(request.ids.agentId)
    }
    return {
      record,
      public: {
        decision: verdict.decision,
        rule: verdict.rule,
        reason: verdict.reason,
        actionId: request.ids.actionId,
        ts,
        trust: verdict.trust,
        capability: verdict.capability,
        irreversible: verdict.irreversible
      }
    }
  }
}

/* Kept as a function so a probe can swap the rule set without mutating the
 * exported constant. */
function defaultRuleSet(): PolicyRule[] {
  return [...DEFAULT_RULES]
}

export type { ActionIds }
