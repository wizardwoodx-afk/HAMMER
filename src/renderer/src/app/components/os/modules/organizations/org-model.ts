/* ============================================================================
   ORGANIZATIONS — the pure model
   ----------------------------------------------------------------------------
   An organization is a holder: a named company with a goal, a budget, a
   tree of seats, and the agents you put in them. Your own agents (built in
   Agents, or imported from a role library like your 67-role CompanyOS pack)
   are bound into seats; new seats can also be created as real coworkers.

   The orchestrator's laws live here, pure and tested, borrowed from the
   patterns that proved out elsewhere and rebuilt in our own code:

   - Microsoft Agent Framework patterns: Sequential, Concurrent, Handoff,
     Group Chat, and Magentic (a manager decomposes the goal and picks the
     next agent for each part).
   - Restate's durable execution: every run step is journaled before it is
     "done", approvals are durable promises with timeouts, and a run can be
     resumed because the journal — not memory — is the truth.
   - Paperclip's company shape: one manager per seat, budgets that warn at
     80% and pause at 100%, board-approved hires, an immutable audit trail,
     and cost traced to the task chain that asked for it.

   And the spawn-safety lattice: caps only ever narrow down the tree, leaf
   seats cannot hire, and a refusal is an observation, never a crash.
   ============================================================================ */

import { writeFace, type FaceSpec } from "../agents/faces/spec";
import { COWORKER_CHART_SEATS, COWORKER_ROLE_PACKS } from "./coworker-packs";

/* ————————————————————————————————————————————————————————
   Patterns (the five ways a run can be shaped)
   ———————————————————————————————————————————————————————— */

export type OrgPatternId = "handoff" | "concurrent" | "sequential" | "magentic" | "group";

export interface OrgPattern {
  id: OrgPatternId;
  label: string;
  blurb: string;
}

export const ORG_PATTERNS: OrgPattern[] = [
  {
    id: "magentic",
    label: "Magentic",
    blurb: "The CEO breaks the goal into parts and picks who takes each one. Hires when a part has no one.",
  },
  {
    id: "handoff",
    label: "Handoff",
    blurb: "The CEO hands the whole goal to the best-fit seat, then reads the result back.",
  },
  {
    id: "sequential",
    label: "Sequential",
    blurb: "Seats work one after another, top of the chart first, each building on the last.",
  },
  {
    id: "concurrent",
    label: "Concurrent",
    blurb: "Every seat works its part at the same time; the CEO reconciles at the end.",
  },
  {
    id: "group",
    label: "Group chat",
    blurb: "The whole company discusses first, then specialists act, then the CEO decides.",
  },
];

export function orgPattern(id: OrgPatternId): OrgPattern {
  return ORG_PATTERNS.find((pattern) => pattern.id === id) ?? ORG_PATTERNS[0]!;
}

/* ————————————————————————————————————————————————————————
   Governor caps (spawn safety)
   ———————————————————————————————————————————————————————— */

/** Hard ceilings no organization may exceed, however the owner sets it. */
export const GOVERNOR_HARD_MAX = { depth: 8, breadth: 32 } as const;
/** The defaults a new organization is born with. */
export const GOVERNOR_DEFAULTS = { depth: 3, breadth: 8, warnPct: 80 } as const;
/** How long an approval waits for the board before it expires (24 hours). */
export const APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
/** The longest journal an organization keeps; older entries roll off. */
export const JOURNAL_CAP = 500;
/** The longest brief a spawned seat may carry — the registry's own bound. */
export const BRIEF_MAX_CHARS = 12000;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/** An organization's own caps, sanitised into the hard bounds. */
export function sanitizeCaps(input: {
  depthCap?: number;
  breadthCap?: number;
  warnPct?: number;
}): { depthCap: number; breadthCap: number; warnPct: number } {
  return {
    depthCap: clampInt(input.depthCap ?? GOVERNOR_DEFAULTS.depth, 0, GOVERNOR_HARD_MAX.depth, GOVERNOR_DEFAULTS.depth),
    breadthCap: clampInt(
      input.breadthCap ?? GOVERNOR_DEFAULTS.breadth,
      1,
      GOVERNOR_HARD_MAX.breadth,
      GOVERNOR_DEFAULTS.breadth,
    ),
    warnPct: clampInt(input.warnPct ?? GOVERNOR_DEFAULTS.warnPct, 50, 95, GOVERNOR_DEFAULTS.warnPct),
  };
}

