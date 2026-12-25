import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { orgMembers, rootMember } from "./org-model";
import { useOrgStore } from "./org-store";

const createCoworker = vi.fn(async (input: Record<string, unknown>) => ({
  id: `cw_${String(input.name).toLowerCase().replace(/\s+/g, "_")}`,
  name: input.name,
  job: input.job,
  description: input.description,
  engineId: input.engineId,
  status: "ready",
  avatarFace: input.avatarFace,
  avatarHue: input.avatarHue,
}));
const updateCoworker = vi.fn(async () => ({}));

function installBridge() {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    teammate: { create: createCoworker, update: updateCoworker },
    agentSystems: { status: async () => ({ teammates: [] }) },
  };
}

function reset() {
  useOrgStore.setState({ organizations: [], members: [], tasks: [], approvals: [], journal: [] });
}

beforeEach(() => {
  reset();
  createCoworker.mockClear();
  updateCoworker.mockClear();
  installBridge();
});

afterEach(() => {
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("organization holders", () => {
  it("founds an organization from a template with a seated chart", () => {
    const org = useOrgStore.getState().createOrganization({
      name: "Acme",
      goal: "Grow",
      templateId: "starter-crew",
      monthlyBudgetCents: 5000_00,
    });
    const members = orgMembers(useOrgStore.getState().members, org.id);
    expect(members).toHaveLength(4);
    const root = rootMember(useOrgStore.getState().members, org.id);
    expect(root?.depth).toBe(0);
    expect(root?.tier).toBe("executive");
    const reports = members.filter((member) => member.managerId === root?.id);
    expect(reports).toHaveLength(1);
    expect(useOrgStore.getState().journal.some((entry) => entry.kind === "org.created")).toBe(true);
  });

  it("binds an existing agent straight into a seat", () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    const root = rootMember(useOrgStore.getState().members, org.id);
    const member = useOrgStore.getState().bindExistingAgent({
      orgId: org.id,
      managerId: root?.id,
      teammate: { id: "cw_mine", name: "My Researcher", job: "Research Lead" },
    });
    expect(member?.teammateId).toBe("cw_mine");
    expect(member?.name).toBe("My Researcher");
    expect(member?.depth).toBe(1);
    expect(useOrgStore.getState().journal.some((entry) => entry.kind === "seat.bound")).toBe(true);
  });

  it("refuses to seat under a leaf", () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "content-studio" });
    const members = orgMembers(useOrgStore.getState().members, org.id);
    const leaf = members.find((member) => member.tier === "leaf");
    expect(leaf).toBeTruthy();
    const result = useOrgStore.getState().seatFromTemplate({ orgId: org.id, roleId: "executor", managerId: leaf?.id });
    expect(result.member).toBeUndefined();
    expect(result.reason).toContain("leaf seat");
  });

  it("seats a template chair and creates its real coworker on request", async () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    const root = rootMember(useOrgStore.getState().members, org.id);
    const { member } = useOrgStore.getState().seatFromTemplate({
      orgId: org.id,
      roleId: "researcher",
      managerId: root?.id,
    });
    expect(member?.teammateId).toBeUndefined();
    const ok = await useOrgStore.getState().createAgentForSeat(member!.id);
    expect(ok).toBe(true);
    expect(createCoworker).toHaveBeenCalledTimes(1);
    const bound = useOrgStore.getState().members.find((item) => item.id === member!.id);
    expect(bound?.teammateId).toBeTruthy();
  });
});

