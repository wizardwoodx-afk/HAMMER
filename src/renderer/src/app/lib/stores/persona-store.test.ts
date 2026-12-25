/**
 * Custom personas ride the same persisted record as the chosen persona:
 * the four built-ins stay, the operator's own are added beside them, and a
 * corrupt or half-written record must never crash the boot.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModuleId } from "@/lib/types/selfimpulse";

const KEY = "selfimpulse.persona.v1";

/** Fresh module each time: the store reads localStorage at import. */
async function boot(stored?: unknown) {
  vi.resetModules();
  localStorage.clear();
  if (stored !== undefined) {
    localStorage.setItem(KEY, typeof stored === "string" ? stored : JSON.stringify(stored));
  }
  return import("./persona-store");
}

function readRecord(): {
  persona: string | null;
  dismissed: boolean;
  custom: Array<{ id: string; label: string; tagline: string }>;
} | null {
  const raw = localStorage.getItem(KEY);
  return raw ? JSON.parse(raw) : null;
}

function catchReason(run: () => unknown): string | null {
  try {
    run();
  } catch (err) {
    return err instanceof Error && "reason" in err
      ? String((err as { reason: unknown }).reason)
      : null;
  }
  return null;
}

afterEach(() => {
  localStorage.clear();
});

describe("persona store · boot", () => {
  it("starts with no persona and no custom list", async () => {
    const store = await boot();
    const state = store.usePersona.getState();
    expect(state.persona).toBeNull();
    expect(state.custom).toEqual([]);
    expect(state.pickerDismissed).toBe(false);
  });

  it("falls back cleanly on unreadable storage", async () => {
    const store = await boot("{not json");
    const state = store.usePersona.getState();
    expect(state.persona).toBeNull();
    expect(state.custom).toEqual([]);
  });

  it("drops a selected id that no longer exists", async () => {
    const store = await boot({ persona: "ghost", dismissed: false, custom: [] });
    expect(store.usePersona.getState().persona).toBeNull();
  });
});

describe("persona store · custom personas", () => {
  it("adds one, derives its fields, and persists beside the choice", async () => {
    const store = await boot();
    const id = store.usePersona
      .getState()
      .addCustomPersona({ label: "  Weekend gardener ", tagline: " Slow Saturdays " });

    expect(id).toBe("custom:weekend-gardener");
    const persona = store.usePersona.getState().custom[0];
    expect(persona).toMatchObject({
      id,
      label: "Weekend gardener",
      tagline: "Slow Saturdays",
      priority: [],
      kpiFocus: [],
      greeting: "Slow Saturdays",
    });

    const record = readRecord();
    expect(record?.persona).toBeNull();
    expect(record?.dismissed).toBe(false);
    expect(record?.custom.map((p) => p.id)).toEqual([id]);
  });

  it("uses the label as the greeting when the tagline is empty", async () => {
    const store = await boot();
    const id = store.usePersona.getState().addCustomPersona({ label: "Night shift" });
    expect(store.usePersona.getState().custom.find((p) => p.id === id)?.greeting).toBe(
      "Night shift",
    );
  });

  it("trims the label to 32 and the tagline to 80", async () => {
    const store = await boot();
    const id = store.usePersona.getState().addCustomPersona({
      label: `  ${"x".repeat(40)}  `,
      tagline: "y".repeat(100),
    });
    const persona = store.usePersona.getState().custom.find((p) => p.id === id);
    expect(persona?.label).toHaveLength(32);
    expect(persona?.tagline).toHaveLength(80);
  });

  it("keeps ids unique when two labels slug the same way", async () => {
    const store = await boot();
    const add = store.usePersona.getState().addCustomPersona;
    const first = add({ label: "A/B" });
    const second = add({ label: "A B" });
    expect(first).toBe("custom:a-b");
    expect(second).toBe("custom:a-b-2");
    expect(new Set([first, second]).size).toBe(2);
  });

  it("throws typed reasons for empty, duplicate, and over-limit adds", async () => {
    const store = await boot();
    const add = store.usePersona.getState().addCustomPersona;

    expect(catchReason(() => add({ label: "   " }))).toBe("empty");

    add({ label: "Engineer notes" });
    expect(catchReason(() => add({ label: " engineer NOTES " }))).toBe("duplicate");
    /* a built-in's label is taken too — two chips must never read the same */
    expect(catchReason(() => add({ label: "Finance" }))).toBe("duplicate");

    for (let i = 0; store.usePersona.getState().custom.length < store.CUSTOM_PERSONA_LIMIT; i += 1) {
      add({ label: `Persona ${i}` });
    }
    expect(store.usePersona.getState().custom).toHaveLength(store.CUSTOM_PERSONA_LIMIT);
    expect(catchReason(() => add({ label: "One too many" }))).toBe("limit");
  });

  it("clears the selection when the selected persona is removed", async () => {
    const store = await boot();
    const id = store.usePersona.getState().addCustomPersona({ label: "Weekend" });
    store.usePersona.getState().setPersona(id);
    expect(readRecord()?.persona).toBe(id);
    expect(readRecord()?.dismissed).toBe(true);

    store.usePersona.getState().removeCustomPersona(id);
    expect(store.usePersona.getState().persona).toBeNull();
    expect(store.usePersona.getState().custom).toEqual([]);
    expect(readRecord()?.persona).toBeNull();
    expect(readRecord()?.custom).toEqual([]);
  });

  it("leaves another selection alone and ignores unknown removals", async () => {
    const store = await boot();
    store.usePersona.getState().setPersona("operator");
    store.usePersona.getState().removeCustomPersona("custom:nope");
    expect(store.usePersona.getState().persona).toBe("operator");
  });

  it("rejects an unknown id in setPersona instead of persisting a ghost", async () => {
    const store = await boot();
    store.usePersona.getState().setPersona("custom:ghost");
    expect(store.usePersona.getState().persona).toBeNull();
    expect(readRecord()?.persona).toBeNull();
  });

  it("survives a reload", async () => {
    const first = await boot();
    const id = first.usePersona
      .getState()
      .addCustomPersona({ label: "Research", tagline: "Papers and probes" });
    first.usePersona.getState().setPersona(id);

    vi.resetModules();
    const second = await import("./persona-store");
    const state = second.usePersona.getState();
    expect(state.persona).toBe(id);
    expect(state.custom).toHaveLength(1);
    expect(state.custom[0]).toMatchObject({
      id,
      label: "Research",
      tagline: "Papers and probes",
      priority: [],
      kpiFocus: [],
    });
  });
});

