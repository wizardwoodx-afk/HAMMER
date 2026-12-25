"use client";

/* ============================================================================
   DOCS — Knowledge proposals (live)
   ----------------------------------------------------------------------------
   The main process distils uploaded documents into knowledge proposals and
   holds them until a person decides. This strip is that queue: it reads
   knowledgeList() over the desktop bridge and approves or discards each
   proposal through knowledgeDecide() — the same call the backend exposes.
   Nothing here is illustrative: rows are the backend's own proposals, and
   the strip renders nothing when the queue is empty.
   ========================================================================= */

import { useEffect, useState } from "react";
import { Check, FileText, X } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { KnowledgeProposalView } from "@shared/types";

export function KnowledgeProposals() {
  const [items, setItems] = useState<KnowledgeProposalView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const api = window.selfimpulse;
    if (!api?.knowledgeList) {
      setError("The desktop bridge does not expose pending knowledge in this window.");
      return;
    }
    setError(null);
    void api
      .knowledgeList()
      .then((list) => {
        if (!cancelled) setItems(list.filter((p) => p.status === "proposed"));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setItems([]);
        setError(
          err instanceof Error && err.message
            ? err.message
            : "The knowledge store did not answer.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const decide = async (proposal: KnowledgeProposalView, decision: "approve" | "discard") => {
    const api = window.selfimpulse;
    if (!api?.knowledgeDecide) {
      toast.error("Desktop bridge unavailable", {
        description: "Knowledge decisions run in the desktop app.",
      });
      return;
    }
    setBusy(proposal.id);
    try {
      const result = await api.knowledgeDecide({ id: proposal.id, decision });
      if (result.ok) {
        setItems(result.proposals.filter((p) => p.status === "proposed"));
        toast.success(
          decision === "approve" ? "Knowledge approved" : "Knowledge discarded",
          { description: proposal.title },
        );
      } else {
        toast.error("The decision did not apply", {
          description: result.error ?? "unknown error",
        });
      }
    } catch (err) {
      toast.error("The decision did not apply", {
        description: err instanceof Error ? err.message : "the bridge call failed",
      });
    } finally {
      setBusy(null);
    }
  };

  if (error) {
    return (
      <section aria-label="Knowledge proposals" className="shrink-0 px-4 pt-3 sm:px-6">
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3 py-2"
        >
          <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
            Could not read pending knowledge: {error}
          </span>
          <button
            type="button"
            onClick={() => setAttempt((value) => value + 1)}
            className="inline-flex h-6 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (!items || items.length === 0) return null;

  return (
    <section aria-label="Knowledge proposals" className="shrink-0 px-4 pt-3 sm:px-6">
      <div className="rounded-xl border border-border bg-card p-3">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
            Pending knowledge
          </span>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {items.length} proposal{items.length === 1 ? "" : "s"}
          </span>
        </div>
        <ul className="mt-2 space-y-1.5">
          {items.map((proposal) => (
            <li
              key={proposal.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border/60 bg-secondary/30 px-2.5 py-2"
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                  {proposal.title}
                </span>
                <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                  {proposal.summary}
                  {proposal.sourceName ? ` · ${proposal.sourceName}` : ""} ·{" "}
                  {proposal.dataHandling === "local" ? "stayed on this machine" : "sent to the model provider"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  disabled={busy === proposal.id}
                  onClick={() => void decide(proposal, "approve")}
                  className="inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] border border-border px-2 text-[length:var(--t-11)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-50"
                >
                  <Check className="size-3" strokeWidth={2} aria-hidden />
                  Approve
                </button>
                <button
                  type="button"
                  disabled={busy === proposal.id}
                  onClick={() => void decide(proposal, "discard")}
                  className="inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] border border-border px-2 text-[length:var(--t-11)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground disabled:opacity-50"
                >
                  <X className="size-3" strokeWidth={2} aria-hidden />
                  Discard
                </button>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
