import { describe, expect, it } from "vitest";
import type { ContextClaim, KnowledgeQuery, WorkspaceProvenance } from "@co-think/contracts";
import {
  claimSummary,
  expiringClaims,
  reviewBacklog,
  topSubject,
  groupBySubject,
  canonicalizeStatement,
  claimSimilarity,
  findNearDuplicates,
  bestMatch,
  explainEligibility,
  isEligible,
  explainSet
} from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";
const DAY = 86_400_000;

const provenance: WorkspaceProvenance = {
  id: "src-1",
  kind: "file",
  label: "notes.md"
};

function claim(overrides: Partial<ContextClaim> = {}): ContextClaim {
  return {
    id: "claim-1",
    statement: "The budget is due on Friday",
    subject: "finance",
    source: provenance,
    confidence: 0.9,
    trust: "user-stated",
    status: "active",
    sensitivity: "normal",
    pinned: false,
    sessionId: null,
    tags: [],
    createdAt: NOW,
    updatedAt: NOW,
    expiresAt: null,
    lastUsedAt: null,
    supersedesId: null,
    ...overrides
  };
}

function query(overrides: Partial<KnowledgeQuery> = {}): KnowledgeQuery {
  return {
    text: "",
    subject: null,
    tags: [],
    minConfidence: 0,
    includeQuarantined: false,
    sensitivityMax: null,
    pinnedOnly: false,
    limit: 20,
    ...overrides
  };
}

describe("knowledge summary", () => {
  it("counts by status, trust and sensitivity", () => {
    const summary = claimSummary(
      [
        claim({ id: "a", status: "active", trust: "user-stated", sensitivity: "normal" }),
        claim({ id: "b", status: "quarantined", trust: "untrusted", sensitivity: "personal" }),
        claim({ id: "c", status: "active", trust: "inferred", sensitivity: "sensitive" }),
        claim({ id: "d", status: "forgotten", trust: "verified" })
      ],
      NOW
    );
    expect(summary.total).toBe(4);
    expect(summary.byStatus.active).toBe(2);
    expect(summary.byStatus.quarantined).toBe(1);
    expect(summary.byStatus.forgotten).toBe(1);
    expect(summary.byTrust["user-stated"]).toBe(1);
    expect(summary.byTrust.untrusted).toBe(1);
    expect(summary.bySensitivity.sensitive).toBe(1);
  });

  it("flags active claims expiring within the window", () => {
    const soon = new Date(Date.parse(NOW) + 3 * DAY).toISOString();
    const later = new Date(Date.parse(NOW) + 30 * DAY).toISOString();
    const summary = claimSummary(
      [
        claim({ id: "soon", expiresAt: soon }),
        claim({ id: "later", expiresAt: later }),
        claim({ id: "no-expiry", expiresAt: null })
      ],
      NOW
    );
    expect(summary.expiringSoon.map((c) => c.id)).toEqual(["soon"]);
    expect(expiringClaims([claim({ id: "soon", expiresAt: soon })], NOW)).toHaveLength(1);
  });

  it("writes a headline that reflects the review backlog", () => {
    expect(claimSummary([], NOW).headline).toContain("empty");
    const busy = claimSummary([claim({ id: "a" }), claim({ id: "b", status: "quarantined" })], NOW);
    expect(busy.headline).toContain("1 awaiting review");
    expect(reviewBacklog([claim({ status: "quarantined" }), claim({ id: "x", status: "active" })])).toBe(1);
  });

  it("finds the top subject and groups active claims by subject", () => {
    const claims = [
      claim({ id: "a", subject: "finance" }),
      claim({ id: "b", subject: "finance", confidence: 0.5 }),
      claim({ id: "c", subject: "health", confidence: 0.95 }),
      claim({ id: "d", subject: "finance", status: "quarantined" })
    ];
    expect(topSubject(claims)).toBe("finance");
    const grouped = groupBySubject(claims);
    // Quarantined claim is excluded from grouping.
    expect(grouped.finance.map((c) => c.id)).toEqual(["a", "b"]);
    expect(grouped.health.map((c) => c.id)).toEqual(["c"]);
  });
});