/* ————————————————————————————————————————————————————————
   Seats, organizations, tasks, approvals, journal
   ———————————————————————————————————————————————————————— */

export type OrgTier = "executive" | "manager" | "specialist" | "leaf";

/**
 * One seat in the chart. A seat may be bound to a real coworker the owner
 * already built (`teammateId`), or be an empty chair waiting for one.
 */
export interface OrgMember {
  id: string;
  orgId: string;
  /** The real coworker bound here, when one is. */
  teammateId?: string;
  name: string;
  /** The seat's title, e.g. "Researcher". */
  job: string;
  /** The role template this seat came from, when it did. */
  roleId?: string;
  tier: OrgTier;
  /** Its manager's seat id; absent for the root (the CEO chair). */
  managerId?: string;
  /** Depth in the tree: root is 0, its reports 1, and so on. */
  depth: number;
  /** Caps this seat inherited, narrowed from its parent — never widened. */
  depthCap: number;
  breadthCap: number;
  /** Its face as seven short words (see faces/spec), when one was chosen. */
  avatarFace?: string;
  /** The dye's hue, stored beside the face so the room can tint with it. */
  avatarHue?: number;
  /** The seat's planning allowance for the month, in cents. */
  monthlyCostCents: number;
  createdAt: number;
}

export interface Organization {
  id: string;
  name: string;
  goal: string;
  /** The monthly seat allowance cap, in cents (Paperclip's wallet). */
  monthlyBudgetCents: number;
  warnPct: number;
  depthCap: number;
  breadthCap: number;
  /** A board override lifts a budget pause until this instant. */
  budgetOverrideUntil?: number;
  createdAt: number;
  updatedAt: number;
}

export type OrgTaskStatus =
  | "planning"
  | "waiting_approval"
  | "running"
  | "done"
  | "failed"
  | "cancelled";

export interface PlanStep {
  memberId?: string;
  roleId?: string;
  title: string;
  detail: string;
}

export interface OrgTask {
  id: string;
  orgId: string;
  goal: string;
  pattern: OrgPatternId;
  status: OrgTaskStatus;
  steps: PlanStep[];
  /** The role the planner wants hired before this run can complete, if any. */
  hireRoleId?: string;
  createdAt: number;
  updatedAt: number;
}

export type OrgApprovalKind = "hire" | "budget_override" | "spawn";

export type OrgApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export interface OrgApproval {
  id: string;
  orgId: string;
  kind: OrgApprovalKind;
  summary: string;
  /** The seat this hire would fill, when the approval is a hire. */
  roleId?: string;
  managerId?: string;
  taskId?: string;
  status: OrgApprovalStatus;
  createdAt: number;
  expiresAt: number;
  decidedAt?: number;
}

export type JournalKind =
  | "org.created"
  | "seat.bound"
  | "seat.created"
  | "run.planned"
  | "run.started"
  | "step.done"
  | "run.spawned"
  | "hire.proposed"
  | "approval.decided"
  | "approval.expired"
  | "budget.warn"
  | "budget.pause"
  | "budget.override"
  | "run.done"
  | "run.failed"
  | "note";

/** One durable line of the audit journal. Append-only; never edited. */
export interface JournalEntry {
  id: string;
  orgId: string;
  taskId?: string;
  ts: number;
  kind: JournalKind;
  message: string;
}

/* ————————————————————————————————————————————————————————
   Role templates — the seats CompanyOS-style packs are made of
   ———————————————————————————————————————————————————————— */

export interface RoleTemplate {
  id: string;
  name: string;
  /** The trained persona's own name, for roster-sourced roles. */
  personaName?: string;
  tier: OrgTier;
  purpose: string;
  /** The brief a created coworker starts with. */
  instructions: string;
  /** The seat's planning allowance for the month, in cents. */
  monthlyCostCents: number;
  /** A curated face — rarer parts the name-grown faces rarely reach. */
  face: FaceSpec;
  /** Words that route a goal fragment to this role. */
  keywords: string[];
}

const EXEC_COST = 600_00;
const MANAGER_COST = 400_00;
const SPECIALIST_COST = 250_00;
const LEAF_COST = 120_00;

