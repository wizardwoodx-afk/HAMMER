import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Task } from "@shared/types";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { TooltipProvider } from "@/components/ui/tooltip";
import { resetAgentRegistryCache } from "@/components/os/modules/session/local-agent";
import { SessionRow } from "./session-row";

/* The row's trailing affordance is a pin: the persisted field is still the
   boot `starred` flag, but the operator sees and hears pin language. The row
   also owns two identity contracts: the agent column names the coworker the
   session header would name (never an internal id), and the inbound channel
   is named in words - or omitted when it is the app itself. */

const AT = "2026-12-18T09:00:00.000Z";

function makeSession(partial: Partial<OsSessionSummary> = {}): OsSessionSummary {
  return {
    id: "sess-1",
    agentId: "agent-atlas",
    title: "Quarterly plan",
    status: "done",
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: AT,
    updatedAt: AT,
    turns: 3,
    usage: { inputTokens: 10, outputTokens: 20, cost: 0.12 },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview: "Here is the plan",
    ...partial,
  };
}

function renderRow({
  starred,
  session: partial = {},
  onToggleStar = () => undefined,
}: {
  starred: boolean;
  session?: Partial<OsSessionSummary>;
  onToggleStar?: (target: OsSessionSummary) => void;
}) {
  const target = makeSession({ starred, ...partial });
  render(
    <TooltipProvider>
      <SessionRow
        session={target}
        space={undefined}
        starred={starred}
        onToggleStar={onToggleStar}
        density="comfortable"
      />
    </TooltipProvider>,
  );
  return target;
}

function installTeammates(teammates: unknown[]): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = {
    agentSystems: { status: async () => ({ teammates }) },
  };
}

/* The two task-bridge doors the row reads: the record (real turns, usage and
   error reason) and the retry the failure affords. */
function installTaskBridge(bridge: {
  getTask?: (id: string) => Promise<Task | null>;
  retryTask?: (id: string) => Promise<Task>;
}): void {
  (window as unknown as { selfimpulse: unknown }).selfimpulse = { ...bridge };
}

function task(partial: {
  status?: Task["status"];
  messages?: Task["messages"];
  usage?: Task["usage"];
  error?: string;
  stop?: Task["stop"];
} = {}): Task {
  return {
    id: "sess-1",
    title: "Quarterly plan",
    objective: "Plan the quarter",
    mode: "personal",
    status: partial.status ?? "done",
    permissionMode: "auto",
    folders: [],
    messages: partial.messages ?? [],
    steps: [],
    plan: [],
    artifacts: [],
    usage: partial.usage,
    error: partial.error,
    stop: partial.stop,
    createdAt: AT,
    updatedAt: AT,
  } as unknown as Task;
}

function message(id: string, role: "user" | "assistant", content = "…"): Task["messages"][number] {
  return { id, role, content, createdAt: AT };
}

afterEach(() => {
  cleanup();
  resetAgentRegistryCache();
  delete (window as unknown as { selfimpulse?: unknown }).selfimpulse;
});

describe("SessionRow pin affordance", () => {
  it("offers Pin chat while the session is not pinned", () => {
    renderRow({ starred: false });
    const pin = screen.getByRole("button", { name: "Pin chat" });
    expect(pin.getAttribute("aria-pressed")).toBe("false");
  });

  it("offers Unpin chat once the session is pinned", () => {
    renderRow({ starred: true });
    const pin = screen.getByRole("button", { name: "Unpin chat" });
    expect(pin.getAttribute("aria-pressed")).toBe("true");
  });

  it("hands the session back to the pin toggle on click", () => {
    const onToggleStar = vi.fn();
    const target = renderRow({ starred: false, onToggleStar });
    fireEvent.click(screen.getByRole("button", { name: "Pin chat" }));
    expect(onToggleStar).toHaveBeenCalledTimes(1);
    expect(onToggleStar).toHaveBeenCalledWith(target);
  });
});

describe("SessionRow agent identity", () => {
  it("resolves the internal agent-local id to the teammate's display name", async () => {
    installTeammates([
      {
        id: "mate_lands",
        name: "NEW LANDS",
        job: "Operations",
        status: "ready",
        isPrimary: true,
      },
    ]);
    renderRow({ starred: false, session: { agentId: "agent-local" } });

    expect(await screen.findByText("NEW LANDS")).toBeTruthy();
    expect(screen.queryByText("agent-local")).toBeNull();
  });

  it("keeps an id no roster knows as itself instead of inventing a name", () => {
    renderRow({ starred: false, session: { agentId: "agent-ghost" } });
    expect(screen.getByText("agent-ghost")).toBeTruthy();
  });
});

describe("SessionRow inbound channel", () => {
  it("shows no channel mark for the app's own web ingress", () => {
    renderRow({ starred: false });
    expect(screen.queryByText("Globe")).toBeNull();
    expect(screen.queryByText("Web")).toBeNull();
  });

  it("names a real inbound channel in words instead of a glyph", () => {
    renderRow({ starred: false, session: { source: "slack" } });
    expect(screen.getByText("Slack")).toBeTruthy();
    expect(screen.queryByText("#")).toBeNull();
  });
});

describe("SessionRow real figures", () => {
  it("shows the record's turns and tokens instead of the summary's placeholder zeros", async () => {
    installTaskBridge({
      getTask: async () =>
        task({
          messages: [
            message("m1", "user"),
            message("m2", "assistant"),
            message("m3", "user"),
            message("m4", "assistant"),
          ],
          usage: { input: 10, output: 20, total: 30 },
        }),
    });
    renderRow({
      starred: false,
      session: {
        turns: 0,
        usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
      },
    });

    expect(await screen.findByText("4 turns")).toBeTruthy();
    expect(screen.getByText("30 tok")).toBeTruthy();
    expect(screen.queryByText("0 turns")).toBeNull();
    expect(screen.queryByText("$0.00")).toBeNull();
  });

  it("reads a chat nobody used as Empty, not Done", async () => {
    installTaskBridge({ getTask: async () => task({ messages: [] }) });
    renderRow({ starred: false });

    expect(await screen.findByText("Empty")).toBeTruthy();
    expect(screen.queryByText("Done")).toBeNull();
  });

  it("does not say Done when the run ended without a finished reply", async () => {
    installTaskBridge({
      getTask: async () => task({ messages: [message("m1", "user")] }),
    });
    renderRow({ starred: false });

    expect(await screen.findByText("Unfinished")).toBeTruthy();
    expect(screen.queryByText("Done")).toBeNull();
  });
});

describe("SessionRow failure reason and retry", () => {
  it("names the stored failure and offers a real Retry", async () => {
    const retryTask = vi.fn(async () => task());
    installTaskBridge({
      getTask: async () =>
        task({
          status: "error",
          messages: [message("m1", "user")],
          error: "provider 401: invalid api key",
        }),
      retryTask,
    });
    renderRow({ starred: false, session: { status: "error" } });

    expect(await screen.findByText(/Provider error 401: invalid api key/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Retry Quarterly plan/ }));
    expect(retryTask).toHaveBeenCalledWith("sess-1");
  });

  it("states the honest generic cause when the record carries no reason", async () => {
    installTaskBridge({
      getTask: async () =>
        task({ status: "error", messages: [message("m1", "user")] }),
    });
    renderRow({ starred: false, session: { status: "error" } });

    expect(await screen.findByText(/No error detail was recorded/)).toBeTruthy();
  });
});
