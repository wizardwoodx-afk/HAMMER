import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { DURATION, EASE_ENTER, EASE_EXIT } from "@renderer/motion/timing";
import { LOCAL_AGENT } from "./local-agent";
import { LiveStrip, type IslandView } from "./live-strip";
import { TurnList } from "./thread";
import {
  FOLD_ENTER_CLASS,
  FOLD_EXIT_CLASS,
  FOLD_EXIT_MS,
  TURN_ENTER_CLASS,
} from "./turn-rows";
import type { LiveTurn } from "./use-live-session";

/* The transcript is text first: an answer must never be sliced through its
   glyphs. The owner's screenshot showed an assistant line cut by a hard
   horizontal edge - the bottom of every descender gone. This suite pins the
   answer path against every clipping mechanism (a fixed height ceiling, a
   hard overflow clip, a line clamp in the default view, a mask, single-line
   truncation, leading under 1.5) and pins the live strip to the composer
   side of the scroll edge, never floating over the text. */

/** The owner's real greeting shape: several blocks, descenders everywhere. */
const GREETING = [
  "Hello! I am SelfImpulse, your coworker and partner right here in SelfImpulse. I'm here to help you.",
  "",
  "Here is what I do well:",
  "",
  "- **Build & Ship:** polished documents, reports, spreadsheets, and clean code with automated checks.",
  "- **Research & Web:** searching the web, reading documentation, scraping pages, and synthesizing findings with citations.",
  "- **Analyze & Reason:** reviewing data, answering questions with persistent memory, and structuring complex projects.",
  "- **Automate & Delegate:** running background routines, coordinating multi-step workflows, and managing tasks across sessions.",
  "",
  "Give me a vague goal and I will ask a quick clarifying question, then keep going until the job is done properly.",
  "",
  "What are we working on today?",
].join("\n");

function agentTurn(patch: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "a1",
    role: "agent",
    agentId: LOCAL_AGENT.id,
    content: GREETING,
    startedAt: new Date(0).toISOString(),
    durationMs: 1200,
    streaming: false,
    notes: [],
    toolCalls: [],
    ...patch,
  };
}

function systemTurn(patch: Partial<LiveTurn> = {}): LiveTurn {
  return {
    id: "s1",
    role: "system",
    content: "Context compacted",
    startedAt: new Date(0).toISOString(),
    durationMs: 0,
    streaming: false,
    notes: [],
    toolCalls: [],
    ...patch,
  };
}

const noop = () => undefined;

const VIEW: IslandView = {
  goal: false,
  subagents: 0,
  shells: 0,
  files: 0,
  added: 0,
  removed: 0,
  clock: null,
};

/** Class tokens that can slice painted glyphs: a hard overflow clip, a fixed
    height or ceiling, a single-line truncation, a mask, or a cramped lead. */
