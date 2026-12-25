import { describe, expect, it } from "vitest";
import { KnowledgeQuerySchema } from "@co-think/contracts";
import { openAndMigrate, ClaimRepository, DerivationRepository, KnowledgeSourceRepository } from "@co-think/storage";
import { ContextVault } from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";
const DAY = 86_400_000;

function setup(policy: Record<string, unknown> = {}) {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ClaimRepository(db);
  const sources = new KnowledgeSourceRepository(db);
  const derivations = new DerivationRepository(db);
  const vault = new ContextVault({ repository, sources, derivations, policy });
  return { repository, vault };
}

const source = { kind: "file" as const, id: "/w/notes.md", label: "notes.md", uri: null, observedAt: NOW };

describe("the persistence gate", () => {
  it("declines inferred writes while learning is off", () => {
    const { vault, repository } = setup({});
    const result = vault.add({ statement: "The vendor seems to prefer June", subject: "vendor", trust: "inferred", confidence: 0.6, source, now: NOW });
    expect(result.activated).toBe(false);
    expect(result.sessionOnly).toBe(false);
    expect(result.reason).toContain("retention policy declines persistence");
    expect(repository.get(result.claim.id)).toBeNull();
  });

  it("accepts user-stated and verified writes while learning is off", () => {
    const { vault, repository } = setup({});
    const result = vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    expect(result.activated).toBe(true);
    expect(repository.get(result.claim.id)?.status).toBe("active");
  });

  it("persists inferred writes once learning is enabled", () => {
    const { vault, repository } = setup({ learningEnabled: true });
    const result = vault.add({ statement: "The vendor seems to prefer June", subject: "vendor", trust: "inferred", confidence: 0.6, source, now: NOW });
    expect(result.activated).toBe(true);
    expect(repository.get(result.claim.id)?.status).toBe("active");
  });

  it("persists nothing in session-only mode, even user-stated claims", () => {
    const { vault, repository } = setup({ sessionOnly: true });
    const result = vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    expect(result.activated).toBe(false);
    expect(repository.get(result.claim.id)).toBeNull();
  });
});

describe("session scope", () => {
  it("holds a session claim for retrieval and drops it at close", () => {
    const { vault } = setup({});
    vault.add({ statement: "The scratch total for this draft is 42", subject: "scratch", trust: "user-stated", confidence: 1, source, sessionId: "s-1", now: NOW });
    const during = vault.retrieve(KnowledgeQuerySchema.parse({ text: "scratch total" }), NOW, "s-1");
    expect(during.claims).toHaveLength(1);

    const dropped = vault.retention.closeSession("s-1");
    expect(dropped).toBe(1);
    const after = vault.retrieve(KnowledgeQuerySchema.parse({ text: "scratch total" }), NOW, "s-1");
    expect(after.claims).toHaveLength(0);
  });

  it("never leaks a session claim into another session or the global view", () => {
    const { vault } = setup({});
    vault.add({ statement: "The scratch total for this draft is 42", subject: "scratch", trust: "user-stated", confidence: 1, source, sessionId: "s-1", now: NOW });
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "scratch" }), NOW, "s-2").claims).toHaveLength(0);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "scratch" }), NOW).claims).toHaveLength(0);
    expect(vault.list({ includeQuarantined: true })).toHaveLength(0);
  });
});

describe("the retention sweep", () => {
  it("expires inferred claims at the policy TTL", () => {
    const { vault } = setup({ learningEnabled: true, inferredTtlDays: 7 });
    vault.add({ statement: "The vendor seems to prefer June", subject: "vendor", trust: "inferred", confidence: 0.6, source, now: NOW });
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "vendor" }), NOW).claims).toHaveLength(1);
    const result = vault.retention.sweep(new Date(Date.parse(NOW) + 8 * DAY).toISOString());
    expect(result.expired).toBe(1);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "vendor" }), NOW).claims).toHaveLength(0);
  });

  it("forgets never-reviewed untrusted claims after the review window", () => {
    const { vault } = setup({ learningEnabled: true, untrustedReviewDays: 14 });
    vault.add({ statement: "A web page says the deadline moved", subject: "deadline", trust: "untrusted", confidence: 0.5, source, now: NOW });
    const early = vault.retention.sweep(new Date(Date.parse(NOW) + 13 * DAY).toISOString());
    expect(early.unreviewDropped).toBe(0);
    const late = vault.retention.sweep(new Date(Date.parse(NOW) + 15 * DAY).toISOString());
    expect(late.unreviewDropped).toBe(1);
  });

  it("evicts low-value claims over budget but never pinned or user-stated ones", () => {
    const { vault } = setup({ learningEnabled: true, maxClaims: 10 });
    const pinned = vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, pinned: true, now: NOW });
    for (let index = 0; index < 9; index += 1) {
      vault.add({ statement: `Inferred note number ${index} about vendors`, subject: "vendor", trust: "inferred", confidence: 0.4, source, now: NOW });
    }
    vault.add({ statement: "One inferred note too many for the budget", subject: "vendor", trust: "inferred", confidence: 0.4, source, now: NOW });
    const result = vault.retention.sweep(NOW);
    expect(result.evicted).toBeGreaterThan(0);
    expect(vault.list({ includeQuarantined: true }).some((claim) => claim.id === pinned.claim.id)).toBe(true);
  });
});

describe("export", () => {
  it("exports claims with provenance and omits forgotten ones", () => {
    const { vault } = setup({});
    vault.registerSource({ id: source.id, kind: "file", label: source.label, consentScope: "read:folder", now: NOW });
    const keep = vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "user-stated", confidence: 1, source, now: NOW });
    const drop = vault.add({ statement: "The stale office address is outdated", subject: "office", trust: "user-stated", confidence: 1, source, now: NOW });
    vault.forget(drop.claim.id, NOW);
    const bundle = vault.exportVault(NOW);
    expect(bundle.claims.map((claim) => claim.id)).toEqual([keep.claim.id]);
    expect(bundle.sources.map((entry) => entry.id)).toEqual([source.id]);
    expect(bundle.exportedAt).toBe(NOW);
  });

  it("exports one subject on request", () => {
    const { vault } = setup({});
    vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "user-stated", confidence: 1, source, now: NOW });
    vault.add({ statement: "The team standup is at nine thirty", subject: "standup", trust: "user-stated", confidence: 1, source, now: NOW });
    const bundle = vault.exportVault(NOW, "budget");
    expect(bundle.claims).toHaveLength(1);
    expect(bundle.claims[0]?.subject).toBe("budget");
  });
});

describe("review scheduling", () => {
  it("schedules review only for inferred and untrusted claims", () => {
    const { vault } = setup({ learningEnabled: true });
    const stated = vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    const inferred = vault.add({ statement: "The vendor seems to prefer June", subject: "vendor", trust: "inferred", confidence: 0.6, source, now: NOW });
    expect(vault.retention.reviewDueAt(stated.claim)).toBeNull();
    expect(vault.retention.reviewDueAt(inferred.claim)).toBe(new Date(Date.parse(NOW) + 90 * DAY).toISOString());
  });
});
