"use client";

/* ============================================================================
   PROACTIVE LOOP · COMPANY OVERVIEW
   ----------------------------------------------------------------------------
   The ready-made company as data plus its instantiation status: the charter
   the company runs itself by, the department atlas, the roster's shape, and
   the bootstrap lifecycle that hires it onto the teammate registry (and the
   dismantle that retires it). Every number here is read from the real
   template or the real bootstrap state document.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import type {
  CompanyBootstrapStatusView,
  CompanyCharterView,
  CompanyDepartmentView,
  CompanyOperatingSystemView,
  CompanyPositionView,
} from "@shared/types";
import {
  ConfirmDialog,
  InfoChip,
  PanelCard,
  PrimaryButton,
} from "./ui";

export function CompanyOverview() {
  const [charter, setCharter] = useState<CompanyCharterView | null>(null);
  const [departments, setDepartments] = useState<CompanyDepartmentView[]>([]);
  const [operating, setOperating] = useState<CompanyOperatingSystemView | null>(null);
  const [roster, setRoster] = useState<CompanyPositionView[]>([]);
  const [status, setStatus] = useState<CompanyBootstrapStatusView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const api = typeof window !== "undefined" ? window.selfimpulse?.agentSystems?.company : undefined;

  const load = useCallback(async () => {
    if (!api) return;
    try {
      const [nextCharter, nextDepartments, nextOperating, nextRoster, nextStatus] = await Promise.all([
        api.charter(),
        api.departments(),
        api.operatingSystem(),
        api.roster(),
        api.bootstrapStatus(),
      ]);
      setCharter(nextCharter);
      setDepartments(nextDepartments);
      setOperating(nextOperating);
      setRoster(nextRoster);
      setStatus(nextStatus);
    } catch (err) {
      toast.error("Could not read the company template", {
        description: err instanceof Error ? err.message : "the main process did not answer",
      });
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  const bootstrap = async () => {
    if (!api) return;
    setBusy("bootstrap");
    try {
      const result = await api.bootstrapRun();
      toast(`Company bootstrapped: ${result.seatCount} seats assigned`);
      await load();
    } catch (err) {
      toast.error("Bootstrap did not finish", {
        description: err instanceof Error ? err.message : "the bootstrapper refused",
      });
    } finally {
      setBusy(null);
    }
  };

  const dismantle = async () => {
    if (!api) return;
    setBusy("dismantle");
    try {
      const result = await api.dismantle();
      toast(`Company dismantled: ${result.retired} seats retired`);
      await load();
    } catch (err) {
      toast.error("Dismantle did not finish", {
        description: err instanceof Error ? err.message : "the bootstrapper refused",
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <PanelCard
      title="The company"
      description="The ready-made operating model: a charter with decision rights and escalation, a department atlas with KPI families, the operating reviews, and the roster of fully-specified seats. Bootstrapping hires the roster onto the teammate registry and installs its watches, goals and cadence."
    >
      {!api ? (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          The desktop bridge is unavailable here, so the company cannot be shown.
        </p>
      ) : !charter ? (
        <OsLoader label="Reading the company template" />
      ) : (
        <div className="space-y-5">
          <div>
            <p className="text-[length:var(--t-13)] leading-relaxed text-foreground/90">{charter.mission}</p>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-[length:var(--t-11)] text-muted-foreground">
              <InfoChip>digest {charter.digest}</InfoChip>
              <InfoChip>{charter.principles.length} principles</InfoChip>
              <InfoChip>{charter.decisionRights.length} decision rights</InfoChip>
              <InfoChip>{charter.escalation.length} escalation rules</InfoChip>
              <InfoChip>{charter.meetings.length} meetings</InfoChip>
            </p>
          </div>

          <div className="rounded-xl border border-border/60 bg-secondary/20 p-4">
            <p className="text-[length:var(--t-12)] font-medium text-foreground/80">Bootstrap</p>
            {status === null ? (
              <div className="mt-1">
                <OsLoader label="Reading the state document" />
              </div>
            ) : (
              <>
                <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">
                  {status.bootstrapped
                    ? `Instantiated ${status.bootstrappedAt ? new Date(status.bootstrappedAt).toLocaleString() : ""} · ${status.seatCount} seats assigned`
                    : status.seatCount > 0
                      ? `Partial run: ${status.seatCount} seats assigned, not finished (resumable).`
                      : "Not instantiated yet."}
                  {status.charterDigest !== status.currentCharterDigest &&
                    status.charterDigest !== "none" && (
                      <span className="text-destructive">
                        {" "}
                        The charter changed since the last bootstrap (template drift) — dismantle and re-bootstrap to pick it up.
                      </span>
                    )}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <PrimaryButton disabled={busy !== null} onClick={() => void bootstrap()}>
                    {status.seatCount > 0 && !status.bootstrapped ? "Resume bootstrap" : "Bootstrap company"}
                  </PrimaryButton>
                  {status.seatCount > 0 && (
                    <ConfirmDialog
                      trigger={
                        <button
                          type="button"
                          disabled={busy !== null}
                          className="h-8 rounded-[var(--shape-control)] border border-destructive/40 px-3.5 text-[length:var(--t-13)] font-medium text-destructive transition-colors hover:bg-destructive/10"
                        >
                          Dismantle
                        </button>
                      }
                      title="Dismantle the company?"
                      description="Every assigned seat is terminated (leaves first) and the assignment map is cleared. This is the nuclear option and cannot be undone from here."
                      confirmLabel="Dismantle"
                      onConfirm={() => void dismantle()}
                    />
                  )}
                </div>
              </>
            )}
          </div>

          <div>
            <p className="text-[length:var(--t-12)] font-medium text-foreground/80">Departments</p>
            <ul className="mt-2 space-y-1.5">
              {departments.map((department) => (
                <li key={department.id} className="rounded-lg border border-border/60 px-3 py-2">
                  <p className="flex flex-wrap items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
                    {department.name}
                    <InfoChip>led by {department.ledBy}</InfoChip>
                    <InfoChip>{roster.filter((seat) => seat.departmentId === department.id).length} seats</InfoChip>
                  </p>
                  <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                    {department.mandate}
                  </p>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <p className="text-[length:var(--t-12)] font-medium text-foreground/80">
              Roster · {roster.length} seats
            </p>
            <ul className="mt-2 space-y-1">
              {roster.map((seat) => (
                <li key={seat.slug} className="rounded-lg border border-border/40 px-3 py-1.5">
                  <button
                    type="button"
                    onClick={() => setExpanded(expanded === seat.slug ? null : seat.slug)}
                    aria-expanded={expanded === seat.slug}
                    className="flex w-full items-center gap-2 text-left"
                  >
                    <span className="min-w-0 flex-1 truncate text-[length:var(--t-13)] text-foreground">
                      {seat.title}
                    </span>
                    <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {seat.slug}
                    </span>
                  </button>
                  {expanded === seat.slug && (
                    <div className="mt-1.5 space-y-1 border-t border-border/40 pt-1.5">
                      <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                        {seat.mandate}
                      </p>
                      <p className="text-[length:var(--t-11)] text-muted-foreground">
                        reports to {seat.reportsTo ?? "nobody (root)"} · {seat.responsibilities.length}
                        {" "}responsibilities · {seat.watches.length} watches · envelope $
                        {(seat.monthlyBudgetMicros / 1_000_000).toFixed(2)}/mo
                      </p>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </div>

          {operating && (
            <div>
              <p className="text-[length:var(--t-12)] font-medium text-foreground/80">Operating system</p>
              <ul className="mt-2 space-y-1">
                {operating.reviews.map((review) => (
                  <li key={`${review.cadence}:${review.departmentId}`} className="text-[length:var(--t-12)] text-muted-foreground">
                    <span className="text-foreground/85">{review.cadence.replace(/_/g, " ")}</span> · chaired by{" "}
                    {review.chairSlug} · {review.attendeeSlugs.length} attendees
                  </li>
                ))}
                <li className="text-[length:var(--t-12)] text-muted-foreground">
                  <span className="text-foreground/85">daily standup</span> · chaired by {operating.standup.chairSlug} ·{" "}
                  {operating.standup.secondsPerSpeaker}s per speaker
                </li>
                <li className="text-[length:var(--t-12)] text-muted-foreground">
                  <span className="text-foreground/85">monthly board pack</span> · {operating.boardPack.sections.length} sections
                </li>
              </ul>
            </div>
          )}
        </div>
      )}
    </PanelCard>
  );
}