const BUILTIN_ROLE_TEMPLATES: RoleTemplate[] = [
  {
    id: "chief-executive",
    name: "Chief Executive",
    tier: "executive",
    purpose: "Owns the goal, makes the calls, reads every result back.",
    instructions:
      "You are the chief executive of this organization. You hold the goal, decide who does each part, read results back, and report to the owner with numbers. You propose hires; you never hire without the board's approval.",
    monthlyCostCents: EXEC_COST,
    face: { body: "squircle", coat: "glaze", eyes: "stern", mouth: "line", ears: "none", wear: "tie", dye: "cobalt" },
    keywords: ["strategy", "plan", "decide", "roadmap", "goal", "approve"],
  },
  {
    id: "chief-of-staff",
    name: "Chief of Staff",
    tier: "executive",
    purpose: "Runs the CEO's day: priorities, follow-ups, the morning brief.",
    instructions:
      "You are the chief of staff. You keep the CEO's priorities straight, chase loose ends, and turn scattered updates into one clear brief. You carry decisions down and results up, faithfully and without decoration.",
    monthlyCostCents: EXEC_COST,
    face: { body: "bean", coat: "glossy", eyes: "happy", mouth: "line", ears: "none", wear: "specs", dye: "iris" },
    keywords: ["brief", "priority", "coordinate", "follow up", "schedule", "report"],
  },
  {
    id: "ops-manager",
    name: "Operations Manager",
    tier: "manager",
    purpose: "Keeps the work moving: assignments, deadlines, unblocking.",
    instructions:
      "You are the operations manager. You turn goals into assignments, watch deadlines, and unblock people fast. When something stalls you say so plainly, with the cause and the fix you propose.",
    monthlyCostCents: MANAGER_COST,
    face: { body: "loaf", coat: "knit", eyes: "half", mouth: "line", ears: "bunny", wear: "headset", dye: "slate" },
    keywords: ["operations", "deadline", "assignment", "process", "track", "deliver"],
  },
  {
    id: "researcher",
    name: "Researcher",
    tier: "specialist",
    purpose: "Finds what is true: sources, benchmarks, competitor reads.",
    instructions:
      "You are the researcher. You gather evidence before opinions: primary sources first, numbers over adjectives, and every claim tied to where it came from. You flag what you could not verify instead of smoothing it over.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "gem", coat: "glass", eyes: "diamond", mouth: "none", ears: "none", wear: "monocle", dye: "sky" },
    keywords: ["research", "find", "source", "evidence", "benchmark", "competitor", "study"],
  },
  {
    id: "writer",
    name: "Writer",
    tier: "specialist",
    purpose: "Turns briefs into prose people actually finish reading.",
    instructions:
      "You are the writer. You write in the owner's voice, short sentences first, and you show your draft rather than describing it. Every claim you cannot back up, you cut.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "egg", coat: "plush", eyes: "spark", mouth: "cat", ears: "tuft", wear: "beret", dye: "coral" },
    keywords: ["write", "draft", "article", "post", "story", "copy", "blog"],
  },
  {
    id: "analyst",
    name: "Analyst",
    tier: "specialist",
    purpose: "Numbers into judgment: trends, costs, what changed and why.",
    instructions:
      "You are the analyst. You work from the numbers given, state the method, and separate signal from noise. Your verdict comes with the figure that supports it and the figure that would overturn it.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "hex", coat: "glaze", eyes: "square", mouth: "line", ears: "none", wear: "specs", dye: "jade" },
    keywords: ["analyze", "analyse", "data", "numbers", "cost", "trend", "measure", "report"],
  },
  {
    id: "engineer",
    name: "Engineer",
    tier: "specialist",
    purpose: "Builds and fixes: code, tools, automations that hold up.",
    instructions:
      "You are the engineer. You build the smallest thing that works, test it against the real case, and say plainly what remains fragile. You never claim a fix you did not run.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "tri", coat: "clay", eyes: "wide", mouth: "line", ears: "antenna", wear: "visor", dye: "teal" },
    keywords: ["build", "code", "fix", "automate", "tool", "bug", "integrate"],
  },
  {
    id: "designer",
    name: "Designer",
    tier: "specialist",
    purpose: "Makes things clear and good-looking: layouts, visuals, taste.",
    instructions:
      "You are the designer. You argue from the reader's eye, not from decoration. Every choice you make, you can say why it earns its place; anything that does not earn it, you remove.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "flower", coat: "glossy", eyes: "happy", mouth: "smile", ears: "none", wear: "bow", dye: "orchid" },
    keywords: ["design", "layout", "visual", "brand", "look", "illustration"],
  },
  {
    id: "marketer",
    name: "Marketer",
    tier: "specialist",
    purpose: "Finds the audience and the sentence that reaches them.",
    instructions:
      "You are the marketer. You name the audience, the promise, and the proof, in that order. You would rather ship one honest campaign than ten clever ones nobody can act on.",
    monthlyCostCents: SPECIALIST_COST,
    face: { body: "star", coat: "tabby", eyes: "wink", mouth: "smirk", ears: "cat", wear: "cap", dye: "saffron" },
    keywords: ["market", "campaign", "audience", "launch", "growth", "social", "sell"],
  },
  {
    /* The 67-role training roster also ships a fuller "support-lead" pack;
       this compact built-in keeps its own id so both stay selectable. */
    id: "support-lead-core",
    name: "Support Lead (core)",
    tier: "manager",
    purpose: "Owns the queue: answers first, closes loops, escalates well.",
    instructions:
      "You lead support. You answer from the record, keep promises you can keep, and escalate with the full context attached so nobody has to ask twice.",
    monthlyCostCents: MANAGER_COST,
    face: { body: "round", coat: "fleece", eyes: "happy", mouth: "smile", ears: "bear", wear: "headset", dye: "fern" },
    keywords: ["support", "ticket", "customer", "reply", "help", "queue"],
  },
  {
    id: "finance-controller",
    name: "Finance Controller",
    tier: "manager",
    purpose: "Watches the wallet: spend against plan, runway, surprises.",
    instructions:
      "You are the finance controller. You track spend against the plan, call out drift early, and never let a pleasant number hide an unpleasant trend. Your reports show the derivation, not just the total.",
    monthlyCostCents: MANAGER_COST,
    face: { body: "shield", coat: "glaze", eyes: "stern", mouth: "line", ears: "none", wear: "monocle", dye: "ink" },
    keywords: ["finance", "budget", "spend", "cost", "invoice", "runway", "money"],
  },
  {
    id: "qa-reviewer",
    name: "QA Reviewer",
    tier: "leaf",
    purpose: "Checks the work against the brief before it reaches the owner.",
    instructions:
      "You are the QA reviewer. You check finished work against its brief, line by line, and report what matches, what drifts, and what is missing. You execute checks; you do not assign work.",
    monthlyCostCents: LEAF_COST,
    face: { body: "arch", coat: "glossy", eyes: "lash", mouth: "line", ears: "none", wear: "none", dye: "ash" },
    keywords: ["review", "check", "verify", "test", "quality", "audit"],
  },
  {
    id: "executor",
    name: "Executor",
    tier: "leaf",
    purpose: "Takes one clear assignment and finishes it, start to end.",
    instructions:
      "You are the executor. You take one clear assignment and finish it. You report done only when the artifact exists, and you name anything that blocked you instead of working around it silently.",
    monthlyCostCents: LEAF_COST,
    face: { body: "pill", coat: "clay", eyes: "bead", mouth: "line", ears: "floppy", wear: "lanyard", dye: "moss" },
    keywords: ["do", "run", "prepare", "collect", "file", "send"],
  },
  {
    id: "archivist",
    name: "Archivist",
    tier: "leaf",
    purpose: "Keeps the record straight: files, notes, what was decided when.",
    instructions:
      "You are the archivist. You keep the record accurate and findable: what was decided, by whom, and where the evidence lives. Nothing you file is quietly edited later.",
    monthlyCostCents: LEAF_COST,
    face: { body: "cloud", coat: "fleece", eyes: "sleepy", mouth: "none", ears: "fin", wear: "beanie", dye: "cocoa" },
    keywords: ["archive", "file", "record", "note", "organize", "document"],
  },
];