const CLIPPING: RegExp[] = [
  /^overflow-(hidden|clip)$/,
  /^line-clamp-/,
  /^max-h-/,
  /^truncate$/,
  /^h-\[/,
  /^h-\d/,
  /mask/,
  /^leading-none$/,
  /^leading-tight$/,
];

function clippingClasses(el: Element): string[] {
  return [...el.classList].filter((token) => CLIPPING.some((re) => re.test(token)));
}

/** the element and every ancestor up to (and including) the turn's article */
function chainFrom(el: Element): Element[] {
  const stop = el.closest("article") ?? el;
  const chain: Element[] = [];
  for (let node: Element | null = el; node; node = node.parentElement) {
    chain.push(node);
    if (node === stop) break;
  }
  return chain;
}

function threadElement(turns: LiveTurn[]) {
  return (
    <TooltipProvider>
      <TurnList
        turns={turns}
        sessionAgentId={LOCAL_AGENT.id}
        onRetry={noop}
        onRegenerate={noop}
        onEditTurn={noop}
        canInteract
      />
    </TooltipProvider>
  );
}

function renderThread(turns: LiveTurn[] = [agentTurn()]) {
  return render(threadElement(turns));
}

afterEach(() => {
  cleanup();
  useSelfImpulse.setState({ collapseLongMessages: false });
  document.documentElement.removeAttribute("data-motion-mode");
});

describe("the transcript answer is never clipped", () => {
  it("renders a long assistant message whole: no overflow clip, ceiling, clamp, mask or truncation", () => {
    const { container } = renderThread();
    const answer = container.querySelector<HTMLElement>("[data-turn-answer]");
    expect(answer).toBeTruthy();

    /* every block of the message is really there */
    for (const phrase of [
      "coworker and partner",
      "synthesizing findings with citations",
      "managing tasks across sessions",
      "done properly",
      "What are we working on today?",
    ]) {
      expect(answer!.textContent).toContain(phrase);
    }

    /* nothing on the message path - the answer, its inner markdown blocks or
       any ancestor inside the turn - wears a clipping mechanism */
    for (const el of chainFrom(answer!)) {
      expect(clippingClasses(el), `clipped ancestor: ${el.tagName}.${el.className}`).toEqual([]);
    }
    for (const el of [...answer!.querySelectorAll("*")]) {
      expect(clippingClasses(el), `clipped block: ${el.tagName}.${el.className}`).toEqual([]);
    }

    /* body text keeps a real lead (>= 1.5): the wrapper and every paragraph */
    expect(answer!.className).toContain("leading-relaxed");
    const paragraphs = [...answer!.querySelectorAll("p")];
    expect(paragraphs.length).toBeGreaterThan(1);
    for (const p of paragraphs) expect(p.className).toContain("leading-relaxed");
  });

  it("folds a long message line-aware: no height ceiling, no second overflow clip, full text still in the DOM", () => {
    useSelfImpulse.setState({ collapseLongMessages: true });
    const { container } = renderThread();
    const fold = container.querySelector<HTMLElement>("[data-turn-fold]");
    expect(fold).toBeTruthy();
    expect(fold!.getAttribute("data-turn-fold")).toBe("folded");

    /* the fold is a line clamp only - a max-height or an extra
       overflow-hidden is what used to cut the sixth line through glyphs */
    expect(fold!.className).toContain("line-clamp-6");
    expect(fold!.className).not.toContain("max-h");
    expect(fold!.className).not.toContain("overflow-hidden");

    /* assistive tech still gets the entire message from the DOM */
    expect(fold!.textContent).toContain("What are we working on today?");

    fireEvent.click(screen.getByRole("button", { name: "Expand" }));
    const opened = container.querySelector<HTMLElement>("[data-turn-fold]")!;
    expect(opened.getAttribute("data-turn-fold")).toBe("open");
    expect(opened.className).not.toContain("line-clamp");
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy();
  });

  it("offers the fold toggle with its expanded state for assistive tech", () => {
    useSelfImpulse.setState({ collapseLongMessages: true });
    renderThread();
    const expand = screen.getByRole("button", { name: "Expand" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(screen.getByRole("button", { name: "Show less" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });
});

describe("the live strip never sits over the transcript", () => {
  it("is a composer-side sibling of the scroll log, in flow, not floating", () => {
    const { container } = render(
      <TooltipProvider>
        <div className="relative flex h-full min-h-0 flex-1 flex-col">
          <div
            data-thread-scroll
            className="scrollbar-minimal h-full min-h-0 flex-1 overflow-y-auto"
          >
            <TurnList
              turns={[agentTurn()]}
              sessionAgentId={LOCAL_AGENT.id}
              onRetry={noop}
              onRegenerate={noop}
              onEditTurn={noop}
              canInteract
            />
          </div>
          <div data-composer-dock className="shrink-0">
            <LiveStrip
              pinned={false}
              statusVisible
              statusText="Working"
              isStreaming={false}
              view={VIEW}
              monitorOpen={false}
              onPressMonitor={noop}
              runs={[]}
              onOpenRun={noop}
              onJumpToLatest={noop}
            />
          </div>
        </div>
      </TooltipProvider>,
    );

    const scroll = container.querySelector("[data-thread-scroll]")!;
    const dock = container.querySelector("[data-composer-dock]")!;
    const strip = container.querySelector("[data-thread-anchor='live']")!;

    /* structurally outside the scroller: text can never scroll under it */
    expect(scroll.contains(strip)).toBe(false);
    expect(dock.contains(strip)).toBe(true);
    expect(scroll.nextElementSibling).toBe(dock);

    /* nothing from the strip up to the dock is positioned out of flow */
    for (let node: Element | null = strip; node && node !== container; node = node.parentElement) {
      for (const token of [...node.classList]) {
        expect(["absolute", "fixed", "sticky"]).not.toContain(token);
      }
    }

    /* and the jump affordance is really the pill on stage */
    expect(screen.getByRole("button", { name: "Jump to latest" })).toBeTruthy();
  });
});

describe("the system notice renders through the selfimpulse-ui message voice", () => {
  it("keeps the notice text (whitespace and all) inside the scoped message root", () => {
    const { container } = renderThread([systemTurn({ content: "first line\nsecond line" })]);
    const message = container.querySelector('[data-testid="message"][data-variant="system"]');
    expect(message).not.toBeNull();
    expect(message!.closest(".si-ui-scope")).not.toBeNull();
    const body = message!.querySelector(".whitespace-pre-wrap");
    expect(body?.textContent).toBe("first line\nsecond line");
    expect(body?.getAttribute("dir")).toBe("auto");
  });
});

/* ============================================================================
   ENTER MOTION
   ----------------------------------------------------------------------------
   A new turn rises into place once; history is still; a streaming turn is one
   element for its whole life (no per-token restart, nothing extra on settle);
   reduced motion is the same thread without the travel.
   ========================================================================= */

describe("the thread's entrance motion", () => {
  const articles = (container: HTMLElement) => [
    ...container.querySelectorAll<HTMLElement>("article"),
  ];

  it("uses the house enter token: 180ms, the enter curve, a 6-8px rise, opacity and transform only", () => {
    expect(TURN_ENTER_CLASS).toContain(`duration-[${DURATION.enter * 1000}ms]`);
    expect(TURN_ENTER_CLASS).toContain(`ease-[cubic-bezier(${EASE_ENTER.join(",")})]`);
    expect(TURN_ENTER_CLASS).toContain("fade-in-0");
    const rise = Number(/slide-in-from-bottom-\[(\d+)px\]/.exec(TURN_ENTER_CLASS)?.[1]);
    expect(rise).toBeGreaterThanOrEqual(6);
    expect(rise).toBeLessThanOrEqual(8);
    /* no layout property rides the entrance */
    expect(TURN_ENTER_CLASS).not.toMatch(/height|max-h|grid-rows|width|margin|padding/);
  });

  it("animates a newly arrived turn and leaves the history on screen still", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    const history = [agentTurn({ id: "a1" }), agentTurn({ id: "a2" })];
    const { container, rerender } = renderThread(history);

    /* session open: the seeded log is the past, so nothing plays an entrance */
    expect(articles(container)).toHaveLength(2);
    for (const article of articles(container)) {
      expect(article.className).not.toContain("animate-in");
    }

    rerender(threadElement([...history, agentTurn({ id: "a3" })]));

    const [first, second, fresh] = articles(container);
    expect(first!.className).not.toContain("animate-in");
    expect(second!.className).not.toContain("animate-in");
    expect(fresh!.className).toContain("animate-in");
    expect(fresh!.className).toContain("fade-in-0");
  });

  it("never re-animates a streaming turn per token, and adds nothing on settle", () => {
    document.documentElement.setAttribute("data-motion-mode", "full");
    const history = [agentTurn({ id: "a1" })];
    const streaming = agentTurn({ id: "a2", content: "Half", streaming: true });
    const { container, rerender } = renderThread(history);
    rerender(threadElement([...history, streaming]));
    const first = articles(container)[1]!;
    expect(first.className).toContain("animate-in");

    rerender(threadElement([...history, { ...streaming, content: "Half an answer" }]));
    const grown = articles(container)[1]!;
    /* the same element, so the browser never restarts the entrance */
    expect(grown).toBe(first);
    expect(grown.className).toBe(first.className);

    rerender(
      threadElement([...history, { ...streaming, content: "Half an answer", streaming: false }]),
    );
    const settled = articles(container)[1]!;
    expect(settled).toBe(first);
    expect(settled.className).toBe(first.className);
  });

  it("is static under reduced motion - the thread, not the travel", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    const history = [agentTurn({ id: "a1" })];
    const { container, rerender } = renderThread(history);
    rerender(threadElement([...history, agentTurn({ id: "a2" })]));
    for (const article of articles(container)) {
      expect(article.className).not.toContain("animate-in");
    }
  });
});

describe("folding the run trace", () => {
  it("pins the fold's motion to the tokens: enter 180ms ease-out, exit 130ms ease-in, shorter", () => {
    expect(FOLD_ENTER_CLASS).toContain(`duration-[${DURATION.enter * 1000}ms]`);
    expect(FOLD_ENTER_CLASS).toContain(`ease-[cubic-bezier(${EASE_ENTER.join(",")})]`);
    expect(FOLD_EXIT_CLASS).toContain(`duration-[${DURATION.exit * 1000}ms]`);
    expect(FOLD_EXIT_CLASS).toContain(`ease-[cubic-bezier(${EASE_EXIT.join(",")})]`);
    expect(FOLD_EXIT_MS).toBe(DURATION.exit * 1000);
    expect(FOLD_EXIT_MS).toBeLessThan(DURATION.enter * 1000);
    /* height stays out of it: the repo has no grid-template-rows fold */
    expect(FOLD_ENTER_CLASS).not.toMatch(/height|max-h|grid-rows/);
    expect(FOLD_EXIT_CLASS).not.toMatch(/height|max-h|grid-rows/);
  });

  it("does not animate a trace that was already open on mount, then fades it out before unmounting", () => {
    vi.useFakeTimers();
    try {
      document.documentElement.setAttribute("data-motion-mode", "full");
      const { container } = renderThread([agentTurn({ notes: ["Searching the docs"] })]);
      const ledger = () => container.querySelector(".run-ledger");
      const foldBody = () => ledger()!.parentElement!;

      /* open by default on a historical turn: history, not an interaction */
      expect(ledger()).toBeTruthy();
      expect(foldBody().className ?? "").not.toContain("animate-in");

      fireEvent.click(screen.getByRole("button", { name: "Run steps" }));
      /* the exit holds the rows for its short fade, then they leave the flow */
      expect(ledger()).toBeTruthy();
      expect(foldBody().className).toContain("animate-out");
      expect(foldBody().className).toContain("fade-out-0");

      act(() => vi.advanceTimersByTime(FOLD_EXIT_MS));
      expect(ledger()).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Run steps" }));
      expect(ledger()).toBeTruthy();
      expect(foldBody().className).toContain("animate-in");
    } finally {
      vi.useRealTimers();
    }
  });

  it("collapses instantly under reduced motion", () => {
    document.documentElement.setAttribute("data-motion-mode", "reduced");
    const { container } = renderThread([agentTurn({ notes: ["Searching the docs"] })]);
    fireEvent.click(screen.getByRole("button", { name: "Run steps" }));
    expect(container.querySelector(".run-ledger")).toBeNull();
  });
});

describe("the thread's first paint", () => {
  it("shows the newest turns immediately - the live edge is never an empty frame", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      agentTurn({ id: `a${i}`, content: `answer ${i}` }),
    );
    const { container } = renderThread(many);
    /* windowed from the tail: the latest turn is on screen in the first paint */
    expect(container.textContent).toContain("answer 24");
    expect(container.textContent).not.toContain("answer 0");
    expect(screen.getByRole("button", { name: /Load earlier turns/ })).toBeTruthy();
  });
});
