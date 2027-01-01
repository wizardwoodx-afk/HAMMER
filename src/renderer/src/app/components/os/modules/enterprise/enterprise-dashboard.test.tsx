import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as mount, screen } from "@testing-library/react";
import { EnterpriseDashboardView, type EnterpriseData } from "./enterprise-view";
import { EnterpriseModule } from "./index";

const base: EnterpriseData = {
  teammates: [
    { id: "t1", name: "Scout", job: "Research lead", isPrimary: true },
    { id: "t2", name: "Builder", job: "Code", isPrimary: false }
  ],
  routines: 3,
  pendingApprovals: 2,
  authorityApprovals: 1,
  authorityAgents: 4,
  revokedAgents: 1,
  openSandboxDenials: 0,
  pendingHandoffs: 5,
  budgets: [
    { scopeKind: "agent", scopeId: "agent-1", spentUsd: 85, limitUsd: 100, pct: 85, state: "warning" },
    { scopeKind: "company", scopeId: "company", spentUsd: 10, limitUsd: 200, pct: 5, state: "ok" }
  ],
  runsTotal: 7,
  runsRunning: 2,
  runsPaused: 1,
  recentRuns: [
    { runId: "run-1", taskId: "task-1", status: "running", attempts: 2, updatedAt: "2026-12-14T10:00:00.000Z" }
  ],
  governance: { allow: 40, steer: 3, deny: 1, approved: 2, killEngaged: false, killReason: null },
  recentDecisions: [{ decision: "deny", tool: "run_command", reason: "blocked pattern" }],
  vault: { vault: "personal", airgapped: false, ledgerOk: true, activeFacts: 42 },
  channels: [
    { kind: "telegram", name: "Ops bot", enabled: true, hasToken: true, messagesIn: 12, messagesOut: 9 }
  ],
  providersCount: 2,
  modelsCount: 9,
  coworkWired: true,
  coworkPlans: 1,
  rewindTracked: 31,
  rewindIrreversible: 4,
  sensitivityTotal: 18,
  flightEvents: 120,
  flightVerified: true,
  weakestTools: [{ name: "some_mcp_tool", score: 320, tier: "untrusted" }]
};

function render(data: EnterpriseData = base): string {
  return renderToStaticMarkup(createElement(EnterpriseDashboardView, { data }));
}

describe("EnterpriseDashboardView", () => {
  it("renders KPIs, fleet, budgets, runs, governance, posture and trust sections", () => {
    const html = render();
    expect(html).toContain("Mission Control");
    expect(html).toContain("Scout");
    expect(html).toContain("Research lead");
    expect(html).toContain("primary");
    expect(html).toContain("agent:agent-1");
    expect(html).toContain("warning");
    expect(html).toContain("run-1");
    expect(html).toContain("running");
    expect(html).toContain("blocked pattern");
    expect(html).toContain("Intact");
    expect(html).toContain("telegram");
    expect(html).toContain("some_mcp_tool");
    expect(html).toContain(">Off<");
  });

  it("flags an engaged kill switch and a broken flight chain in red terms", () => {
    const html = render({
      ...base,
      flightVerified: false,
      governance: { allow: 0, steer: 0, deny: 0, approved: 0, killEngaged: true, killReason: "runaway loop" }
    });
    expect(html).toContain(">On<");
    expect(html).toContain("runaway loop");
    expect(html).toContain("Damaged");
  });

  it("renders operational actions when wired: budget limit, incident resolve, run pause, grant revoke, compute probe", () => {
    const html = renderToStaticMarkup(
      createElement(EnterpriseDashboardView, {
        data: {
          ...base,
          openIncidents: [
            {
              id: "inc-1", scopeKind: "agent", scopeId: "agent-1", threshold: "warning",
              observedUsd: 85, limitUsd: 100, pct: 85, window: "2026-12", createdAt: "2026-12-14T09:00:00.000Z"
            }
          ],
          sandboxGrants: [
            {
              id: "grant-1", namespaceId: "default", kind: "network",
              detail: "api.example.com", approvedBy: "teammate", createdAt: "2026-12-14T09:00:00.000Z"
            }
          ],
          computeDrivers: [
            {
              id: "edge-1", label: "Edge host", kind: "ssh", enabled: true,
              endpoint: "deploy@edge.example.com", probeState: "ok",
              lastProbeAt: "2026-12-14T09:00:00.000Z", lastProbeDetail: "answered"
            }
          ]
        },
        actions: {
          onPauseRun: () => undefined,
          onResumeRun: () => undefined,
          onSetBudget: () => undefined,
          onResolveIncident: () => undefined,
          onRevokeGrant: () => undefined,
          onProbeCompute: () => undefined
        }
      })
    );
    expect(html).toContain("Set limit");
    expect(html).toContain("Pause");
    expect(html).toContain("Open incidents");
    expect(html).toContain("Resolve");
    expect(html).toContain("Revoke");
    expect(html).toContain("grant-1");
    expect(html).toContain("Other computers");
    expect(html).toContain("Edge host");
    expect(html).toContain("Check");
  });

  it("renders honest empty states instead of invented numbers", () => {
    const html = render({
      ...base,
      teammates: [],
      budgets: [],
      recentRuns: [],
      channels: [],
      governance: null,
      vault: null
    });
    expect(html).toContain("No teammates yet");
    expect(html).toContain("No limits yet");
    expect(html).toContain("No jobs yet");
    expect(html).toContain("No channels configured");
    expect(html).toContain("This could not be read. Try Refresh.");
  });

  it("never claims a verified flight chain or a released kill switch without an answer", () => {
    const html = render({
      ...base,
      flightVerified: null,
      flightEvents: 0,
      governance: null,
    });
    expect(html).toContain("Unknown");
    expect(html).toContain("could not be read");
    expect(html).not.toContain(">Off<");
    expect(html).not.toContain(">Intact<");
  });
});

