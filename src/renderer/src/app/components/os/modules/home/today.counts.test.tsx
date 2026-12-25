import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useOsBoot } from "../../../../lib/stores/os-boot-store";
import type { BootData } from "../../../../lib/stores/os-boot-store";
import type { OsSessionSummary } from "../../../../lib/types/selfimpulse";
import { TodaySection } from "./today";

/* The Today summary counts the whole backlog, not the four rows each panel
   can show: a company with six live sessions must read "6 live". */

const AT = "2026-12-18T09:00:00.000Z";

function session(id: string, status: OsSessionSummary["status"]): OsSessionSummary {
  return {
    id,
    agentId: "agent-atlas",
    title: `Session ${id}`,
    status,
    source: "web",
    spaceId: null,
    labels: [],
    startedAt: AT,
    updatedAt: AT,
    turns: 1,
    usage: { inputTokens: 1, outputTokens: 1, cost: 0.1 },
    changeRequestId: null,
    computerId: null,
    starred: false,
    preview: "",
  };
}

function bootWith(sessions: OsSessionSummary[]): BootData {
  const state = useOsBoot.getState().data;
  return { ...state, sessions };
}

describe("TodaySection summary counts", () => {
  beforeEach(() => {
    useOsBoot.setState({
      data: bootWith([
        session("s1", "running"),
        session("s2", "waiting"),
        session("s3", "running"),
        session("s4", "running"),
        session("s5", "waiting"),
        session("s6", "running"),
        session("s7", "done"),
      ]),
      loaded: { sessions: true, review: true, inbox: true },
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("states the full live count even when the panel shows only four rows", () => {
    const { container } = render(createElement(TodaySection));
    expect(screen.getByText(/6 live · 0 to review · 0 unread/)).toBeTruthy();
    /* the panel body is capped… */
    expect(screen.getAllByText(/^Session s[0-9]$/)).toHaveLength(4);
    /* …the count beside its title is not */
    const panel = container.querySelectorAll("h3");
    const livePanel = Array.from(panel).find((h) => h.textContent === "Live sessions");
    expect(livePanel?.parentElement?.textContent).toContain("6");
  });

  it("keeps the rows on screen while a domain refreshes, and paints no skeleton", () => {
    vi.useFakeTimers();
    useOsBoot.setState({
      data: { ...bootWith([session("s1", "running")]), changeRequests: [], messages: [] },
      loaded: { sessions: false, review: false, inbox: false },
    });
    const { container } = render(createElement(TodaySection));

    /* stale rows stay; the two genuinely empty panels wait silently */
    expect(screen.getAllByText(/^Session s[0-9]$/)).toHaveLength(1);
    expect(container.querySelector("[role='status']")).toBeNull();

    act(() => vi.advanceTimersByTime(350));
    /* only the empty panels show a status - the panel with content does not */
    expect(screen.getAllByRole("status")).toHaveLength(2);
    expect(container.querySelector("[data-component='module-page-skeleton']")).toBeNull();
  });

  it("waits 160ms before the shape on a genuine first load", () => {
    vi.useFakeTimers();
    useOsBoot.setState({
      data: { ...bootWith([]), changeRequests: [], messages: [] },
      loaded: { sessions: false, review: false, inbox: false },
    });
    const { container } = render(createElement(TodaySection));

    expect(container.querySelector("[role='status']")).toBeNull();
    act(() => vi.advanceTimersByTime(159));
    expect(container.querySelector("[role='status']")).toBeNull();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.getAllByRole("status")).toHaveLength(3);
  });
});
