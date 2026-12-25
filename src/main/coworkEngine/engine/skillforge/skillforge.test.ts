/**
 * Behavioral tests for skillforge: semver ordering and ranges, canonical
 * authoring, lint findings, lineage traversal, signed bundles, tf-idf search,
 * metrics and the SkillFile adapter. All logic is real; only clock and ids
 * are injected.
 */

import { describe, expect, it } from "vitest";
import {
  LineageGraph,
  buildSearchIndex,
  bumpVersion,
  compareSemVer,
  compareVersionStrings,
  contentHash,
  createBundle,
  createDraft,
  createManifest,
  deriveSigningKey,
  ewmaFold,
  fromSkillFile,
  leaderboard,
  lintDraft,
  parseSemVer,
  parseSemVerLoose,
  percentile,
  planImport,
  resolveFromCandidates,
  satisfiesRange,
  searchSkills,
  sha256Hex,
  smoothedSuccessRate,
  toSkillFile,
  verifyBundle,
} from "./index";
import type { PublishedVersion, SkillStats } from "./types";
import type { SkillDraftInput } from "./authoring";

const deps = {
  now: () => 1_000,
  newId: (prefix: string) => `${prefix}-fixed`,
};

const testInput = {
  id: "test-1",
  name: "invoice-triage",
  inputs: {},
  expectations: [{ kind: "output_contains" as const, value: "ok" }],
  tags: [],
};

function makeInput(overrides: Partial<SkillDraftInput> = {}): SkillDraftInput {
  return {
    name: "invoice-triage",
    title: "Invoice Triage",
    version: "1.2.0",
    kind: "prompt",
    description: "Route incoming invoices to the correct reviewer based on amount and vendor.",
    inputs: [],
    outputs: [],
    permissions: [],
    compatEngine: ">=1.0.0",
    tags: ["invoice", "finance"],
    author: { id: "u1", name: "Author", origin: "human" },
    license: "unlicensed",
    bodyMarkdown: "## Purpose\n\nRoute invoices.\n\n## Instructions\n\nCheck the amount field.",
    tests: [testInput],
    graph: null,
    ...overrides,
  };
}

function makeDraft(overrides: Partial<SkillDraftInput> = {}) {
  return createDraft(makeInput(overrides), deps);
}

function makeVersion(name: string, version: string, kind: "prompt" | "macro" = "prompt"): PublishedVersion {
  const draft = makeDraft({ name, version, kind });
  return {
    id: `${name}-${version}`,
    skillId: draft.manifest.id,
    manifest: draft.manifest,
    body: draft.body,
    tests: draft.tests,
    graph: null,
    stage: "published",
    deprecation: null,
    publishedBy: "author",
    publishedAt: 1_000,
    hash: draft.manifest.hash,
    downloads: 0,
    uses: 0,
  };
}

