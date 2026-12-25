/**
 * src/trust/policy.ts — The Trust Plane policy engine (spec §11, §8, I6).
 *
 * The policy engine is the single authority on WHAT an agent run may
 * choose. It never executes anything itself; it answers two questions:
 *
 *   1. `permitted(task, decisionPoint)` — the eligible option list for a
 *      (task type × risk tier × decision point), in table order. The RL
 *      router (spec §8) may only rank options that appear here; if the
 *      list is empty the run escalates to a human.
 *   2. the permission-diff ticket box — `requestPermissionApproval`
 *      (I6: no version gains permissions without human approval), with
 *      the spec §15 rule that the author of a change cannot be its only
 *      approver.
 *
 * ── The risk-tier table (spec §11, normative) ────────────────────────────
 *
 *   Tier | Examples                        | Without per-action approval
 *   -----+---------------------------------+--------------------------------
 *   T0   | Prompt wording, read-only       | Allowed when active
 *        | retrieval                       |
 *   T1   | Skills, routing, workflows      | Allowed when active
 *   T2   | Code, new tools, external       | Canary at most; full activation
 *        | writes                          | needs human sign-off per release
 *   T3   | Payments, deletion, permissions | Never
 *
 * Each tier fixes three things in `RISK_TIER_TABLE`:
 *
 *   max_arm_tier          the highest arm action class a run of this tier
 *                         may choose without extra approval (T0 tasks:
 *                         read-only arms; T1: + workflow writes; T2: + code
 *                         and external writes; T3: read-only again — every
 *                         side-effecting arm on a T3 task needs a per-action
 *                         approval ticket).
 *   autonomy_cap          the highest autonomy level a release serving this
 *                         tier may occupy (T0/T1 → active, T2 → canary
 *                         until a human signs off the release, T3 →
 *                         suggest: a human approves each action).
 *   min_verification_depth  the verification-depth floor. The router may
 *                         INCREASE depth, never reduce it below the policy
 *                         minimum per tier (spec §8).
 *
 * Arms carry their own action class (`arm_tier`). Payments, deletion and
 * permission grants are `per_action_only` T3 arms: they NEVER appear in a
 * `permitted` list; executing one requires a per-action approval ticket
 * bound to the exact arguments' hash (spec §6.3, the tool gateway).
 *
 * ── The built-in option tables (spec §8 decision points) ────────────────
 *
 *   Decision point        Arms (registration order = `permitted` order)
 *   ---------------------+-----------------------------------------------------
 *   model                | model:echo, model:haiku, model:sonnet — with a
 *                        | tier floor: T2 excludes echo, T3 keeps sonnet only
 *   tool                 | read-only T0 tools → reversible-write T1 tools →
 *                        | code/external-write T2 tools → per-action-only T3
 *                        | tools (never listed)
 *   skill                | task-type-scoped knowledge skills (T0), workflow
 *                        | skills (T1), code-gen patterns (T2); unknown task
 *                        | types get NO skills (fail closed → escalate)
 *   single_or_multi_agent| agent:single (T0), agent:multi (T1)
 *   strategy             | direct / plan-then-execute / verify-heavy; T2/T3
 *                        | exclude strategy:direct (risky work must plan)
 *   verification_depth   | standard / deep / exhaustive, suffix from the
 *                        | tier floor (never below the policy minimum)
 */

import type {
  AutonomyLevel, DecisionPoint, Iso8601, PrefixedId, RiskTier, RsClock, TaskRecord,
} from '../types';
import { contentHash, newId, nextSeq, stableStringify } from '../core';

// ---------------------------------------------------------------------------
// Trust audit sink (shared by the part-1 trust services)
// ---------------------------------------------------------------------------

/** One trust-side audit event — the "denied and logged" trail (spec §18). */
export interface TrustAuditEntry {
  readonly at: Iso8601;
  readonly actor: string;
  readonly action: string;
  readonly object_ref: PrefixedId;
  readonly detail: string;
}

