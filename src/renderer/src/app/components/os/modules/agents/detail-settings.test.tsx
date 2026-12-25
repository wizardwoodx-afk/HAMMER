import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { resetAgentSettingsCache, setAgentEngine } from "@/lib/agent-settings";
import { resetEngineCache } from "@/lib/engines";
import type { OsAgent, OsDriveNode } from "@/lib/types/selfimpulse";
import { DetailSettings } from "./detail-settings";
import {
  driveTotals,
  formatBytes,
  memoryBehavior,
  usageLine,
  type UsageSummaryView,
} from "./settings-data";
import { SETTINGS_SEARCH_ENTRIES, SETTINGS_SECTIONS, rowAnchor, sectionAnchor } from "./settings-search";
import { approvalPosture, teammatesFrom } from "./teammates";

const agent = {
  id: "agt_1",
  name: "Vela",
  slug: "vela",
  title: "Release engineer",
  role: "engineer",
  department: "engineering",
  status: "active",
  description: "",
  bio: "",
  prompt: "Ship releases.",
  modelId: "claude-sonnet-4-5",
  temperature: 0.2,
  permissions: [{ name: "shell", mode: "default", approver: "human" }],
  skills: ["release-notes"],
  tools: ["shell", "read"],
  commands: [],
  connectors: [],
  accentIndex: 0,
  glyph: "V",
  stats: {
    sessionsCompleted: 0,
    totalTokens: 0,
    totalCost: 0,
    successRate: 0,
    lastActiveAt: new Date(0).toISOString(),
  },
  createdAt: new Date(0).toISOString(),
  isPrimary: false,
  budgetPerSession: 2,
} as unknown as OsAgent;

function renderMarkup(target: OsAgent = agent): string {
  return renderToStaticMarkup(
    createElement(TooltipProvider, null, createElement(DetailSettings, { agent: target })),
  );
}

function renderLive(
  target: OsAgent = agent,
  props: Partial<ComponentProps<typeof DetailSettings>> = {},
): void {
  render(
    createElement(
      TooltipProvider,
      null,
      createElement(DetailSettings, { agent: target, ...props }),
    ),
  );
}

describe("DetailSettings", () => {
  it("renders the panel header, identity and the locked engine badge", () => {
    const html = renderMarkup();
    expect(html).toContain("Agent settings");
    expect(html).toContain("Vela");
    expect(html).toContain("Release engineer");
    expect(html).toContain("claude-sonnet-4-5");
    // no stored engine choice in this test environment: the work engine
    expect(html).toContain("Work");
    expect(html).toContain("Locked");
    expect(html).toContain("cannot be changed from this panel");
    // only the header actions this panel really has
    expect(html).toContain("Refresh settings");
  });

  it("never renders an engine selector", () => {
    const html = renderMarkup();
    expect(html).not.toContain("Engine for this agent");
    expect(html).not.toContain('role="radiogroup"');
  });

  it("names the personal engine and still locks it", () => {
    setAgentEngine("agt_1", "personal");
    try {
      const html = renderMarkup();
      expect(html).toContain("Home");
      expect(html).toContain("Locked");
      expect(html).not.toContain('role="radiogroup"');
    } finally {
      setAgentEngine("agt_1", null);
      resetAgentSettingsCache();
    }
  });

  it("shows only what this build can do: no dead rows", () => {
    const html = renderMarkup();
    for (const dead of ["Not available", "Backup models", "Chat color", "Publish agent", "Spoken replies", "Engine not reported"]) {
      expect(html).not.toContain(dead);
    }
  });

  it("keeps the manifest title when present", () => {
    const html = renderMarkup();
    expect(html).toMatch(
      /data-settings-id="agent-setting-identity.title"[\s\S]*?Release engineer/,
    );
  });

  it("renders an empty title value when the manifest has none", () => {
    const untitled = { ...agent, title: "" } as unknown as OsAgent;
    const html = renderMarkup(untitled);
    expect(html).toContain("Title");
    expect(html).not.toContain('value="Release engineer"');
    expect(html).toContain("Describe what your agent does");
  });
});

