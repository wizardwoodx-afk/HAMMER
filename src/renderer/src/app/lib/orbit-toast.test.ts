import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { toast } from "./orbit-toast";
import { useOrbitStore } from "./orbit-store";

/* The sonner-shaped surface over Orbit: kinds land as notes, ids round-trip
   through dismiss, caller ids replace in place, Infinity means sticky. */

beforeEach(() => useOrbitStore.getState().clear());
afterEach(() => useOrbitStore.getState().clear());

describe("orbit toast shim", () => {
  it("fires kinds with titles, descriptions and actions", () => {
    const onClick = () => undefined;
    const id = toast.success("Saved", {
      description: "All caught up",
      action: { label: "Open", onClick },
    });
    const [note] = useOrbitStore.getState().notes;
    expect(note?.id).toBe(id);
    expect(note?.kind).toBe("success");
    expect(note?.title).toBe("Saved");
    expect(note?.description).toBe("All caught up");
    expect(note?.action?.label).toBe("Open");
  });

  it("dismisses by the returned id, and clears all without one", () => {
    const a = toast.error("Nope");
    toast.message("Heads up");
    toast.dismiss(a);
    expect(useOrbitStore.getState().notes.map((n) => n.title)).toEqual(["Heads up"]);
    toast.dismiss();
    expect(useOrbitStore.getState().notes).toEqual([]);
  });

  it("replaces in place when the caller brings an id (the notice feed)", () => {
    toast.message("old", { id: "notice-1" });
    toast.error("new", { id: "notice-1" });
    const notes = useOrbitStore.getState().notes;
    expect(notes).toHaveLength(1);
    expect(notes[0]?.kind).toBe("error");
    expect(notes[0]?.title).toBe("new");
  });

  it("treats Infinity duration as sticky", () => {
    toast.message("Stay", { duration: Infinity });
    expect(useOrbitStore.getState().notes[0]?.duration).toBe(0);
  });

  it("renders custom nodes against their own dismiss id", () => {
    let seenId = "";
    const id = toast.custom(
      (noteId) => {
        seenId = noteId;
        return null;
      },
      { id: "notice-9", duration: 7000 },
    );
    expect(id).toBe("notice-9");
    expect(seenId).toBe("notice-9");
    expect(useOrbitStore.getState().notes[0]?.kind).toBe("custom");
    toast.dismiss(seenId);
    expect(useOrbitStore.getState().notes).toEqual([]);
  });

  it("is callable as a plain message, like sonner", () => {
    toast("Plain words");
    expect(useOrbitStore.getState().notes[0]?.kind).toBe("message");
    expect(useOrbitStore.getState().notes[0]?.title).toBe("Plain words");
  });
});
