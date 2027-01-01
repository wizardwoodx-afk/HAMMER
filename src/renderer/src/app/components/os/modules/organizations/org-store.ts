"use client";

/* ============================================================================
   ORGANIZATIONS — the store
   ----------------------------------------------------------------------------
   One persisted store holds every organization, its seats, runs, approvals
   and journal. Persistence is the durability story (Restate's journal,
   landed locally): a run planned before lunch is still planned — and still
   resumable — after the app closes, because the plan and its journal are
   on disk, not in memory.

   Hires are board-gated (Paperclip): the planner proposes, the owner
   approves, and only then is a real coworker created through the same
   bridge the Agents page uses. If the bridge is absent (a preview window,
   a test), the seat stays unbound and the journal says so plainly.
   ============================================================================ */

import { create } from "zustand";
import { persist } from "zustand/middleware";
import { engineIds } from "@shared/engines";
import type { EngineId } from "@shared/engines";
import { DYES } from "../agents/faces/spec";
import { rememberFaces } from "../agents/faces/face-store";
import { teammateBridge, toTeammate, type TeammateView } from "../agents/teammates";
import {
  APPROVAL_TTL_MS,
  JOURNAL_CAP,
  buildPlan,
  budgetState,
  canSpawn,
  childCaps,
  memberById,
  newId,
  orgMembers,
  orgTemplate,
  roleTemplate,
  rootMember,
  sanitizeCaps,
  stepBrief,
  templateFace,
  uniqueSeatName,
  type JournalEntry,
  type JournalKind,
  type OrgApproval,
  type OrgMember,
  type OrgPatternId,
  type OrgTask,
  type Organization,
  type PlanStep,
  type RoleTemplate,
} from "./org-model";

export type {
  JournalEntry,
  OrgApproval,
  OrgMember,
  OrgTask,
  Organization,
} from "./org-model";

/* ————————————————————————————————————————————————————————
   The coworker bridge, from a seat
   ———————————————————————————————————————————————————————— */

function defaultEngineId(): EngineId {
  return engineIds()[0] ?? "personal";
}

/**
 * Create the real coworker for a seat through the teammate bridge. Returns
 * the created view, or undefined when the bridge is not there — the caller
 * journals that honestly instead of pretending a seat was filled.
 */
async function createCoworkerForSeat(
  role: RoleTemplate,
  seatName: string,
): Promise<TeammateView | undefined> {
  const create = teammateBridge()?.create;
  if (!create) return undefined;
  const engineId = defaultEngineId();
  const face = templateFace(role);
  const created = await create({
    name: seatName.slice(0, 64),
    job: role.name.slice(0, 240),
    description: role.purpose.slice(0, 2000),
    instructions: role.instructions.slice(0, 12000),
    engineId,
    avatarFace: face,
    avatarHue: DYES[role.face.dye].hue,
  });
  const view = toTeammate(created);
  if (view) rememberFaces([view]);
  return view ?? undefined;
}

/** Append a task-scoped brief to an org-created coworker's instructions. */
async function briefCoworker(teammateId: string | undefined, instructions: string): Promise<boolean> {
  const update = teammateBridge()?.update;
  if (!update || !teammateId) return false;
  await update({ id: teammateId, instructions: instructions.slice(0, 12000) });
  return true;
}

/* ————————————————————————————————————————————————————————
   Store shape
   ———————————————————————————————————————————————————————— */

interface OrgState {
  organizations: Organization[];
  members: OrgMember[];
  tasks: OrgTask[];
  approvals: OrgApproval[];
  journal: JournalEntry[];

  createOrganization: (input: {
    name: string;
    goal: string;
    templateId?: string;
    monthlyBudgetCents?: number;
    depthCap?: number;
    breadthCap?: number;
  }) => Organization;
  deleteOrganization: (id: string) => void;
  setBudget: (orgId: string, monthlyBudgetCents: number) => void;

  /** Bind one of the owner's existing agents into a seat (direct add). */
  bindExistingAgent: (args: {
    orgId: string;
    teammate: {
      id: string;
      name: string;
      job?: string;
      avatarFace?: string;
      avatarHue?: number;
    };
    managerId?: string;
    roleId?: string;
  }) => OrgMember | undefined;

