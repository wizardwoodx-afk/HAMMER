import { describe, expect, it } from "vitest";
import {
  openAndMigrate,
  PlaybookVersionRepository,
  PlaybookReviewRepository,
  PlaybookImprovementRepository,
} from "@co-think/storage";
import { PlaybookLifecycle, manifestHash, type PlaybookVersionDefinition } from "@co-think/playbooks";

const NOW = "2026-11-15T12:00:00.000Z";

function definition(overrides: Partial<PlaybookVersionDefinition> = {}): PlaybookVersionDefinition {
  return {
    name: "Weekly digest",
    description: "Summarize the week's changes into a digest document.",
    category: "personal",
    inputs: [],
    steps: [
      {
        id: "survey",
        title: "Survey the workspace",
        objective: "List files changed this week under the granted root.",
        allowedTools: ["fs.list", "fs.search"],
        expectedOutputs: ["A change list"],
        verification: ["The list names its root"],
        risk: "read",
        optional: false,
      },
      {
        id: "write",
        title: "Write the digest",
        objective: "Write the digest document from the change list.",
        allowedTools: ["fs.create"],
        expectedOutputs: ["A digest file"],
        verification: ["The digest file exists"],
        risk: "reversible-write",
        optional: false,
      },
    ],
    completionCriteria: ["A digest exists"],
    preconditions: ["A folder is granted"],
    permissionRequests: [],
    ...overrides,
  };
}

const FIXTURE = [{ name: "digest for two changes", given: "two files changed this week", expect: "digest lists both" }];

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const versions = new PlaybookVersionRepository(db);
  const reviews = new PlaybookReviewRepository(db);
  const improvements = new PlaybookImprovementRepository(db);
  const lifecycle = new PlaybookLifecycle({ versions, reviews, improvements });
  return { db, versions, reviews, improvements, lifecycle };
}

describe("version proposals", () => {
  it("proposes version 1 as a draft-with-proposed status, never active", () => {
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    expect(version.version).toBe(1);
    expect(version.status).toBe("proposed");
    expect(lifecycle.activeVersion("pb-1")).toBeNull();
  });

  it("numbers successive proposals and keeps every version identifiable", () => {
    const { lifecycle } = setup();
    const first = lifecycle.propose({ playbookId: "pb-1", definition: definition(), now: NOW });
    const second = lifecycle.propose({ playbookId: "pb-1", definition: definition({ name: "Weekly digest v2" }), now: NOW });
    expect(second.version).toBe(2);
    const history = lifecycle.history("pb-1");
    expect(history.map((entry) => entry.id)).toEqual([second.id, first.id]);
  });

  it("binds the review to a deterministic manifest hash", () => {
    expect(manifestHash(definition())).toBe(manifestHash(definition()));
    expect(manifestHash(definition())).not.toBe(manifestHash(definition({ name: "Different" })));
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), now: NOW });
    expect(version.manifestHash).toBe(manifestHash(definition()));
  });

  it("flags a version that introduces tools its predecessor never used", () => {
    const { lifecycle } = setup();
    const base = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: base.id, decision: "approve", reviewer: "user", now: NOW });
    const candidate = lifecycle.propose({
      playbookId: "pb-1",
      definition: definition({
        steps: definition().steps.map((step) =>
          step.id === "survey" ? { ...step, allowedTools: ["fs.list", "web.fetch"] } : step,
        ),
      }),
      now: NOW,
    });
    expect(candidate.requiresFreshAuthorization).toBe(true);
    expect(lifecycle.capabilityDiff(definition(), definition({ steps: definition().steps.map((step) => step) })).addedTools).toEqual([]);
  });

  it("does not flag a version whose tools are a subset", () => {
    const { lifecycle } = setup();
    const diff = lifecycle.capabilityDiff(definition(), definition({
      steps: definition().steps.map((step) => (step.id === "write" ? { ...step, allowedTools: ["fs.list"] } : step)),
    }));
    expect(diff.addedTools).toEqual([]);
    expect(diff.removedTools).toEqual(["fs.create"]);
    expect(diff.requiresFreshAuthorization).toBe(false);
  });
});