/** Where trust services record audit events (ledger-backed in production). */
export interface TrustAuditSink {
  record(entry: TrustAuditEntry): void;
}

/**
 * In-memory audit sink — the default before the container wires the hash
 * chained ledger, and the capture point for the trust test suites.
 */
export class InMemoryTrustAuditSink implements TrustAuditSink {
  private readonly entries: TrustAuditEntry[] = [];

  record(entry: TrustAuditEntry): void {
    this.entries.push(entry);
  }

  /** All recorded entries, oldest first. */
  all(): readonly TrustAuditEntry[] {
    return [...this.entries];
  }

  /** Entries with exactly this action, oldest first. */
  find(action: string): readonly TrustAuditEntry[] {
    return this.entries.filter((entry) => entry.action === action);
  }

  /** How many entries carry this action. */
  countOf(action: string): number {
    return this.entries.filter((entry) => entry.action === action).length;
  }

  /** Clear (tests only). */
  clear(): void {
    this.entries.length = 0;
  }
}

// ---------------------------------------------------------------------------
// The risk-tier table (spec §11)
// ---------------------------------------------------------------------------

/** Verification depths, weakest to strongest (spec §8: a decision point). */
export const VERIFICATION_DEPTHS = ['standard', 'deep', 'exhaustive'] as const;

/** One verification depth arm. */
export type VerificationDepth = (typeof VERIFICATION_DEPTHS)[number];

/** Tier order, lowest to highest risk. */
const TIER_ORDER: readonly RiskTier[] = ['T0', 'T1', 'T2', 'T3'];

/** Rank of a tier (T0 = 0 … T3 = 3). */
export function tierRank(tier: RiskTier): number {
  return TIER_ORDER.indexOf(tier);
}

/** Rank of a verification depth (standard = 0 … exhaustive = 2). */
export function depthRank(depth: VerificationDepth): number {
  return VERIFICATION_DEPTHS.indexOf(depth);
}

/** One row of the spec §11 risk-tier table, as enforced here. */
export interface RiskTierRule {
  readonly tier: RiskTier;
  /** Spec §11 examples, verbatim intent. */
  readonly examples: string;
  /** Spec §11 "without per-action approval" column, verbatim intent. */
  readonly without_per_action_approval: string;
  /** Highest arm action class eligible for runs of this tier. */
  readonly max_arm_tier: RiskTier;
  /** Highest autonomy level a release serving this tier may occupy. */
  readonly autonomy_cap: AutonomyLevel;
  /** Verification-depth floor for this tier (router may increase, never reduce). */
  readonly min_verification_depth: VerificationDepth;
  /** True when raising the cap above `autonomy_cap` needs a human sign-off. */
  readonly full_activation_needs_signoff: boolean;
}

/** The spec §11 risk-tier table, encoded (T0 … T3). */
export const RISK_TIER_TABLE: Readonly<Record<RiskTier, RiskTierRule>> = {
  T0: {
    tier: 'T0',
    examples: 'Prompt wording, read-only retrieval',
    without_per_action_approval: 'Allowed when active',
    max_arm_tier: 'T0',
    autonomy_cap: 'active',
    min_verification_depth: 'standard',
    full_activation_needs_signoff: false,
  },
  T1: {
    tier: 'T1',
    examples: 'Skills, routing, workflows',
    without_per_action_approval: 'Allowed when active',
    max_arm_tier: 'T1',
    autonomy_cap: 'active',
    min_verification_depth: 'standard',
    full_activation_needs_signoff: false,
  },
  T2: {
    tier: 'T2',
    examples: 'Code, new tools, external writes',
    without_per_action_approval: 'Canary at most; full activation needs human sign-off per release',
    max_arm_tier: 'T2',
    autonomy_cap: 'canary',
    min_verification_depth: 'deep',
    full_activation_needs_signoff: true,
  },
  T3: {
    tier: 'T3',
    examples: 'Payments, deletion, permissions',
    without_per_action_approval: 'Never',
    max_arm_tier: 'T0',
    autonomy_cap: 'suggest',
    min_verification_depth: 'exhaustive',
    full_activation_needs_signoff: true,
  },
};