  /** Seat a role-template chair under a manager (governor-checked). */
  seatFromTemplate: (args: {
    orgId: string;
    roleId: string;
    managerId?: string;
    name?: string;
  }) => { member?: OrgMember; reason?: string };

  /** Create the real coworker for an unbound seat. */
  createAgentForSeat: (memberId: string) => Promise<boolean>;

  proposeHire: (args: {
    orgId: string;
    roleId: string;
    managerId?: string;
    reason: string;
    taskId?: string;
  }) => OrgApproval;

  /** Ask the board to lift a wallet pause (Paperclip's budget override). */
  proposeBudgetOverride: (orgId: string) => OrgApproval | undefined;

  decideApproval: (approvalId: string, approve: boolean) => Promise<void>;
  sweepExpired: () => void;

  planRun: (args: { orgId: string; goal: string; pattern: OrgPatternId }) => OrgTask;
  runTask: (taskId: string) => Promise<void>;
  cancelTask: (taskId: string) => void;
}

function appendJournal(
  journal: JournalEntry[],
  entry: Omit<JournalEntry, "id" | "ts">,
): JournalEntry[] {
  const next = [...journal, { ...entry, id: newId("jr"), ts: Date.now() }];
  const orgEntries = next.filter((item) => item.orgId === entry.orgId);
  if (orgEntries.length <= JOURNAL_CAP) return next;
  const drop = new Set(orgEntries.slice(0, orgEntries.length - JOURNAL_CAP).map((item) => item.id));
  return next.filter((item) => !drop.has(item.id));
}

function buildSeat(args: {
  org: Organization;
  members: OrgMember[];
  name: string;
  job: string;
  roleId?: string;
  tier: OrgMember["tier"];
  managerId?: string;
  teammateId?: string;
  avatarFace?: string;
  avatarHue?: number;
  monthlyCostCents: number;
}): OrgMember {
  const parent = memberById(args.members, args.managerId);
  const caps = childCaps(args.org, parent);
  return {
    id: newId("seat"),
    orgId: args.org.id,
    teammateId: args.teammateId,
    name: args.name,
    job: args.job,
    roleId: args.roleId,
    tier: args.tier,
    managerId: args.managerId,
    depth: parent ? parent.depth + 1 : 0,
    depthCap: caps.depthCap,
    breadthCap: caps.breadthCap,
    avatarFace: args.avatarFace,
    avatarHue: args.avatarHue,
    monthlyCostCents: Math.max(0, Math.round(args.monthlyCostCents)),
    createdAt: Date.now(),
  };
}

