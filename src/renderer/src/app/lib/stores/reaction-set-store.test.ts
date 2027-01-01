import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_QUICK_REACTIONS, DEFAULT_REACTION_SET } from "@shared/reactionSet";
import type { ReactionSetView } from "@shared/types";
import { forgetReactionSet, useReactionSetStore } from "./reaction-set-store";

/* The picker's library and quick row are the profile's own document, mirrored
   here. Every test asserts the whole-view save (the backend's contract) and
   that a refused save never shows as a change. */

type WindowWithBridge = { selfimpulse?: unknown };

function installBridge(bridge: Record<string, unknown>): void {
  (window as unknown as WindowWithBridge).selfimpulse = bridge;
}

function bridgeWith(initial: ReactionSetView) {
  let current: ReactionSetView = {
    reactions: [...initial.reactions],
    quick: [...initial.quick],
  };
  const bridge = {
    reactionSet: {
      get: vi.fn(async () => ({
        reactions: [...current.reactions],
        quick: [...current.quick],
      })),
      save: vi.fn(async (next: ReactionSetView) => {
        current = { reactions: [...next.reactions], quick: [...next.quick] };
        return { reactions: [...current.reactions], quick: [...current.quick] };
      }),
    },
  };
  installBridge(bridge);
  return bridge;
}

const defaults: ReactionSetView = {
  reactions: [...DEFAULT_REACTION_SET],
  quick: [...DEFAULT_QUICK_REACTIONS],
};

beforeEach(() => {
  forgetReactionSet();
});

afterEach(() => {
  delete (window as unknown as WindowWithBridge).selfimpulse;
  forgetReactionSet();
});