describe("the review gate", () => {
  it("only a proposed version can be approved, and promotion retires the old active", () => {
    const { lifecycle } = setup();
    const v1 = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    const approved = lifecycle.review({ versionId: v1.id, decision: "approve", reviewer: "user", now: NOW });
    expect(approved.version?.status).toBe("active");
    expect(approved.version?.reviewedBy).toBe("user");
    expect(lifecycle.activeVersion("pb-1")?.id).toBe(v1.id);

    const v2 = lifecycle.propose({ playbookId: "pb-1", definition: definition({ name: "Weekly digest v2" }), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: v2.id, decision: "approve", reviewer: "user", now: NOW });
    expect(lifecycle.activeVersion("pb-1")?.id).toBe(v2.id);
    expect(lifecycle.history("pb-1").find((entry) => entry.id === v1.id)?.status).toBe("retired");
  });

  it("refuses promotion without regression fixtures", () => {
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), now: NOW });
    const result = lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "user", now: NOW });
    expect(result.error).toContain("regression fixture");
    expect(lifecycle.activeVersion("pb-1")).toBeNull();
    // Fixtures added later unblock the same version.
    lifecycle.addFixtures(version.id, FIXTURE, NOW);
    expect(lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "user", now: NOW }).error).toBeNull();
  });

  it("refuses self-certification: the reviewer must be the user", () => {
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    expect(lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "agent", now: NOW }).error).toContain("must be the user");
    expect(lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "playbook", now: NOW }).error).toContain("must be the user");
    expect(lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "  ", now: NOW }).error).toContain("must be the user");
    expect(lifecycle.activeVersion("pb-1")).toBeNull();
  });

  it("a version can only be reviewed once", () => {
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: version.id, decision: "approve", reviewer: "user", now: NOW });
    expect(lifecycle.review({ versionId: version.id, decision: "reject", reviewer: "user", now: NOW }).error).toContain("already been reviewed");
  });

  it("a rejected version is retired and stays in history", () => {
    const { lifecycle } = setup();
    const version = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: version.id, decision: "reject", reviewer: "user", note: "steps too broad", now: NOW });
    expect(lifecycle.history("pb-1")[0]?.status).toBe("retired");
    expect(lifecycle.reviewsFor(version.id)[0]?.note).toBe("steps too broad");
  });

  it("refuses an unknown version", () => {
    const { lifecycle } = setup();
    expect(lifecycle.review({ versionId: "nope", decision: "approve", reviewer: "user", now: NOW }).error).toContain("unknown");
  });
});

describe("improvement candidates", () => {
  it("records a failed run as an open improvement, not a change", () => {
    const { lifecycle } = setup();
    const base = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: base.id, decision: "approve", reviewer: "user", now: NOW });
    const id = lifecycle.recordImprovement({
      playbookId: "pb-1",
      basedOnVersionId: base.id,
      runId: "run-9",
      failureSummary: "The digest step wrote to the wrong folder.",
      proposedChange: "Pin the write step to the granted root.",
      now: NOW,
    });
    expect(lifecycle.openImprovements().map((entry) => entry.id)).toEqual([id]);
    expect(lifecycle.activeVersion("pb-1")?.id).toBe(base.id);
  });

  it("accepting an improvement only proposes a version for review", () => {
    const { lifecycle } = setup();
    const base = lifecycle.propose({ playbookId: "pb-1", definition: definition(), fixtures: FIXTURE, now: NOW });
    lifecycle.review({ versionId: base.id, decision: "approve", reviewer: "user", now: NOW });
    const id = lifecycle.recordImprovement({
      playbookId: "pb-1",
      basedOnVersionId: base.id,
      failureSummary: "The digest step wrote to the wrong folder.",
      proposedChange: "Pin the write step to the granted root.",
      now: NOW,
    });
    const result = lifecycle.decideImprovement({
      improvementId: id,
      decision: "accept",
      now: NOW,
      proposedDefinition: definition({ description: "Summarize the week's changes into a digest in the granted root." }),
      fixtures: FIXTURE,
    });
    expect(result.proposedVersion?.status).toBe("proposed");
    expect(lifecycle.activeVersion("pb-1")?.id).toBe(base.id);
  });

  it("an improvement can be decided once and rejected cleanly", () => {
    const { lifecycle } = setup();
    const base = lifecycle.propose({ playbookId: "pb-1", definition: definition(), now: NOW });
    const id = lifecycle.recordImprovement({
      playbookId: "pb-1",
      basedOnVersionId: base.id,
      failureSummary: "Search found nothing.",
      proposedChange: "Widen the search window.",
      now: NOW,
    });
    lifecycle.decideImprovement({ improvementId: id, decision: "reject", now: NOW });
    expect(() => lifecycle.decideImprovement({ improvementId: id, decision: "accept", now: NOW })).toThrow(/already been decided/);
  });

  it("refuses an improvement on an unknown base version", () => {
    const { lifecycle } = setup();
    expect(() =>
      lifecycle.recordImprovement({ playbookId: "pb-1", basedOnVersionId: "nope", failureSummary: "x", proposedChange: "y", now: NOW }),
    ).toThrow(/unknown playbook version/);
  });
});
