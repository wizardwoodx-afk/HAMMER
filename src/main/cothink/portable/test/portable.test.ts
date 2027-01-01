import { describe, expect, it } from "vitest";
import {
  LOCAL_PROVIDERS,
  PORTABILITY_TRANSFORMS,
  PORTABLE_PROVIDERS,
  PROVIDER_FITS,
  PROVIDER_REGISTRY,
  PROVIDER_ROUTE_NOTES,
  PortableRuntime,
  Tier,
  TRANSFORM_CONTRIBUTIONS,
  TRANSFORM_COVERAGE,
  packChecksum,
  type KeyRef,
  type RouteRule,
} from "@co-think/portable";

const T0 = Date.parse("2026-11-19T09:00:00.000Z");

const rules: readonly RouteRule[] = [
  {
    workClass: "private-draft",
    preferred: "local-small",
    fallbacks: ["workhorse", "ghost"],
    tier: Tier.Local,
    reason: "keep private",
  },
  { workClass: "heavy-read", preferred: "workhorse", fallbacks: [], tier: Tier.Cloud, reason: "big context" },
];

function runtime(): PortableRuntime {
  return new PortableRuntime({ providers: PORTABLE_PROVIDERS, rules });
}

describe("provider profiles", () => {
  it("ports representative local and cloud profiles", () => {
    expect(PORTABLE_PROVIDERS.map((p) => p.id)).toEqual(["local-small", "workhorse"]);
    expect(LOCAL_PROVIDERS).toEqual(["local-small"]);
    expect(PROVIDER_REGISTRY["workhorse"].locallyServable).toBe(false);
    const diagnostics = runtime().diagnostics();
    expect(diagnostics).toMatchObject({ providers: 2, local: 1, cloud: 1, rules: 2, packs: 0 });
  });

  it("checks capability fit and builds a routing note", () => {
    expect(PROVIDER_FITS["local-small"](["text", "local"])).toBe(true);
    expect(PROVIDER_FITS["local-small"](["vision"])).toBe(false);
    expect(PROVIDER_FITS["workhorse"](["tools"])).toBe(true);
    expect(PROVIDER_FITS["workhorse"](["local"])).toBe(false);
    expect(PROVIDER_ROUTE_NOTES["workhorse"]("heavy-read")).toContain("Workhorse for heavy-read");
    expect(PROVIDER_ROUTE_NOTES["local-small"]("private-draft")).toContain("Local Small for private-draft");
  });
});

describe("routing and tiers", () => {
  it("routes to the preferred provider, then fallbacks that exist", () => {
    const rt = runtime();
    expect(rt.route("private-draft")).toEqual({
      preferred: "local-small",
      chain: ["local-small", "workhorse"],
      reason: "keep private",
    });
    expect(rt.route("unknown-lane")).toEqual({
      preferred: null,
      chain: [],
      reason: "no rule for unknown-lane; the host decides",
    });
    expect(rt.route("heavy-read").chain).toEqual(["workhorse"]);
  });

  it("allows rules to be replaced and selects a tier per lane", () => {
    const rt = runtime();
    expect(rt.tierFor("private-draft")).toBe(Tier.Local);
    expect(rt.tierFor("heavy-read")).toBe(Tier.Cloud);
    expect(rt.tierFor("unknown-lane")).toBe(Tier.Either);
    rt.setRules([{ workClass: "private-draft", preferred: "workhorse", fallbacks: [], tier: Tier.Either, reason: "changed" }]);
    expect(rt.route("private-draft").preferred).toBe("workhorse");
    expect(rt.tierFor("private-draft")).toBe(Tier.Either);
  });
});

