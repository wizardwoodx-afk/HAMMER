import { describe, expect, it } from "vitest";
import {
  AttentionPolicySchema,
  GoalSchema,
  type AttentionPolicy,
  type WorkspaceSignal,
} from "@co-think/contracts";
import { openAndMigrate, AttentionRepository, GoalRepository, OpportunityRepository } from "@co-think/storage";
import { GoalRadar, matchGoal, normalizeSignals } from "@co-think/proactivity";

const NOW = "2026-11-15T12:00:00.000Z";

function setup(options: { policy?: Partial<AttentionPolicy>; minute?: number } = {}) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const goals = new GoalRepository(db);
  const opportunities = new OpportunityRepository(db);
  const attention = new AttentionRepository(db);
  const goal = GoalSchema.parse({
    id: "goal-budget",
    title: "Ship the quarterly budget",
    description: "Finish the budget review and send it to finance",
    priority: 5,
    progress: 10,
    deadline: "2026-11-17T17:00:00.000Z",
    tags: ["finance", "budget"],
    createdAt: NOW,
    updatedAt: NOW,
    lastTouchedAt: NOW,
  });
  goals.create(goal);
  const policy = AttentionPolicySchema.parse({
    quietHours: { enabled: false },
    ...(options.policy ?? {}),
  });
  const radar = new GoalRadar({
    goals,
    opportunities,
    attention,
    policy,
    localMinuteOfDay: () => options.minute ?? 12 * 60,
  });
  return { db, goals, opportunities, attention, goal, radar };
}

function signal(overrides: Partial<WorkspaceSignal> = {}): WorkspaceSignal {
  return {
    id: "sig-1",
    kind: "deadline-approaching",
    at: "2026-11-15T11:55:00.000Z",
    title: "Budget spreadsheet changed",
    summary: "The finance workbook was updated with new totals.",
    goalId: "goal-budget",
    provenance: { kind: "file", id: "/w/budget.xlsx", label: "budget.xlsx", uri: null, observedAt: NOW },
    eventIds: ["evt-1"],
    metadata: {},
    consentScope: "root-1",
    dedupeKey: "budget-sheet",
    ...overrides,
  };
}

describe("signal normalization", () => {
  it("drops signals without consent, provenance, or freshness", () => {
    const accepted = normalizeSignals(
      [
        signal(),
        signal({ id: "sig-2", consentScope: "other-root", dedupeKey: "b" }),
        signal({ id: "sig-3", provenance: { kind: "file", id: "", label: "", uri: null, observedAt: null }, dedupeKey: "c" }),
        signal({ id: "sig-4", at: "2026-10-01T00:00:00.000Z", dedupeKey: "d" }),
        signal({ id: "sig-5", dedupeKey: "budget-sheet" }),
      ],
      { now: NOW, allowedScopes: ["root-1"], maxAgeMinutes: 1440 },
    );
    expect(accepted.map((entry) => entry.id)).toEqual(["sig-1"]);
  });

  it("matches a goal by explicit id and by keyword overlap", () => {
    const goal = GoalSchema.parse({
      id: "goal-budget",
      title: "Quarterly budget review",
      description: "finance totals",
      createdAt: NOW,
      updatedAt: NOW,
      lastTouchedAt: NOW,
    });
    expect(matchGoal(signal(), [goal])?.id).toBe("goal-budget");
    expect(matchGoal(signal({ goalId: null, title: "Finance totals changed", summary: "quarterly numbers" }), [goal])?.id).toBe("goal-budget");
    expect(matchGoal(signal({ goalId: null, title: "Garden photos", summary: "new tulips" }), [goal])).toBeNull();
  });
});

describe("goal radar", () => {
  it("creates a sourced, expiring opportunity and surfaces it", async () => {
    const { radar, opportunities } = setup();
    const result = await radar.scan({ signals: [signal()], now: NOW, allowedScopes: ["root-1"] });
    expect(result.created).toHaveLength(1);
    expect(result.decisions[0]?.decision).toBe("surface");
    const stored = opportunities.list("new");
    expect(stored).toHaveLength(1);
    expect(stored[0]?.sourceRefs[0]?.id).toBe("/w/budget.xlsx");
    expect(Date.parse(stored[0]!.expiresAt)).toBeGreaterThan(Date.parse(NOW));
    expect(stored[0]?.score).toBeGreaterThan(0.55);
  });

  it("holds during quiet hours instead of surfacing", async () => {
    const { radar } = setup({ minute: 22 * 60, policy: { quietHours: { enabled: true, startMinute: 21 * 60, endMinute: 8 * 60, timezone: "local" } } });
    const result = await radar.scan({ signals: [signal()], now: NOW, allowedScopes: ["root-1"] });
    expect(result.decisions[0]?.decision).toBe("hold");
    expect(result.decisions[0]?.reason).toContain("quiet");
  });

  it("enforces the notification budget", async () => {
    const { radar } = setup({ policy: { maxSurfaced: 1, windowMinutes: 180 } });
    const first = await radar.scan({ signals: [signal()], now: NOW, allowedScopes: ["root-1"] });
    expect(first.decisions[0]?.decision).toBe("surface");
    const second = await radar.scan({
      signals: [signal({ id: "sig-2", title: "A second budget change", dedupeKey: "budget-2" })],
      now: NOW,
      allowedScopes: ["root-1"],
    });
    expect(second.decisions[0]?.decision).toBe("hold");
    expect(second.decisions[0]?.reason).toContain("budget");
  });

  it("lets repeated dismissals cool a goal down", async () => {
    const { radar, opportunities } = setup({ policy: { dismissalThreshold: 2 } });
    const first = await radar.scan({ signals: [signal()], now: NOW, allowedScopes: ["root-1"] });
    const opportunity = first.created[0]!;
    radar.decide(opportunity.id, "dismissed", NOW, "not now");
    radar.decide(opportunity.id, "dismissed", NOW, "still not now");
    expect(opportunities.get(opportunity.id)?.status).toBe("dismissed");
    const second = await radar.scan({
      signals: [signal({ id: "sig-9", title: "Budget changed again", dedupeKey: "budget-9" })],
      now: NOW,
      allowedScopes: ["root-1"],
    });
    expect(second.decisions[0]?.decision).toBe("suppress");
  });
});