describe("reaction set store", () => {
  it("loads the profile's view once, and the shipped defaults without a bridge", async () => {
    const bridge = bridgeWith({ reactions: ["🦄", "👍"], quick: ["🦄"] });
    await useReactionSetStore.getState().ensureLoaded();
    expect(useReactionSetStore.getState().reactions).toEqual(["🦄", "👍"]);
    expect(useReactionSetStore.getState().quick).toEqual(["🦄"]);
    expect(useReactionSetStore.getState().canEdit).toBe(true);
    await useReactionSetStore.getState().ensureLoaded();
    expect(bridge.reactionSet.get).toHaveBeenCalledTimes(1);

    forgetReactionSet();
    delete (window as unknown as WindowWithBridge).selfimpulse;
    await useReactionSetStore.getState().ensureLoaded();
    expect(useReactionSetStore.getState().reactions).toEqual([...DEFAULT_REACTION_SET]);
    expect(useReactionSetStore.getState().quick).toEqual([...DEFAULT_QUICK_REACTIONS]);
    expect(useReactionSetStore.getState().canEdit).toBe(false);
  });

  it("adds a custom emoji to the library without promoting it", async () => {
    const bridge = bridgeWith(defaults);
    await useReactionSetStore.getState().ensureLoaded();
    expect(await useReactionSetStore.getState().add("🦄")).toEqual({ ok: true });
    expect(bridge.reactionSet.save).toHaveBeenCalledWith({
      reactions: [...DEFAULT_REACTION_SET, "🦄"],
      quick: [...DEFAULT_QUICK_REACTIONS],
    });
    expect(useReactionSetStore.getState().reactions).toContain("🦄");
    expect(useReactionSetStore.getState().quick).not.toContain("🦄");
  });

  it("refuses text, two emoji and a duplicate at the door", async () => {
    bridgeWith({ reactions: ["👍"], quick: ["👍"] });
    await useReactionSetStore.getState().ensureLoaded();
    expect((await useReactionSetStore.getState().add("hello")).ok).toBe(false);
    expect((await useReactionSetStore.getState().add("👍🎉")).ok).toBe(false);
    expect((await useReactionSetStore.getState().add("👍")).ok).toBe(false);
    expect(useReactionSetStore.getState().reactions).toEqual(["👍"]);
  });

  it("promotes into the quick row, replaces the last slot when full, and demotes back", async () => {
    const library = ["👍", "👎", "❤️", "😂", "🎉", "🚀"];
    const bridge = bridgeWith({ reactions: library, quick: library.slice(0, 5) });
    await useReactionSetStore.getState().ensureLoaded();

    /* a sixth pick replaces the last slot - the row stays exactly five */
    expect((await useReactionSetStore.getState().toggleQuick("🚀")).ok).toBe(true);
    expect(useReactionSetStore.getState().quick).toEqual(["👍", "👎", "❤️", "😂", "🚀"]);
    expect(bridge.reactionSet.save).toHaveBeenLastCalledWith({
      reactions: library,
      quick: ["👍", "👎", "❤️", "😂", "🚀"],
    });

    /* toggling it again returns it to the library only */
    expect((await useReactionSetStore.getState().toggleQuick("🚀")).ok).toBe(true);
    expect(useReactionSetStore.getState().quick).toEqual(["👍", "👎", "❤️", "😂"]);
    expect(useReactionSetStore.getState().reactions).toContain("🚀");
  });

  it("appends while the quick row has room", async () => {
    bridgeWith({ reactions: ["👍", "🚀"], quick: ["👍"] });
    await useReactionSetStore.getState().ensureLoaded();
    await useReactionSetStore.getState().toggleQuick("🚀");
    expect(useReactionSetStore.getState().quick).toEqual(["👍", "🚀"]);
  });

  it("reorders the quick row and persists the arrangement", async () => {
    const bridge = bridgeWith({ reactions: ["👍", "🚀", "🎉"], quick: ["👍", "🚀", "🎉"] });
    await useReactionSetStore.getState().ensureLoaded();
    expect((await useReactionSetStore.getState().moveQuick("🚀", -1)).ok).toBe(true);
    expect(bridge.reactionSet.save).toHaveBeenLastCalledWith({
      reactions: ["👍", "🚀", "🎉"],
      quick: ["🚀", "👍", "🎉"],
    });
    expect((await useReactionSetStore.getState().moveQuick("🎉", 1)).ok).toBe(false);
  });

  it("removes a library entry from both rows, never the last one", async () => {
    const bridge = bridgeWith({ reactions: ["👍", "🚀"], quick: ["👍", "🚀"] });
    await useReactionSetStore.getState().ensureLoaded();
    expect((await useReactionSetStore.getState().removeFromLibrary("👍")).ok).toBe(true);
    expect(bridge.reactionSet.save).toHaveBeenLastCalledWith({
      reactions: ["🚀"],
      quick: ["🚀"],
    });
    expect((await useReactionSetStore.getState().removeFromLibrary("🚀")).ok).toBe(false);
  });

  it("resets the library and the quick row to the owner defaults", async () => {
    const bridge = bridgeWith({ reactions: ["🦄"], quick: ["🦄"] });
    await useReactionSetStore.getState().ensureLoaded();
    expect((await useReactionSetStore.getState().reset()).ok).toBe(true);
    expect(bridge.reactionSet.save).toHaveBeenCalledWith(defaults);
    expect(useReactionSetStore.getState().reactions).toEqual([...DEFAULT_REACTION_SET]);
    expect(useReactionSetStore.getState().quick).toEqual([...DEFAULT_QUICK_REACTIONS]);
  });

  it("keeps the previous view when the backend refuses the save", async () => {
    installBridge({
      reactionSet: {
        get: vi.fn(async () => ({ reactions: ["👍"], quick: ["👍"] })),
        save: vi.fn(async () => {
          throw new Error("profile is locked");
        }),
      },
    });
    await useReactionSetStore.getState().ensureLoaded();
    const result = await useReactionSetStore.getState().add("🦄");
    expect(result).toEqual({ ok: false, reason: "profile is locked" });
    expect(useReactionSetStore.getState().reactions).toEqual(["👍"]);
    expect(useReactionSetStore.getState().quick).toEqual(["👍"]);
  });
});
