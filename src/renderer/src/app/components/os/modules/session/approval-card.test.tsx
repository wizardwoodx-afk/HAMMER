import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CoWorkRunView } from "@shared/coworkEngine";
import type { ApprovalRequest } from "@shared/types";
import { ApprovalQueue } from "./approval-card";

/* Render motion elements as plain DOM: this suite asserts the waiting gate's
 * wiring, and happy-dom's animation stub rejects on cancel at unmount. */
vi.mock("framer-motion", async () => {
  const { createElement } = await import("react");
  const motion = new Proxy(
    {},
    {
      get:
        (_target, tag: string) =>
        ({ children, ...props }: Record<string, unknown> & { children?: unknown }) => {
          const { initial, animate, exit, transition, layout, ...rest } = props;
          void initial;
          void animate;
          void exit;
          void transition;
          void layout;
          return createElement(
            tag as keyof React.JSX.IntrinsicElements,
            rest as React.HTMLAttributes<HTMLElement>,
            children as React.ReactNode,
          );
        },
    },
  );
  return {
    motion,
    AnimatePresence: ({ children }: { children?: unknown }) => children,
    useReducedMotion: () => false,
  };
});

/* ============================================================================
   The work waiting gate: a plan awaiting review and engine-held
   permissions must be answerable from the session UI, through the work-engine
   IPC (never the generic broker channel).
   ========================================================================= */

interface Bridge {
  onApprovalRequest: (cb: (request: ApprovalRequest) => void) => () => void;
  respondApproval: ReturnType<typeof vi.fn>;
  coworkAgentState: ReturnType<typeof vi.fn>;
  coworkAgentApprovePlan: ReturnType<typeof vi.fn>;
  coworkAgentRejectPlan: ReturnType<typeof vi.fn>;
  coworkAgentRespondPermission: ReturnType<typeof vi.fn>;
}

let bridge: Bridge;
let currentView: CoWorkRunView;
let approvalListener: ((request: ApprovalRequest) => void) | undefined;

