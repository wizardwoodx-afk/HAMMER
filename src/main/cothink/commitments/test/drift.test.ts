import { describe, expect, it } from "vitest";
import {
  openAndMigrate,
  CommitmentRepository,
  CommitmentEvidenceRepository,
  CommitmentDependencyRepository,
  CommitmentRevisionRepository,
  DriftSignalRepository,
} from "@co-think/storage";
import { CommitmentService, type ArtifactScopeChecker } from "@co-think/commitments";

const NOW = "2026-11-15T12:00:00.000Z";
const DAY = 86_400_000;

function checker(found: boolean, calls: { scope: string; description: string }[] = []): ArtifactScopeChecker {
  return {
    search(scope: string, description: string) {
      calls.push({ scope, description });
      return { found, searchedScope: scope };
    },
  };
}

function setup(scopeChecker: ArtifactScopeChecker | null = null) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new CommitmentRepository(db);
  const service = new CommitmentService({
    commitments: repository,
    evidence: new CommitmentEvidenceRepository(db),
    dependencies: new CommitmentDependencyRepository(db),
    revisions: new CommitmentRevisionRepository(db),
    signals: new DriftSignalRepository(db),
    scopeChecker,
  });
  return { db, repository, service };
}

describe("drift: overdue", () => {
  it("flags an open commitment past its due time with a suggested next step", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Send the signed contract", dueAt: "2026-11-14T12:00:00.000Z" }, NOW);
    const outcome = service.checkOne(commitment.id, NOW);
    const signal = outcome.signals.find((entry) => entry.kind === "overdue");
    expect(signal).toBeDefined();
    expect(signal?.severity).toBe("warn");
    expect(signal?.suggestedNextStep).toContain("propose a new due time");
  });

  it("does not duplicate an open signal of the same kind", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Send the signed contract", dueAt: "2026-11-14T12:00:00.000Z" }, NOW);
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(1);
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
  });

  it("stops generating alerts once the commitment resolves", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Send the signed contract", dueAt: "2026-11-14T12:00:00.000Z" }, NOW);
    service.checkOne(commitment.id, NOW);
    service.complete(commitment.id, NOW, "done");
    expect(service.checkOne(commitment.id, NOW).skipped).toBe("resolved");
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
  });
});

describe("drift: deadline moved", () => {
  it("signals after two due-time moves, escalating at three", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Deliver the draft deck", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-22T12:00:00.000Z", reason: "waiting on numbers", by: "user", now: NOW });
    expect(service.checkOne(commitment.id, NOW).signals.some((entry) => entry.kind === "deadline-moved")).toBe(false);
    service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-24T12:00:00.000Z", reason: "still waiting", by: "user", now: NOW });
    const warn = service.checkOne(commitment.id, NOW).signals.find((entry) => entry.kind === "deadline-moved");
    expect(warn?.severity).toBe("warn");
    service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-26T12:00:00.000Z", reason: "again", by: "user", now: NOW });
    const high = service.checkOne(commitment.id, NOW).signals.find((entry) => entry.kind === "deadline-moved");
    expect(high?.severity).toBe("high");
  });
});

describe("drift: prerequisites", () => {
  it("flags pending prerequisites inside the two-day horizon", () => {
    const { service } = setup();
    const commitment = service.create({ title: "File the quarterly report", dueAt: "2026-11-16T12:00:00.000Z" }, NOW);
    service.watchDependency({ commitmentId: commitment.id, kind: "prerequisite", description: "finance sign-off", now: NOW });
    const signal = service.checkOne(commitment.id, NOW).signals.find((entry) => entry.kind === "prerequisite-open");
    expect(signal).toBeDefined();
    expect(signal?.detail).toContain("finance sign-off");
  });

  it("stays quiet while the due time is far away", () => {
    const { service } = setup();
    const commitment = service.create({ title: "File the quarterly report", dueAt: "2026-12-16T12:00:00.000Z" }, NOW);
    service.watchDependency({ commitmentId: commitment.id, kind: "prerequisite", description: "finance sign-off", now: NOW });
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
  });

  it("goes quiet when the prerequisite resolves", () => {
    const { service } = setup();
    const commitment = service.create({ title: "File the quarterly report", dueAt: "2026-11-16T12:00:00.000Z" }, NOW);
    service.watchDependency({ commitmentId: commitment.id, kind: "prerequisite", description: "finance sign-off", now: NOW });
    service.checkOne(commitment.id, NOW);
    const dependency = service.sentinel.dependenciesFor(commitment.id)[0];
    service.resolveDependency(dependency!.id, NOW);
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
  });
});

