import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApprovalRequest, TaskEvent } from "@shared/types";
import { useNotices, type Notice } from "@/lib/stores/notice-store";
import { noteApproval, useWaitingStore } from "@/lib/stores/waiting-store";
import { NoticesPopover, noticeGroups, useNoticeFeed } from "./notices";

const ask = { id: "q1", taskId: "t1", tool: "ask_user", title: "Which train?", options: ["A", "B"] } as unknown as ApprovalRequest;
let raise: (request: ApprovalRequest) => void = () => undefined;

function Feed() {
  useNoticeFeed();
  return null;
}

beforeEach(() => {
  useNotices.setState({ notices: [] });
  useWaitingStore.setState({ items: {} });
  vi.stubGlobal("selfimpulse", {
    onTaskEvent: (_: (event: TaskEvent) => void) => () => undefined,
    onApprovalRequest: (heard: typeof raise) => {
      raise = heard;
      return () => undefined;
    },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lets a question go however quickly it is answered", () => {
  render(<Feed />);
  /* the notice may be heard before the store that tracks what is parked */
  raise(ask);
  noteApproval(ask);
  expect(useNotices.getState().notices).toHaveLength(1);
  useWaitingStore.getState().settle("q1");
  expect(useNotices.getState().notices).toHaveLength(0);
});

const notice = (over: Partial<Notice>): Notice => ({
  id: "run:t1",
  kind: "done",
  taskId: "t1",
  agentId: "a1",
  title: "Weekly report",
  body: "Done and checked.",
  at: Date.now(),
  read: false,
  ...over,
});

it("groups needs-you first, then today, yesterday, earlier", () => {
  const now = Date.now();
  const groups = noticeGroups(
    [
      notice({ id: "old", at: now - 4 * 86_400_000 }),
      notice({ id: "ask", kind: "needs", at: now }),
      notice({ id: "fresh", at: now }),
      notice({ id: "yd", at: now - 86_400_000, read: true }),
    ],
    "all",
  );
  expect(groups.map((g) => g.id)).toEqual(["needs", "today", "yesterday", "earlier"]);
  expect(groups[0].notices.map((n) => n.id)).toEqual(["ask"]);
});

it("the unread filter drops read rows", () => {
  const groups = noticeGroups(
    [notice({ id: "a", read: true }), notice({ id: "b" })],
    "unread",
  );
  expect(groups.flatMap((g) => g.notices.map((n) => n.id))).toEqual(["b"]);
});

it("shows an honest empty panel, and a caught-up one when all is read", async () => {
  useNotices.setState({ notices: [] });
  render(<NoticesPopover />);
  fireEvent.click(screen.getByRole("button", { name: /^Notifications$/ }));
  expect(await screen.findByText("Nothing here yet")).toBeTruthy();
  cleanup();
  useNotices.setState({ notices: [notice({ read: true })] });
  render(<NoticesPopover />);
  fireEvent.click(screen.getByRole("button", { name: /^Notifications$/ }));
  fireEvent.click(await screen.findByRole("button", { name: /^Unread/ }));
  expect(await screen.findByText("You’re all caught up")).toBeTruthy();
});

it("marks all read only when asked, never merely for closing", async () => {
  useNotices.setState({ notices: [notice({})] });
  render(<NoticesPopover />);
  fireEvent.click(screen.getByRole("button", { name: /Notifications, 1 unread/ }));
  fireEvent.click(await screen.findByRole("button", { name: /Mark all read/ }));
  expect(useNotices.getState().notices[0]?.read).toBe(true);
});
