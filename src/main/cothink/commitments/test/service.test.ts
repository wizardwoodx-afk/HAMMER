import { describe, expect, it } from "vitest";
import {
  openAndMigrate,
  CommitmentRepository,
  CommitmentEvidenceRepository,
  CommitmentDependencyRepository,
  CommitmentRevisionRepository,
  DriftSignalRepository,
} from "@co-think/storage";
import { CommitmentService, assessVagueness, type ArtifactScopeChecker } from "@co-think/commitments";

const NOW = "2026-11-15T12:00:00.000Z";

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

describe("commitments", () => {
  it("creates, completes, and keeps the outcome note", () => {
    const { service } = setup();
    const commitment = service.create({ title: "Send budget", dueAt: "2026-11-16T17:00:00.000Z" }, NOW);
    expect(commitment.status).toBe("open");
    const done = service.complete(commitment.id, NOW, "sent with the revised totals");
    expect(done?.status).toBe("done");
    expect(done?.outcomeNote).toBe("sent with the revised totals");
  });

  it("rejects a reminder after the due time", () => {
    const { service } = setup();
    expect(() =>
      service.create(
        { title: "Impossible reminder", dueAt: "2026-11-16T10:00:00.000Z", remindAt: "2026-11-17T10:00:00.000Z" },
        NOW,
      ),
    ).toThrow(/reminder/i);
  });

  it("sweeps overdue commitments to missed", () => {
    const { service } = setup();
    service.create({ title: "Overdue thing", dueAt: "2026-11-14T10:00:00.000Z" }, "2026-11-13T10:00:00.000Z");
    expect(service.sweep(NOW)).toBe(1);
    expect(service.list("missed")).toHaveLength(1);
  });

  it("lists what is due inside a window", () => {
    const { service } = setup();
    service.create({ title: "Tomorrow", dueAt: "2026-11-16T10:00:00.000Z" }, NOW);
    service.create({ title: "Next month", dueAt: "2026-12-20T10:00:00.000Z" }, NOW);
    const due = service.dueWithin(NOW, 48);
    expect(due.map((entry) => entry.title)).toEqual(["Tomorrow"]);
  });
});
