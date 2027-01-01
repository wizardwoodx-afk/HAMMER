"use client";

/* ============================================================================
   INBOX · DECISIONS (HARMONIA)
   ----------------------------------------------------------------------------
   Executive decision cards drafted by background agents. Pending cards take
   an optional comment plus Accept or Reject. A compact form lets the person
   stage a card by hand when no agent has produced one yet.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type {
  HarmoniaDecisionCard,
  HarmoniaDecisionInput,
  HarmoniaDecisionKind,
  HarmoniaDecisionStatus,
} from "@shared/types";
import { OsLoader } from "@/components/loaders";
import { RefreshCw } from "@/components/ui/icons";
import {
  FieldLabel,
  InfoChip,
  PanelCard,
  PrimaryButton,
  QuietButton,
  TextInput,
  ToggleChip,
} from "../proactive/ui";

type StatusFilter = "pending" | "all";

const KINDS: HarmoniaDecisionKind[] = ["review", "patch", "action", "insight"];

interface Draft {
  title: string;
  summary: string;
  suggestedAction: string;
  kind: HarmoniaDecisionKind;
}

const EMPTY_DRAFT: Draft = { title: "", summary: "", suggestedAction: "", kind: "review" };

export function HarmoniaDecisionsPanel() {
  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const available =
    typeof api?.harmoniaList === "function" &&
    typeof api?.harmoniaDecide === "function" &&
    typeof api?.harmoniaCreate === "function";

  const [filter, setFilter] = useState<StatusFilter>("pending");
  const [cards, setCards] = useState<HarmoniaDecisionCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);

  const load = useCallback(async () => {
    if (!available || !api) return;
    setError(null);
    try {
      const status: HarmoniaDecisionStatus | undefined = filter === "all" ? undefined : "pending";
      setCards((await api.harmoniaList(status)) ?? []);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "the decision feed did not answer");
    }
  }, [api, available, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const decide = async (card: HarmoniaDecisionCard, decision: "accept" | "reject") => {
    if (!available || !api) return;
    setBusy(`${card.cardId}:${decision}`);
    setError(null);
    const comment = (comments[card.cardId] ?? "").trim();
    try {
      await api.harmoniaDecide({
        cardId: card.cardId,
        decision,
        ...(comment ? { comment } : {}),
      });
      toast(decision === "accept" ? "Accepted" : "Rejected");
      setComments((prev) => {
        const next = { ...prev };
        delete next[card.cardId];
        return next;
      });
      await load();
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "the decision feed did not answer";
      setError(message);
      toast.error("That decision did not take", { description: message });
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!available || !api) return;
    if (!draft.title.trim() || !draft.summary.trim() || !draft.suggestedAction.trim()) return;
    setBusy("create");
    setError(null);
    const input: HarmoniaDecisionInput = {
      agentId: "operator",
      agentName: "Operator",
      title: draft.title,
      summary: draft.summary,
      kind: draft.kind,
      suggestedAction: draft.suggestedAction,
    };
    try {
      await api.harmoniaCreate(input);
      setDraft(EMPTY_DRAFT);
      setComposing(false);
      toast("Decision card staged");
      await load();
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "the card was not saved";
      setError(message);
      toast.error("That card was not created", { description: message });
    } finally {
      setBusy(null);
    }
  };

  const canCreate =
    draft.title.trim() !== "" && draft.summary.trim() !== "" && draft.suggestedAction.trim() !== "";

  return (
    <PanelCard
      title="Decisions"
      description="Decision cards from background agents. Accepting records your verdict; rejecting retires the proposal. Comments are optional."
      actions={
        <div className="flex items-center gap-1.5">
          <QuietButton
            disabled={!available || busy !== null}
            onClick={() => void load()}
            aria-label="Refresh decision cards"
          >
            <RefreshCw className="size-3.5" aria-hidden />
            Refresh
          </QuietButton>
          <QuietButton
            disabled={!available || busy !== null}
            onClick={() => setComposing((open) => !open)}
            aria-expanded={composing}
          >
            {composing ? "Close" : "New card"}
          </QuietButton>
        </div>
      }
    >
      {!available ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so decision cards cannot be read.
        </p>
      ) : (
        <div className="space-y-4">
          {composing && (
            <div className="space-y-3 rounded-xl border border-border/60 bg-secondary/20 p-3.5">
              <div>
                <FieldLabel htmlFor="harmonia-title">Title</FieldLabel>
                <TextInput
                  id="harmonia-title"
                  value={draft.title}
                  onChange={(event) => setDraft((d) => ({ ...d, title: event.target.value }))}
                  placeholder="What is being decided"
                />
              </div>
              <div>
                <FieldLabel htmlFor="harmonia-summary">Summary</FieldLabel>
                <TextInput
                  id="harmonia-summary"
                  value={draft.summary}
                  onChange={(event) => setDraft((d) => ({ ...d, summary: event.target.value }))}
                  placeholder="Context and evidence"
                />
              </div>
              <div>
                <FieldLabel htmlFor="harmonia-action">Suggested action</FieldLabel>
                <TextInput
                  id="harmonia-action"
                  value={draft.suggestedAction}
                  onChange={(event) => setDraft((d) => ({ ...d, suggestedAction: event.target.value }))}
                  placeholder="What accepting should do"
                />
              </div>
              <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Card kind">
                {KINDS.map((kind) => (
                  <ToggleChip
                    key={kind}
                    label={kind}
                    active={draft.kind === kind}
                    onClick={() => setDraft((d) => ({ ...d, kind }))}
                  />
                ))}
              </div>
              <PrimaryButton disabled={busy !== null || !canCreate} onClick={() => void create()}>
                {busy === "create" ? "Staging" : "Stage card"}
              </PrimaryButton>
            </div>
          )}

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter decision cards">
            <ToggleChip label="Pending" active={filter === "pending"} onClick={() => setFilter("pending")} />
            <ToggleChip label="All" active={filter === "all"} onClick={() => setFilter("all")} />
          </div>

          {error && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2"
            >
              <span className="min-w-0 flex-1 text-[length:var(--t-11)] text-destructive">{error}</span>
              <QuietButton onClick={() => void load()}>Retry</QuietButton>
            </div>
          )}

          {cards === null && error === null ? (
            <OsLoader label="Reading decision cards" />
          ) : cards !== null && cards.length === 0 ? (
            <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {filter === "pending"
                ? "No decisions are waiting. Background agents will stage a card here when work is ready for review."
                : "No decision cards have been recorded yet."}
            </p>
          ) : cards !== null ? (
            <ul className="space-y-3">
              {cards.map((card) => {
                const commentId = `harmonia-comment-${card.cardId}`;
                return (
                  <li
                    key={card.cardId}
                    className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <h4 className="text-[length:var(--t-13)] font-medium text-foreground">
                          {card.title}
                        </h4>
                        <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                          {card.agentName} · {new Date(card.timestamp).toLocaleString()}
                        </p>
                      </div>
                      <span className="flex flex-wrap gap-1.5">
                        <InfoChip>{card.kind}</InfoChip>
                        <InfoChip>{card.status}</InfoChip>
                      </span>
                    </div>
                    <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                      {card.summary}
                    </p>
                    <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                      {card.suggestedAction}
                    </p>
                    {card.diff && (
                      <pre className="mt-2 max-h-40 overflow-auto rounded-lg border border-border/60 bg-background/60 p-2 font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {card.diff}
                      </pre>
                    )}
                    {card.status === "pending" && (
                      <div className="mt-3 space-y-2">
                        <div>
                          <FieldLabel htmlFor={commentId} hint="optional">
                            Comment
                          </FieldLabel>
                          <TextInput
                            id={commentId}
                            value={comments[card.cardId] ?? ""}
                            onChange={(event) =>
                              setComments((prev) => ({ ...prev, [card.cardId]: event.target.value }))
                            }
                            placeholder="Why, or what to change"
                          />
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <PrimaryButton
                            disabled={busy !== null}
                            onClick={() => void decide(card, "accept")}
                            aria-label={`Accept ${card.title}`}
                          >
                            {busy === `${card.cardId}:accept` ? "Accepting" : "Accept"}
                          </PrimaryButton>
                          <QuietButton
                            disabled={busy !== null}
                            onClick={() => void decide(card, "reject")}
                            aria-label={`Reject ${card.title}`}
                            className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          >
                            {busy === `${card.cardId}:reject` ? "Rejecting" : "Reject"}
                          </QuietButton>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      )}
    </PanelCard>
  );
}