/**
 * The merged role library: the 14 built-in seats plus the 67-role
 * CompanyOS training roster. Ids are unique across both sets.
 */
export const ROLE_TEMPLATES: RoleTemplate[] = [
  ...BUILTIN_ROLE_TEMPLATES,
  ...COWORKER_ROLE_PACKS,
];

export function roleTemplate(id: string | undefined): RoleTemplate | undefined {
  return id ? ROLE_TEMPLATES.find((role) => role.id === id) : undefined;
}

/* ————————————————————————————————————————————————————————
   Organization templates (one-click charts)
   ———————————————————————————————————————————————————————— */

export interface OrgTemplateSeat {
  roleId: string;
  /** The role id of this seat's manager (first earlier seat with that role). */
  reportsTo?: string;
}

export interface OrgTemplate {
  id: string;
  name: string;
  blurb: string;
  seats: OrgTemplateSeat[];
  /** A sensible monthly cap to prefill when this chart is picked. */
  suggestedBudgetCents?: number;
}

export const ORG_TEMPLATES: OrgTemplate[] = [
  {
    id: "starter-crew",
    name: "Starter crew",
    blurb: "A CEO, a chief of staff, and two executors. Enough to feel the machine turn.",
    seats: [
      { roleId: "chief-executive" },
      { roleId: "chief-of-staff", reportsTo: "chief-executive" },
      { roleId: "executor", reportsTo: "chief-of-staff" },
      { roleId: "executor", reportsTo: "chief-of-staff" },
    ],
  },
  {
    id: "content-studio",
    name: "Content studio",
    blurb: "Research in, writing out, QA before anything reaches you.",
    seats: [
      { roleId: "chief-executive" },
      { roleId: "writer", reportsTo: "chief-executive" },
      { roleId: "researcher", reportsTo: "chief-executive" },
      { roleId: "qa-reviewer", reportsTo: "writer" },
    ],
  },
  {
    id: "research-lab",
    name: "Research lab",
    blurb: "Two researchers feeding one analyst who turns findings into judgment.",
    seats: [
      { roleId: "chief-executive" },
      { roleId: "researcher", reportsTo: "chief-executive" },
      { roleId: "researcher", reportsTo: "chief-executive" },
      { roleId: "analyst", reportsTo: "researcher" },
    ],
  },
  {
    id: "ops-desk",
    name: "Ops desk",
    blurb: "An operations manager, a support lead, and executors under both.",
    seats: [
      { roleId: "chief-executive" },
      { roleId: "ops-manager", reportsTo: "chief-executive" },
      { roleId: "support-lead-core", reportsTo: "ops-manager" },
      { roleId: "executor", reportsTo: "support-lead-core" },
      { roleId: "executor", reportsTo: "ops-manager" },
    ],
  },
  {
    id: "product-squad",
    name: "Product squad",
    blurb: "Engineering and design under one ops manager, QA at the end of the line.",
    seats: [
      { roleId: "chief-executive" },
      { roleId: "ops-manager", reportsTo: "chief-executive" },
      { roleId: "engineer", reportsTo: "ops-manager" },
      { roleId: "designer", reportsTo: "ops-manager" },
      { roleId: "qa-reviewer", reportsTo: "engineer" },
    ],
  },
  {
    id: "companyos-67",
    name: "CompanyOS 67",
    blurb:
      "The full trained coworker roster: 18 executives and 49 department roles, seated under the CEO.",
    seats: [...COWORKER_CHART_SEATS],
    suggestedBudgetCents: 24000_00,
  },
];