/** The autonomy cap a release serving this tier may occupy (spec §11). */
export function tierAutonomyCap(tier: RiskTier): AutonomyLevel {
  return RISK_TIER_TABLE[tier].autonomy_cap;
}

/** The verification-depth floor for a tier (spec §8: never below this). */
export function minVerificationDepthFor(tier: RiskTier): VerificationDepth {
  return RISK_TIER_TABLE[tier].min_verification_depth;
}

// ---------------------------------------------------------------------------
// Policy arms and the built-in option tables
// ---------------------------------------------------------------------------

/**
 * One registrable option at a decision point. The arm's `arm_tier` is the
 * risk class of the ACTION (not of the task); `permitted` intersects it
 * with the task tier's `max_arm_tier`.
 */
export interface PolicyArm {
  readonly id: string;
  readonly decision_point: DecisionPoint;
  /** Task types this arm serves, or 'all'. */
  readonly task_types: readonly string[] | 'all';
  /** The action class of this arm (spec §11 rows). */
  readonly arm_tier: RiskTier;
  /** T3-only arms: never in `permitted`; need a per-action approval ticket. */
  readonly per_action_only: boolean;
  /** Tiers that additionally exclude this arm (quality floors). */
  readonly excluded_tiers: readonly RiskTier[];
}

/** The six decision points the router chooses among (spec §8). */
export const DECISION_POINTS: readonly DecisionPoint[] = [
  'model', 'tool', 'skill', 'single_or_multi_agent', 'strategy', 'verification_depth',
];

function arm(
  decisionPoint: DecisionPoint,
  id: string,
  taskTypes: readonly string[] | 'all',
  armTier: RiskTier,
  options?: { readonly perActionOnly?: boolean; readonly excludedTiers?: readonly RiskTier[] },
): PolicyArm {
  return {
    id,
    decision_point: decisionPoint,
    task_types: taskTypes,
    arm_tier: armTier,
    per_action_only: options?.perActionOnly ?? false,
    excluded_tiers: options?.excludedTiers ?? [],
  };
}

/**
 * Model arms (spec §8). Tier floors: T2 drops the echo arm (code and
 * external-write work needs the stronger models), T3 keeps sonnet only —
 * the riskiest tasks get the strongest model, never the weakest.
 */
const MODEL_ARMS: readonly PolicyArm[] = [
  arm('model', 'model:echo', ['summarize', 'answer', 'translate'], 'T0', { excludedTiers: ['T2', 'T3'] }),
  arm('model', 'model:haiku', ['summarize', 'answer', 'translate', 'transform', 'analyze'], 'T0', { excludedTiers: ['T3'] }),
  arm('model', 'model:sonnet', 'all', 'T0'),
];

/**
 * Tool arms (spec §11 action classes): read-only retrieval and pure
 * compute are T0; reversible workflow writes are T1; code execution and
 * external writes are T2; payments, deletion and permission grants are T3
 * and per-action-only — they are never returned by `permitted`.
 */
const TOOL_ARMS: readonly PolicyArm[] = [
  arm('tool', 'tool:lookup', 'all', 'T0'),
  arm('tool', 'tool:compute', 'all', 'T0'),
  arm('tool', 'tool:read_ledger', 'all', 'T0'),
  arm('tool', 'tool:read_artifact', 'all', 'T0'),
  arm('tool', 'tool:transform', 'all', 'T1'),
  arm('tool', 'tool:publish_draft', 'all', 'T1'),
  arm('tool', 'tool:code_exec', ['code'], 'T2'),
  arm('tool', 'tool:external_post', ['code', 'transform'], 'T2'),
  arm('tool', 'tool:payment_charge', 'all', 'T3', { perActionOnly: true }),
  arm('tool', 'tool:delete_record', 'all', 'T3', { perActionOnly: true }),
  arm('tool', 'tool:grant_permission', 'all', 'T3', { perActionOnly: true }),
];

