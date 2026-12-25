"use client";

/* ============================================================================
   INBOX · BRIEF & TRIAGE (PROMEY)
   ----------------------------------------------------------------------------
   The morning brief, the triage stream and the approval queue. Each read is
   settled on its own so one failing bridge slice never blanks the others;
   the panel says which slice failed and keeps the last good result on screen.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type {
  BriefApprovalItem,
  BriefDecision,
  BriefReport,
  BriefStatus,
  BriefTriageInput,
  BriefTriageItem,
} from "@shared/types";
import { OsLoader } from "@/components/loaders";
import { RefreshCw, Sparkles } from "@/components/ui/icons";
import {
  FieldLabel,
  InfoChip,
  PanelCard,
  PrimaryButton,
  QuietButton,
  TextInput,
} from "../proactive/ui";

interface Slice<T> {
  data: T | null;
  error: string | null;
}

interface TriageDraft {
  source: BriefTriageItem["source"];
  title: string;
  content: string;
  urgency: BriefTriageItem["urgency"];
  category: BriefTriageItem["category"];
}

const SOURCES: BriefTriageItem["source"][] = [
  "workspace",
  "git",
  "communications",
  "calendar",
  "system",
  "custom",
];
const URGENCIES: BriefTriageItem["urgency"][] = ["critical", "high", "normal", "low"];
const CATEGORIES: BriefTriageItem["category"][] = [
  "action_required",
  "review_needed",
  "informational",
  "background_work",
];

const EMPTY_TRIAGE_DRAFT: TriageDraft = {
  source: "workspace",
  title: "",
  content: "",
  urgency: "normal",
  category: "action_required",
};

const SELECT_CLASS =
  "h-9 w-full rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3 text-[length:var(--t-13)] text-foreground transition-[border-color,background-color] duration-150 ease-out hover:border-foreground/20 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50";

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function PromeyBriefPanel() {
  const api = typeof window !== "undefined" ? window.selfimpulse : undefined;
  const available =
    typeof api?.promeyStatus === "function" &&
    typeof api?.promeyGenerateBrief === "function" &&
    typeof api?.promeyListTriage === "function" &&
    typeof api?.promeyResolveTriage === "function" &&
    typeof api?.promeyListApprovals === "function" &&
    typeof api?.promeySubmitApproval === "function";

  const [status, setStatus] = useState<Slice<BriefStatus>>({ data: null, error: null });
  const [triage, setTriage] = useState<Slice<BriefTriageItem[]>>({ data: null, error: null });
  const [approvals, setApprovals] = useState<Slice<BriefApprovalItem[]>>({ data: null, error: null });
  const [brief, setBrief] = useState<BriefReport | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const ingestAvailable = typeof api?.promeyIngestTriage === "function";
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState<TriageDraft>(EMPTY_TRIAGE_DRAFT);
  const [ingestError, setIngestError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!available || !api) return;
    const [statusRes, triageRes, approvalsRes] = await Promise.allSettled([
      api.promeyStatus(),
      api.promeyListTriage(),
      api.promeyListApprovals(),
    ]);
    if (statusRes.status === "fulfilled") {
      setStatus({ data: statusRes.value, error: null });
      if (statusRes.value?.latestBrief) setBrief((current) => current ?? statusRes.value.latestBrief);
    } else {
      setStatus((prev) => ({ ...prev, error: messageOf(statusRes.reason, "the brief status did not answer") }));
    }
    if (triageRes.status === "fulfilled") {
      setTriage({ data: triageRes.value ?? [], error: null });
    } else {
      setTriage((prev) => ({ ...prev, error: messageOf(triageRes.reason, "the triage list did not answer") }));
    }
    if (approvalsRes.status === "fulfilled") {
      setApprovals({ data: approvalsRes.value ?? [], error: null });
    } else {
      setApprovals((prev) => ({
        ...prev,
        error: messageOf(approvalsRes.reason, "the approval queue did not answer"),
      }));
    }
    setLoaded(true);
  }, [api, available]);

  useEffect(() => {
    void load();
  }, [load]);

  const generateBrief = async () => {
    if (!available || !api) return;
    setBusy("brief");
    try {
      const report = await api.promeyGenerateBrief();
      setBrief(report);
      toast("Brief generated");
      await load();
    } catch (err) {
      const message = messageOf(err, "the brief was not generated");
      toast.error("The brief did not generate", { description: message });
      setStatus((prev) => ({ ...prev, error: message }));
    } finally {
      setBusy(null);
    }
  };

  const resolveTriage = async (item: BriefTriageItem) => {
    if (!available || !api) return;
    setBusy(`triage:${item.id}`);
    try {
      const ok = await api.promeyResolveTriage(item.id);
      if (!ok) throw new Error("the item was not found");
      toast("Triage item resolved");
      await load();
    } catch (err) {
      const message = messageOf(err, "the triage item did not resolve");
      toast.error("That item did not resolve", { description: message });
      setTriage((prev) => ({ ...prev, error: message }));
    } finally {
      setBusy(null);
    }
  };

  const ingestTriage = async () => {
    if (!ingestAvailable || !api || typeof api.promeyIngestTriage !== "function") return;
    const title = draft.title.trim();
    const content = draft.content.trim();
    if (!title || !content) return;
    setBusy("ingest");
    setIngestError(null);
    const input: BriefTriageInput = {
      source: draft.source,
      title,
      content,
      urgency: draft.urgency,
      category: draft.category,
    };
    try {
      await api.promeyIngestTriage(input);
      toast("Triage item added");
      setDraft(EMPTY_TRIAGE_DRAFT);
      setComposing(false);
      await load();
    } catch (err) {
      const message = messageOf(err, "the triage item was not added");
      setIngestError(message);
      toast.error("That item was not added", { description: message });
    } finally {
      setBusy(null);
    }
  };

  const submitApproval = async (item: BriefApprovalItem, decision: BriefDecision) => {
    if (!available || !api) return;
    setBusy(`approval:${item.id}`);
    try {
      const result = await api.promeySubmitApproval(item.id, decision);
      if (!result?.success) throw new Error(result?.error || "the approval was not recorded");
      toast(decision === "refused" ? "Refused" : "Approved");
      await load();
    } catch (err) {
      const message = messageOf(err, "the approval did not record");
      toast.error("That approval did not record", { description: message });
      setApprovals((prev) => ({ ...prev, error: message }));
    } finally {
      setBusy(null);
    }
  };

  const sliceError = status.error || triage.error || approvals.error;
  const anythingLoaded = status.data !== null || triage.data !== null || approvals.data !== null;

  return (
    <PanelCard
      title="Brief and triage"
      description="Promey reads the triage stream and approval queue into a morning brief. Resolving an item settles it; each approval takes one decision."
      actions={
        <div className="flex items-center gap-1.5">
          <QuietButton
            disabled={!available || busy !== null}
            onClick={() => void load()}
            aria-label="Refresh brief and triage"
          >
            <RefreshCw className="size-3.5" aria-hidden />
            Refresh
          </QuietButton>
          {available && ingestAvailable && (
            <QuietButton
              disabled={busy !== null}
              onClick={() => {
                setComposing((open) => !open);
                setIngestError(null);
              }}
              aria-expanded={composing}
            >
              {composing ? "Close" : "Add item"}
            </QuietButton>
          )}
        </div>
      }
    >
      {!available ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so the brief, triage and approvals cannot be read.
        </p>
      ) : (
        <div className="space-y-5">
          {!loaded ? (
            <OsLoader label="Reading the brief" />
          ) : (
            <>
              {sliceError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2"
                >
                  <span className="min-w-0 flex-1 text-[length:var(--t-11)] text-destructive">
                    Part of this read failed: {sliceError}
                  </span>
                  <QuietButton onClick={() => void load()}>Retry</QuietButton>
                </div>
              )}

              {/* ——— status + brief ——— */}
              <section aria-label="Morning brief" className="space-y-3">
                {status.data && (
                  <div className="flex flex-wrap gap-1.5">
                    <InfoChip>{status.data.ready ? "Ready" : "Not ready"}</InfoChip>
                    <InfoChip>{status.data.triage.pendingActionCount} need action</InfoChip>
                    <InfoChip>{status.data.triage.criticalCount} critical</InfoChip>
                    <InfoChip>{status.data.approvals.pendingCount} approvals pending</InfoChip>
                    <InfoChip>{status.data.privacy.totalLeaksPrevented} leaks prevented</InfoChip>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <PrimaryButton
                    icon={Sparkles}
                    disabled={busy !== null}
                    onClick={() => void generateBrief()}
                  >
                    {busy === "brief" ? "Generating" : "Generate brief"}
                  </PrimaryButton>
                </div>
                {brief ? (
                  <div className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3">
                    <h4 className="text-[length:var(--t-13)] font-medium text-foreground">
                      {brief.headline}
                    </h4>
                    <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                      {brief.date} · generated {new Date(brief.generatedAt).toLocaleString()}
                    </p>
                    <p className="mt-2 whitespace-pre-wrap text-[length:var(--t-12)] leading-relaxed text-foreground/85">
                      {brief.summaryMarkdown}
                    </p>
                    {brief.highPriorityItems.length > 0 && (
                      <ul className="mt-2 list-disc space-y-0.5 pl-4 text-[length:var(--t-12)] text-muted-foreground">
                        {brief.highPriorityItems.map((item) => (
                          <li key={item.id}>{item.title}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    No brief has been generated yet.
                  </p>
                )}
              </section>

              {/* ——— triage ——— */}
              <section aria-label="Triage" className="space-y-2">
                <h4 className="text-[length:var(--t-12)] font-medium text-foreground/80">Triage</h4>
                {composing && ingestAvailable && (
                  <div className="space-y-3 rounded-xl border border-border/60 bg-secondary/20 p-3.5">
                    <div>
                      <FieldLabel htmlFor="promey-triage-title">Title</FieldLabel>
                      <TextInput
                        id="promey-triage-title"
                        value={draft.title}
                        onChange={(event) =>
                          setDraft((d) => ({ ...d, title: event.target.value }))
                        }
                        placeholder="What needs attention"
                      />
                    </div>
                    <div>
                      <FieldLabel htmlFor="promey-triage-content">Details</FieldLabel>
                      <textarea
                        id="promey-triage-content"
                        value={draft.content}
                        onChange={(event) =>
                          setDraft((d) => ({ ...d, content: event.target.value }))
                        }
                        placeholder="Context to put in the triage stream"
                        rows={3}
                        className="w-full resize-y rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3.5 py-2 text-[length:var(--t-13)] text-foreground transition-[border-color,background-color] duration-150 ease-out placeholder:text-muted-foreground hover:border-foreground/20 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-3">
                      <div>
                        <FieldLabel htmlFor="promey-triage-source">Source</FieldLabel>
                        <select
                          id="promey-triage-source"
                          value={draft.source}
                          onChange={(event) =>
                            setDraft((d) => ({
                              ...d,
                              source: event.target.value as BriefTriageItem["source"],
                            }))
                          }
                          className={SELECT_CLASS}
                        >
                          {SOURCES.map((source) => (
                            <option key={source} value={source}>
                              {source}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <FieldLabel htmlFor="promey-triage-urgency">Urgency</FieldLabel>
                        <select
                          id="promey-triage-urgency"
                          value={draft.urgency}
                          onChange={(event) =>
                            setDraft((d) => ({
                              ...d,
                              urgency: event.target.value as BriefTriageItem["urgency"],
                            }))
                          }
                          className={SELECT_CLASS}
                        >
                          {URGENCIES.map((urgency) => (
                            <option key={urgency} value={urgency}>
                              {urgency}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <FieldLabel htmlFor="promey-triage-category">Category</FieldLabel>
                        <select
                          id="promey-triage-category"
                          value={draft.category}
                          onChange={(event) =>
                            setDraft((d) => ({
                              ...d,
                              category: event.target.value as BriefTriageItem["category"],
                            }))
                          }
                          className={SELECT_CLASS}
                        >
                          {CATEGORIES.map((category) => (
                            <option key={category} value={category}>
                              {category.replace(/_/g, " ")}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                    {ingestError && (
                      <p role="alert" className="text-[length:var(--t-11)] text-destructive">
                        {ingestError}
                      </p>
                    )}
                    <PrimaryButton
                      disabled={
                        busy !== null || draft.title.trim() === "" || draft.content.trim() === ""
                      }
                      onClick={() => void ingestTriage()}
                    >
                      {busy === "ingest" ? "Adding" : "Add triage item"}
                    </PrimaryButton>
                  </div>
                )}
                {!ingestAvailable && (
                  <p className="text-[length:var(--t-11)] text-muted-foreground">
                    Adding triage items is unavailable on this bridge.
                  </p>
                )}
                {triage.data === null ? (
                  <p className="text-[length:var(--t-12)] text-muted-foreground">
                    {anythingLoaded ? "The triage list could not be read." : "No triage read."}
                  </p>
                ) : triage.data.length === 0 ? (
                  <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    The triage stream is empty.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {triage.data.map((item) => {
                      const open = item.status === "unread" || item.status === "action_required";
                      return (
                        <li
                          key={item.id}
                          className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <h5 className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
                              {item.title}
                            </h5>
                            <span className="flex flex-wrap gap-1.5">
                              <InfoChip>{item.urgency}</InfoChip>
                              <InfoChip>{item.category.replace(/_/g, " ")}</InfoChip>
                              <InfoChip>{item.status.replace(/_/g, " ")}</InfoChip>
                            </span>
                          </div>
                          <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                            {item.content}
                          </p>
                          {item.suggestedAction && (
                            <p className="mt-1 text-[length:var(--t-12)] text-foreground/80">
                              {item.suggestedAction}
                            </p>
                          )}
                          {open && (
                            <div className="mt-2.5">
                              <QuietButton
                                disabled={busy !== null}
                                onClick={() => void resolveTriage(item)}
                                aria-label={`Resolve ${item.title}`}
                              >
                                {busy === `triage:${item.id}` ? "Resolving" : "Resolve"}
                              </QuietButton>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* ——— approvals ——— */}
              <section aria-label="Approvals" className="space-y-2">
                <h4 className="text-[length:var(--t-12)] font-medium text-foreground/80">Approvals</h4>
                {approvals.data === null ? (
                  <p className="text-[length:var(--t-12)] text-muted-foreground">
                    {anythingLoaded ? "The approval queue could not be read." : "No approval read."}
                  </p>
                ) : approvals.data.length === 0 ? (
                  <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    No approvals are waiting.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {approvals.data.map((item) => (
                      <li
                        key={item.id}
                        className="rounded-xl border border-border/60 bg-secondary/20 px-3.5 py-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <h5 className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
                            {item.title}
                          </h5>
                          <span className="flex flex-wrap gap-1.5">
                            <InfoChip>{item.consequenceLevel}</InfoChip>
                            <InfoChip>{item.status.replace(/_/g, " ")}</InfoChip>
                          </span>
                        </div>
                        <p className="mt-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                          {item.description}
                        </p>
                        <p className="mt-1 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                          {item.actionType} · {item.targetResource}
                        </p>
                        {item.status === "pending" && (
                          <div className="mt-2.5 flex flex-wrap gap-2">
                            <PrimaryButton
                              disabled={busy !== null}
                              onClick={() => void submitApproval(item, "allow_once")}
                              aria-label={`Allow once: ${item.title}`}
                            >
                              {busy === `approval:${item.id}` ? "Recording" : "Allow once"}
                            </PrimaryButton>
                            <QuietButton
                              disabled={busy !== null}
                              onClick={() => void submitApproval(item, "always_allowed")}
                              aria-label={`Always allow: ${item.title}`}
                            >
                              Always allow
                            </QuietButton>
                            <QuietButton
                              disabled={busy !== null}
                              onClick={() => void submitApproval(item, "refused")}
                              aria-label={`Refuse: ${item.title}`}
                              className="border-destructive/30 text-destructive hover:bg-destructive/10 hover:text-destructive"
                            >
                              Refuse
                            </QuietButton>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
        </div>
      )}
    </PanelCard>
  );
}
