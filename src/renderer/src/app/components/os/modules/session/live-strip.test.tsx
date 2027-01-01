import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActivityIsland,
  islandPhase,
  islandStepLabel,
  LIVE_STRIP_SWAP_MS,
  LiveStrip,
  liveStripEnterClasses,
  liveStripLeaveClasses,
  liveStripMode,
  liveStripPill,
  PILL_ELEVATION,
  PILL_FRAME,
  type IslandView,
} from "./live-strip";

/* The live strip is the ONE owner of the pill slot above the composer. The
   matrix pins the whole contract: for every status the strip may speak and
   both pin states, exactly one pill is on stage and it is the right one -
   Jump to latest while reading old turns, the status pill at the live edge.
   The two never coexist, not even during the hand-off. */

const VIEW: IslandView = {
  goal: false,
  subagents: 0,
  shells: 0,
  files: 0,
  added: 0,
  removed: 0,
  clock: "0:28",
};

/** The four statuses the pill can speak, as its content. */
const STATUSES = [
  { status: "idle", text: "Idle", streaming: false },
  { status: "thinking", text: "Thinking", streaming: true },
  { status: "waiting", text: "Waiting", streaming: false },
  { status: "streaming", text: "Thinking", streaming: true },
] as const;

function renderStrip(
  overrides: Partial<React.ComponentProps<typeof LiveStrip>> = {},
) {
  const onJumpToLatest = vi.fn();
  const utils = render(
    <LiveStrip
      pinned
      statusVisible
      statusText="Working"
      isStreaming
      view={VIEW}
      monitorOpen={false}
      onPressMonitor={() => undefined}
      runs={[]}
      onOpenRun={() => undefined}
      onJumpToLatest={onJumpToLatest}
      {...overrides}
    />,
  );
  return { ...utils, onJumpToLatest };
}

/** Every pill currently on stage (at most one by contract). */
function pills(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-live-strip-pill]")];
}

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-motion-mode");
});

describe("liveStrip state", () => {
  it("names the slot state from the pin", () => {
    expect(liveStripMode(true)).toBe("live");
    expect(liveStripMode(false)).toBe("reading-old");
  });

  it("shows the jump pill whenever the reader is away from the edge", () => {
    expect(liveStripPill(false, true)).toBe("jump");
    expect(liveStripPill(false, false)).toBe("jump");
  });

  it("shows the status pill at the edge only when it has something to say", () => {
    expect(liveStripPill(true, true)).toBe("status");
    expect(liveStripPill(true, false)).toBe("none");
  });

  it("drops the travel but keeps the fade under reduced motion", () => {
    expect(liveStripLeaveClasses(false, false)).toBe("");
    expect(liveStripLeaveClasses(true, false)).toBe("-translate-y-0.5 opacity-0");
    expect(liveStripLeaveClasses(true, true)).toBe("opacity-0");
  });

  it("enters with the fade and the 2px rise, dropping only the travel when reduced", () => {
    expect(liveStripEnterClasses(false, false)).toBe("");
    expect(liveStripEnterClasses(false, true)).toBe("");
    expect(liveStripEnterClasses(true, false)).toContain("fade-in-0");
    expect(liveStripEnterClasses(true, false)).toContain("slide-in-from-bottom-[2px]");
    expect(liveStripEnterClasses(true, false)).toContain("duration-150");
    expect(liveStripEnterClasses(true, true)).toContain("fade-in-0");
    expect(liveStripEnterClasses(true, true)).not.toContain("slide-in-from");
  });
});