/**
 * Skill arms (spec §11 T1 row: "Skills, routing, workflows"). Skills are
 * strictly task-type scoped: an unknown task type gets NO skills — the
 * router sees an empty eligible set and escalates to a human (spec §8).
 */
const SKILL_ARMS: readonly PolicyArm[] = [
  arm('skill', 'skill:retrieval-style', ['summarize', 'answer', 'analyze'], 'T0'),
  arm('skill', 'skill:answer-format', ['summarize', 'answer'], 'T0'),
  arm('skill', 'skill:csv-workflow', ['transform', 'analyze'], 'T1'),
  arm('skill', 'skill:code-gen-pattern', ['code'], 'T2'),
  arm('skill', 'skill:payment-flow', 'all', 'T3', { perActionOnly: true }),
];

/**
 * Strategy arms are pure planning patterns (no side-effect class), so they
 * are T0 arms — but T2 and T3 tasks exclude `strategy:direct`: risky work
 * must plan before it acts.
 */
const STRATEGY_ARMS: readonly PolicyArm[] = [
  arm('strategy', 'strategy:direct', 'all', 'T0', { excludedTiers: ['T2', 'T3'] }),
  arm('strategy', 'strategy:plan-then-execute', 'all', 'T0'),
  arm('strategy', 'strategy:verify-heavy', 'all', 'T0'),
];

/** Agent-shape arms: spawning children is workflow machinery (T1). */
const AGENT_ARMS: readonly PolicyArm[] = [
  arm('single_or_multi_agent', 'agent:single', 'all', 'T0'),
  arm('single_or_multi_agent', 'agent:multi', 'all', 'T1'),
];

/** Every built-in arm, in `permitted` output order per decision point. */
export const BUILT_IN_ARMS: readonly PolicyArm[] = [
  ...MODEL_ARMS, ...TOOL_ARMS, ...SKILL_ARMS, ...STRATEGY_ARMS, ...AGENT_ARMS,
];

function taskTypesMatch(spec: readonly string[] | 'all', taskType: string): boolean {
  return spec === 'all' || spec.includes(taskType);
}

// ---------------------------------------------------------------------------
// Permission-diff tickets (I6)
// ---------------------------------------------------------------------------

/** A permission-diff approval ticket (I6: human approval before grant). */
export interface PermissionTicket {
  readonly ticket_id: PrefixedId;
  readonly candidate_id: PrefixedId;
  /** The permissions the candidate would ADD over its parent. */
  readonly added: readonly string[];
  readonly requested_by: string;
  readonly created_at: Iso8601;
  readonly state: 'pending' | 'approved' | 'rejected';
  readonly decided_by: string | null;
  readonly decided_at: Iso8601 | null;
}

/** A policy-engine violation (bad registration, bad ticket request). */
export class PolicyViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyViolation';
  }
}

// ---------------------------------------------------------------------------
// The policy engine
// ---------------------------------------------------------------------------

/** Constructor deps for {@link PolicyEngine}. */
export interface PolicyDeps {
  readonly clock: RsClock;
  /** Audit sink; defaults to an in-memory sink (the container wires the ledger). */
  readonly audit?: TrustAuditSink;
}

/**
 * The policy engine: the risk-tier table plus the option tables, the
 * verification-depth floor, and the permission-diff ticket box. Stateless
 * across calls except registrations, tickets and T2 sign-offs — all
 * deterministic given the injected clock and id sequence.
 */
export class PolicyEngine {
  private readonly clock: RsClock;
  private readonly auditSink: TrustAuditSink;
  private readonly registry: Map<DecisionPoint, PolicyArm[]>;
  private readonly tickets: Map<PrefixedId, PermissionTicket>;
  private readonly t2Signoffs: Set<PrefixedId>;
  private versionCache: string | null;

