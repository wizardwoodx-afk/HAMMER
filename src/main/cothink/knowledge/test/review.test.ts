import { describe, expect, it } from "vitest";
import { KnowledgeQuerySchema } from "@co-think/contracts";
import { openAndMigrate, ClaimRepository, ReviewRepository } from "@co-think/storage";
import { ContextVault, ReviewQueue } from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ClaimRepository(db);
  const reviews = new ReviewRepository(db);
  const vault = new ContextVault({ repository, reviews });
  const queue = new ReviewQueue({ claims: repository, reviews });
  return { repository, reviews, vault, queue };
}

const source = { kind: "file" as const, id: "/w/notes.md", label: "notes.md", uri: null, observedAt: NOW };
const webSource = { kind: "connector" as const, id: "web:example.com", label: "example.com", uri: "https://example.com", observedAt: NOW };

function addQuarantined(vault: ContextVault): string {
  const added = vault.add({ statement: "A web page says the deadline moved", subject: "deadline", trust: "untrusted", confidence: 0.5, source: webSource, now: NOW });
  expect(added.claim.status).toBe("quarantined");
  return added.claim.id;
}

describe("the review queue", () => {
  it("lists quarantined claims awaiting a decision", () => {
    const { vault, queue } = setup();
    const id = addQuarantined(vault);
    expect(queue.pending().map((claim) => claim.id)).toEqual([id]);
  });

  it("accepting promotes to inferred at the inferred ceiling, never to user-stated", () => {
    const { repository, vault, queue } = setup();
    const id = addQuarantined(vault);
    const result = queue.decide({ claimId: id, decision: "accept", note: "checked the page", now: NOW });
    expect(result.activated).toBe(true);
    const stored = repository.get(id);
    expect(stored?.status).toBe("active");
    expect(stored?.trust).toBe("inferred");
    expect(stored?.confidence).toBeLessThanOrEqual(0.75);
    expect(stored?.confidence).toBeGreaterThanOrEqual(0.5);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "deadline" }), NOW).claims.map((claim) => claim.id)).toContain(id);
  });

  it("rejecting forgets the claim and keeps the decision for audit", () => {
    const { repository, vault, queue } = setup();
    const id = addQuarantined(vault);
    const result = queue.decide({ claimId: id, decision: "reject", note: "spam", now: NOW });
    expect(result.activated).toBe(false);
    expect(repository.get(id)?.status).toBe("forgotten");
    expect(queue.history(id)).toHaveLength(1);
    expect(queue.history(id)[0]?.note).toBe("spam");
    expect(queue.pending()).toHaveLength(0);
  });

  it("refuses a second decision on a reviewed claim", () => {
    const { vault, queue } = setup();
    const id = addQuarantined(vault);
    queue.decide({ claimId: id, decision: "accept", now: NOW });
    expect(() => queue.decide({ claimId: id, decision: "reject", now: NOW })).toThrow(/already been reviewed/);
  });

  it("refuses to review a claim that is not quarantined", () => {
    const { vault, queue } = setup();
    const added = vault.add({ statement: "The user stated the launch is March", subject: "launch", trust: "user-stated", confidence: 1, source, now: NOW });
    expect(() => queue.decide({ claimId: added.claim.id, decision: "accept", now: NOW })).toThrow(/not quarantined/);
  });

  it("throws on an unknown claim", () => {
    const { queue } = setup();
    expect(() => queue.decide({ claimId: "nope", decision: "accept", now: NOW })).toThrow(/unknown claim/);
  });
});