export function orgTemplate(id: string | undefined): OrgTemplate | undefined {
  return id ? ORG_TEMPLATES.find((template) => template.id === id) : undefined;
}

/** The face a template seat is born wearing, as a stored face string. */
export function templateFace(role: RoleTemplate): string {
  return writeFace(role.face);
}

/* ————————————————————————————————————————————————————————
   Tree math — depth, caps, the spawn lattice
   ———————————————————————————————————————————————————————— */

export function orgMembers(members: OrgMember[], orgId: string): OrgMember[] {
  return members.filter((member) => member.orgId === orgId);
}

export function childrenOf(members: OrgMember[], memberId: string): OrgMember[] {
  return members.filter((member) => member.managerId === memberId);
}

export function memberById(members: OrgMember[], id: string | undefined): OrgMember | undefined {
  return id ? members.find((member) => member.id === id) : undefined;
}

/** The root seat — the CEO chair. Absent until the first seat is added. */
export function rootMember(members: OrgMember[], orgId: string): OrgMember | undefined {
  return orgMembers(members, orgId).find((member) => !member.managerId);
}

/**
 * A child's caps: the narrower of the parent's and the organization's.
 * Caps only ever decrease down the tree — a seat can never grant more
 * spawning room than it inherited.
 */
export function childCaps(
  org: { depthCap: number; breadthCap: number },
  parent: Pick<OrgMember, "depthCap" | "breadthCap"> | undefined,
): { depthCap: number; breadthCap: number } {
  return {
    depthCap: Math.min(org.depthCap, parent?.depthCap ?? org.depthCap),
    breadthCap: Math.min(org.breadthCap, parent?.breadthCap ?? org.breadthCap),
  };
}

