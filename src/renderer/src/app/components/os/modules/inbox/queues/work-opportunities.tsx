"use client";

/* ============================================================================
   INBOX · WORK OPPORTUNITIES
   ----------------------------------------------------------------------------
   Work Discovery cards read from the real bridge. Scan asks for a granted
   folder (the main process refuses an implicit root), Approve turns a card
   into a task, Dismiss retires it; the list reloads after each decision.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { OsLoader } from "@/components/loaders";
import { FolderSearch, RefreshCw } from "@/components/ui/icons";
import {
  FieldLabel,
  InfoChip,
  PanelCard,
  PrimaryButton,
  QuietButton,
  TextInput,
  ToggleChip,
} from "../proactive/ui";

export type WorkCardStatus = "pending" | "approved" | "dismissed";

export interface WorkDiscoveryCard {
  id: string;
  title: string;
  summary: string;
  urgency: "critical" | "high" | "medium" | "low";
  cognitiveBandwidth: string;
  evidence: string[];
  suggestedPlan: string[];
  workspacePath?: string;
  status: WorkCardStatus;
  createdAt: string;
  decidedAt?: string;
  taskId?: string;
}

type Filter = WorkCardStatus | "all";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "pending", label: "Pending" },
  { value: "approved", label: "Approved" },
  { value: "dismissed", label: "Dismissed" },
  { value: "all", label: "All" },
];

export function WorkOpportunitiesPanel() {
  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const available =
    typeof api?.workDiscoveryList === "function" &&
    typeof api?.workDiscoveryDecide === "function" &&
    typeof api?.workDiscoveryScan === "function";

  const [filter, setFilter] = useState<Filter>("pending");
  const [cards, setCards] = useState<WorkDiscoveryCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [targetPath, setTargetPath] = useState("");

  const load = useCallback(async () => {
    if (!available || !api) return;
    setError(null);
    try {
      const result = await api.workDiscoveryList(filter === "all" ? undefined : filter);
      setCards((result ?? []) as WorkDiscoveryCard[]);
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "the discovery service did not answer");
    }
  }, [api, available, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const scan = async () => {
    if (!available || !api) return;
    const path = targetPath.trim();
    if (path === "") return;
    setBusy("scan");
    setError(null);
    try {
      await api.workDiscoveryScan(path);
      toast("Scan finished");
      await load();
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "the scan did not run";
      setError(message);
      toast.error("That scan did not run", { description: message });
    } finally {
      setBusy(null);
    }
  };

  const decide = async (card: WorkDiscoveryCard, decision: "approved" | "dismissed") => {
    if (!available || !api) return;
    setBusy(`${card.id}:${decision}`);
    setError(null);
    try {
      await api.workDiscoveryDecide(card.id, decision);
      toast(decision === "approved" ? "Approved" : "Dismissed");
      await load();
    } catch (err) {
      const message = err instanceof Error && err.message ? err.message : "the service did not answer";
      setError(message);
      toast.error("That decision did not take", { description: message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="Work opportunities"
      description="Work Discovery reads a granted folder for open items and raises evidence-backed cards. Approving a card starts a task with the suggested plan; dismissing retires it."
      actions={
        <QuietButton
          disabled={!available || busy !== null}
          onClick={() => void load()}
          aria-label="Refresh work opportunities"
        >
          <RefreshCw className="size-3.5" aria-hidden />
          Refresh
        </QuietButton>
      }
    >
      {!available ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so work opportunities cannot be read.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-56 flex-1">
              <FieldLabel htmlFor="work-discovery-path" hint="inside a granted folder">
                Folder to scan
              </FieldLabel>
              <TextInput
                id="work-discovery-path"
                value={targetPath}
                onChange={(event) => setTargetPath(event.target.value)}
                placeholder="C:\path\to\project"
                aria-label="Folder to scan"
              />
            </div>
            <PrimaryButton
              icon={FolderSearch}
              disabled={busy !== null || targetPath.trim() === ""}
              onClick={() => void scan()}
            >
              {busy === "scan" ? "Scanning" : "Scan"}
            </PrimaryButton>
          </div>

          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter work opportunities">
            {FILTERS.map((option) => (
              <ToggleChip
                key={option.value}
                label={option.label}
                active={filter === option.value}
                onClick={() => setFilter(option.value)}
              />
            ))}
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
            <OsLoader label="Reading work opportunities" />
          ) : cards !== null && cards.length === 0 ? (
            <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {filter === "pending"
                ? "No pending opportunities. Scan a granted folder to look for open items."
                : "No cards match this filter."}
            </p>
          ) : cards !== null ? (
            <ul className="space-y-3">
              {cards.map((card) => {
                const deciding = busy === `${card.id}:approved` || busy === `${card.id}:dismissed`;
                return (
                  <li
                    key={card.id}
                    className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <h4 className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
                        {card.title}
                      </h4>
                      <span className="flex flex-wrap gap-1.5">
                        <InfoChip>{card.urgency}</InfoChip>
                        <InfoChip>{card.cognitiveBandwidth}</InfoChip>
                        <InfoChip>{card.status}</InfoChip>
                      </span>
                    </div>
                    <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                      {card.summary}
                    </p>
                    {card.evidence.length > 0 && (
                      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[length:var(--t-11)] text-muted-foreground">
                        {card.evidence.map((line, index) => (
                          <li key={index} className="break-words font-mono">
                            {line}
                          </li>
                        ))}
                      </ul>
                    )}
                    {card.suggestedPlan.length > 0 && (
                      <ol className="mt-2 list-decimal space-y-0.5 pl-4 text-[length:var(--t-11)] text-muted-foreground">
                        {card.suggestedPlan.map((step, index) => (
                          <li key={index}>{step}</li>
                        ))}
                      </ol>
                    )}
                    {card.workspacePath && (
                      <p className="mt-2 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {card.workspacePath}
                      </p>
                    )}
                    {card.status === "pending" && (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <PrimaryButton
                          icon={FolderSearch}
                          disabled={busy !== null}
                          onClick={() => void decide(card, "approved")}
                          aria-label={`Approve ${card.title}`}
                        >
                          {busy === `${card.id}:approved` ? "Approving" : "Approve"}
                        </PrimaryButton>
                        <QuietButton
                          disabled={busy !== null}
                          onClick={() => void decide(card, "dismissed")}
                          aria-label={`Dismiss ${card.title}`}
                          className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                        >
                          {busy === `${card.id}:dismissed` ? "Dismissing" : "Dismiss"}
                        </QuietButton>
                        {deciding && <span className="sr-only">Working</span>}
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