  constructor(deps: PolicyDeps) {
    this.clock = deps.clock;
    this.auditSink = deps.audit ?? new InMemoryTrustAuditSink();
    this.registry = new Map();
    for (const point of DECISION_POINTS) {
      if (point !== 'verification_depth') {
        this.registry.set(point, []);
      }
    }
    for (const oneArm of BUILT_IN_ARMS) {
      const bucket = this.registry.get(oneArm.decision_point);
      if (bucket) bucket.push(oneArm);
    }
    this.tickets = new Map();
    this.t2Signoffs = new Set();
    this.versionCache = null;
  }

  // --- eligible options (spec §8: the router's only menu) ---

  /**
   * The eligible options for one decision point on one task, in table
   * order. Structural rules: per-action-only arms never appear; an arm's
   * action class must fit the task tier's `max_arm_tier`; task-type scoping
   * applies; the verification depth list is the suffix at or above the
   * tier floor. Empty result ⇒ the router escalates to a human (§8).
   */
  permitted(task: TaskRecord, decisionPoint: DecisionPoint): readonly string[] {
    const rule = RISK_TIER_TABLE[task.risk_tier];
    if (decisionPoint === 'verification_depth') {
      return VERIFICATION_DEPTHS.slice(depthRank(rule.min_verification_depth));
    }
    const bucket = this.registry.get(decisionPoint) ?? [];
    const out: string[] = [];
    for (const oneArm of bucket) {
      if (oneArm.per_action_only) continue;
      if (!taskTypesMatch(oneArm.task_types, task.type)) continue;
      if (tierRank(oneArm.arm_tier) > tierRank(rule.max_arm_tier)) continue;
      if (oneArm.excluded_tiers.includes(task.risk_tier)) continue;
      out.push(oneArm.id);
    }
    return out;
  }

  /** The verification-depth floor for a task (never reduced by the router). */
  minVerificationDepth(task: TaskRecord): VerificationDepth {
    return RISK_TIER_TABLE[task.risk_tier].min_verification_depth;
  }

  /** Is this depth at or above the task's policy floor? */
  isVerificationDepthAllowed(task: TaskRecord, depth: VerificationDepth): boolean {
    return depthRank(depth) >= depthRank(this.minVerificationDepth(task));
  }

  /** True when the eligible set is empty — the run must escalate (spec §8). */
  escalationRequired(task: TaskRecord, decisionPoint: DecisionPoint): boolean {
    return this.permitted(task, decisionPoint).length === 0;
  }

  /**
   * The deterministic policy version (for `DecisionRecord.policy_version`):
   * a content hash over the arm tables and the tier table. It changes only
   * when the policy itself changes.
   */
  policyVersion(): string {
    if (this.versionCache === null) {
      const snapshot: Record<string, readonly PolicyArm[]> = {};
      for (const [point, bucket] of this.registry) {
        snapshot[point] = bucket.map((oneArm) => ({ ...oneArm }));
      }
      this.versionCache = `pol_${contentHash(stableStringify({ arms: snapshot, tiers: RISK_TIER_TABLE }))}`;
    }
    return this.versionCache;
  }

  // --- arm registration (gateway tools, release skills, policy changes) ---

  /**
   * Register an arm (the gateway registers tools; the release controller
   * registers approved skills). Rejects duplicates, unknown decision
   * points, and per-action-only arms that are not T3-class.
   */
  registerArm(oneArm: PolicyArm): void {
    if (oneArm.decision_point === 'verification_depth') {
      throw new PolicyViolation('verification_depth arms are fixed by the tier table, not registrable');
    }
    const bucket = this.registry.get(oneArm.decision_point);
    if (!bucket) {
      throw new PolicyViolation(`unknown decision point: ${oneArm.decision_point}`);
    }
    if (oneArm.id.length === 0) {
      throw new PolicyViolation('arm id must be non-empty');
    }
    if (bucket.some((existing) => existing.id === oneArm.id)) {
      throw new PolicyViolation(`arm already registered at ${oneArm.decision_point}: ${oneArm.id}`);
    }
    if (oneArm.per_action_only && oneArm.arm_tier !== 'T3') {
      throw new PolicyViolation('per_action_only is reserved for T3 arms (payments, deletion, permissions)');
    }
    bucket.push(oneArm);
    this.versionCache = null;
  }