export interface SpawnVerdict {
  ok: boolean;
  /** Why not — shown to the person (and the agent) as an observation. */
  reason?: string;
}

/**
 * May `parent` spawn a child seat right now? The lattice, in order:
 * budget pause first (the wallet is closed), then the leaf rule (executors
 * execute; they never hire), then depth, then breadth.
 */
export function canSpawn(args: {
  org: Organization;
  members: OrgMember[];
  parentId?: string;
  now?: number;
}): SpawnVerdict {
  const { org, members, parentId } = args;
  const now = args.now ?? Date.now();
  const budget = budgetState(org, members, now);
  if (budget.level === "paused") {
    return {
      ok: false,
      reason: `This organization's wallet is paused at its $${formatMoney(org.monthlyBudgetCents)} cap. A board override is needed before anyone new is seated.`,
    };
  }
  if (!parentId) {
    // Seating the first (root) seat is always allowed within the hard bounds.
    return { ok: true };
  }
  const parent = memberById(members, parentId);
  if (!parent) return { ok: false, reason: "That manager seat no longer exists." };
  if (parent.tier === "leaf") {
    return {
      ok: false,
      reason: `${parent.name} is a leaf seat: it executes work but never hires. Seat its manager instead.`,
    };
  }
  if (parent.depth + 1 > parent.depthCap) {
    return {
      ok: false,
      reason: `${parent.name} is already at the depth ceiling (${parent.depthCap}). The chart goes no deeper.`,
    };
  }
  const siblings = childrenOf(members, parentId).length;
  if (siblings >= parent.breadthCap) {
    return {
      ok: false,
      reason: `${parent.name} already has ${parent.breadthCap} reports — the breadth ceiling. Seat the rest under someone else.`,
    };
  }
  return { ok: true };
}

/* ————————————————————————————————————————————————————————
   The wallet (Paperclip's budget law, honestly labelled)
   ———————————————————————————————————————————————————————— */

export type BudgetLevel = "ok" | "warn" | "paused";

export interface BudgetState {
  /** Sum of seat allowances — the committed monthly spend. */
  committedCents: number;
  pct: number;
  level: BudgetLevel;
  overrideActive: boolean;
}

/**
 * The wallet reads seat allowances against the cap. At the warn line the
 * chart shows amber; at 100% new seats and runs pause until the board
 * grants an override (which lifts the pause, never the arithmetic).
 */
export function budgetState(org: Organization, members: OrgMember[], now = Date.now()): BudgetState {
  const committedCents = orgMembers(members, org.id).reduce(
    (sum, member) => sum + Math.max(0, member.monthlyCostCents),
    0,
  );
  const cap = Math.max(1, org.monthlyBudgetCents);
  const pct = Math.round((committedCents / cap) * 100);
  const overrideActive = org.budgetOverrideUntil !== undefined && org.budgetOverrideUntil > now;
  let level: BudgetLevel = "ok";
  if (pct >= 100 && !overrideActive) level = "paused";
  else if (pct >= org.warnPct) level = "warn";
  return { committedCents, pct, level, overrideActive };
}

export function formatMoney(cents: number): string {
  const dollars = Math.round(cents / 100);
  return dollars.toLocaleString("en-US");
}

/* ————————————————————————————————————————————————————————
   Approvals (Restate's durable promise, with a timeout)
   ———————————————————————————————————————————————————————— */

/** An approval is expired once its deadline has passed while still pending. */
export function approvalExpired(approval: OrgApproval, now = Date.now()): boolean {
  return approval.status === "pending" && approval.expiresAt <= now;
}

/** The live status of an approval after expiry is applied. */
export function liveApprovalStatus(approval: OrgApproval, now = Date.now()): OrgApprovalStatus {
  return approvalExpired(approval, now) ? "expired" : approval.status;
}

/* ————————————————————————————————————————————————————————
   The planner (Magentic decomposition, our own heuristic)
   ———————————————————————————————————————————————————————— */