describe("hashing", () => {
  it("matches the FIPS SHA-256 vector for 'abc'", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("semver", () => {
  it("parses strict and loose versions and orders prereleases below stable", () => {
    expect(parseSemVer("1.2.3-rc.1")?.prerelease).toEqual(["rc", "1"]);
    expect(parseSemVerLoose("2.1")?.patch).toBe(0);
    expect(compareSemVer(parseSemVer("1.0.0-alpha")!, parseSemVer("1.0.0")!)).toBeLessThan(0);
    expect(compareVersionStrings("1.10.0", "1.9.9")).toBeGreaterThan(0);
  });

  it("resolves caret/tilde ranges and picks the highest candidate", () => {
    expect(satisfiesRange("1.4.2", "^1.2.0")).toBe(true);
    expect(satisfiesRange("2.0.0", "^1.2.0")).toBe(false);
    expect(satisfiesRange("1.2.9", "~1.2.3")).toBe(true);
    expect(satisfiesRange("1.3.0", "~1.2.3")).toBe(false);
    expect(satisfiesRange("1.2.3", "nonsense")).toBe(false);
    expect(
      resolveFromCandidates(["1.2.0", "1.3.0", "2.0.0"], { range: "^1.0.0" }),
    ).toBe("1.3.0");
    expect(bumpVersion("1.2.3", "minor")).toBe("1.3.0");
  });
});

describe("authoring", () => {
  it("builds a deterministic canonical record with a content hash", () => {
    const first = makeDraft();
    const second = makeDraft();
    expect(first.manifest.hash).toBe(second.manifest.hash);
    expect(first.body.map((section) => section.heading)).toEqual(["Purpose", "Instructions"]);
    const changed = contentHash(createManifest(makeInput({ version: "1.2.0" }), "x", ""), [
      { id: "sec-1", heading: "Purpose", markdown: "Different body.", order: 0 },
    ], [testInput]);
    expect(changed).not.toBe(first.manifest.hash);
  });

  it("rejects invalid author input against the bounds", () => {
    expect(() => makeDraft({ name: "Bad Name", version: "x" })).toThrow();
  });

  it("adapts to and from the engine SkillFile vocabulary", () => {
    const draft = makeDraft();
    const file = toSkillFile(draft);
    expect(file.name).toBe("invoice-triage");
    expect(file.body).toContain("## Purpose");
    const rebuilt = fromSkillFile({ ...file, description: file.description }, deps);
    expect(rebuilt.manifest.kind).toBe("prompt");
  });
});

describe("lint", () => {
  it("accepts a well-formed draft with no errors", () => {
    const report = lintDraft(makeDraft(), {});
    expect(report.errors).toBe(0);
    expect(report.publishable).toBe(true);
  });

  it("finds concrete problems and blocks publishing", () => {
    const base = makeDraft();
    const bad = {
      ...base,
      manifest: { ...base.manifest, name: "Bad Name", description: "short" },
      tests: [],
    };
    const report = lintDraft(bad, {
      latestPublishedVersion: "1.2.0",
      publishedNames: ["invoice-triage"],
    });
    const rules = report.findings.map((finding) => finding.rule);
    expect(rules).toContain("naming");
    expect(rules).toContain("description");
    expect(rules).toContain("version-bump");
    expect(rules).toContain("missing-tests");
    expect(report.publishable).toBe(false);
    expect(report.errors).toBeGreaterThan(0);
  });

  it("reports broken references and test coverage gaps", () => {
    const report = lintDraft(
      makeDraft({
        bodyMarkdown: "## Purpose\n\nSee [[input:missing]] and [[test:nope]].",
        inputs: [{ name: "requiredField", type: "string", description: "x", required: true }],
      }),
      {},
    );
    const rules = report.findings.map((finding) => finding.rule);
    expect(rules).toContain("broken-references");
    expect(rules).toContain("test-coverage");
  });
});

describe("lineage", () => {
  it("walks ancestors and descendants with bounded depth", () => {
    const graph = new LineageGraph(deps);
    graph.record({ childSkillId: "b", childVersion: "1.0.0", parentSkillId: "a", parentVersion: "1.0.0", relation: "fork" });
    graph.record({ childSkillId: "c", childVersion: "1.0.0", parentSkillId: "b", parentVersion: "1.0.0", relation: "derivation" });
    expect(graph.count()).toBe(2);
    expect(graph.related("c", "a")).toBe(true);
    expect(graph.roots().map((root) => root.skillId)).toEqual(["a"]);
    const tree = graph.tree("b");
    expect(tree.find((node) => node.skillId === "a")?.direction).toBe("ancestor");
    expect(tree.find((node) => node.skillId === "c")?.direction).toBe("descendant");
    expect(graph.tree("b", {}, 0)).toHaveLength(1);
  });

  it("rejects unknown relations", () => {
    const graph = new LineageGraph(deps);
    expect(() =>
      graph.record({ childSkillId: "b", childVersion: "1", parentSkillId: "a", parentVersion: "1", relation: "bogus" as never }),
    ).toThrow();
  });
});

describe("export bundles", () => {
  it("creates and verifies a signed bundle", () => {
    const draft = makeDraft();
    const key = deriveSigningKey("/install");
    const bundle = createBundle({
      manifest: draft.manifest,
      body: draft.body,
      tests: draft.tests,
      graph: null,
      exportedAt: 1_000,
      exportedBy: "author",
    }, key);
    const result = verifyBundle(bundle, key);
    expect(result.ok).toBe(true);
    expect(result.checksumOk).toBe(true);
    expect(result.signatureOk).toBe(true);
  });

  it("detects tampering and wrong signing keys", () => {
    const draft = makeDraft();
    const key = deriveSigningKey("/install");
    const bundle = createBundle({
      manifest: draft.manifest,
      body: draft.body,
      tests: draft.tests,
      graph: null,
      exportedAt: 1_000,
      exportedBy: "author",
    }, key);
    const tampered = { ...bundle, manifest: { ...bundle.manifest, version: "9.9.9" } };
    expect(verifyBundle(tampered, key).checksumOk).toBe(false);
    expect(verifyBundle(bundle, deriveSigningKey("/other")).signatureOk).toBe(false);
  });

  it("plans imports under each conflict policy", () => {
    const draft = makeDraft();
    const key = deriveSigningKey("/install");
    const bundle = createBundle({
      manifest: draft.manifest,
      body: draft.body,
      tests: draft.tests,
      graph: null,
      exportedAt: 1_000,
      exportedBy: "author",
    }, key);
    expect(planImport(bundle, key, { existing: [] }).action).toBe("draft_created");
    expect(planImport(bundle, key, { existing: ["invoice-triage@1.2.0"] }, "skip").action).toBe("skipped");
    expect(planImport(bundle, key, { existing: ["invoice-triage@1.2.0"] }, "overwrite").bumpedVersion).toBe("1.2.1");
    expect(planImport(bundle, key, { existing: ["invoice-triage@1.2.0"], takenNames: ["invoice-triage-imported"] }, "rename").renamedTo).toBe("invoice-triage-imported-2");
  });
});

describe("search", () => {
  it("ranks field matches and applies facets", () => {
    const index = buildSearchIndex([
      makeVersion("invoice-triage", "1.0.0"),
      makeVersion("pdf-merge", "1.0.0", "macro"),
    ]);
    const result = searchSkills(index, "invoice", { now: 2_000 });
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits[0]?.name).toBe("invoice-triage");
    expect(result.hits[0]?.components.length).toBeGreaterThan(0);
    const macroOnly = searchSkills(index, "", { now: 2_000, facets: { kinds: ["macro"] } });
    expect(macroOnly.hits.every((hit) => hit.kind === "macro")).toBe(true);
  });

  it("browses by recency when the query is empty", () => {
    const index = buildSearchIndex([makeVersion("alpha-tool", "1.0.0")]);
    const result = searchSkills(index, "", { now: 1_000 });
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]?.score).toBeGreaterThanOrEqual(0);
  });
});

