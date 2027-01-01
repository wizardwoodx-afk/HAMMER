import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* ============================================================================
   Assemblers store
   ----------------------------------------------------------------------------
   The saved-assembly list, the open assembly, and the guarded localStorage
   behind both. Each test imports a FRESH store module (vi.resetModules) so the
   boot read runs against exactly the storage the test seeded - the same shape
   session-list-store.test.ts uses. No aliased imports here: store.test.ts
   resolves the module relatively.
   ========================================================================= */

const KEY = "selfimpulse.assemblers.v1";

async function freshStore() {
  vi.resetModules();
  return import("./store");
}

/** A minimal valid assembly, as storage would have written it. */
function storedAssembly(id: string, name: string) {
  return {
    id,
    name,
    version: 1,
    nodes: [{ id: `${id}-node`, kind: "trigger", label: "Trigger", x: 10, y: 20 }],
    edges: [],
  };
}

describe("assemblers store", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.runOnlyPendingTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("boots empty when nothing is stored", async () => {
    const { useAssemblersStore } = await freshStore();
    expect(useAssemblersStore.getState().assemblies).toEqual([]);
    expect(useAssemblersStore.getState().activeAssemblyId).toBeNull();
  });

  it("ignores corrupt storage", async () => {
    localStorage.setItem(KEY, "{not json");
    const { useAssemblersStore } = await freshStore();
    expect(useAssemblersStore.getState().assemblies).toEqual([]);
  });

  it("restores a valid payload and its active id", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 1,
        assemblies: [storedAssembly("ag-1", "First"), storedAssembly("ag-2", "Second")],
        activeAssemblyId: "ag-2",
      }),
    );
    const { useAssemblersStore } = await freshStore();
    const state = useAssemblersStore.getState();
    expect(state.assemblies.map((a) => a.name)).toEqual(["First", "Second"]);
    expect(state.activeAssemblyId).toBe("ag-2");
  });

  it("drops malformed entries, keeps valid graphs, and repairs the active id", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        assemblies: [
          storedAssembly("ag-good", "Good"),
          { id: "ag-empty", name: "Bad nodes", nodes: [{ id: 1, kind: "nope" }], edges: "no" },
          { name: "no id" },
          "not a graph",
          storedAssembly("ag-good", "duplicate id"),
        ],
        activeAssemblyId: "ag-missing",
      }),
    );
    const { useAssemblersStore } = await freshStore();
    const state = useAssemblersStore.getState();
    expect(state.assemblies.map((a) => a.id)).toEqual(["ag-good", "ag-empty"]);
    expect(state.assemblies[1]?.nodes).toEqual([]);
    /* a dangling active id falls back to the first real assembly */
    expect(state.activeAssemblyId).toBe("ag-good");
  });

  it("drops edges whose endpoints did not survive", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        assemblies: [
          {
            id: "ag-1",
            name: "Wired",
            nodes: [{ id: "n1", kind: "trigger", label: "T", x: 0, y: 0 }],
            edges: [
              { id: "e1", from: "n1", to: "ghost", fromPort: "out" },
              { id: "e2", from: "n1", to: "n1", fromPort: "out" },
            ],
          },
        ],
      }),
    );
    const { useAssemblersStore } = await freshStore();
    expect(useAssemblersStore.getState().assemblies[0]?.edges.map((e) => e.id)).toEqual(["e2"]);
  });

  it("creates an Untitled assembly with a Trigger node and makes it active", async () => {
    const { useAssemblersStore } = await freshStore();
    const id = useAssemblersStore.getState().createAssembly();
    const state = useAssemblersStore.getState();
    expect(state.activeAssemblyId).toBe(id);
    const graph = state.assemblies[0];
    expect(graph?.name).toBe("Untitled assembly");
    expect(graph?.nodes).toHaveLength(1);
    expect(graph?.nodes[0]).toMatchObject({ kind: "trigger", label: "Trigger" });
  });

  it("mints an id that does not collide with a restored one", async () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        assemblies: [storedAssembly("ag_1", "Restored")],
        activeAssemblyId: "ag_1",
      }),
    );
    const { useAssemblersStore } = await freshStore();
    const id = useAssemblersStore.getState().createAssembly();
    expect(id).not.toBe("ag_1");
    expect(new Set(useAssemblersStore.getState().assemblies.map((a) => a.id)).size).toBe(2);
  });

  it("persists on the trailing edge, coalescing rapid edits into one write", async () => {
    const { useAssemblersStore, ASSEMBLERS_PERSIST_MS } = await freshStore();
    useAssemblersStore.getState().createAssembly("Draft");
    vi.advanceTimersByTime(ASSEMBLERS_PERSIST_MS);

    const spy = vi.spyOn(localStorage, "setItem");
    const graph = useAssemblersStore.getState().assemblies[0]!;
    for (let i = 0; i < 5; i += 1) {
      useAssemblersStore.getState().setActiveGraph({ ...graph, name: `Draft ${i}` });
    }
    expect(spy.mock.calls.filter(([key]) => key === KEY)).toHaveLength(0);

    vi.advanceTimersByTime(ASSEMBLERS_PERSIST_MS);
    const writes = spy.mock.calls.filter(([key]) => key === KEY);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]![1] as string).assemblies[0].name).toBe("Draft 4");
  });

  it("flushes a pending write immediately", async () => {
    const { useAssemblersStore, flushAssemblersPersistence } = await freshStore();
    useAssemblersStore.getState().createAssembly("Now");
    flushAssemblersPersistence();
    expect(JSON.parse(localStorage.getItem(KEY)!).assemblies[0].name).toBe("Now");
  });

  it("renames, duplicates and removes, keeping one active assembly", async () => {
    const { useAssemblersStore } = await freshStore();
    const first = useAssemblersStore.getState().createAssembly("First");
    useAssemblersStore.getState().renameAssembly(first, "  Renamed  ");
    expect(useAssemblersStore.getState().assemblies[0]?.name).toBe("Renamed");
    /* an empty rename is refused, not stored as an unnamed tab */
    useAssemblersStore.getState().renameAssembly(first, "   ");
    expect(useAssemblersStore.getState().assemblies[0]?.name).toBe("Renamed");

    const copy = useAssemblersStore.getState().duplicateAssembly(first);
    expect(copy).not.toBe(first);
    expect(useAssemblersStore.getState().assemblies.map((a) => a.name)).toEqual([
      "Renamed",
      "Renamed copy",
    ]);
    expect(useAssemblersStore.getState().activeAssemblyId).toBe(copy);

    useAssemblersStore.getState().removeAssembly(copy!);
    expect(useAssemblersStore.getState().assemblies.map((a) => a.id)).toEqual([first]);
    expect(useAssemblersStore.getState().activeAssemblyId).toBe(first);
  });

  it("pins a canvas update to the active slot", async () => {
    const { useAssemblersStore } = await freshStore();
    const id = useAssemblersStore.getState().createAssembly("A");
    useAssemblersStore.getState().createAssembly("B");
    const graphA = useAssemblersStore.getState().assemblies.find((a) => a.id === id)!;
    useAssemblersStore.getState().setActiveGraph({ ...graphA, id: "somewhere-else" });
    expect(useAssemblersStore.getState().assemblies.find((a) => a.id === id)?.name).toBe("A");
    expect(useAssemblersStore.getState().assemblies.some((a) => a.id === "somewhere-else")).toBe(false);
  });

  it("round-trips an export through import with fresh ids", async () => {
    const { useAssemblersStore, serializeAssemblers } = await freshStore();
    useAssemblersStore.getState().createAssembly("Keep");
    const payload = serializeAssemblers(useAssemblersStore.getState().assemblies);
    const added = useAssemblersStore.getState().importAssemblies(JSON.parse(payload));
    expect(added).toBe(1);
    const ids = useAssemblersStore.getState().assemblies.map((a) => a.id);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("imports nothing from garbage", async () => {
    const { useAssemblersStore } = await freshStore();
    expect(useAssemblersStore.getState().importAssemblies({ hello: "world" })).toBe(0);
    expect(useAssemblersStore.getState().importAssemblies("nope")).toBe(0);
    expect(useAssemblersStore.getState().assemblies).toEqual([]);
  });

  it("imports a single bare graph", async () => {
    const { useAssemblersStore } = await freshStore();
    expect(useAssemblersStore.getState().importAssemblies(storedAssembly("ag-solo", "Solo"))).toBe(1);
    expect(useAssemblersStore.getState().assemblies[0]?.name).toBe("Solo");
  });

  it("selects one assembly by id, and the active one with a fallback", async () => {
    const { useAssemblersStore, selectActiveAssembly, selectAssemblyById } = await freshStore();
    useAssemblersStore.getState().createAssembly("Only");
    const state = useAssemblersStore.getState();
    expect(selectActiveAssembly({ ...state, activeAssemblyId: "dangling" })?.name).toBe("Only");
    expect(selectActiveAssembly({ assemblies: [], activeAssemblyId: null })).toBeNull();
    expect(selectAssemblyById(state.assemblies, state.assemblies[0]!.id)?.name).toBe("Only");
    expect(selectAssemblyById(state.assemblies, null)).toBeUndefined();
  });

  it("survives storage that refuses writes", async () => {
    const { useAssemblersStore, flushAssemblersPersistence } = await freshStore();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    expect(() => {
      useAssemblersStore.getState().createAssembly("No storage");
      flushAssemblersPersistence();
    }).not.toThrow();
    /* the in-memory list still works for the session */
    expect(useAssemblersStore.getState().assemblies).toHaveLength(1);
  });
});