describe("claim similarity", () => {
  it("treats identical statements (any formatting) as duplicates", () => {
    const a = claim({ id: "a", statement: "The budget is due on Friday" });
    const b = claim({ id: "b", statement: "the   budget is due on friday" });
    const similarity = claimSimilarity(a, b);
    expect(similarity.sameStatement).toBe(true);
    expect(similarity.score).toBe(1);
  });

  it("scores overlapping statements by token overlap", () => {
    const a = claim({ id: "a", statement: "the budget is due on friday" });
    const b = claim({ id: "b", statement: "the budget is due next friday" });
    const similarity = claimSimilarity(a, b);
    expect(similarity.sameStatement).toBe(false);
    expect(similarity.score).toBeGreaterThan(0.5);
    expect(similarity.sharedTokens).toContain("budget");
  });

  it("finds near-duplicate pairs, strongest first", () => {
    const pairs = findNearDuplicates([
      claim({ id: "a", statement: "the budget is due on friday" }),
      claim({ id: "b", statement: "the budget is due on friday" }),
      claim({ id: "c", statement: "quarterly report is ready" })
    ]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]!.a.id).toBe("a");
    expect(pairs[0]!.b.id).toBe("b");
  });

  it("finds the best existing match for a new statement", () => {
    const match = bestMatch("the budget is due on friday", [
      claim({ id: "a", statement: "the budget is due on friday" })
    ]);
    expect(match?.claim.id).toBe("a");
    expect(bestMatch("completely unrelated text about elephants", [claim({ id: "a" })])).toBeNull();
  });

  it("canonicalizes statements for comparison", () => {
    expect(canonicalizeStatement("  Hello   WORLD  ")).toBe("hello world");
  });
});

describe("retrieval eligibility explanation", () => {
  it("reports an eligible claim", () => {
    const result = explainEligibility(claim({ status: "active", confidence: 0.9 }), query());
    expect(result.eligible).toBe(true);
    expect(result.failed).toHaveLength(0);
    expect(result.passed).toBe(result.total);
  });

  it("explains a forgotten claim", () => {
    const result = explainEligibility(claim({ status: "forgotten" }), query());
    expect(result.eligible).toBe(false);
    expect(result.failed[0]).toContain("forgotten");
  });

  it("explains a quarantined claim under a strict query", () => {
    const result = explainEligibility(claim({ status: "quarantined" }), query({ includeQuarantined: false }));
    expect(result.eligible).toBe(false);
    expect(result.failed.some((reason) => reason.includes("quarantined"))).toBe(true);
  });

  it("explains subject, confidence, tag and sensitivity misses", () => {
    expect(explainEligibility(claim({ subject: "finance" }), query({ subject: "health" })).failed[0]).toContain("subject");
    expect(explainEligibility(claim({ confidence: 0.3 }), query({ minConfidence: 0.8 })).failed[0]).toContain("confidence");
    expect(
      explainEligibility(claim({ tags: ["a"] }), query({ tags: ["b"] })).failed[0]
    ).toContain("tags");
    expect(
      explainEligibility(claim({ sensitivity: "sensitive" }), query({ sensitivityMax: "normal" })).failed[0]
    ).toContain("sensitivity");
  });

  it("splits a set into eligible and excluded, most-excluded first", () => {
    const set = explainSet(
      [
        claim({ id: "ok", status: "active" }),
        claim({ id: "forgotten", status: "forgotten" }),
        claim({ id: "low", confidence: 0.1 })
      ],
      query({ minConfidence: 0.5 })
    );
    expect(set[0]!.claim.id).toBe("ok");
    expect(set[0]!.result.eligible).toBe(true);
    expect(isEligible(claim({ status: "active" }), query())).toBe(true);
  });
});