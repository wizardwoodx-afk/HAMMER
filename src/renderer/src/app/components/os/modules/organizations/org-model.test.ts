import { describe, expect, it } from "vitest";
import { readFace } from "../agents/faces/spec";
import {
  GOVERNOR_HARD_MAX,
  ORG_PATTERNS,
  ORG_TEMPLATES,
  ROLE_TEMPLATES,
  approvalExpired,
  buildPlan,
  budgetState,
  canSpawn,
  childCaps,
  decomposeGoal,
  formatMoney,
  orgMembers,
  roleTemplate,
  sanitizeCaps,
  stepBrief,
  suggestRoleForText,
  templateFace,
  type Organization,
  type OrgMember,
} from "./org-model";

let counter = 0;
function member(partial: Partial<OrgMember>): OrgMember {
  counter += 1;
  return {
    id: `seat-${counter}`,
    orgId: "org-1",
    name: `Seat ${counter}`,
    job: "Worker",
    tier: "specialist",
    depth: 1,
    depthCap: 3,
    breadthCap: 8,
    monthlyCostCents: 100_00,
    createdAt: counter,
    ...partial,
  };
}

function org(partial: Partial<Organization> = {}): Organization {
  return {
    id: "org-1",
    name: "Acme",
    goal: "Grow",
    monthlyBudgetCents: 1000_00,
    warnPct: 80,
    depthCap: 3,
    breadthCap: 8,
    createdAt: 0,
    updatedAt: 0,
    ...partial,
  };
}

describe("governor caps", () => {
  it("sanitises owner caps into the hard bounds", () => {
    expect(sanitizeCaps({ depthCap: 99, breadthCap: 0, warnPct: 5 })).toEqual({
      depthCap: GOVERNOR_HARD_MAX.depth,
      breadthCap: 1,
      warnPct: 50,
    });
    expect(sanitizeCaps({})).toEqual({ depthCap: 3, breadthCap: 8, warnPct: 80 });
  });

  it("narrows caps down the tree, never widens them", () => {
    const caps = childCaps({ depthCap: 3, breadthCap: 8 }, { depthCap: 2, breadthCap: 4 });
    expect(caps).toEqual({ depthCap: 2, breadthCap: 4 });
    const widened = childCaps({ depthCap: 2, breadthCap: 3 }, { depthCap: 8, breadthCap: 32 });
    expect(widened).toEqual({ depthCap: 2, breadthCap: 3 });
  });

  it("refuses a leaf seat from hiring, as an observation", () => {
    const leaf = member({ tier: "leaf", depth: 2 });
    const verdict = canSpawn({ org: org(), members: [leaf], parentId: leaf.id });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("leaf seat");
  });

  it("refuses past the depth ceiling", () => {
    const deep = member({ depth: 3, depthCap: 3 });
    const verdict = canSpawn({ org: org(), members: [deep], parentId: deep.id });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("depth ceiling");
  });

  it("refuses past the breadth ceiling", () => {
    const boss = member({ breadthCap: 2 });
    const kids = [member({ managerId: boss.id }), member({ managerId: boss.id })];
    const verdict = canSpawn({ org: org(), members: [boss, ...kids], parentId: boss.id });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("breadth ceiling");
  });

  it("refuses spawning while the wallet is paused", () => {
    const boss = member({ monthlyCostCents: 1000_00 });
    const verdict = canSpawn({ org: org(), members: [boss], parentId: boss.id });
    expect(verdict.ok).toBe(false);
    expect(verdict.reason).toContain("wallet is paused");
  });

  it("allows the root seat and ordinary spawns", () => {
    expect(canSpawn({ org: org(), members: [], parentId: undefined }).ok).toBe(true);
    const boss = member({ monthlyCostCents: 0 });
    expect(canSpawn({ org: org(), members: [boss], parentId: boss.id }).ok).toBe(true);
  });
});

describe("the wallet", () => {
  it("warns at the line and pauses at the cap", () => {
    const at80 = [member({ monthlyCostCents: 800_00 })];
    expect(budgetState(org(), at80).level).toBe("warn");
    const at100 = [member({ monthlyCostCents: 1000_00 })];
    expect(budgetState(org(), at100).level).toBe("paused");
    const ok = [member({ monthlyCostCents: 100_00 })];
    expect(budgetState(org(), ok)).toMatchObject({ level: "ok", pct: 10, committedCents: 100_00 });
  });

  it("a board override lifts the pause but not the arithmetic", () => {
    const members = [member({ monthlyCostCents: 1200_00 })];
    const now = 1_000_000;
    const state = budgetState(org({ budgetOverrideUntil: now + 1000 }), members, now);
    expect(state.level).toBe("warn");
    expect(state.overrideActive).toBe(true);
    expect(state.pct).toBe(120);
  });

  it("formats money without decimals", () => {
    expect(formatMoney(123456)).toBe("1,235");
    expect(formatMoney(0)).toBe("0");
  });
});

describe("approvals", () => {
  it("expire on their deadline while pending", () => {
    const approval = {
      id: "a1",
      orgId: "org-1",
      kind: "hire" as const,
      summary: "Hire",
      status: "pending" as const,
      createdAt: 0,
      expiresAt: 1000,
    };
    expect(approvalExpired(approval, 999)).toBe(false);
    expect(approvalExpired(approval, 1000)).toBe(true);
    expect(approvalExpired({ ...approval, status: "approved" as const }, 5000)).toBe(false);
  });
});