describe("metrics", () => {
  it("computes smoothed rates, EWMA and percentiles", () => {
    expect(smoothedSuccessRate(1, 0)).toBeLessThan(1);
    expect(ewmaFold(null, 100, 0.2)).toBe(100);
    expect(ewmaFold(100, 200, 0.2)).toBeCloseTo(120);
    expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
  });

  it("ranks a leaderboard by blended score", () => {
    const stats: readonly SkillStats[] = [
      { skillId: "a", name: "alpha", version: "1.0.0", uses: 10, downloads: 0, successCount: 9, failureCount: 1, successRate: 0.9, latencyEwmaMs: 100, p50Ms: 100, p95Ms: 100, lastUsedAt: 900, windowUses: 8 },
      { skillId: "b", name: "beta", version: "1.0.0", uses: 2, downloads: 0, successCount: 1, failureCount: 1, successRate: 0.5, latencyEwmaMs: 5000, p50Ms: 5000, p95Ms: 5000, lastUsedAt: 100, windowUses: 1 },
    ];
    const ranked = leaderboard(stats, { a: 8, b: 1 }, { sortBy: "score" }, 2_000);
    expect(ranked[0]?.skillId).toBe("a");
    expect(ranked[0]?.rank).toBe(1);
    expect(ranked[0]?.score).toBeGreaterThanOrEqual(0);
  });
});
