import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { WORK_CAPABILITY_FAMILIES } from "@shared/engines";
import type { EngineSummaryView } from "@/lib/engines";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { EngineCard, EngineScopeSection, EnginesTab } from "./engines-tab";

const work: EngineSummaryView = {
  id: "work",
  displayName: "Work",
  role: "Enterprise agent",
  shortLabel: "Work",
  roleLabel: "Work",
  capabilityFamilies: [...WORK_CAPABILITY_FAMILIES],
  tagline: "Works inside the company's walls",
  settingsSections: ["general", "models"],
  hiddenSettings: ["chatColor", "voice"],
  newCoworkerCard: {} as EngineSummaryView["newCoworkerCard"],
  defaultTitle: "New agent",
  defaultDescription: "An agent for the work",
  modelPolicy: {
    allowFreeTierModels: false,
    requireExplicitModelChoice: true,
    showDataLeavesDeviceIndicator: true,
  },
};

describe("EngineCard", () => {
  it("renders the engine identity and policy facts", () => {
    const html = renderToStaticMarkup(createElement(EngineCard, { engine: work }));
    expect(html).toContain("Work");
    expect(html).toContain("Enterprise agent");
    expect(html).toContain("Works inside the company&#x27;s walls");
    expect(html).toContain("paid models only");
    expect(html).toContain("explicit model choice required");
  });

  it("lists hidden settings as chips", () => {
    const html = renderToStaticMarkup(createElement(EngineCard, { engine: work }));
    expect(html).toContain("chatColor");
    expect(html).toContain("voice");
  });

  it("says none when the engine hides nothing", () => {
    const open = { ...work, hiddenSettings: [] };
    const html = renderToStaticMarkup(createElement(EngineCard, { engine: open }));
    expect(html).toContain("none");
  });
});

/* ============================================================================
   Settings scope: the view segmented control, the lock on the data boundary,
   and the one inline confirmation before a group is shared.
   ========================================================================= */