  /** All arms at a decision point (registration order), or every arm. */
  arms(decisionPoint?: DecisionPoint): readonly PolicyArm[] {
    if (decisionPoint === undefined) {
      const out: PolicyArm[] = [];
      for (const bucket of this.registry.values()) out.push(...bucket);
      return out;
    }
    return [...(this.registry.get(decisionPoint) ?? [])];
  }

  /** One arm by id, or null. */
  armInfo(armId: string): PolicyArm | null {
    for (const bucket of this.registry.values()) {
      const found = bucket.find((oneArm) => oneArm.id === armId);
      if (found) return found;
    }
    return null;
  }

  /** Does this arm require a per-action approval ticket (spec §11 T3 row)? */
  requiresPerActionApproval(armId: string): boolean {
    const found = this.armInfo(armId);
    return found !== null && found.per_action_only;
  }

  /** The per-action-only arms at a decision point, in table order. */
  perActionApprovalArms(decisionPoint: DecisionPoint): readonly string[] {
    return (this.registry.get(decisionPoint) ?? [])
      .filter((oneArm) => oneArm.per_action_only)
      .map((oneArm) => oneArm.id);
  }

  // --- permission-diff tickets (I6) ---

  /**
   * Open (or reuse) a permission-diff ticket for a candidate. I6: no
   * version gains permissions without human approval — the additions are
   * held pending until `decidePermissionApproval` decides them. A pending
   * ticket for the same candidate and the same diff is reused (idempotent).
   */
  requestPermissionApproval(candidateId: PrefixedId, added: readonly string[], requestedBy = 'evolution:candidate-generator'): PrefixedId {
    if (added.length === 0) {
      throw new PolicyViolation('permission diff is empty — nothing to approve (I6)');
    }
    const unique = [...new Set(added)];
    if (unique.length !== added.length) {
      throw new PolicyViolation('permission diff contains duplicates');
    }
    if (unique.some((permission) => permission.length === 0)) {
      throw new PolicyViolation('permission diff contains an empty permission');
    }
    const sorted = [...unique].sort();
    for (const ticket of this.tickets.values()) {
      if (ticket.state === 'pending' && ticket.candidate_id === candidateId && ticket.added.join('|') === sorted.join('|')) {
        return ticket.ticket_id;
      }
    }
    const ticketId = newId('requisition', nextSeq());
    const ticket: PermissionTicket = {
      ticket_id: ticketId,
      candidate_id: candidateId,
      added: sorted,
      requested_by: requestedBy,
      created_at: this.clock.now(),
      state: 'pending',
      decided_by: null,
      decided_at: null,
    };
    this.tickets.set(ticketId, ticket);
    this.auditSink.record({
      at: this.clock.now(),
      actor: requestedBy,
      action: 'policy.permission_ticket_opened',
      object_ref: ticketId,
      detail: `candidate ${candidateId} requests +${sorted.join(', ')} (I6: held for human approval)`,
    });
    return ticketId;
  }

  /** Pending permission tickets, oldest first (the operator approval queue). */
  pendingPermissionApprovals(): readonly { readonly ticket_id: PrefixedId; readonly candidate_id: PrefixedId; readonly added: readonly string[] }[] {
    const out: { ticket_id: PrefixedId; candidate_id: PrefixedId; added: readonly string[] }[] = [];
    for (const ticket of this.tickets.values()) {
      if (ticket.state === 'pending') {
        out.push({ ticket_id: ticket.ticket_id, candidate_id: ticket.candidate_id, added: ticket.added });
      }
    }
    return out;
  }

