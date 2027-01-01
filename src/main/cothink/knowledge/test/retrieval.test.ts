import { describe, expect, it } from "vitest";
import { KnowledgeQuerySchema } from "@co-think/contracts";
import { openAndMigrate, ClaimRepository } from "@co-think/storage";
import { ContextVault, HashEmbedding, rankClaims, tokenize } from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ClaimRepository(db);
  return { repository, vault: new ContextVault({ repository }) };
}

const source = { kind: "file" as const, id: "/w/notes.md", label: "notes.md", uri: null, observedAt: NOW };

describe("hash embedding", () => {
  it("is deterministic and normalized", () => {
    const embedder = new HashEmbedding();
    const first = embedder.embed("The budget is due Friday");
    const second = embedder.embed("The budget is due Friday");
    expect(first).toEqual(second);
    const norm = Math.sqrt(first.reduce((sum, value) => sum + value * value, 0));
    expect(norm).toBeCloseTo(1, 5);
  });

  it("ranks a paraphrase above unrelated text", () => {
    const embedder = new HashEmbedding();
    const query = embedder.embed("when is the budget due");
    const paraphrase = embedder.embed("the budget deadline is Friday");
    const unrelated = embedder.embed("the cat sat on the mat");
    const dot = (a: number[], b: number[]): number => a.reduce((sum, value, index) => sum + value * b[index]!, 0);
    expect(dot(query, paraphrase)).toBeGreaterThan(dot(query, unrelated));
  });
});

describe("tokenize", () => {
  it("keeps words, numbers, and code-like tokens", () => {
    expect(tokenize("Budget FY-2026: due_3! v1.2")).toEqual(["budget", "fy-2026", "due_3", "v1", "2"]);
  });
});

describe("hybrid ranking", () => {
  it("fuses keyword and semantic channels", () => {
    const { vault } = setup();
    vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "user-stated", confidence: 1, source, now: NOW });
    vault.add({ statement: "The quarterly revenue report is finished", subject: "revenue", trust: "user-stated", confidence: 1, source, now: NOW });
    const query = KnowledgeQuerySchema.parse({ text: "budget deadline Friday" });
    const ranked = rankClaims(vault.list({ includeQuarantined: true }), { query, now: NOW, adapter: new HashEmbedding() });
    expect(ranked[0]?.claim.subject).toBe("budget");
    expect(ranked[0]?.keywordRank).not.toBeNull();
  });

  it("excludes claims above the sensitivity ceiling", () => {
    const { vault } = setup();
    vault.add({ statement: "The team standup is at nine thirty", subject: "standup", trust: "user-stated", confidence: 1, source, sensitivity: "personal", now: NOW });
    vault.add({ statement: "The build server runs Debian twelve", subject: "infra", trust: "user-stated", confidence: 1, source, now: NOW });
    const query = KnowledgeQuerySchema.parse({ text: "", sensitivityMax: "normal", limit: 10 });
    const subjects = vault.retrieve(query, NOW).claims.map((claim) => claim.subject);
    expect(subjects).toContain("infra");
    expect(subjects).not.toContain("standup");
  });

  it("honors pinnedOnly and boosts pinned claims", () => {
    const { vault } = setup();
    const pinned = vault.add({ statement: "The client prefers plain text emails", subject: "client", trust: "user-stated", confidence: 1, source, pinned: true, now: NOW });
    vault.add({ statement: "The client office is downtown", subject: "office", trust: "user-stated", confidence: 1, source, now: NOW });
    const onlyPinned = vault.retrieve(KnowledgeQuerySchema.parse({ text: "client", pinnedOnly: true }), NOW);
    expect(onlyPinned.claims.map((claim) => claim.id)).toEqual([pinned.claim.id]);
  });

  it("ranks by confidence when the query is empty", () => {
    const { vault } = setup();
    vault.add({ statement: "A low confidence note about the vendor", subject: "vendor", trust: "inferred", confidence: 0.5, source, now: NOW });
    vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    const result = vault.retrieve(KnowledgeQuerySchema.parse({ text: "" }), NOW);
    expect(result.claims[0]?.subject).toBe("launch");
  });

  it("still surfaces trusted context at the tail when nothing matches", () => {
    const { vault } = setup();
    vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    const scored = vault.score(KnowledgeQuerySchema.parse({ text: "xylophone" }), NOW);
    expect(scored).toHaveLength(1);
    expect(scored[0]?.keywordRank).toBeNull();
    expect(scored[0]?.semanticRank).toBeNull();
  });
});