describe("the pill slot never stacks", () => {
  for (const entry of STATUSES) {
    for (const pinned of [true, false]) {
      it(`${entry.status} · ${pinned ? "at the bottom" : "scrolled up"} → exactly one ${pinned ? "status" : "jump"} pill`, () => {
        document.documentElement.setAttribute("data-motion-mode", "full");
        renderStrip({
          pinned,
          statusVisible: true,
          statusText: entry.text,
          isStreaming: entry.streaming,
        });

        const expected = pinned ? "status" : "jump";
        const onStage = pills();
        expect(onStage).toHaveLength(1);
        expect(onStage[0]!.getAttribute("data-live-strip-pill")).toBe(expected);
        expect(
          document.querySelector("[data-live-strip]")?.getAttribute("data-live-strip"),
        ).toBe(pinned ? "live" : "reading-old");

        const jump = screen.queryAllByRole("button", { name: "Jump to latest" });
        if (expected === "jump") {
          expect(jump).toHaveLength(1);
          expect(onStage[0]!.textContent).toContain("Jump to latest");
        } else {
          expect(jump).toHaveLength(0);
          expect(onStage[0]!.textContent).toContain(entry.text);
          expect(onStage[0]!.textContent).toContain("0:28");
        }
      });
    }
  }

  it("keeps the slot empty at the bottom when the status has nothing to say", () => {
    renderStrip({ pinned: true, statusVisible: false });
    expect(pills()).toHaveLength(0);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("hands off from jump to status on click - one pill at every moment", async () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    const { rerender, onJumpToLatest } = renderStrip({
      pinned: false,
      statusVisible: true,
    });
    expect(pills()[0]!.getAttribute("data-live-strip-pill")).toBe("jump");

    fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
    expect(onJumpToLatest).toHaveBeenCalledTimes(1);

    /* the click re-arms the pin (the view scrolls to the bottom) */
    rerender(
      <LiveStrip
        pinned
        statusVisible
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
        onJumpToLatest={onJumpToLatest}
      />,
    );

    /* mid-hand-off: still exactly the leaving pill, never both */
    const leaving = pills();
    expect(leaving.length).toBeLessThanOrEqual(1);
    expect(leaving[0]?.getAttribute("data-live-strip-pill")).toBe("jump");

    await waitFor(() =>
      expect(pills()[0]?.getAttribute("data-live-strip-pill")).toBe("status"),
    );
    expect(pills()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Jump to latest" })).toBeNull();
  });

  it("swaps instantly under reduced motion", async () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    const { rerender } = renderStrip({ pinned: false });
    rerender(
      <LiveStrip
        pinned
        statusVisible
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
        onJumpToLatest={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(pills()[0]?.getAttribute("data-live-strip-pill")).toBe("status"),
    );
    expect(pills()).toHaveLength(1);
    /* the swap clock is the animated one; reduced motion collapses it to 0 */
    expect(LIVE_STRIP_SWAP_MS).toBeGreaterThan(0);
  });

  it("does not animate the pill it opens on - session open is not an entrance", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    renderStrip();
    expect(pills()).toHaveLength(1);
    expect(pills()[0]!.className).not.toContain("animate-in");
  });

  it("enters the incoming pill after the hand-off: fade plus the 2px rise", async () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    const { rerender } = renderStrip({ pinned: false });
    rerender(
      <LiveStrip
        pinned
        statusVisible
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
        onJumpToLatest={() => undefined}
      />,
    );

    /* mid-hand-off the leaving pill is still the one on stage, not yet entering */
    expect(pills()[0]!.getAttribute("data-live-strip-pill")).toBe("jump");
    expect(pills()[0]!.className).not.toContain("animate-in");

    await waitFor(() =>
      expect(pills()[0]?.getAttribute("data-live-strip-pill")).toBe("status"),
    );
    expect(pills()[0]!.className).toContain("animate-in");
    expect(pills()[0]!.className).toContain("slide-in-from-bottom-[2px]");
  });

  it("keeps only the fade on the entering pill under reduced motion", async () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    const { rerender } = renderStrip({ pinned: false });
    rerender(
      <LiveStrip
        pinned
        statusVisible
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
        onJumpToLatest={() => undefined}
      />,
    );
    await waitFor(() =>
      expect(pills()[0]?.getAttribute("data-live-strip-pill")).toBe("status"),
    );
    expect(pills()[0]!.className).toContain("fade-in-0");
    expect(pills()[0]!.className).not.toContain("slide-in-from");
  });
});

