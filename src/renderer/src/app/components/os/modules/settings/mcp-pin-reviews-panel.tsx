"use client";

/* ============================================================================
   SETTINGS · CONNECTIONS — MCP schema reviews (round twenty-four)
   ----------------------------------------------------------------------------
   The review surface behind MCP schema pinning. When a connected server
   silently changes a tool's schema after first connect, the connect is
   refused (the rug-pull guard) and the change waits here: the tool, the
   pinned hash, the new hash, and when it was seen. "Trust the new schema"
   re-pins explicitly; "Keep refused" clears the review without pinning —
   the server stays refused until it stops changing. Nothing here ever
   silently accepts a change on the person's behalf.
   ============================================================================ */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { GhostButton, PanelCard, PrimaryButton } from "./shared";

interface McpPinReviewView {
  server: string;
  tool: string;
  toolId: string;
  expected: string;
  actual: string;
  at: string;
}

interface OsBridge {
  listMcpPinReviews?: () => Promise<{ reviews: McpPinReviewView[] }>;
  acceptMcpPinReview?: (input: { server: string; tool: string }) => Promise<{ reviews: McpPinReviewView[] }>;
  rejectMcpPinReview?: (input: { server: string; tool: string }) => Promise<{ reviews: McpPinReviewView[] }>;
}

function osBridge(): OsBridge | undefined {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse as unknown as { os?: OsBridge } | undefined;
  return api?.os;
}

const shortHash = (h: string): string => (h && h.length > 12 ? `${h.slice(0, 12)}…` : h || "—");

export function McpPinReviewsPanel() {
  const [reviews, setReviews] = useState<McpPinReviewView[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    const os = osBridge();
    if (!os?.listMcpPinReviews) {
      setReviews([]);
      setProblem("The review queue is unavailable in this window.");
      return;
    }
    try {
      const result = await os.listMcpPinReviews();
      setReviews(result.reviews ?? []);
      setProblem(null);
    } catch {
      setReviews([]);
      setProblem("The review queue could not be read.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (review: McpPinReviewView, trust: boolean) => {
    const os = osBridge();
    if (!os) return;
    const key = `${review.server}/${review.tool}`;
    setBusy(key);
    setProblem(null);
    try {
      const result = trust
        ? await os.acceptMcpPinReview?.({ server: review.server, tool: review.tool })
        : await os.rejectMcpPinReview?.({ server: review.server, tool: review.tool });
      if (result) setReviews(result.reviews ?? []);
      toast.success(
        trust
          ? `New schema trusted for ${review.tool}`
          : `${review.tool} stays refused`,
        {
          description: trust
            ? `${review.server} can connect again with the reviewed tool.`
            : `The reviewed change was not pinned. ${review.server} stays refused until its tools stop changing.`,
        },
      );
    } catch {
      setProblem("That decision could not be saved. Try again.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="MCP schema changes"
      description="When a connected server silently changes a tool, it is refused and waits here. Trust a new schema only if you recognize the change."
    >
      {problem && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {problem}
        </p>
      )}
      {reviews === null ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">Reading the review queue…</p>
      ) : reviews.length === 0 ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          No MCP schema changes are waiting. Servers connect against the schemas pinned at first
          sight; a silent change is refused here instead of being trusted quietly.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {reviews.map((review) => {
            const key = `${review.server}/${review.tool}`;
            return (
              <li key={review.toolId} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[length:var(--t-13)] text-foreground">
                    {review.server}/{review.tool}
                  </p>
                  <p className="mt-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
                    pinned {shortHash(review.expected)} → now {shortHash(review.actual)} · seen{" "}
                    {review.at.slice(0, 16).replace("T", " ")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <PrimaryButton
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(review, true)}
                  >
                    {busy === key ? "Saving…" : "Trust new schema"}
                  </PrimaryButton>
                  <GhostButton
                    type="button"
                    disabled={busy === key}
                    onClick={() => void decide(review, false)}
                  >
                    Keep refused
                  </GhostButton>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </PanelCard>
  );
}