/* ============================================================================
   With the coworker registry bridge: the same agent id resolves to a real
   coworker record, the engine is a locked fact, tools are the engine's real
   surface, and identity edits save optimistically with rollback.
   ========================================================================= */

const COWORKER = {
  id: "agt_1",
  name: "Atlas",
  job: "Release engineer",
  description: "Ships releases.",
  engineId: "personal",
  status: "ready",
  model: { providerId: "prov_1", modelId: "claude-sonnet-4-5" },
  toolCount: 2,
  createdAt: new Date(0).toISOString(),
};

describe("DetailSettings with the coworker registry", () => {
  let update: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    update = vi.fn(async (input: Record<string, unknown>) => ({ ...COWORKER, ...input }));
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: {
        status: async () => ({ teammates: [COWORKER] }),
      },
      engines: {
        list: async () => [],
        effectiveTools: async () => ({
          engineId: "personal",
          tools: [
            { id: "shell", pack: "terminal", actionClass: "irreversible" },
            { id: "read", pack: "core", actionClass: "read" },
          ],
          refused: [{ requested: "browser", reason: "pack_not_allowed" }],
        }),
      },
      teammate: { update },
    };
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
    resetEngineCache();
    resetAgentSettingsCache();
  });

  it("reads the coworker's engine from the registry and keeps it locked", async () => {
    renderLive();
    await waitFor(() => expect(screen.getAllByText("Home").length).toBeGreaterThan(0));
    expect(screen.getAllByText("Locked").length).toBeGreaterThan(0);
    expect(screen.queryByRole("radiogroup")).toBeNull();
  });

  it("shows the engine-resolved tool list with count and names on expand", async () => {
    renderLive();
    await waitFor(() =>
      expect(screen.getByText(/2 tools allowed by Home/)).toBeTruthy(),
    );
    openSection("Rules");
    fireEvent.click(screen.getByRole("button", { name: "Show the engine's tools" }));
    expect(screen.getByText("shell")).toBeTruthy();
    expect(screen.getByText("read")).toBeTruthy();
    expect(screen.getByText(/browser \(pack_not_allowed\)/)).toBeTruthy();
  });

  it("changes the face from its pencil through teammate.update", async () => {
    renderLive();
    await waitFor(() => expect(screen.getAllByText("Atlas").length).toBeGreaterThan(0));
    const avatar = screen.getByRole("img", { name: "Avatar for Atlas" });
    expect(avatar.querySelector("[data-avatar-face]")).toBeTruthy();

    const update = (
      window as unknown as { selfimpulse: { teammate: { update: ReturnType<typeof vi.fn> } } }
    ).selfimpulse.teammate.update;
    fireEvent.click(screen.getByRole("button", { name: "Edit the coworker avatar" }));
    const worn = screen
      .getAllByRole("button", { name: /^Colour: / })
      .find((swatch) => swatch.getAttribute("aria-pressed") === "false")!;
    fireEvent.click(worn);
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0]![0]).toMatchObject({ avatarHue: expect.any(Number) });
  });

  it("states the engine's approval posture on the permissions row", async () => {
    renderLive();
    await waitFor(() =>
      expect(screen.getByText(/outbound or irreversible always ask/)).toBeTruthy(),
    );
    expect(await screen.findByText(/Home posture/)).toBeTruthy();
  });

  it("saves an identity edit optimistically through teammate.update", async () => {
    let resolveUpdate!: (value: unknown) => void;
    update.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    renderLive();
    await waitFor(() => expect(screen.getAllByText("Atlas").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Edit the coworker name" }));
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Atlas Prime" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // optimistic: the new name is on screen before the bridge answers
    expect(screen.getAllByText("Atlas Prime").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Saving…" })).toBeTruthy();
    expect(update).toHaveBeenCalledWith({ id: "agt_1", name: "Atlas Prime" });

    resolveUpdate({ ...COWORKER, name: "Atlas Prime" });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Save" })).toBeTruthy(),
    );
  });

  it("rolls a refused identity edit back and reports it on the row", async () => {
    update.mockRejectedValue(new Error("The registry refused the change."));
    renderLive();
    await waitFor(() => expect(screen.getAllByText("Atlas").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "Edit the coworker name" }));
    const input = screen.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Nope" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(
        screen
          .getAllByRole("alert")
          .some((el) => el.textContent?.includes("The registry refused the change.")),
      ).toBe(true),
    );
    await waitFor(() =>
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Atlas"),
    );
  });
});