describe("vault-handle key references", () => {
  it("registers handles without ever holding key material", () => {
    const rt = runtime();
    const ref: KeyRef = {
      providerId: "workhorse",
      handle: "vault://keys/workhorse-1",
      addedAt: T0,
      scopedTo: ["chat"],
    };
    expect(rt.addKey(ref)).toBe(true);
    expect(rt.addKey(ref)).toBe(false);
    expect(rt.addKey({ ...ref, handle: "   " })).toBe(false);
    expect(rt.addKey({ ...ref, handle: "vault://keys/other", providerId: "unknown" })).toBe(false);
    expect(rt.keyHandles()).toEqual([ref.handle]);
    expect(rt.hasKey(ref.handle)).toBe(true);
    expect(rt.resolveKey(ref.handle)).toBe("workhorse");
    expect(rt.resolveKey("missing")).toBeNull();
    expect(rt.keyPresent(ref.handle)).toBe(true);
    expect(rt.keyPresent(ref.handle, [{ handle: "other", providerId: "workhorse" }])).toBe(false);
    expect(JSON.stringify(rt.keyHandles())).not.toContain("secret");
  });

  it("keeps key material out of every exported view", () => {
    const rt = runtime();
    // Even if a caller hands over extra secret-shaped fields, no exported
    // view may carry them: only the handle and provider id are ever exposed.
    const ref = {
      providerId: "workhorse",
      handle: "vault://keys/k1",
      addedAt: T0,
      scopedTo: ["chat"],
      apiKey: "RAW-KEY-DO-NOT-EXPORT",
    } as unknown as KeyRef;
    expect(rt.addKey(ref)).toBe(true);
    expect(rt.importPack(rt.exportPack(["preferences"], [], T0))).toBe(true);

    const exported = {
      handles: rt.keyHandles(),
      resolved: rt.resolveKey(ref.handle),
      packs: rt.importedPacks(),
      diagnostics: rt.diagnostics(),
      routes: rt.route("private-draft"),
    };
    const serialized = JSON.stringify(exported);
    expect(serialized).toContain("vault://keys/k1");
    expect(serialized).not.toContain("RAW-KEY-DO-NOT-EXPORT");
  });
});

describe("pack export and import", () => {
  it("exports a manifest and imports it into another runtime", () => {
    const from = runtime();
    const includes = ["preferences", "router rules"];
    const excludes = ["history"];
    const pack = from.exportPack(includes, excludes, T0);

    expect(pack.id).toMatch(/^pack_/);
    expect(pack.version).toBe("5.0.20261119");
    expect(pack.createdAt).toBe(T0);
    expect(pack.checksum).toBe(packChecksum(includes, excludes));
    expect(pack.includes).toEqual(includes);
    expect(from.buildPack(includes, excludes, T0)).toEqual(pack);

    const to = runtime();
    expect(to.importPack(pack)).toBe(true);
    expect(to.importPack(pack)).toBe(false);
    expect(to.importedPacks()).toEqual([pack]);
    expect(to.diagnostics().packs).toBe(1);
    expect(from.diagnostics().packs).toBe(0);
  });

  it("rejects a manifest whose contents changed after export", () => {
    const rt = runtime();
    const pack = rt.exportPack(["preferences"], ["history"], T0);
    const tampered = { ...pack, includes: ["preferences", "router rules"] };
    expect(packChecksum(tampered.includes, tampered.excludes)).not.toBe(pack.checksum);
    expect(rt.verifyPack(tampered)).toBe(false);
    expect(rt.importPack(tampered)).toBe(false);
    expect(rt.importedPacks()).toHaveLength(0);
  });

  it("maps transforms to pack contributions and coverage", () => {
    expect(PORTABILITY_TRANSFORMS.map((t) => t.name)).toEqual(["Preference Export", "Provider Swap"]);
    expect(TRANSFORM_CONTRIBUTIONS["preference-export"]()).toContain("3 steps, 1 inverse steps");
    expect(TRANSFORM_CONTRIBUTIONS["provider-swap"]()).toContain("3 steps, 1 inverse steps");

    const rt = runtime();
    const preferences = PORTABILITY_TRANSFORMS[0].appliesTo;
    const routes = PORTABILITY_TRANSFORMS[1].appliesTo;
    const full = rt.exportPack([preferences, routes], [], T0);
    expect(TRANSFORM_COVERAGE["preference-export"](full)).toBe(true);
    expect(TRANSFORM_COVERAGE["provider-swap"](full)).toBe(true);

    const partial = rt.exportPack([preferences], [routes], T0);
    expect(TRANSFORM_COVERAGE["preference-export"](partial)).toBe(true);
    expect(TRANSFORM_COVERAGE["provider-swap"](partial)).toBe(false);
  });
});
