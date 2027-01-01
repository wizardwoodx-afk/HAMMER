import { beforeEach, describe, expect, it, vi } from "vitest";

/* ============================================================================
   Session list store — the All | Unread tab
   The tab is operator state like the pins and unread flags: in memory, and
   persisted under a `selfimpulse:` key so it survives a reload. Storage is
   read defensively (a corrupt value falls back to All), which each test
   checks against a freshly imported store.
   ========================================================================= */

const TAB_KEY = "selfimpulse:session-list-tab";

async function freshStore() {
  const mod = await import("./session-list-store");
  return mod.useSessionListStore;
}

describe("session-list-store list tab", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetModules();
  });

  it("defaults to All when nothing is stored", async () => {
    const store = await freshStore();
    expect(store.getState().sessionListTab).toBe("all");
  });

  it("restores the persisted tab", async () => {
    localStorage.setItem(TAB_KEY, "unread");
    const store = await freshStore();
    expect(store.getState().sessionListTab).toBe("unread");
  });

  it("ignores a corrupt persisted value", async () => {
    localStorage.setItem(TAB_KEY, "banana");
    const store = await freshStore();
    expect(store.getState().sessionListTab).toBe("all");
  });

  it("persists a tab change", async () => {
    const store = await freshStore();
    store.getState().setSessionListTab("unread");
    expect(store.getState().sessionListTab).toBe("unread");
    expect(localStorage.getItem(TAB_KEY)).toBe("unread");
    store.getState().setSessionListTab("all");
    expect(localStorage.getItem(TAB_KEY)).toBe("all");
  });

  it("keeps the unread flags as the real source for the Unread tab", async () => {
    const store = await freshStore();
    store.getState().toggleUnread("session-a", true);
    expect(store.getState().unread["session-a"]).toBe(true);
    store.getState().toggleUnread("session-a", false);
    expect(store.getState().unread["session-a"]).toBe(false);
  });
});