describe("settings helpers", () => {
  it("formats byte sizes honestly", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
  });

  it("totals files under drive roots", () => {
    const roots = [
      {
        id: "root",
        name: "Work files",
        kind: "folder",
        children: [
          { id: "f1", name: "a", kind: "file", sizeBytes: 100 },
          {
            id: "nested",
            name: "nested",
            kind: "folder",
            children: [{ id: "f2", name: "b", kind: "file", sizeBytes: 50 }],
          },
        ],
      },
    ] as OsDriveNode[];
    expect(driveTotals(roots)).toEqual({ count: 2, bytes: 150 });
    expect(driveTotals([])).toEqual({ count: 0, bytes: 0 });
  });

  it("reads one agent's usage line from the ledger", () => {
    const usage = {
      days: [],
      totals: { input: 0, output: 0, total: 1200, calls: 3 },
      byAgent: [
        { agentId: "agt_1", input: 0, output: 0, total: 1200, calls: 3, lastUsedAt: "" },
      ],
    } as UsageSummaryView;
    expect(usageLine(usage, "agt_1")).toBe("1.2K tokens · 3 calls");
    expect(usageLine(usage, "agt_missing")).toBeNull();
    expect(usageLine(null, "agt_1")).toBeNull();
  });

  it("treats an absent memory behavior as on", () => {
    expect(memoryBehavior(null)).toEqual({
      autoGenerate: true,
      global: true,
      project: true,
    });
  });

  it("normalizes coworker records and drops malformed ones", () => {
    const list = teammatesFrom({
      teammates: [
        COWORKER,
        { id: "mate_b", name: "B" },
        { id: "", name: "no id" },
        null,
      ],
    });
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: "agt_1", engineId: "personal", toolsCount: 2 });
    expect(list[1]).toMatchObject({ id: "mate_b", job: "" });
  });

  it("states each engine's approval posture from the registry", () => {
    expect(approvalPosture("work")).toContain("outbound or irreversible");
    expect(approvalPosture("personal")).toContain("read");
  });
});

/* ============================================================================
   Navigation: search, deep links and progressive disclosure
   ========================================================================= */

function mountBridge(api: Record<string, unknown>): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = api;
}

/** The narrow settings view the panel reads; override what a test cares about. */
function settingsView(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    customInstructions: "",
    memoryBehavior: {},
    providers: [],
    defaultModel: null,
    defaultProviderId: null,
    ...patch,
  };
}