describe("drift: missing artifacts and scope honesty", () => {
  it("records the exact searched scope with every absence", () => {
    const calls: { scope: string; description: string }[] = [];
    const { service } = setup(checker(false, calls));
    const commitment = service.create({ title: "Deliver the signed PDF", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.watchDependency({
      commitmentId: commitment.id,
      kind: "artifact",
      description: "signed contract PDF",
      scope: "/w/contracts",
      now: NOW,
    });
    const signal = service.checkOne(commitment.id, NOW).signals.find((entry) => entry.kind === "artifact-missing");
    expect(signal).toBeDefined();
    expect(signal?.detail).toContain("/w/contracts");
    expect(calls).toEqual([{ scope: "/w/contracts", description: "signed contract PDF" }]);
  });

  it("resolves the dependency and stays quiet when the artifact is found", () => {
    const { service } = setup(checker(true));
    const commitment = service.create({ title: "Deliver the signed PDF", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.watchDependency({
      commitmentId: commitment.id,
      kind: "artifact",
      description: "signed contract PDF",
      scope: "/w/contracts",
      now: NOW,
    });
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
    const dependency = service.sentinel.dependenciesFor(commitment.id)[0];
    expect(dependency?.status).toBe("resolved");
  });

  it("never checks artifacts without a scope", () => {
    const calls: { scope: string; description: string }[] = [];
    const { service } = setup(checker(false, calls));
    const commitment = service.create({ title: "Deliver the signed PDF", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.watchDependency({ commitmentId: commitment.id, kind: "artifact", description: "signed contract PDF", now: NOW });
    expect(service.checkOne(commitment.id, NOW).signals).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });
});

describe("drift: unconfirmed commitments", () => {
  it("holds a vague commitment for confirmation instead of watching it", () => {
    const { service } = setup();
    const commitment = service.create(
      { title: "Maybe send the feedback sometime", statement: "I'll maybe send the feedback sometime soon", dueAt: "2026-11-20T12:00:00.000Z" },
      NOW,
    );
    expect(commitment.confirmed).toBe(false);
    const outcome = service.checkOne(commitment.id, NOW);
    expect(outcome.skipped).toBe("unconfirmed");
    expect(outcome.signals.map((entry) => entry.kind)).toEqual(["unconfirmed"]);
    expect(service.unconfirmed().map((entry) => entry.id)).toContain(commitment.id);
  });

  it("confirmation clears the unconfirmed signal and starts the watch", () => {
    const { service } = setup();
    const commitment = service.create(
      { title: "Maybe send the feedback sometime", statement: "I'll maybe send the feedback sometime soon", dueAt: "2026-11-20T12:00:00.000Z" },
      NOW,
    );
    service.checkOne(commitment.id, NOW);
    const confirmed = service.confirm(commitment.id, NOW);
    expect(confirmed?.confirmed).toBe(true);
    expect(service.checkOne(commitment.id, NOW).skipped).toBeNull();
    expect(service.sentinel.signalsFor(commitment.id).every((entry) => entry.acknowledgedAt !== null || entry.kind !== "unconfirmed")).toBe(true);
  });
});

describe("the sentinel never mutates", () => {
  it("leaves the commitment untouched after every kind of signal", () => {
    const { service } = setup(checker(false));
    const commitment = service.create({ title: "Send the signed contract", dueAt: "2026-11-14T12:00:00.000Z" }, NOW);
    service.watchDependency({ commitmentId: commitment.id, kind: "prerequisite", description: "legal review", now: NOW });
    service.checkOne(commitment.id, NOW);
    const after = service.get(commitment.id);
    expect(after?.dueAt).toBe("2026-11-14T12:00:00.000Z");
    expect(after?.status).toBe("open");
    expect(after?.revision).toBe(1);
  });

  it("checkAll counts only new signals across many commitments", () => {
    const { service } = setup();
    service.create({ title: "Send the signed contract", dueAt: "2026-11-14T12:00:00.000Z" }, NOW);
    service.create({ title: "File the expense report", dueAt: "2026-11-13T12:00:00.000Z" }, NOW);
    expect(service.checkDrift(NOW)).toBe(2);
    expect(service.checkDrift(NOW)).toBe(0);
  });
});

describe("evidence and revision audit", () => {
  it("keeps the evidence trail readable", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Deliver the signed PDF", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.addEvidence({
      commitmentId: commitment.id,
      kind: "user-statement",
      ref: "msg-1",
      label: "User said: I will deliver the signed PDF",
      now: NOW,
    });
    const evidence = service.sentinel.evidenceFor(commitment.id);
    expect(evidence).toHaveLength(1);
    expect(evidence[0]?.kind).toBe("user-statement");
  });

  it("records revisions with from, to, reason, and actor", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Deliver the draft deck", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-25T12:00:00.000Z", reason: "conference week", by: "user", now: NOW });
    const history = service.revisionHistory(commitment.id);
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      field: "dueAt",
      from: "2026-11-20T12:00:00.000Z",
      to: "2026-11-25T12:00:00.000Z",
      reason: "conference week",
      by: "user",
    });
    expect(service.get(commitment.id)?.revision).toBe(2);
  });

  it("refuses to change a resolved commitment", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Deliver the draft deck", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.complete(commitment.id, NOW);
    expect(() =>
      service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-25T12:00:00.000Z", reason: "late", by: "user", now: NOW }),
    ).toThrow(/does not change/);
  });

  it("ignores a no-op change", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Deliver the draft deck", dueAt: "2026-11-20T12:00:00.000Z" }, NOW);
    service.applyChange({ commitmentId: commitment.id, field: "dueAt", to: "2026-11-20T12:00:00.000Z", reason: "same", by: "user", now: NOW });
    expect(service.revisionHistory(commitment.id)).toHaveLength(0);
    expect(service.get(commitment.id)?.revision).toBe(1);
  });
});
