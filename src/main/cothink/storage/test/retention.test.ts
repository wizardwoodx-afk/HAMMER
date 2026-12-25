import { beforeEach, describe, expect, it } from "vitest";
import { nowIso } from "@co-think/contracts";
import {
  ArtifactRepository,
  ArtifactVerificationRepository,
  RetentionService,
  RunRepository,
  SqliteEventStore,
  openDatabase,
  runMigrations,
  type SqliteDatabase,
} from "@co-think/storage";

let db: SqliteDatabase;
let events: SqliteEventStore;
let runs: RunRepository;
let artifacts: ArtifactRepository;
let verifications: ArtifactVerificationRepository;
let retention: RetentionService;

beforeEach(() => {
  db = openDatabase({ path: ":memory:", synchronous: "OFF" });
  runMigrations(db, nowIso());
  events = new SqliteEventStore(db);
  runs = new RunRepository(db);
  artifacts = new ArtifactRepository(db);
  verifications = new ArtifactVerificationRepository(db);
  retention = new RetentionService(db, { keepDays: 30, maxRuns: 100 });
  runs.create({
    id: "run-1",
    title: "Test run",
    goal: "test goal",
    status: "created",
    createdAt: nowIso(),
    updatedAt: nowIso(),
    modelConfigRef: null,
    contractVersion: 0,
    generation: 1,
    budget: { maxToolCalls: 10, maxModelCalls: 10, maxWallTimeSeconds: 600, maxOutputBytes: 1000, maxCostMicros: null },
  });
});

describe("retention pruning", () => {
  it("removes a pruned run's events from the FTS index", () => {
    events.append("run-1", "user.message", { text: "quarterly invoice totals discussion", attachments: [] }, nowIso());
    expect(db.prepare(`SELECT COUNT(*) AS n FROM event_fts`).get()).toEqual({ n: 1 });

    expect(retention.deleteRun("run-1")).not.toBeNull();

    expect(db.prepare(`SELECT COUNT(*) AS n FROM event_fts`).get()).toEqual({ n: 0 });
    expect(events.searchEvents("invoice", 10)).toHaveLength(0);
  });

  it("deletes artifact verification rows before their artifacts", () => {
    const artifact = artifacts.register({
      runId: "run-1",
      stepId: "step-1",
      pathOrUri: "C:/tmp/never-read.txt",
      contentHash: "sha256:x",
      bytes: 1,
      provenanceEventId: "prov-1",
      at: nowIso(),
    });
    verifications.put({
      artifactId: artifact.id,
      allPassed: true,
      checks: [],
      verifiedAt: nowIso(),
      verificationBundleId: "bundle-1",
    });

    expect(() => retention.deleteRun("run-1")).not.toThrow();
    expect(verifications.get(artifact.id)).toBeNull();
    expect(artifacts.get(artifact.id)).toBeNull();
  });
});