describe("the orchestrator", () => {
  it("proposes a hire when the goal needs a role nobody holds", () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    const task = useOrgStore.getState().planRun({
      orgId: org.id,
      goal: "research our competitors, then write the launch post",
      pattern: "magentic",
    });
    expect(task.status).toBe("waiting_approval");
    expect(task.hireRoleId).toBeTruthy();
    const pending = useOrgStore.getState().approvals.filter((approval) => approval.status === "pending");
    expect(pending).toHaveLength(1);
    expect(pending[0]?.kind).toBe("hire");
    expect(useOrgStore.getState().journal.some((entry) => entry.kind === "hire.proposed")).toBe(true);
  });

  it("an approved hire seats the role, creates the coworker, and unblocks the task", async () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    const task = useOrgStore.getState().planRun({
      orgId: org.id,
      goal: "research our competitors, then write the launch post",
      pattern: "magentic",
    });
    const approval = useOrgStore.getState().approvals.find((item) => item.status === "pending");
    await useOrgStore.getState().decideApproval(approval!.id, true);
    const after = useOrgStore.getState();
    expect(after.approvals.find((item) => item.id === approval!.id)?.status).toBe("approved");
    const hired = after.members.find((member) => member.roleId === task.hireRoleId && member.orgId === org.id);
    expect(hired).toBeTruthy();
    expect(hired?.teammateId).toBeTruthy();
    // The second missing role (writer) is proposed next; the run waits again.
    expect(after.tasks.find((item) => item.id === task.id)?.status).toBe("waiting_approval");
    const second = after.approvals.find((item) => item.status === "pending");
    expect(second).toBeTruthy();
    expect(second?.taskId).toBe(task.id);
    await useOrgStore.getState().decideApproval(second!.id, true);
    const done = useOrgStore.getState();
    expect(done.tasks.find((item) => item.id === task.id)?.status).toBe("planning");
    expect(done.members.filter((member) => member.teammateId && member.orgId === org.id)).toHaveLength(2);
  });

  it("a rejected hire journals the decision and seats nobody", async () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    useOrgStore.getState().planRun({ orgId: org.id, goal: "write the launch post", pattern: "handoff" });
    const approval = useOrgStore.getState().approvals.find((item) => item.status === "pending");
    const before = useOrgStore.getState().members.length;
    await useOrgStore.getState().decideApproval(approval!.id, false);
    expect(useOrgStore.getState().members).toHaveLength(before);
    expect(useOrgStore.getState().journal.some((entry) => entry.kind === "approval.decided")).toBe(true);
  });

  it("runs a plan: steps journal in order and the task completes durably", async () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "content-studio" });
    const task = useOrgStore.getState().planRun({
      orgId: org.id,
      goal: "research the market, then draft the post",
      pattern: "magentic",
    });
    await useOrgStore.getState().runTask(task.id);
    const state = useOrgStore.getState();
    expect(state.tasks.find((item) => item.id === task.id)?.status).toBe("done");
    expect(state.journal.some((entry) => entry.kind === "run.started")).toBe(true);
    expect(state.journal.some((entry) => entry.kind === "step.done")).toBe(true);
    expect(state.journal.some((entry) => entry.kind === "run.done")).toBe(true);
  });

  it("refuses to run while the wallet is paused", async () => {
    const org = useOrgStore.getState().createOrganization({
      name: "Acme",
      goal: "Grow",
      templateId: "starter-crew",
      monthlyBudgetCents: 1_00,
    });
    const task = useOrgStore.getState().planRun({ orgId: org.id, goal: "tidy the files", pattern: "handoff" });
    await useOrgStore.getState().runTask(task.id);
    const state = useOrgStore.getState();
    expect(state.tasks.find((item) => item.id === task.id)?.status).not.toBe("done");
    expect(state.journal.some((entry) => entry.kind === "budget.pause")).toBe(true);
  });

  it("expires stale approvals on sweep", () => {
    const org = useOrgStore.getState().createOrganization({ name: "Acme", goal: "Grow", templateId: "starter-crew" });
    useOrgStore.getState().planRun({ orgId: org.id, goal: "write the launch post", pattern: "handoff" });
    useOrgStore.setState((state) => ({
      approvals: state.approvals.map((approval) => ({ ...approval, expiresAt: Date.now() - 1000 })),
    }));
    useOrgStore.getState().sweepExpired();
    expect(useOrgStore.getState().approvals[0]?.status).toBe("expired");
    expect(useOrgStore.getState().journal.some((entry) => entry.kind === "approval.expired")).toBe(true);
  });

  it("a board override lifts the pause for new runs", async () => {
    const org = useOrgStore.getState().createOrganization({
      name: "Acme",
      goal: "Grow",
      templateId: "starter-crew",
      monthlyBudgetCents: 1_00,
    });
    const approval = useOrgStore.getState().proposeBudgetOverride(org.id);
    await useOrgStore.getState().decideApproval(approval!.id, true);
    const after = useOrgStore.getState().organizations.find((item) => item.id === org.id);
    expect(after?.budgetOverrideUntil).toBeGreaterThan(Date.now());
    const task = useOrgStore.getState().planRun({ orgId: org.id, goal: "tidy the files", pattern: "handoff" });
    await useOrgStore.getState().runTask(task.id);
    expect(useOrgStore.getState().tasks.find((item) => item.id === task.id)?.status).toBe("done");
  });
});
