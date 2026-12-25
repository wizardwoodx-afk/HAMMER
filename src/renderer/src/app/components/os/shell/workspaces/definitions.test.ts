import { describe, expect, it } from "vitest";
import { engineIds } from "@shared/engines";
import { NAV_BY_MODULE, NAV_SECTION_ORDER, RAIL_MODULES } from "@/lib/nav";
import {
  WORKSPACES,
  resolveWorkspaceEngine,
  workspaceFor,
  workspaceNavSections,
} from "./definitions";

/* ============================================================================
   The workspace model: one table per engine, and one shell reading it.
   ========================================================================= */

describe("workspace definitions", () => {
  it("covers every registered engine", () => {
    expect(Object.keys(WORKSPACES).sort()).toEqual([...engineIds()].sort());
    for (const id of engineIds()) expect(WORKSPACES[id].engineId).toBe(id);
  });

  it("only names modules the shell really has", () => {
    for (const workspace of Object.values(WORKSPACES)) {
      for (const moduleId of workspace.modules) {
        expect(NAV_BY_MODULE[moduleId], `${workspace.engineId}: ${moduleId}`).toBeTruthy();
        expect(RAIL_MODULES).toContain(moduleId);
      }
      expect(new Set(workspace.modules).size).toBe(workspace.modules.length);
    }
  });

  it("keeps the shared surfaces in both workspaces", () => {
    for (const shared of ["inbox", "browser", "settings", "agents"] as const) {
      expect(WORKSPACES.personal.modules).toContain(shared);
      expect(WORKSPACES.work.modules).toContain(shared);
    }
  });

  it("leads each workspace with its own engine's modules", () => {
    /* personal-first: everyday surfaces ... */
    expect(WORKSPACES.personal.modules).toContain("schedule");
    expect(WORKSPACES.personal.modules).toContain("memory");
    /* ... and work-first: delivery surfaces */
    expect(WORKSPACES.work.modules).toContain("docs");
    expect(WORKSPACES.work.modules).toContain("computer");
    expect(WORKSPACES.work.modules).toContain("analytics");
    /* the split is real in both directions */
    expect(WORKSPACES.personal.modules).not.toContain("computer");
    expect(WORKSPACES.work.modules).not.toContain("schedule");
  });

  it("resolves an unknown engine to personal, like the registry", () => {
    expect(workspaceFor("nonsense")).toBe(WORKSPACES.personal);
    expect(workspaceFor("work")).toBe(WORKSPACES.work);
  });

  it("offers real, distinct quick actions per engine", () => {
    for (const workspace of Object.values(WORKSPACES)) {
      const ids = workspace.quickActions.map((action) => action.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const action of workspace.quickActions) {
        if (action.module) expect(NAV_BY_MODULE[action.module]).toBeTruthy();
        expect(action.module ?? action.command).toBeTruthy();
      }
      expect(workspace.quickActions.some((action) => action.command === "search")).toBe(true);
      expect(workspace.quickActions.some((action) => action.command === "new-session")).toBe(true);
    }
    expect(WORKSPACES.personal.quickActions.map((action) => action.module)).toContain("schedule");
    expect(WORKSPACES.work.quickActions.map((action) => action.module)).toContain("docs");
  });
});

describe("workspaceNavSections", () => {
  it("scopes each section to the workspace's modules in the workspace's order", () => {
    for (const workspace of Object.values(WORKSPACES)) {
      const sections = workspaceNavSections(workspace);
      expect(sections.length).toBeGreaterThan(0);
      for (const section of sections) {
        expect(NAV_SECTION_ORDER).toContain(section.id);
        expect(section.modules.length).toBeGreaterThan(0);
        for (const moduleId of section.modules) {
          expect(workspace.modules).toContain(moduleId);
          expect(NAV_BY_MODULE[moduleId]?.section).toBe(section.id);
        }
        /* the workspace's emphasis survives grouping */
        const expected = workspace.modules.filter(
          (moduleId) => NAV_BY_MODULE[moduleId]?.section === section.id,
        );
        expect(section.modules).toEqual(expected);
      }
      /* every module lands in exactly one rendered section */
      const rendered = sections.flatMap((section) => section.modules);
      expect(rendered.sort()).toEqual([...workspace.modules].sort());
    }
  });
});

describe("resolveWorkspaceEngine", () => {
  const engines: Record<string, "personal" | "work"> = {
    "mate-life": "personal",
    "mate-atlas": "work",
  };
  const engineOfCoworker = (id: string) => engines[id];

  it("follows the open session before anything else", () => {
    expect(
      resolveWorkspaceEngine(
        {
          sessionOpen: true,
          sessionMode: "cowork",
          sessionAgentId: "mate-life",
          draftAgentId: "mate-life",
        },
        engineOfCoworker,
      ),
    ).toBe("work");
    expect(
      resolveWorkspaceEngine(
        { sessionOpen: true, sessionAgentId: "mate-atlas", draftAgentId: "mate-life" },
        engineOfCoworker,
      ),
    ).toBe("work");
  });

  it("defaults an open session with nothing reported to personal", () => {
    expect(
      resolveWorkspaceEngine(
        { sessionOpen: true, sessionAgentId: "unreported", draftAgentId: "mate-atlas" },
        engineOfCoworker,
      ),
    ).toBe("personal");
  });

  it("follows the picked coworker when no session is open", () => {
    expect(
      resolveWorkspaceEngine({ sessionOpen: false, draftAgentId: "mate-atlas" }, engineOfCoworker),
    ).toBe("work");
    expect(
      resolveWorkspaceEngine(
        { sessionOpen: false, activeAgentId: "mate-atlas" },
        engineOfCoworker,
      ),
    ).toBe("work");
  });

  it("defaults to personal when nothing is known", () => {
    expect(resolveWorkspaceEngine({ sessionOpen: false }, () => undefined)).toBe("personal");
  });
});
