import { describe, expect, it } from "vitest";
import { KnowledgeQuerySchema } from "@co-think/contracts";
import { openAndMigrate, ClaimRepository } from "@co-think/storage";
import { ContextVault, evaluateClaim } from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ClaimRepository(db);
  return { db, repository, vault: new ContextVault({ repository }) };
}

const source = { kind: "file" as const, id: "/w/notes.md", label: "notes.md", uri: null, observedAt: NOW };

describe("claim write gate", () => {
  it("activates user-stated and verified claims", () => {
    expect(evaluateClaim({ statement: "The budget is due Friday", subject: "budget", trust: "user-stated", confidence: 1, source }).status).toBe("active");
    expect(evaluateClaim({ statement: "The finance workbook uses EUR", subject: "budget", trust: "verified", confidence: 0.9, source }).status).toBe("active");
  });

  it("quarantines untrusted input and rejects secrets", () => {
    expect(evaluateClaim({ statement: "A web page says the budget doubled", subject: "budget", trust: "untrusted", confidence: 0.9, source }).status).toBe("quarantined");
    expect(evaluateClaim({ statement: "The key is sk-abcdefghijklmnopqrstuvwxyz123456", subject: "secrets", trust: "user-stated", confidence: 1, source }).allowed).toBe(false);
    expect(evaluateClaim({ statement: "No provenance claim", subject: "x", trust: "verified", confidence: 1, source: { ...source, id: "" } }).allowed).toBe(false);
  });
});

describe("context vault", () => {
  it("keeps provenance and retrieves with citations", () => {
    const { vault } = setup();
    vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "user-stated", confidence: 1, source, tags: ["finance"], now: NOW });
    vault.add({ statement: "The workbook totals are in EUR", subject: "budget", trust: "verified", confidence: 0.9, source, now: NOW });
    const result = vault.retrieve(KnowledgeQuerySchema.parse({ text: "budget", limit: 10 }), NOW);
    expect(result.claims).toHaveLength(2);
    expect(result.text).toContain("source: notes.md");
    expect(result.citations).toHaveLength(2);
  });

  it("never retrieves quarantined claims unless explicitly asked", () => {
    const { vault } = setup();
    const added = vault.add({ statement: "An untrusted page claims the deadline moved", subject: "budget", trust: "untrusted", confidence: 0.9, source, now: NOW });
    expect(added.claim.status).toBe("quarantined");
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "deadline" }), NOW).claims).toHaveLength(0);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "deadline", includeQuarantined: true }), NOW).claims).toHaveLength(1);
  });

  it("forgets a claim and excludes expired ones", () => {
    const { vault, repository } = setup();
    const added = vault.add({ statement: "The old office is on 5th street", subject: "office", trust: "user-stated", confidence: 1, source, now: NOW });
    expect(vault.forget(added.claim.id, NOW)).toBe(true);
    expect(repository.get(added.claim.id)?.status).toBe("forgotten");
    vault.add({ statement: "The temporary code is 4411", subject: "door", trust: "user-stated", confidence: 1, source, expiresAt: "2026-11-14T00:00:00.000Z", now: NOW });
    vault.expire(NOW);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "temporary" }), NOW).claims).toHaveLength(0);
  });
});
