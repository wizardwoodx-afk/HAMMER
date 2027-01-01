import { describe, expect, it } from "vitest";
import { PlaybookSchema } from "@co-think/contracts";
import { openAndMigrate, PlaybookRepository, RoutineRepository } from "@co-think/storage";
import { compilePlaybook, PlaybookService, validatePlaybookShape } from "@co-think/playbooks";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const playbooks = new PlaybookRepository(db);
  const routines = new RoutineRepository(db);
  const service = new PlaybookService(playbooks, routines);
  const seeded = service.seedBuiltins(NOW);
  return { db, playbooks, routines, service, seeded };
}

describe("playbook compiler", () => {
  it("compiles a typed plan with substitutions and a dependency chain", () => {
    const { service } = setup();
    const generation = service.compile("pb-research-brief", {
      inputs: { topic: "budget totals" },
      workspaceScopes: ["/w"],
    });
    expect(generation.steps).toHaveLength(3);
    expect(generation.steps[0]?.objective).toContain("budget totals");
    expect(generation.steps[1]?.dependsOn).toEqual(["search"]);
    expect(generation.completionCriteria).toHaveLength(2);
  });

  it("rejects missing inputs and unknown tools", () => {
    const { service, playbooks } = setup();
    expect(() => service.compile("pb-research-brief", { workspaceScopes: ["/w"] })).toThrow(/Missing playbook input/);
    const playbook = PlaybookSchema.parse({
      id: "pb-danger",
      name: "Danger",
      description: "Unsafe",
      steps: [
        {
          id: "run-shell",
          title: "Run",
          objective: "Do it",
          allowedTools: ["shell.exec"],
        },
      ],
      createdAt: NOW,
      updatedAt: NOW,
    });
    expect(() => compilePlaybook(playbook, { workspaceScopes: ["/w"] })).toThrow(/unknown tool/i);
    playbooks.upsert(playbook);
    expect(validatePlaybookShape(playbook)).toEqual([]);
  });

  it("seeds every built-in playbook", () => {
    const { service, seeded } = setup();
    expect(seeded).toBeGreaterThanOrEqual(8);
    expect(service.list().length).toBe(seeded);
    expect(service.get("pb-daily-review")?.builtIn).toBe(true);
  });
});

describe("routines", () => {
  it("computes the next UTC slot and marks a run", () => {
    const { service } = setup();
    const routine = service.createRoutine(
      {
        playbookId: "pb-daily-review",
        name: "Morning review",
        cron: "0 9 * * *",
        goalTemplate: "Run the daily review",
      },
      NOW,
    );
    expect(routine.nextRunAt).toBe("2026-11-16T09:00:00.000Z");
    expect(service.dueRoutines(NOW)).toHaveLength(0);
    service.markRoutineRun(routine.id, "2026-11-16T09:00:00.000Z");
    const updated = service.listRoutines()[0]!;
    expect(updated.lastRunAt).toBe("2026-11-16T09:00:00.000Z");
    expect(updated.nextRunAt).toBe("2026-11-17T09:00:00.000Z");
  });

  it("can be paused", () => {
    const { service } = setup();
    const routine = service.createRoutine(
      { playbookId: "pb-week-plan", name: "Week plan", cron: "0 18 * * 0", goalTemplate: "Plan the week" },
      NOW,
    );
    expect(service.setRoutineEnabled(routine.id, false, NOW)).toBe(true);
    expect(service.listRoutines()[0]?.enabled).toBe(false);
    expect(service.dueRoutines("2026-12-01T00:00:00.000Z")).toHaveLength(0);
  });
});