function openSection(name: string): void {
  const toggle = screen.getByRole("button", { name });
  if (toggle.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
}

async function openInstructionsEditor(): Promise<HTMLTextAreaElement> {
  openSection("Knows");
  const edit = screen.getByRole("button", { name: "Edit workspace instructions" });
  await waitFor(() => expect((edit as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(edit);
  return (await screen.findByLabelText("Workspace instructions")) as HTMLTextAreaElement;
}

async function openMemoryEditor(): Promise<void> {
  openSection("Knows");
  const edit = screen.getByRole("button", { name: "Edit memory behavior" });
  await waitFor(() => expect((edit as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(edit);
}

describe("DetailSettings navigation", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("renders an anchor for every searchable row and every section", () => {
    const html = renderMarkup();
    for (const entry of SETTINGS_SEARCH_ENTRIES) {
      expect(html).toContain(`id="${rowAnchor(entry.id)}"`);
    }
    for (const section of SETTINGS_SECTIONS) {
      expect(html).toContain(`id="${sectionAnchor(section.id)}"`);
    }
  });

  it("opens one room at a time from the dock", () => {
    renderLive();
    const shut = (id: "identity" | "brain") =>
      document.getElementById(`${sectionAnchor(id)}-body`)?.closest("section")?.hasAttribute("hidden");
    const brain = screen.getByRole("button", { name: "Brain" });
    expect(screen.getByRole("button", { name: "Identity" }).getAttribute("aria-expanded")).toBe("true");
    expect(brain.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(brain);
    expect(brain.getAttribute("aria-expanded")).toBe("true");
    expect([shut("identity"), shut("brain")]).toEqual([true, false]);
  });

  it("ranks a search and clears it on Escape", async () => {
    renderLive();
    const search = screen.getByLabelText("Search agent settings") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "model" } });
    expect(await screen.findByRole("button", { name: "Open Model setting" })).toBeTruthy();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search.value).toBe("");
    expect(screen.queryByRole("button", { name: "Open Model setting" })).toBeNull();
  });

  it("opens the first result on Enter", async () => {
    renderLive();
    const search = screen.getByLabelText("Search agent settings") as HTMLInputElement;
    fireEvent.change(search, { target: { value: "model" } });
    await screen.findByRole("button", { name: "Open Model setting" });
    fireEvent.keyDown(search, { key: "Enter" });
    expect(
      document.getElementById(rowAnchor("brain.model"))?.getAttribute("data-revealed"),
    ).toBe("true");
  });

  it("jumps from a result to its row, flashing and focusing its control", async () => {
    renderLive();
    fireEvent.change(screen.getByLabelText("Search agent settings"), {
      target: { value: "model" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open Model setting" }));
    const row = document.getElementById(rowAnchor("brain.model"));
    expect(row?.getAttribute("data-revealed")).toBe("true");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Open model settings");
  });

  it("opens a collapsed section and the inline editor before focusing a result", async () => {
    mountBridge({
      getSettings: async () => settingsView(),
      saveSettings: async (patch: Record<string, unknown>) => settingsView(patch),
    });
    renderLive();
    const knowsToggle = screen.getByRole("button", { name: "Knows" });
    expect(knowsToggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.change(screen.getByLabelText("Search agent settings"), {
      target: { value: "instructions" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open Instructions setting" }));
    expect(screen.getByRole("button", { name: "Knows" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(document.activeElement).toBe(screen.getByLabelText("Workspace instructions"));
  });

  it("flashes a row when a search result opens it", async () => {
    renderLive();
    fireEvent.change(screen.getByLabelText("Search agent settings"), {
      target: { value: "permissions" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open Permissions setting" }));
    expect(
      document.getElementById(rowAnchor("rules.permissions"))?.getAttribute("data-revealed"),
    ).toBe("true");
  });
});

/* ============================================================================
   Immediate saves: optimistic drafts, serialized text queue, rollback
   ========================================================================= */

describe("DetailSettings saves", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("autosaves workspace instructions on a debounce and coalesces a burst", async () => {
    const saveSettings = vi.fn(async (patch: Record<string, unknown>) => settingsView(patch));
    mountBridge({ getSettings: async () => settingsView(), saveSettings });
    renderLive(agent, { saveDebounceMs: 10 });

    const textarea = await openInstructionsEditor();
    fireEvent.change(textarea, { target: { value: "a" } });
    fireEvent.change(textarea, { target: { value: "ab" } });
    fireEvent.change(textarea, { target: { value: "abc" } });

    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(1));
    expect(saveSettings).toHaveBeenCalledWith({ customInstructions: "abc" });
  });

  it("rolls a refused instructions save back to the accepted text", async () => {
    const saveSettings = vi.fn(async () => {
      throw new Error("The settings store refused it.");
    });
    mountBridge({ getSettings: async () => settingsView(), saveSettings });
    renderLive(agent, { saveDebounceMs: 10 });

    const textarea = await openInstructionsEditor();
    fireEvent.change(textarea, { target: { value: "doomed" } });

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "The settings store refused it.",
      ),
    );
    expect(
      (screen.getByLabelText("Workspace instructions") as HTMLTextAreaElement).value,
    ).toBe("");
  });

  it("keeps a typed instructions draft when settings refresh underneath it", async () => {
    let saved = "";
    const getSettings = vi.fn(async () => settingsView({ customInstructions: saved }));
    mountBridge({
      getSettings,
      saveSettings: async (patch: Record<string, unknown>) => settingsView(patch),
    });
    renderLive();

    const textarea = await openInstructionsEditor();
    fireEvent.change(textarea, { target: { value: "my draft" } });
    saved = "external change";
    fireEvent.click(screen.getByRole("button", { name: "Refresh settings" }));

    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
    expect(
      (screen.getByLabelText("Workspace instructions") as HTMLTextAreaElement).value,
    ).toBe("my draft");
  });

  it("adopts an external instructions value while the draft is clean", async () => {
    let saved = "";
    const getSettings = vi.fn(async () => settingsView({ customInstructions: saved }));
    mountBridge({
      getSettings,
      saveSettings: async (patch: Record<string, unknown>) => settingsView(patch),
    });
    renderLive();

    await openInstructionsEditor();
    saved = "external change";
    fireEvent.click(screen.getByRole("button", { name: "Refresh settings" }));

    await waitFor(() =>
      expect(
        (screen.getByLabelText("Workspace instructions") as HTMLTextAreaElement).value,
      ).toBe("external change"),
    );
  });

  it("switches a memory flag optimistically and rolls it back on refusal", async () => {
    let reject!: (error: unknown) => void;
    const saveSettings = vi.fn(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej;
        }),
    );
    mountBridge({ getSettings: async () => settingsView(), saveSettings });
    renderLive();

    await openMemoryEditor();
    const toggle = screen.getByRole("switch", { name: "Learn from conversations" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle);
    // optimistic: the switch answers before the bridge does
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    reject(new Error("The memory store refused it."));
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Learn from conversations" })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    expect(screen.getByRole("alert").textContent).toContain("The memory store refused it.");
  });

  it("flips the watcher switch optimistically and restores it on refusal", async () => {
    let reject!: (error: unknown) => void;
    const proactiveSetLevel = vi.fn(
      () =>
        new Promise((_resolve, rej) => {
          reject = rej;
        }),
    );
    mountBridge({
      getSettings: async () => settingsView(),
      proactiveList: async () => ({
        status: { config: { enabled: false, cadenceMinutes: 5 }, watching: [] },
      }),
      proactiveSetLevel,
    });
    renderLive();
    openSection("Does");

    const toggle = await screen.findByRole("switch", { name: "Check in on its own" });
    await waitFor(() => expect((toggle as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    reject(new Error("The watcher refused it."));
    await waitFor(() =>
      expect(
        screen
          .getByRole("switch", { name: "Check in on its own" })
          .getAttribute("aria-checked"),
      ).toBe("false"),
    );
    expect(screen.getAllByText("The watcher refused it.").length).toBeGreaterThan(0);
  });
});

/* A settings read that did not answer is an error row with a retry - the
   panel must never present its blank defaults as stored values. */

describe("DetailSettings read failures", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("says the settings read failed and retries it", async () => {
    const getSettings = vi.fn(async () => {
      throw new Error("manifest locked");
    });
    mountBridge({ getSettings });
    renderLive();

    expect(await screen.findByText(/Could not read this agent's settings/)).toBeTruthy();
    expect(screen.getByText(/show defaults, not stored values/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(getSettings).toHaveBeenCalledTimes(2));
  });
});