export const useOrgStore = create<OrgState>()(
  persist(
    (set, get) => {
      const journal = (entry: Omit<JournalEntry, "id" | "ts">) =>
        set((state) => ({ journal: appendJournal(state.journal, entry) }));

      const noteBudgetCrossing = (orgId: string, beforeMembers: OrgMember[]) => {
        const state = get();
        const org = state.organizations.find((item) => item.id === orgId);
        if (!org) return;
        const before = budgetState(org, beforeMembers);
        const after = budgetState(org, state.members);
        if (after.level === "warn" && before.level === "ok") {
          journal({ orgId, kind: "budget.warn", message: `Seat allowance crossed ${org.warnPct}% of the monthly cap.` });
        }
        if (after.level === "paused" && before.level !== "paused") {
          journal({ orgId, kind: "budget.pause", message: "The wallet reached its cap: new seats and runs are paused until a board override." });
        }
      };

      return {
        organizations: [],
        members: [],
        tasks: [],
        approvals: [],
        journal: [],

        createOrganization: ({ name, goal, templateId, monthlyBudgetCents, depthCap, breadthCap }) => {
          const caps = sanitizeCaps({ depthCap, breadthCap });
          const now = Date.now();
          const org: Organization = {
            id: newId("org"),
            name: name.trim() || "Untitled organization",
            goal: goal.trim(),
            monthlyBudgetCents: Math.max(0, Math.round(monthlyBudgetCents ?? 2000_00)),
            warnPct: caps.warnPct,
            depthCap: caps.depthCap,
            breadthCap: caps.breadthCap,
            createdAt: now,
            updatedAt: now,
          };
          const seats: OrgMember[] = [];
          const template = orgTemplate(templateId);
          if (template) {
            const byRole = new Map<string, OrgMember>();
            for (const seat of template.seats) {
              const role = roleTemplate(seat.roleId);
              if (!role) continue;
              const manager = seat.reportsTo ? byRole.get(seat.reportsTo) : undefined;
              const member = buildSeat({
                org,
                members: seats,
                name: uniqueSeatName(seats, org.id, role.personaName ?? role.name),
                job: role.name,
                roleId: role.id,
                tier: role.tier,
                managerId: manager?.id,
                avatarFace: templateFace(role),
                avatarHue: DYES[role.face.dye].hue,
                monthlyCostCents: role.monthlyCostCents,
              });
              seats.push(member);
              if (!byRole.has(role.id)) byRole.set(role.id, member);
            }
          }
          set((state) => ({
            organizations: [...state.organizations, org],
            members: [...state.members, ...seats],
          }));
          journal({
            orgId: org.id,
            kind: "org.created",
            message: template
              ? `“${org.name}” founded from the ${template.name} chart with ${seats.length} seat(s).`
              : `“${org.name}” founded by hand.`,
          });
          return org;
        },

        deleteOrganization: (id) => {
          set((state) => ({
            organizations: state.organizations.filter((org) => org.id !== id),
            members: state.members.filter((member) => member.orgId !== id),
            tasks: state.tasks.filter((task) => task.orgId !== id),
            approvals: state.approvals.filter((approval) => approval.orgId !== id),
            journal: state.journal.filter((entry) => entry.orgId !== id),
          }));
        },

        setBudget: (orgId, monthlyBudgetCents) => {
          set((state) => ({
            organizations: state.organizations.map((org) =>
              org.id === orgId
                ? { ...org, monthlyBudgetCents: Math.max(0, Math.round(monthlyBudgetCents)), updatedAt: Date.now() }
                : org,
            ),
          }));
        },

        bindExistingAgent: ({ orgId, teammate, managerId, roleId }) => {
          const state = get();
          const org = state.organizations.find((item) => item.id === orgId);
          if (!org) return undefined;
          const verdict = canSpawn({ org, members: state.members, parentId: managerId });
          if (!verdict.ok) {
            journal({ orgId, kind: "note", message: `Bind refused: ${verdict.reason ?? "the governor said no."}` });
            return undefined;
          }
          const template = roleTemplate(roleId);
          const tier = template?.tier ?? (!managerId ? "executive" : "specialist");
          const member = buildSeat({
            org,
            members: state.members,
            name: uniqueSeatName(state.members, orgId, teammate.name),
            job: teammate.job || template?.name || "Coworker",
            roleId,
            tier,
            managerId,
            teammateId: teammate.id,
            avatarFace: teammate.avatarFace,
            avatarHue: teammate.avatarHue,
            monthlyCostCents: template?.monthlyCostCents ?? 150_00,
          });
          const before = state.members;
          set((next) => ({ members: [...next.members, member] }));
          journal({
            orgId,
            kind: "seat.bound",
            message: `${member.name} seated${managerId ? " under " + (memberById(before, managerId)?.name ?? "their manager") : " at the root of the chart"}.`,
          });
          noteBudgetCrossing(orgId, before);
          return member;
        },

        seatFromTemplate: ({ orgId, roleId, managerId, name }) => {
          const state = get();
          const org = state.organizations.find((item) => item.id === orgId);
          const role = roleTemplate(roleId);
          if (!org || !role) return { reason: "That organization or role no longer exists." };
          const verdict = canSpawn({ org, members: state.members, parentId: managerId });
          if (!verdict.ok) return { reason: verdict.reason };
          const member = buildSeat({
            org,
            members: state.members,
            name: uniqueSeatName(state.members, orgId, name?.trim() || role.personaName || role.name),
            job: role.name,
            roleId: role.id,
            tier: role.tier,
            managerId,
            avatarFace: templateFace(role),
            avatarHue: DYES[role.face.dye].hue,
            monthlyCostCents: role.monthlyCostCents,
          });
          const before = state.members;
          set((next) => ({ members: [...next.members, member] }));
          journal({ orgId, kind: "note", message: `${member.name} seated (unbound chair — no coworker yet).` });
          noteBudgetCrossing(orgId, before);
          return { member };
        },

        createAgentForSeat: async (memberId) => {
          const state = get();
          const member = memberById(state.members, memberId);
          const role = roleTemplate(member?.roleId);
          if (!member || !role || member.teammateId) return false;
          const view = await createCoworkerForSeat(role, member.name).catch(() => undefined);
          if (!view) {
            journal({
              orgId: member.orgId,
              kind: "note",
              message: `Could not create a coworker for ${member.name}: the bridge did not answer. The seat stays unbound.`,
            });
            return false;
          }
          set((next) => ({
            members: next.members.map((item) =>
              item.id === memberId ? { ...item, teammateId: view.id, avatarFace: view.avatarFace ?? item.avatarFace } : item,
            ),
          }));
          journal({ orgId: member.orgId, kind: "seat.created", message: `${member.name} is now a real coworker (${view.id}).` });
          return true;
        },

        proposeHire: ({ orgId, roleId, managerId, reason, taskId }) => {
          const now = Date.now();
          const role = roleTemplate(roleId);
          const approval: OrgApproval = {
            id: newId("appr"),
            orgId,
            kind: "hire",
            summary: `Hire a ${role?.name ?? "coworker"}: ${reason}`,
            roleId,
            managerId,
            taskId,
            status: "pending",
            createdAt: now,
            expiresAt: now + APPROVAL_TTL_MS,
          };
          set((state) => ({ approvals: [...state.approvals, approval] }));
          journal({ orgId, taskId, kind: "hire.proposed", message: approval.summary });
          return approval;
        },

        proposeBudgetOverride: (orgId) => {
          const org = get().organizations.find((item) => item.id === orgId);
          if (!org) return undefined;
          const now = Date.now();
          const approval: OrgApproval = {
            id: newId("appr"),
            orgId,
            kind: "budget_override",
            summary: "Override the wallet pause: lift the monthly cap pause for 30 days while the board decides the new allowance.",
            status: "pending",
            createdAt: now,
            expiresAt: now + APPROVAL_TTL_MS,
          };
          set((state) => ({ approvals: [...state.approvals, approval] }));
          journal({ orgId, kind: "note", message: `Override requested: ${approval.summary}` });
          return approval;
        },

        decideApproval: async (approvalId, approve) => {
          const state = get();
          const approval = state.approvals.find((item) => item.id === approvalId);
          if (!approval || approval.status !== "pending") return;
          const now = Date.now();
          if (approval.expiresAt <= now) {
            set((next) => ({
              approvals: next.approvals.map((item) =>
                item.id === approvalId ? { ...item, status: "expired" as const } : item,
              ),
            }));
            journal({ orgId: approval.orgId, taskId: approval.taskId, kind: "approval.expired", message: approval.summary });
            return;
          }
          set((next) => ({
            approvals: next.approvals.map((item) =>
              item.id === approvalId
                ? { ...item, status: approve ? ("approved" as const) : ("rejected" as const), decidedAt: now }
                : item,
            ),
          }));
          journal({
            orgId: approval.orgId,
            taskId: approval.taskId,
            kind: "approval.decided",
            message: `${approve ? "Approved" : "Rejected"}: ${approval.summary}`,
          });
          if (!approve) return;

          if (approval.kind === "budget_override") {
            const until = now + 30 * 24 * 60 * 60 * 1000;
            set((next) => ({
              organizations: next.organizations.map((org) =>
                org.id === approval.orgId ? { ...org, budgetOverrideUntil: until, updatedAt: now } : org,
              ),
            }));
            journal({ orgId: approval.orgId, taskId: approval.taskId, kind: "budget.override", message: "Board override granted: the wallet pause is lifted for 30 days." });
            return;
          }

          if (approval.kind === "hire" && approval.roleId) {
            const fresh = get();
            const org = fresh.organizations.find((item) => item.id === approval.orgId);
            const role = roleTemplate(approval.roleId);
            if (!org || !role) return;
            const managerId = approval.managerId ?? rootMember(fresh.members, org.id)?.id;
            const verdict = canSpawn({ org, members: fresh.members, parentId: managerId });
            if (!verdict.ok) {
              journal({ orgId: org.id, taskId: approval.taskId, kind: "note", message: `Hire approved but the seat cannot be filled: ${verdict.reason ?? "the governor said no."}` });
              return;
            }
            const member = buildSeat({
              org,
              members: fresh.members,
              name: uniqueSeatName(fresh.members, org.id, role.personaName ?? role.name),
              job: role.name,
              roleId: role.id,
              tier: role.tier,
              managerId,
              avatarFace: templateFace(role),
              avatarHue: DYES[role.face.dye].hue,
              monthlyCostCents: role.monthlyCostCents,
            });
            const before = fresh.members;
            set((next) => ({ members: [...next.members, member] }));
            journal({ orgId: org.id, taskId: approval.taskId, kind: "seat.created", message: `${member.name} seated by board-approved hire.` });
            noteBudgetCrossing(org.id, before);
            // Try to make the seat real now; the journal records either way.
            await get().createAgentForSeat(member.id);
            // Attach the new seat to every step waiting for this role. If
            // another step is still seatless, the CEO proposes the next
            // hire right away and the run keeps waiting — one hire at a
            // time, each with the board's own yes.
            if (approval.taskId) {
              const taskNow = get().tasks.find((task) => task.id === approval.taskId);
              const steps = (taskNow?.steps ?? []).map((step) =>
                !step.memberId && step.roleId === role.id ? { ...step, memberId: member.id } : step,
              );
              const stillWaiting = steps.find((step) => !step.memberId && step.roleId);
              set((next) => ({
                tasks: next.tasks.map((task) =>
                  task.id !== approval.taskId
                    ? task
                    : {
                        ...task,
                        steps,
                        status: stillWaiting
                          ? ("waiting_approval" as const)
                          : task.status === "waiting_approval"
                            ? ("planning" as const)
                            : task.status,
                        updatedAt: Date.now(),
                      },
                ),
              }));
              if (stillWaiting?.roleId) {
                const nextRole = roleTemplate(stillWaiting.roleId);
                get().proposeHire({
                  orgId: org.id,
                  roleId: stillWaiting.roleId,
                  managerId: rootMember(get().members, org.id)?.id,
                  reason: `The run still needs ${nextRole?.name ?? "another seat"} for “${stillWaiting.detail}”.`,
                  taskId: approval.taskId,
                });
              }
            }
          }
        },

        sweepExpired: () => {
          const state = get();
          const now = Date.now();
          const expired = state.approvals.filter(
            (approval) => approval.status === "pending" && approval.expiresAt <= now,
          );
          if (expired.length === 0) return;
          set((next) => ({
            approvals: next.approvals.map((approval) =>
              approval.status === "pending" && approval.expiresAt <= now
                ? { ...approval, status: "expired" as const }
                : approval,
            ),
          }));
          for (const approval of expired) {
            journal({ orgId: approval.orgId, taskId: approval.taskId, kind: "approval.expired", message: approval.summary });
          }
        },

        planRun: ({ orgId, goal, pattern }) => {
          const state = get();
          const members = orgMembers(state.members, orgId);
          const plan = buildPlan({ goal, pattern, members });
          const now = Date.now();
          const task: OrgTask = {
            id: newId("task"),
            orgId,
            goal: goal.trim(),
            pattern,
            status: plan.hire ? "waiting_approval" : "planning",
            steps: plan.steps,
            hireRoleId: plan.hire?.roleId,
            createdAt: now,
            updatedAt: now,
          };
          set((next) => ({ tasks: [...next.tasks, task] }));
          journal({ orgId, taskId: task.id, kind: "run.planned", message: `Planned “${task.goal}” (${pattern}) in ${plan.steps.length} step(s).` });
          if (plan.hire) {
            get().proposeHire({
              orgId,
              roleId: plan.hire.roleId,
              managerId: rootMember(members, orgId)?.id,
              reason: plan.hire.reason,
              taskId: task.id,
            });
          }
          return task;
        },

        runTask: async (taskId) => {
          const state = get();
          const task = state.tasks.find((item) => item.id === taskId);
          if (!task || task.status === "running" || task.status === "done") return;
          const org = state.organizations.find((item) => item.id === task.orgId);
          if (!org) return;
          if (task.status === "waiting_approval") {
            journal({ orgId: org.id, taskId, kind: "note", message: "Run refused: a hire approval is still outstanding in the board inbox." });
            return;
          }
          const budget = budgetState(org, state.members);
          if (budget.level === "paused") {
            journal({ orgId: org.id, taskId, kind: "budget.pause", message: `Run refused: the wallet is paused at its cap. A board override is needed first.` });
            return;
          }
          set((next) => ({
            tasks: next.tasks.map((item) =>
              item.id === taskId ? { ...item, status: "running" as const, updatedAt: Date.now() } : item,
            ),
          }));
          journal({ orgId: org.id, taskId, kind: "run.started", message: `Run started: “${task.goal}” (${task.pattern}).` });

          for (const step of task.steps) {
            const member = memberById(get().members, step.memberId);
            if (member?.teammateId) {
              // Org-created seats carry their role brief; bound pre-existing
              // agents keep their own brief — say so in the journal.
              const role = roleTemplate(member.roleId);
              const wasCreatedHere = Boolean(role && member.avatarFace === templateFace(role));
              if (wasCreatedHere && role) {
                const brief = `${role.instructions}\n\n${stepBrief({ org, task, step, member })}`;
                const ok = await briefCoworker(member.teammateId, brief).catch(() => false);
                journal({
                  orgId: org.id,
                  taskId,
                  kind: "step.done",
                  message: ok
                    ? `${member.name} took the step: ${step.title}`
                    : `${member.name} kept its brief (update did not land) — step: ${step.title}`,
                });
              } else {
                journal({
                  orgId: org.id,
                  taskId,
                  kind: "step.done",
                  message: `${member.name} took the step with its own brief: ${step.title}`,
                });
              }
            } else if (member) {
              journal({
                orgId: org.id,
                taskId,
                kind: "step.done",
                message: `${member.name} (unbound seat) was briefed for: ${step.title}`,
              });
            } else {
              journal({
                orgId: org.id,
                taskId,
                kind: "step.done",
                message: `Step needs a seat before it can act: ${step.title}`,
              });
            }
          }

          set((next) => ({
            tasks: next.tasks.map((item) =>
              item.id === taskId
                ? { ...item, status: "done" as const, updatedAt: Date.now() }
                : item,
            ),
          }));
          journal({
            orgId: org.id,
            taskId,
            kind: "run.done",
            message: `Run complete: “${task.goal}”.`,
          });
        },

        cancelTask: (taskId) => {
          set((next) => ({
            tasks: next.tasks.map((task) =>
              task.id === taskId ? { ...task, status: "cancelled" as const, updatedAt: Date.now() } : task,
            ),
          }));
          const task = get().tasks.find((item) => item.id === taskId);
          if (task) journal({ orgId: task.orgId, taskId, kind: "note", message: `Run cancelled: “${task.goal}”.` });
        },
      };
    },
    {
      name: "selfimpulse-organizations",
      version: 1,
      partialize: (state) => ({
        organizations: state.organizations,
        members: state.members,
        tasks: state.tasks,
        approvals: state.approvals,
        journal: state.journal,
      }),
    },
  ),
);

/* ————————————————————————————————————————————————————————
   Selectors the page reads
   ———————————————————————————————————————————————————————— */

export function useOrganization(orgId: string | undefined): Organization | undefined {
  return useOrgStore((state) =>
    orgId ? state.organizations.find((org) => org.id === orgId) : undefined,
  );
}

export type { JournalKind, OrgPatternId, PlanStep };
