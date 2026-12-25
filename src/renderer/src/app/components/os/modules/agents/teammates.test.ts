import { describe, expect, it } from "vitest";
import { DEFAULT_AGENT_NAME } from "@shared/identity";
import {
  UNASSIGNED_DEPARTMENT,
  agentDepartment,
  teammateToOsAgent,
  teammatesFrom,
  toTeammate,
} from "./teammates";

function view(record: Record<string, unknown>) {
  const parsed = toTeammate({ id: "mate_test", name: "Test agent", ...record });
  expect(parsed).not.toBeNull();
  return parsed!;
}

describe("teammate department", () => {
  it("carries a reported department through the view model verbatim", () => {
    const parsed = view({ department: "revenue" });
    expect(parsed.department).toBe("revenue");
    expect(teammateToOsAgent(parsed).department).toBe("revenue");
  });

  it("reads departmentId as the same field", () => {
    expect(view({ departmentId: "it" }).department).toBe("it");
    // an explicit department wins over the alias
    expect(view({ department: "data", departmentId: "it" }).department).toBe("data");
  });

  it("keeps every department the renderer's ten-member union does not list", () => {
    /* the company charter has thirteen departments: executive, operations,
       finance, engineering, product, marketing, revenue, support, people,
       legal, security, data, it - the renderer union knows ten. */
    for (const id of ["executive", "marketing", "revenue", "security", "data", "it"]) {
      expect(teammateToOsAgent(view({ department: id })).department).toBe(id);
    }
  });

  it("says unassigned for a record that reports none - never operations", () => {
    const parsed = view({});
    expect(parsed.department).toBeUndefined();
    const agent = teammateToOsAgent(parsed);
    expect(agent.department).toBe(UNASSIGNED_DEPARTMENT);
    expect(agent.department).not.toBe("operations");
  });

  it("ignores a blank or non-string department", () => {
    expect(view({ department: "   " }).department).toBeUndefined();
    expect(view({ department: 42 }).department).toBeUndefined();
  });

  it("trims a reported id at the boundary", () => {
    expect(agentDepartment("  revenue  ")).toBe("revenue");
    expect(agentDepartment("")).toBe(UNASSIGNED_DEPARTMENT);
    expect(agentDepartment(undefined)).toBe(UNASSIGNED_DEPARTMENT);
  });
});

describe("teammate identity", () => {
  it("does not dress a missing job up as an engine title", () => {
    const personal = teammateToOsAgent(view({ engineId: "personal" }));
    expect(personal.title).toBe("Coworker");
    expect(personal.role).toBe("Coworker");
    const work = teammateToOsAgent(view({ engineId: "work" }));
    expect(work.title).toBe("Coworker");
  });

  it("keeps a real job as the title and role", () => {
    const agent = teammateToOsAgent(view({ job: "Release engineer" }));
    expect(agent.title).toBe("Release engineer");
    expect(agent.role).toBe("Release engineer");
  });

  it("keeps a coworker's own name for its name, slug and glyph", () => {
    const lands = view({ name: "NEW LANDS" });
    expect(lands.name).toBe("NEW LANDS");
    const agent = teammateToOsAgent(lands);
    expect(agent.name).toBe("NEW LANDS");
    expect(agent.slug).toBe("new-lands");
    expect(agent.glyph).toBe("N");
  });

  it("never presents the product name as a coworker's name", () => {
    const product = view({ name: "SelfImpulse" });
    const agent = teammateToOsAgent(product);
    expect(agent.name).not.toBe("SelfImpulse");
    expect(agent.slug).not.toBe("selfimpulse");
    expect(agent.name).toBe(DEFAULT_AGENT_NAME);
  });

  it("drops malformed roster entries instead of rendering them", () => {
    const views = teammatesFrom({
      teammates: [
        { id: "mate_ok", name: "Ok" },
        { id: "mate_nameless" },
        { name: "Idless" },
        null,
        "nope",
      ],
    });
    expect(views.map((entry) => entry.id)).toEqual(["mate_ok"]);
  });
});