describe("EngineScopeSection", () => {
  beforeEach(() => {
    useSelfImpulse.setState({ engineScope: { scopes: {}, shared: {}, seededFrom: {} } });
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  function renderSection() {
    return render(createElement(EngineScopeSection));
  }

  it("renders the 3-way view control, Personal checked by default", () => {
    renderSection();
    const view = screen.getByRole("radiogroup", { name: "Settings view" });
    const radios = within(view).getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(within(view).getByRole("radio", { name: "Home" }).getAttribute("aria-checked")).toBe("true");
    expect(within(view).getByRole("radio", { name: "Work" }).getAttribute("aria-checked")).toBe("false");
  });

  it("switches the view: the shared view hides separate groups and keeps locked ones", () => {
    renderSection();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Settings view" })).getByRole("radio", { name: "Shared" }));
    expect(screen.queryByText("Voice")).toBeNull();
    expect(screen.getByText("Brain & models")).toBeTruthy();
    expect(screen.getByText("Memory")).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Scope for Brain & models" })).toBeNull();
  });

  it("states each group's scope once: the row selector is the only statement", () => {
    renderSection();
    /* the view control is the only place the full engine names are stated;
       every shareable group states its scope through its own selector */
    const view = screen.getByRole("radiogroup", { name: "Settings view" });
    expect(within(view).getByRole("radio", { name: "Home" })).toBeTruthy();
    expect(within(view).getByRole("radio", { name: "Shared" })).toBeTruthy();
    expect(screen.getAllByRole("radiogroup", { name: /^Scope for / }).length).toBeGreaterThan(0);
  });

  it("keeps the view as the only scope statement in the shared view", () => {
    renderSection();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Settings view" })).getByRole("radio", { name: "Shared" }));
    expect(within(screen.getByRole("radiogroup", { name: "Settings view" })).getByRole("radio", { name: "Shared" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.queryAllByRole("radiogroup", { name: /^Scope for / })).toHaveLength(0);
  });

  it("asks once before sharing and writes only after Apply", () => {
    renderSection();
    const group = screen.getByRole("radiogroup", { name: "Scope for Voice" });
    fireEvent.click(within(group).getByRole("radio", { name: "Shared" }));
    expect(screen.getByText("Apply Voice to both engines?")).toBeTruthy();
    expect(useSelfImpulse.getState().engineScope.scopes.voice).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(useSelfImpulse.getState().engineScope.scopes.voice).toBeUndefined();

    fireEvent.click(within(group).getByRole("radio", { name: "Shared" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(useSelfImpulse.getState().engineScope.scopes.voice).toBe("shared");
    /* no shared value exists yet, so nothing is claimed as seeded */
    expect(useSelfImpulse.getState().engineScope.seededFrom.voice).toBeUndefined();
    expect(screen.queryByText("Apply Voice to both engines?")).toBeNull();
  });

  it("seeds from the engine being viewed only when a shared value exists", () => {
    useSelfImpulse.setState({
      engineScope: { scopes: {}, shared: { voice: { reply: "warm" } }, seededFrom: {} },
    });
    renderSection();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Settings view" })).getByRole("radio", { name: "Work" }));
    const group = screen.getByRole("radiogroup", { name: "Scope for Voice" });
    fireEvent.click(within(group).getByRole("radio", { name: "Shared" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(useSelfImpulse.getState().engineScope.seededFrom.voice).toBe("work");
  });

  it("locks the data boundary with the reason and no selector", () => {
    renderSection();
    expect(screen.getAllByText("Never shared")).toHaveLength(4);
    expect(screen.queryByRole("radiogroup", { name: "Scope for Workspace" })).toBeNull();
    expect(screen.getByText(/Folder grants belong to one space/)).toBeTruthy();
  });

  it("reverts an optimistic scope switch when the core refuses it, and says why", async () => {
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      engines: {
        scopeSet: vi.fn(async () => {
          throw new Error("Voice stays with Personal");
        }),
      },
    };
    renderSection();
    const group = screen.getByRole("radiogroup", { name: "Scope for Voice" });
    fireEvent.click(within(group).getByRole("radio", { name: "Work" }));

    /* optimistic while the core answers... */
    expect(useSelfImpulse.getState().engineScope.scopes.voice).toBe("work");

    /* ...then the refusal reverts it and explains itself */
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Voice");
    expect(alert.textContent).toContain("Voice stays with Personal");
    await waitFor(() => expect(useSelfImpulse.getState().engineScope.scopes.voice).toBeUndefined());
    /* the persisted mirror is reverted too: a reload cannot resurrect it */
    const stored = JSON.parse(window.localStorage.getItem("selfimpulse.engine-scope") ?? "{}");
    expect(stored.scopes?.voice).toBeUndefined();
  });

  it("reverts a shared scope and its seed when the core refuses the write", async () => {
    useSelfImpulse.setState({
      engineScope: { scopes: {}, shared: { voice: { reply: "warm" } }, seededFrom: {} },
    });
    (window as unknown as { selfimpulse?: unknown }).selfimpulse = {
      engines: {
        scopeSeed: vi.fn(async () => {
          throw new Error("seed refused");
        }),
      },
    };
    renderSection();
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Settings view" })).getByRole("radio", { name: "Work" }));
    const group = screen.getByRole("radiogroup", { name: "Scope for Voice" });
    fireEvent.click(within(group).getByRole("radio", { name: "Shared" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(useSelfImpulse.getState().engineScope.scopes.voice).toBe("shared");
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("seed refused");
    await waitFor(() => expect(useSelfImpulse.getState().engineScope.scopes.voice).toBeUndefined());
    expect(useSelfImpulse.getState().engineScope.shared.voice).toEqual({ reply: "warm" });
    expect(useSelfImpulse.getState().engineScope.seededFrom.voice).toBeUndefined();
  });

  it("carries the warning once approvals are shared", () => {
    useSelfImpulse.setState({
      engineScope: { scopes: { approvals: "shared" }, shared: {}, seededFrom: {} },
    });
    renderSection();
    expect(
      screen.getByText(/Sharing approvals gives both engines the same permission rules/),
    ).toBeTruthy();
  });
});

/* ============================================================================
   Labels: every engine word comes from the registry, and the visible words
   stay exactly what they were before the metadata moved there.
   ========================================================================= */

const ENGINES_TAB_SOURCE = resolve(
  process.cwd(),
  "src/renderer/src/app/components/os/modules/settings/engines-tab.tsx",
);

describe("engines tab labels", () => {
  beforeEach(() => {
    useSelfImpulse.setState({ engineScope: { scopes: {}, shared: {}, seededFrom: {} } });
  });

  afterEach(() => {
    cleanup();
  });

  it("keeps today's visible intro and view words", () => {
    render(createElement(EnginesTab));
    expect(
      screen.getByText(
        "The two operating engines every agent belongs to: Home for everyday life admin, Work for professional work. An agent's engine is fixed at creation; tools, models, and data access all resolve through it.",
      ),
    ).toBeTruthy();
    const view = screen.getByRole("radiogroup", { name: "Settings view" });
    expect(within(view).getByRole("radio", { name: "Home" })).toBeTruthy();
    expect(within(view).getByRole("radio", { name: "Work" })).toBeTruthy();
    expect(within(view).getByRole("radio", { name: "Shared" })).toBeTruthy();
  });

  it("keeps the compact scope words: Personal / Work / Shared", () => {
    render(createElement(EngineScopeSection));
    const group = screen.getByRole("radiogroup", { name: "Scope for Voice" });
    expect(within(group).getByRole("radio", { name: "Home" })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Work" })).toBeTruthy();
    expect(within(group).getByRole("radio", { name: "Shared" })).toBeTruthy();
  });

  it("holds no hardcoded engine display-name or role label", () => {
    const source = readFileSync(ENGINES_TAB_SOURCE, "utf8");
    for (const literal of ["Personal", "Work", "Home", "Work"]) {
      expect(source).not.toContain(`"${literal}"`);
      expect(source).not.toContain(`'${literal}'`);
      expect(source).not.toContain(`\`${literal}\``);
    }
  });
});