describe("persona store · tolerant load", () => {
  it("drops malformed entries, dedupes ids and labels, caps at the limit", async () => {
    const store = await boot({
      persona: "custom:kept",
      dismissed: true,
      custom: [
        { id: "custom:kept", label: "Kept", tagline: "still here" },
        { id: "founder", label: "Not custom" },
        { id: "custom:no-label" },
        { id: "custom:bad label", label: "Bad id" },
        { id: "custom:kept", label: "Duplicate id" },
        { id: "custom:other", label: "KEPT" },
        null,
        "nope",
        42,
        ...Array.from({ length: 10 }, (_, i) => ({
          id: `custom:extra-${i}`,
          label: `Extra ${i}`,
        })),
      ],
    });

    const state = store.usePersona.getState();
    expect(state.custom).toHaveLength(store.CUSTOM_PERSONA_LIMIT);
    expect(state.custom[0]).toMatchObject({
      id: "custom:kept",
      label: "Kept",
      tagline: "still here",
    });
    expect(state.custom.filter((p) => p.label.toLowerCase() === "kept")).toHaveLength(1);
    expect(state.persona).toBe("custom:kept");
    expect(state.pickerDismissed).toBe(true);
  });

  it("reads an old record without a custom list", async () => {
    const store = await boot({ persona: "engineer", dismissed: true });
    expect(store.usePersona.getState().persona).toBe("engineer");
    expect(store.usePersona.getState().custom).toEqual([]);
  });
});

describe("persona store · resolution and weights", () => {
  it("resolves built-ins, customs, and falls back to the founder defaults", async () => {
    const store = await boot();
    expect(store.activePersona(null).id).toBe("founder");
    expect(store.activePersona("finance").id).toBe("finance");
    expect(store.activePersona("custom:ghost").id).toBe("founder");

    const id = store.usePersona
      .getState()
      .addCustomPersona({ label: "Research", tagline: "Papers and probes" });
    expect(store.activePersona(id)).toMatchObject({
      id,
      label: "Research",
      greeting: "Papers and probes",
    });
  });

  it("leaves module and KPI order untouched for a custom persona", async () => {
    const store = await boot();
    const id = store.usePersona.getState().addCustomPersona({ label: "Research" });
    const persona = store.activePersona(id);

    const modules: ModuleId[] = ["inbox", "home", "agents"];
    expect(store.weightModuleIds(modules, persona)).toEqual(modules);

    const kpis = [{ id: "kpi-calls" }, { id: "kpi-tokens-in" }];
    expect(store.weightKpis(kpis, persona)).toEqual(kpis);
  });
});
