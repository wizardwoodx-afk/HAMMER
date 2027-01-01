import { describe, expect, it } from "vitest";
import { KnowledgeQuerySchema } from "@co-think/contracts";
import { openAndMigrate, ClaimRepository, DerivationRepository, KnowledgeSourceRepository } from "@co-think/storage";
import { ContextVault } from "@co-think/knowledge";

const NOW = "2026-11-15T12:00:00.000Z";

function setup() {
  const db = openAndMigrate({ path: ":memory:" }, NOW);
  const repository = new ClaimRepository(db);
  const sources = new KnowledgeSourceRepository(db);
  const derivations = new DerivationRepository(db);
  const vault = new ContextVault({ repository, sources, derivations, policy: { learningEnabled: true } });
  return { db, repository, sources, derivations, vault };
}

const fileSource = { kind: "file" as const, id: "/w/notes.md", label: "notes.md", uri: null, observedAt: NOW };
const webSource = { kind: "connector" as const, id: "web:example.com", label: "example.com", uri: "https://example.com", observedAt: NOW };

describe("source registry", () => {
  it("registers a source and keeps its identity across re-registration", () => {
    const { sources, vault } = setup();
    vault.registerSource({ id: "web:example.com", kind: "connector", label: "example.com", consentScope: "read:public", now: NOW });
    const again = vault.registerSource({ id: "web:example.com", kind: "connector", label: "example.com", consentScope: "read:public", now: "2026-11-16T00:00:00.000Z" });
    expect(again.registeredAt).toBe(NOW);
    expect(sources.count()).toBe(1);
  });

  it("revokes a source and quarantines every claim it fed", () => {
    const { vault } = setup();
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: NOW });
    const first = vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "verified", confidence: 0.9, source: fileSource, now: NOW });
    const second = vault.add({ statement: "The workbook totals are in EUR", subject: "budget", trust: "verified", confidence: 0.9, source: fileSource, now: NOW });
    const result = vault.revokeSource(fileSource.id, NOW);
    expect(result.directClaims.sort()).toEqual([first.claim.id, second.claim.id].sort());
    expect(result.derivedClaims).toEqual([]);
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "budget" }), NOW).claims).toHaveLength(0);
  });

  it("sweeps derived claims transitively, three hops deep", () => {
    const { vault } = setup();
    vault.registerSource({ id: webSource.id, kind: "connector", label: webSource.label, consentScope: "read:web", now: NOW });
    const root = vault.add({ statement: "The vendor page says delivery moved to June", subject: "delivery", trust: "untrusted", confidence: 0.5, source: webSource, now: NOW });
    const hop1 = vault.add({ statement: "Delivery is currently expected in June", subject: "delivery", trust: "inferred", confidence: 0.6, source: fileSource, derivedFrom: root.claim.id, now: NOW });
    const hop2 = vault.add({ statement: "June delivery means the launch slips a month", subject: "launch", trust: "inferred", confidence: 0.6, source: fileSource, derivedFrom: hop1.claim.id, now: NOW });
    const hop3 = vault.add({ statement: "The launch slip affects the marketing plan", subject: "marketing", trust: "inferred", confidence: 0.6, source: fileSource, derivedFrom: hop2.claim.id, now: NOW });

    const result = vault.revokeSource(webSource.id, NOW);
    expect(result.directClaims).toEqual([root.claim.id]);
    expect(result.derivedClaims.sort()).toEqual([hop1.claim.id, hop2.claim.id, hop3.claim.id].sort());
    for (const claim of [hop1, hop2, hop3]) {
      expect(vault.list({ includeQuarantined: true }).find((entry) => entry.id === claim.claim.id)?.status).toBe("quarantined");
    }
  });

  it("never sweeps forgotten claims back into view", () => {
    const { vault } = setup();
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: NOW });
    const claim = vault.add({ statement: "The old office is on 5th street", subject: "office", trust: "user-stated", confidence: 1, source: fileSource, now: NOW });
    vault.forget(claim.claim.id, NOW);
    const result = vault.revokeSource(fileSource.id, NOW);
    expect(result.directClaims).toEqual([]);
  });

  it("keeps a revoked source excluded even for claims written after revocation", () => {
    const { vault } = setup();
    vault.registerSource({ id: webSource.id, kind: "connector", label: webSource.label, consentScope: "read:web", now: NOW });
    vault.revokeSource(webSource.id, NOW);
    const late = vault.add({ statement: "A fresh page repeats the June claim", subject: "delivery", trust: "verified", confidence: 0.9, source: webSource, now: NOW });
    expect(vault.retrieve(KnowledgeQuerySchema.parse({ text: "June" }), NOW).claims).toHaveLength(0);
    expect(vault.registry?.isExcluded(late.claim)).toBe(true);
  });

  it("restore re-registers the source but leaves swept claims quarantined", () => {
    const { vault } = setup();
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: NOW });
    const claim = vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "verified", confidence: 0.9, source: fileSource, now: NOW });
    vault.revokeSource(fileSource.id, NOW);
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: "2026-11-16T00:00:00.000Z" });
    expect(vault.registry?.isRevoked(fileSource.id)).toBe(false);
    expect(vault.list({ includeQuarantined: true }).find((entry) => entry.id === claim.claim.id)?.status).toBe("quarantined");
  });

  it("refuses to restore a claim while its source is still revoked", () => {
    const { vault } = setup();
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: NOW });
    const claim = vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "verified", confidence: 0.9, source: fileSource, now: NOW });
    vault.revokeSource(fileSource.id, NOW);
    expect(vault.restore(claim.claim.id, NOW)).toBe(false);
  });

  it("throws on an unknown source and reports provenance chains", () => {
    const { vault } = setup();
    expect(() => vault.revokeSource("nope", NOW)).toThrow(/unknown knowledge source/);
    vault.registerSource({ id: fileSource.id, kind: "file", label: fileSource.label, consentScope: "read:folder", now: NOW });
    const parent = vault.add({ statement: "Finance wants the budget by Friday", subject: "budget", trust: "verified", confidence: 0.9, source: fileSource, now: NOW });
    const child = vault.add({ statement: "The budget deadline is this Friday", subject: "budget", trust: "inferred", confidence: 0.6, source: fileSource, derivedFrom: parent.claim.id, now: NOW });
    expect(vault.registry?.provenanceChain(child.claim.id)).toEqual([parent.claim.id]);
  });
});