function approvalRequest(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: "ap-1",
    taskId: "task_1",
    tool: "clarify",
    title: "Which file?",
    summary: "Pick one",
    risk: "low",
    allowAlways: false,
    options: ["a.md", "b.md"],
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function view(overrides: Partial<CoWorkRunView> = {}): CoWorkRunView {
  return {
    runId: "run_1",
    status: "awaiting_plan_approval",
    stepStats: { total: 0, done: 0, failed: 0, skipped: 0, running: 0 },
    replansUsed: 0,
    costUsd: 0,
    tokens: { input: 0, output: 0, cached: 0 },
    events: 0,
    plan: [
      {
        id: "step_1",
        title: "Write the note",
        action: "fs.write",
        status: "pending",
        riskLevel: "medium",
      },
    ],
    assumptions: [],
    openQuestions: [],
    pending: [],
    answer: null,
    failure: null,
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

function installBridge(): void {
  approvalListener = undefined;
  bridge = {
    onApprovalRequest: (cb) => {
      approvalListener = cb;
      return () => undefined;
    },
    respondApproval: vi.fn(async () => ({ ok: true })),
    coworkAgentState: vi.fn(async () => currentView),
    coworkAgentApprovePlan: vi.fn(async () => ({ ok: true as const })),
    coworkAgentRejectPlan: vi.fn(async () => ({ ok: true as const })),
    coworkAgentRespondPermission: vi.fn(async () => ({ ok: true as const })),
  };
  (window as unknown as { selfimpulse: Bridge }).selfimpulse = bridge;
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { selfimpulse?: Bridge }).selfimpulse;
});

describe("ApprovalQueue - work waiting gate", () => {
  it("shows a waiting plan and approves it through the work-engine IPC", async () => {
    currentView = view();
    installBridge();
    render(<ApprovalQueue taskId="task_1" />);

    expect(await screen.findByText("Plan waiting for your review")).toBeTruthy();
    expect(screen.getByText("Write the note")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Approve plan" }));

    await waitFor(() =>
      expect(bridge.coworkAgentApprovePlan).toHaveBeenCalledWith({ taskId: "task_1" }),
    );
  });

  it("rejects a waiting plan with the typed feedback", async () => {
    currentView = view();
    installBridge();
    render(<ApprovalQueue taskId="task_1" />);

    const feedback = await screen.findByLabelText("Rejection feedback");
    fireEvent.change(feedback, { target: { value: "Split the migration step" } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));

    await waitFor(() =>
      expect(bridge.coworkAgentRejectPlan).toHaveBeenCalledWith({
        taskId: "task_1",
        feedback: "Split the migration step",
      }),
    );
  });

  it("surfaces a pending engine permission and answers it with Allow or Deny", async () => {
    currentView = view({
      status: "awaiting_permission",
      plan: [],
      pending: [
        {
          questionId: "perm_1",
          runId: "run_1",
          tool: "fs.write",
          riskLevel: "medium",
          consequence: "Write note.md in the task workspace",
          argsPreview: { path: "note.md" },
          options: ["allow_once", "deny"],
          askedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    installBridge();
    render(<ApprovalQueue taskId="task_1" />);

    expect(await screen.findByText("fs.write wants permission")).toBeTruthy();
    expect(screen.getByText("Write note.md in the task workspace")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Allow once" }));

    await waitFor(() =>
      expect(bridge.coworkAgentRespondPermission).toHaveBeenCalledWith({
        taskId: "task_1",
        questionId: "perm_1",
        choice: "allow_once",
      }),
    );
    expect(screen.getByRole("button", { name: "Deny" })).toBeTruthy();
  });

  it("renders the waiting plan through the selfimpulse-ui trace and the guarded call through the selfimpulse-ui tool card", async () => {
    currentView = view({
      pending: [
        {
          questionId: "perm_1",
          runId: "run_1",
          tool: "fs.write",
          riskLevel: "medium",
          consequence: "Write note.md in the task workspace",
          argsPreview: { path: "note.md", mode: "append" },
          options: ["allow_once", "deny"],
          askedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    installBridge();
    render(<ApprovalQueue taskId="task_1" />);

    await screen.findByText("Plan waiting for your review");
    /* the plan is the inline trace: one entry per step, scoped, status kept */
    const trace = screen.getByTestId("trace");
    expect(trace.closest(".si-ui-scope")).not.toBeNull();
    const entries = screen.getAllByTestId("trace-entry");
    expect(entries).toHaveLength(1);
    expect(entries[0]!.textContent).toContain("Write the note");
    expect(entries[0]!.textContent).toContain("pending");
    expect(entries[0]!.getAttribute("data-status")).toBe("pending");

    await screen.findByText("fs.write wants permission");
    /* the generic tool chrome carries the preview; the domain view (risk,
       consequence, answer buttons) is still the rich one beside it */
    const card = screen.getByTestId("tool-card");
    expect(card.closest(".si-ui-scope")).not.toBeNull();
    expect(card.getAttribute("data-status")).toBe("running");
    expect(screen.getByTestId("tool-card-args-grid").textContent).toContain("note.md");
    expect(screen.getByText("Write note.md in the task workspace")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Allow once" })).toBeTruthy();
  });

  it("renders nothing when the run is not waiting", async () => {
    currentView = view({ status: "executing", plan: [] });
    installBridge();
    render(<ApprovalQueue taskId="task_1" />);

    await waitFor(() => expect(bridge.coworkAgentState).toHaveBeenCalled());
    expect(screen.queryByText("Plan waiting for your review")).toBeNull();
    expect(screen.queryByText(/wants permission/)).toBeNull();
  });

  it("reports a pending person-ask for this task, and only this task", async () => {
    currentView = view({ status: "executing", plan: [] });
    installBridge();
    const onPendingChange = vi.fn();
    render(<ApprovalQueue taskId="task_1" onPendingChange={onPendingChange} />);
    await waitFor(() => expect(onPendingChange).toHaveBeenLastCalledWith(false));

    /* another task's request is not this session's ask */
    act(() => approvalListener?.(approvalRequest({ id: "ap-other", taskId: "task_2" })));
    await waitFor(() => expect(onPendingChange).toHaveBeenLastCalledWith(false));

    act(() => approvalListener?.(approvalRequest()));
    await waitFor(() => expect(onPendingChange).toHaveBeenLastCalledWith(true));
  });

  it("locks one request's decision while it resolves and leaves the others free", async () => {
    currentView = view({ status: "executing", plan: [] });
    installBridge();
    let resolveFirst!: (value: unknown) => void;
    bridge.respondApproval.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );
    render(<ApprovalQueue taskId="task_1" />);
    await waitFor(() => expect(bridge.coworkAgentState).toHaveBeenCalled());

    act(() =>
      approvalListener?.(
        approvalRequest({ id: "ap-1", tool: "shell", title: "Run one", options: undefined }),
      ),
    );
    act(() =>
      approvalListener?.(
        approvalRequest({ id: "ap-2", tool: "shell", title: "Run two", options: undefined }),
      ),
    );

    const allows = () => screen.getAllByRole("button", { name: "Allow once" });
    fireEvent.click(allows()[0]!);

    await waitFor(() => expect(bridge.respondApproval).toHaveBeenCalledTimes(1));
    /* keyed per request id: the busy card disables, the other one does not */
    expect((allows()[0] as HTMLButtonElement).disabled).toBe(true);
    expect((allows()[1] as HTMLButtonElement).disabled).toBe(false);

    /* a second click on the busy card is ignored, not sent twice */
    fireEvent.click(allows()[0]!);
    expect(bridge.respondApproval).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst({ ok: true });
    });
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Allow once" })).toHaveLength(1));
  });
});