/** Whole-word keyword hit: "do" matches "do it", never "doctor". */
function keywordHit(lowerText: string, keyword: string): boolean {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}\\b`).test(lowerText);
}

/** The role whose keywords best match a fragment of goal text. */
export function suggestRoleForText(text: string): RoleTemplate | undefined {
  const lower = text.toLowerCase();
  let best: RoleTemplate | undefined;
  let bestScore = 0;
  for (const role of ROLE_TEMPLATES) {
    if (role.tier === "leaf" && role.id !== "executor") continue;
    let score = 0;
    for (const keyword of role.keywords) {
      if (keywordHit(lower, keyword)) score += keyword.includes(" ") ? 2 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = role;
    }
  }
  return bestScore > 0 ? best : undefined;
}

function memberScore(member: OrgMember, text: string): number {
  const lower = text.toLowerCase();
  let score = 0;
  const template = roleTemplate(member.roleId);
  const haystacks = [member.name.toLowerCase(), member.job.toLowerCase(), ...(template?.keywords ?? [])];
  for (const haystack of haystacks) {
    if (haystack && lower.includes(haystack)) score += 3;
  }
  for (const keyword of template?.keywords ?? []) {
    if (keywordHit(lower, keyword)) score += 1;
  }
  // Specialists outrank the CEO chair for doing work; the CEO reviews.
  if (member.tier === "specialist") score += 2;
  if (member.tier === "manager") score += 1;
  if (!member.managerId) score -= 2;
  return score;
}

/** The seat best fit for a fragment of work, or undefined when nobody fits. */
export function bestMemberForText(members: OrgMember[], text: string): OrgMember | undefined {
  let best: OrgMember | undefined;
  let bestScore = -Infinity;
  for (const member of members) {
    const score = memberScore(member, text);
    if (score > bestScore) {
      bestScore = score;
      best = member;
    }
  }
  return best;
}

/** Split a goal into its parts on commas, semicolons and " and then ". */
export function decomposeGoal(goal: string): string[] {
  const parts = goal
    .split(/[,;]|\s+and then\s+|\s+then\s+/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 2);
  return (parts.length > 0 ? parts : [goal.trim()]).slice(0, 5);
}

export interface OrgPlan {
  pattern: OrgPatternId;
  steps: PlanStep[];
  /** The role to hire when a step has nobody to take it. */
  hire?: { roleId: string; reason: string };
}

/**
 * Shape a goal into a run, the way the chosen pattern prescribes. Pure:
 * the same goal, chart and pattern always produce the same plan. When a
 * part of the work has no seat to take it, the plan carries a hire
 * proposal instead of pretending otherwise.
 */
export function buildPlan(args: {
  goal: string;
  pattern: OrgPatternId;
  members: OrgMember[];
}): OrgPlan {
  const { goal, pattern, members } = args;
  const root = members.find((member) => !member.managerId);
  const workers = members.filter((member) => member.id !== root?.id);
  const ceoStep = (title: string, detail: string): PlanStep => ({
    memberId: root?.id,
    roleId: root?.roleId,
    title,
    detail,
  });

  const stepFor = (text: string, title: string): PlanStep => {
    // When the fitting role exists in the chart, its holder takes the step.
    // When it does not, the step waits unassigned for a hire — the planner
    // never quietly hands specialist work to whoever happens to be near.
    const suggested = suggestRoleForText(text);
    if (suggested) {
      const holder = members.find((member) => member.roleId === suggested.id);
      if (!holder) return { roleId: suggested.id, title, detail: text };
      return { memberId: holder.id, roleId: holder.roleId, title, detail: text };
    }
    const member = bestMemberForText(members, text);
    return {
      memberId: member?.id,
      roleId: member?.roleId,
      title,
      detail: text,
    };
  };

  if (pattern === "handoff") {
    const step = stepFor(goal, `Hand off: ${goal}`);
    const steps = [step, ceoStep("Read back", "The CEO reads the result, checks it against the goal, and reports to the owner.")];
    return { pattern, steps, hire: hireForStep(step, members, workers) };
  }

  if (pattern === "sequential") {
    const ordered = [...workers].sort((a, b) => a.depth - b.depth || a.createdAt - b.createdAt);
    const parts = decomposeGoal(goal);
    const steps: PlanStep[] = ordered.map((member, index) => {
      const part = parts[index % parts.length] ?? goal;
      return {
        memberId: member.id,
        roleId: member.roleId,
        title: `${member.name}: ${part}`,
        detail: part,
      };
    });
    if (steps.length === 0) {
      const step = stepFor(goal, goal);
      return { pattern, steps: [step, ceoStep("Read back", "The CEO reads the result and reports to the owner.")], hire: hireForStep(step, members, workers) };
    }
    steps.push(ceoStep("Read back", "The CEO reads the chain's output and reports to the owner."));
    return { pattern, steps };
  }

  if (pattern === "concurrent") {
    const parts = decomposeGoal(goal);
    const steps: PlanStep[] = [];
    if (workers.length > 0) {
      workers.forEach((member, index) => {
        const part = parts[index % parts.length] ?? goal;
        steps.push({ memberId: member.id, roleId: member.roleId, title: `${member.name}: ${part}`, detail: part });
      });
    }
    steps.push(ceoStep("Reconcile", "The CEO reconciles the parallel results into one answer for the owner."));
    const hire = workers.length === 0 ? hireForGoal(goal, members) : undefined;
    return { pattern, steps, hire };
  }

  if (pattern === "group") {
    const steps: PlanStep[] = [
      ceoStep("Group discussion", `The whole company discusses: ${goal}`),
    ];
    const best = bestMemberForText(workers.length > 0 ? workers : members, goal);
    if (best && best.id !== root?.id) {
      steps.push({ memberId: best.id, roleId: best.roleId, title: `${best.name} acts`, detail: goal });
    }
    steps.push(ceoStep("Decision", "The CEO calls the decision and reports it with the group's reasoning."));
    const hire =
      workers.length === 0 ? hireForGoal(goal, members) : undefined;
    return { pattern, steps, hire };
  }

  // magentic — decompose, assign each part, hire where nobody fits
  const parts = decomposeGoal(goal);
  const steps: PlanStep[] = [];
  let hire: OrgPlan["hire"];
  for (const part of parts) {
    const step = stepFor(part, part);
    steps.push(step);
    if (!hire) {
      const found = hireForStep(step, members, workers, part);
      if (found) hire = found;
    }
  }
  steps.push(ceoStep("Read back", "The CEO reads every part together and reports to the owner."));
  return { pattern, steps, hire };
}

function hireForGoal(goal: string, members: OrgMember[]): OrgPlan["hire"] {
  const suggested = suggestRoleForText(goal) ?? roleTemplate("executor");
  if (!suggested) return undefined;
  const already = members.some((member) => member.roleId === suggested.id);
  if (already && suggested.id !== "executor") return undefined;
  return {
    roleId: suggested.id,
    reason: `Nobody in this chart does "${suggested.name}" work yet, and the goal needs it.`,
  };
}

function hireForStep(
  step: PlanStep,
  members: OrgMember[],
  workers: OrgMember[],
  text?: string,
): OrgPlan["hire"] {
  // An unassigned step already carries the role it is waiting for.
  if (!step.memberId && step.roleId) {
    const role = roleTemplate(step.roleId);
    if (role) {
      return {
        roleId: role.id,
        reason: `Nobody in this chart does "${role.name}" work yet, and the goal needs it.`,
      };
    }
  }
  // Otherwise: a step with no plausible owner at all becomes a hire proposal.
  const assigned = memberById(members, step.memberId);
  const fragment = text ?? step.detail;
  if (assigned && assigned.managerId) return undefined;
  if (workers.length > 0 && assigned) return undefined;
  return hireForGoal(fragment, members);
}

/* ————————————————————————————————————————————————————————
   Briefs and ids
   ———————————————————————————————————————————————————————— */

/**
 * The brief a bound seat receives for its step: scoped to this task, this
 * step, and this organization — and it says so, so the seat's authority
 * ends where the task ends.
 */
export function stepBrief(args: {
  org: Organization;
  task: OrgTask;
  step: PlanStep;
  member: OrgMember;
}): string {
  const { org, task, step, member } = args;
  const manager = member.managerId ? "your manager" : "the owner";
  const lines = [
    `Organization: ${org.name} — ${org.goal}`,
    `Task: ${task.goal}`,
    `Your part: ${step.detail}`,
    `You report to ${manager} in this chart.`,
    "Scope: this brief covers this step only. Work outside it needs a new assignment from your manager or the owner.",
  ];
  const brief = lines.join("\n");
  return brief.length > BRIEF_MAX_CHARS ? brief.slice(0, BRIEF_MAX_CHARS) : brief;
}

/** A short, sortable unique id without a dependency. */
export function newId(prefix: string): string {
  const random =
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}${random}`;
}

/** A name that does not collide inside the chart. */
export function uniqueSeatName(members: OrgMember[], orgId: string, wanted: string): string {
  const taken = new Set(orgMembers(members, orgId).map((member) => member.name));
  if (!taken.has(wanted)) return wanted;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${wanted} ${n}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${wanted} ${Date.now().toString(36)}`;
}
