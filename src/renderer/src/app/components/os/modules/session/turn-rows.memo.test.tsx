import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LOCAL_AGENT } from "./local-agent";
import type { LiveTurn } from "./use-live-session";

const markdownRenders: string[] = [];

vi.mock("@/components/markdown", () => ({
  MarkdownRenderer: ({ content }: { content: string }) => {
    markdownRenders.push(content);
    return null;
  },
}));

import { AgentTurnRow } from "./turn-rows";
import { TooltipProvider } from "@/components/ui/tooltip";

function settledTurn(): LiveTurn {
  return {
    id: "a1",
    role: "agent",
    agentId: LOCAL_AGENT.id,
    content: "the answer",
    startedAt: new Date(0).toISOString(),
    durationMs: 12,
  };
}

const wrap = (ui: React.ReactNode) => <TooltipProvider>{ui}</TooltipProvider>;

describe("AgentTurnRow memo", () => {
  afterEach(() => {
    cleanup();
    markdownRenders.length = 0;
  });

  it("skips re-render when props keep their identity, re-renders when a callback changes", () => {
    const turn = settledTurn();
    const onRetry = () => undefined;
    const onReview = () => undefined;

    const { rerender } = render(wrap(<AgentTurnRow turn={turn} agent={LOCAL_AGENT} onRetry={onRetry} onReview={onReview} />));
    expect(markdownRenders).toHaveLength(1);

    rerender(wrap(<AgentTurnRow turn={turn} agent={LOCAL_AGENT} onRetry={onRetry} onReview={onReview} />));
    expect(markdownRenders).toHaveLength(1);

    rerender(wrap(<AgentTurnRow turn={turn} agent={LOCAL_AGENT} onRetry={onRetry} onReview={() => undefined} />));
    expect(markdownRenders).toHaveLength(2);
  });
});