describe("role templates and org templates", () => {
  it("every template face is a valid stored face", () => {
    for (const role of ROLE_TEMPLATES) {
      expect(readFace(templateFace(role)), role.id).not.toBeNull();
    }
  });

  it("every org template seat resolves to a role, with no forward managers", () => {
    for (const template of ORG_TEMPLATES) {
      const seen = new Set<string>();
      for (const seat of template.seats) {
        expect(roleTemplate(seat.roleId), `${template.id}:${seat.roleId}`).toBeTruthy();
        if (seat.reportsTo) expect(seen.has(seat.reportsTo)).toBe(true);
        seen.add(seat.roleId);
      }
    }
  });

  it("merges the 67-role coworker roster with unique ids and a full chart", () => {
    expect(ROLE_TEMPLATES.length).toBe(14 + 67);
    expect(new Set(ROLE_TEMPLATES.map((role) => role.id)).size).toBe(ROLE_TEMPLATES.length);
    const chart = ORG_TEMPLATES.find((template) => template.id === "companyos-67");
    expect(chart?.seats.length).toBe(67);
    expect(chart?.seats[0]?.roleId).toBe("ceo");
    expect(chart?.seats[0]?.reportsTo).toBeUndefined();
  });

  it("routes goal fragments to roles by keyword", () => {
    expect(suggestRoleForText("research our three competitors")?.id).toBe("researcher");
    expect(suggestRoleForText("draft the launch blog post")?.id).toBe("writer");
    expect(suggestRoleForText("fix the login bug in the tool")?.id).toBe("engineer");
    expect(suggestRoleForText("a perfectly ordinary errand")).toBeUndefined();
  });
});

describe("the planner", () => {
  const ceo = member({ name: "Chief Executive", tier: "executive", depth: 0, managerId: undefined, roleId: "chief-executive" });
  const researcher = member({ name: "Researcher", tier: "specialist", managerId: ceo.id, roleId: "researcher" });
  const writer = member({ name: "Writer", tier: "specialist", managerId: ceo.id, roleId: "writer" });
  const chart = [ceo, researcher, writer];

  it("handoff delegates to the best-fit seat, then reads back", () => {
    const plan = buildPlan({ goal: "research our competitors", pattern: "handoff", members: chart });
    expect(plan.steps[0]?.memberId).toBe(researcher.id);
    expect(plan.steps.at(-1)?.memberId).toBe(ceo.id);
    expect(plan.hire).toBeUndefined();
  });

  it("concurrent fans out to every worker, then reconciles", () => {
    const plan = buildPlan({ goal: "ship the update", pattern: "concurrent", members: chart });
    const owners = plan.steps.slice(0, -1).map((step) => step.memberId);
    expect(owners).toContain(researcher.id);
    expect(owners).toContain(writer.id);
    expect(plan.steps.at(-1)?.memberId).toBe(ceo.id);
  });

  it("magentic proposes a hire when a part has no seat", () => {
    const plan = buildPlan({ goal: "research rivals, then design the landing page", pattern: "magentic", members: chart });
    expect(plan.hire?.roleId).toBe("designer");
  });

  it("magentic needs no hire when every part has an owner", () => {
    const plan = buildPlan({ goal: "research rivals, and write the summary", pattern: "magentic", members: chart });
    expect(plan.hire).toBeUndefined();
    expect(plan.steps.length).toBeGreaterThanOrEqual(3);
  });

  it("a CEO-only chart proposes the fitting hire for any pattern", () => {
    const plan = buildPlan({ goal: "write the launch post", pattern: "handoff", members: [ceo] });
    expect(plan.hire?.roleId).toBe("writer");
  });

  it("sequential walks the chart top-down", () => {
    const plan = buildPlan({ goal: "ship it", pattern: "sequential", members: chart });
    expect(plan.steps[0]?.memberId).toBe(researcher.id);
  });

  it("decomposes compound goals", () => {
    expect(decomposeGoal("research rivals, then draft the post; and then publish")).toEqual([
      "research rivals",
      "draft the post",
      "publish",
    ]);
  });
});

describe("briefs", () => {
  it("scopes a step brief to the task and stays inside the registry bound", () => {
    const ceo = member({ depth: 0, managerId: undefined });
    const worker = member({ managerId: ceo.id, name: "Researcher" });
    const brief = stepBrief({
      org: org({ name: "Acme", goal: "Grow" }),
      task: {
        id: "t1",
        orgId: "org-1",
        goal: "Research rivals",
        pattern: "handoff",
        status: "planning",
        steps: [],
        createdAt: 0,
        updatedAt: 0,
      },
      step: { memberId: worker.id, title: "Do it", detail: "Research rivals" },
      member: worker,
    });
    expect(brief).toContain("Organization: Acme — Grow");
    expect(brief).toContain("Your part: Research rivals");
    expect(brief.length).toBeLessThanOrEqual(12000);
  });
});

describe("patterns", () => {
  it("offers the five framework patterns", () => {
    expect(ORG_PATTERNS.map((pattern) => pattern.id)).toEqual([
      "magentic",
      "handoff",
      "sequential",
      "concurrent",
      "group",
    ]);
  });
});

describe("org membership", () => {
  it("filters members to one organization", () => {
    const a = member({ orgId: "org-1" });
    const b = member({ orgId: "org-2" });
    expect(orgMembers([a, b], "org-1")).toEqual([a]);
  });
});