describe("the island itself", () => {
  it("keeps the goal pill read-only", () => {
    render(
      <ActivityIsland
        statusText="Following goal"
        isStreaming
        view={{ ...VIEW, goal: true }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    expect(screen.getByText("Following goal")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("announces the step politely and keeps the ticking clock outside the live region", () => {
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Thinking");
    /* the clock is still spoken, but by its own span, not by the region */
    expect(screen.getByText("Running for 0:28")).toBeTruthy();
    expect(status.textContent).not.toContain("0:28");
  });

  it("speaks one status and one clock", () => {
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={{ ...VIEW, shells: 1 }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    expect(document.querySelectorAll("[role='status']")).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Running 1 command");
    /* the visual clock and its AT spelling are one value, never two clocks */
    expect(screen.getAllByText("0:28")).toHaveLength(1);
    expect(screen.getAllByText("Running for 0:28")).toHaveLength(1);
  });

  it("names the running step from the counts instead of a bare Working", () => {
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={{ ...VIEW, shells: 2 }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    expect(screen.getByRole("status").textContent).toBe("Running 2 commands");
    expect(document.querySelector("[data-activity-phase]")?.getAttribute("data-activity-phase")).toBe(
      "working",
    );
  });

  it("freezes the dot under reduced motion but never the words", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    const dot = document.querySelector("[data-activity-dot]")!;
    expect(dot.className).not.toContain("animate-pulse-dot");
    expect(screen.getByRole("status").textContent).toBe("Thinking");
  });

  it("pulses the dot while thinking in full motion", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={VIEW}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    const dot = document.querySelector("[data-activity-dot]")!;
    expect(dot.className).toContain("animate-pulse-dot");
  });

  it("holds the dot steady once a named step is working", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    render(
      <ActivityIsland
        statusText="Working"
        isStreaming
        view={{ ...VIEW, subagents: 1 }}
        monitorOpen={false}
        onPressMonitor={() => undefined}
        runs={[]}
        onOpenRun={() => undefined}
      />,
    );
    const dot = document.querySelector("[data-activity-dot]")!;
    expect(dot.className).not.toContain("animate-pulse-dot");
  });
});

describe("the island's step vocabulary", () => {
  it("turns a bare working pill into an -ing step", () => {
    expect(islandStepLabel("Working", true, VIEW)).toBe("Thinking");
    expect(islandStepLabel("  ", true, VIEW)).toBe("Thinking");
  });

  it("names the running tool family from the real counts", () => {
    expect(islandStepLabel("Working", true, { ...VIEW, shells: 1 })).toBe(
      "Running 1 command",
    );
    expect(islandStepLabel("Working", true, { ...VIEW, shells: 2 })).toBe(
      "Running 2 commands",
    );
    expect(islandStepLabel("Working", true, { ...VIEW, subagents: 2 })).toBe(
      "Dispatching 2 sub-agents",
    );
    expect(islandStepLabel("Working", true, { ...VIEW, files: 1 })).toBe(
      "Editing 1 file",
    );
  });

  it("leaves settled and person-blocked words alone", () => {
    expect(islandStepLabel("Waiting", false, VIEW)).toBe("Waiting");
    expect(islandStepLabel("Done", false, VIEW)).toBe("Done");
    expect(islandStepLabel("Following goal", true, { ...VIEW, goal: true })).toBe(
      "Following goal",
    );
  });

  it("classifies thinking, working, waiting and settled", () => {
    expect(islandPhase("Working", true, VIEW)).toBe("thinking");
    expect(islandPhase("Working", true, { ...VIEW, shells: 1 })).toBe("working");
    expect(islandPhase("Waiting", false, VIEW)).toBe("waiting");
    expect(islandPhase("Done", false, VIEW)).toBe("settled");
    expect(islandPhase("Following goal", true, { ...VIEW, goal: true })).toBe("goal");
  });
});

describe("the pill's lift", () => {
  it("is a crisp border plus layered elevation", () => {
    expect(PILL_FRAME).toMatch(/(?:^|\s)border(?:\s|$)/);
    expect(PILL_FRAME).toContain("border-border");
    expect(PILL_FRAME).toContain("rounded-full");
    expect(PILL_ELEVATION).toMatch(/^shadow-\[/);
    /* exactly two layers - a tight contact and a wide diffusion - both in
       the theme's own neutral shade */
    expect(PILL_ELEVATION.match(/var\(--elev-shade\)/g)).toHaveLength(2);
    expect(PILL_ELEVATION).toContain("0_1px_2px_-1px");
    expect(PILL_ELEVATION).toContain("0_10px_28px_-12px");
  });

  it("keeps a line box tall enough for descenders", () => {
    expect(PILL_FRAME).not.toContain("leading-none");
    expect(PILL_FRAME).toContain("leading-normal");
  });

  it("the island is a bordered pill now; the jump key keeps its lift", () => {
    renderStrip({ pinned: false });
    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump.className).toContain("shadow-[");
    expect(jump.className).toContain("border-border");

    cleanup();
    renderStrip({ pinned: true, statusText: "Thinking", isStreaming: true });
    const island = document.querySelector("[data-live-strip-pill='status']")!;
    const surface = island.querySelector("div,button")!;
    /* round eleven: the status pill carries its own hairline border and a
       soft tinted shadow — a bordered island like the Goal reached pill,
       never bare text floating on the page */
    expect(surface.className).toContain("rounded-full");
    expect(surface.className).toContain("border");
    expect(surface.className).toContain("shadow-[");
  });
});

describe("work that outlives the reply", () => {
  const shell = {
    id: "sh_1",
    title: "npm run dev",
    shell: "/bin/bash",
    status: "running",
    startedAt: new Date().toISOString(),
  } as unknown as import("@shared/types").TerminalSessionInfo;
  const strip = (isStreaming: boolean) => (
    <LiveStrip
      pinned
      statusVisible={isStreaming}
      statusText="Thinking"
      isStreaming={isStreaming}
      view={VIEW}
      monitorOpen={false}
      onPressMonitor={() => undefined}
      runs={[]}
      onOpenRun={() => undefined}
      onJumpToLatest={() => undefined}
      background={{ subagents: [], shells: [shell] }}
    />
  );

  it("shows one chip per kind once the reply is done, and lists the rows behind it", async () => {
    render(strip(false));
    const chip = screen.getByRole("button", { name: "1 shell" });
    fireEvent.click(chip);
    expect(await screen.findByText("npm run dev")).toBeTruthy();
  });

  it("stays silent while a reply runs: the pill already names the same work", () => {
    render(strip(true));
    expect(screen.queryByRole("button", { name: "1 shell" })).toBeNull();
  });
});