describe("budget limit input", () => {
  afterEach(() => cleanup());

  it("follows a changed stored limit instead of keeping the value it mounted with", () => {
    const actions = { onSetBudget: () => undefined };
    const { rerender } = mount(
      createElement(EnterpriseDashboardView, { data: base, actions }),
    );
    const first = () => screen.getAllByLabelText("Monthly budget limit in USD")[0] as HTMLInputElement;
    expect(first().value).toBe("100");

    rerender(
      createElement(EnterpriseDashboardView, {
        data: {
          ...base,
          budgets: [{ ...base.budgets[0], limitUsd: 150 }, ...base.budgets.slice(1)],
        },
        actions,
      }),
    );
    expect(first().value).toBe("150");
  });
});

/* A rejected bridge read is UNKNOWN, never zero: the module either shows the
   unavailable screen (the core read failed) or flags which sections did not
   answer over the cards that did. */

describe("EnterpriseModule error honesty", () => {
  afterEach(() => {
    cleanup();
    delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
  });

  it("shows the unavailable screen with a retry when the core status read rejects", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: {
        status: vi.fn(async () => {
          throw new Error("status offline");
        }),
      },
      getSettings: async () => ({ channels: [], providers: [] }),
    };
    mount(createElement(EnterpriseModule));

    expect(await screen.findByText("Mission Control unavailable")).toBeTruthy();
    expect(screen.getByText(/agent systems/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    /* no zeroed dashboard under an unknown snapshot */
    expect(screen.queryByText("Mission Control")).toBeNull();
  });

  it("flags a partially rejected snapshot instead of reading it as zero", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: { status: async () => ({ teammates: [] }) },
      governanceSummary: async () => {
        throw new Error("governance down");
      },
      governanceRecent: async () => [],
      getSettings: async () => ({ channels: [], providers: [] }),
      coworkStatus: async () => ({ wired: true }),
    };
    mount(createElement(EnterpriseModule));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("governance summary");
    expect(banner.textContent).toContain("not because nothing exists");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("reads the company template from agentSystems.company, the namespace the preload exposes", async () => {
    (window as unknown as { selfimpulse: unknown }).selfimpulse = {
      agentSystems: {
        status: async () => ({ teammates: [] }),
        company: {
          charter: async () => ({ mission: "Build honest local-first software", principles: ["privacy", "honesty"] }),
          departments: async () => [{}, {}],
          roster: async () => [{}, {}, {}],
          bootstrapStatus: async () => ({
            bootstrapped: true,
            seatCount: 3,
            bootstrappedAt: "2026-12-01T10:00:00.000Z",
            charterDigest: "same",
            currentCharterDigest: "same",
          }),
        },
      },
      getSettings: async () => ({ channels: [], providers: [] }),
      /* the old, wrong root namespace: it must never be consulted */
      company: {
        charter: async () => ({ mission: "Wrong root namespace", principles: [] }),
        departments: async () => [],
        roster: async () => [],
        bootstrapStatus: async () => ({
          bootstrapped: false,
          seatCount: 0,
          bootstrappedAt: null,
          charterDigest: "a",
          currentCharterDigest: "b",
        }),
      },
    };
    mount(createElement(EnterpriseModule));

    expect(await screen.findByText("Build honest local-first software")).toBeTruthy();
    expect(screen.getByText("3 of 3")).toBeTruthy();
    expect(screen.queryByText("Wrong root namespace")).toBeNull();
    /* the company section answered, so no "did not answer" fallback */
    expect(screen.queryByText(/company template did not answer/i)).toBeNull();
  });
});