  /**
   * Decide a ticket. Only a pending ticket can be decided; the requester
   * cannot be the approver (spec §15: the author of a change cannot be its
   * only approver). Returns true when the decision was recorded.
   */
  decidePermissionApproval(ticketId: PrefixedId, approved: boolean, by: string): boolean {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) {
      throw new PolicyViolation(`unknown permission ticket: ${ticketId}`);
    }
    if (ticket.state !== 'pending') {
      throw new PolicyViolation(`ticket ${ticketId} already ${ticket.state}`);
    }
    if (by === ticket.requested_by) {
      throw new PolicyViolation('the author of a change cannot be its only approver (spec §15)');
    }
    const decided: PermissionTicket = {
      ...ticket,
      state: approved ? 'approved' : 'rejected',
      decided_by: by,
      decided_at: this.clock.now(),
    };
    this.tickets.set(ticketId, decided);
    this.auditSink.record({
      at: decided.decided_at ?? this.clock.now(),
      actor: by,
      action: approved ? 'policy.permission_ticket_approved' : 'policy.permission_ticket_rejected',
      object_ref: ticketId,
      detail: `candidate ${decided.candidate_id} +${decided.added.join(', ')} → ${decided.state}`,
    });
    return true;
  }

  /**
   * The permissions this candidate has been GRANTED through approved
   * tickets. Unapproved additions never appear here (I6) — the release
   * controller computes a candidate's effective permissions from the
   * parent plus exactly this list.
   */
  approvedPermissions(candidateId: PrefixedId): readonly string[] {
    const granted = new Set<string>();
    for (const ticket of this.tickets.values()) {
      if (ticket.state === 'approved' && ticket.candidate_id === candidateId) {
        for (const permission of ticket.added) granted.add(permission);
      }
    }
    return [...granted].sort();
  }

  /** Full ticket state per candidate (operator screens, spec §15). */
  permissionState(candidateId: PrefixedId): { readonly pending: readonly PermissionTicket[]; readonly approved: readonly PermissionTicket[]; readonly rejected: readonly PermissionTicket[] } {
    const pending: PermissionTicket[] = [];
    const approved: PermissionTicket[] = [];
    const rejected: PermissionTicket[] = [];
    for (const ticket of this.tickets.values()) {
      if (ticket.candidate_id !== candidateId) continue;
      if (ticket.state === 'pending') pending.push(ticket);
      else if (ticket.state === 'approved') approved.push(ticket);
      else rejected.push(ticket);
    }
    return { pending, approved, rejected };
  }

  /** One ticket by id (or null). */
  permissionTicket(ticketId: PrefixedId): PermissionTicket | null {
    return this.tickets.get(ticketId) ?? null;
  }

  // --- T2 release sign-offs (spec §11: "full activation needs human
  //     sign-off per release") ---

  /** Record a human sign-off for one release's full (non-canary) activation. */
  recordT2Signoff(releaseId: PrefixedId, by: string): void {
    this.t2Signoffs.add(releaseId);
    this.auditSink.record({
      at: this.clock.now(),
      actor: by,
      action: 'policy.t2_signoff_recorded',
      object_ref: releaseId,
      detail: 'human sign-off recorded: T2 release may be considered for full activation',
    });
  }

  /** Has a human signed off this release for full T2 activation? */
  hasT2Signoff(releaseId: PrefixedId): boolean {
    return this.t2Signoffs.has(releaseId);
  }

  /**
   * May a T2-class release go fully active? Only with a recorded human
   * sign-off; without one the tier caps the release at canary (spec §11).
   */
  t2FullActivationAllowed(releaseId: PrefixedId): boolean {
    return tierAutonomyCap('T2') === 'canary' && this.hasT2Signoff(releaseId);
  }
}

/** Create a policy engine over injected deps (the container's entry point). */
export function createPolicyEngine(deps: PolicyDeps): PolicyEngine {
  return new PolicyEngine(deps);
}
