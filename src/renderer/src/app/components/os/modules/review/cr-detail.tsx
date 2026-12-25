"use client";

/* ============================================================================
   REVIEW — CR detail
   ----------------------------------------------------------------------------
   One change request, top to bottom: the header (identity, people, decision
   actions), the agent's summary in prose, the raw patch behind the change
   (unified or side-by-side, with a quiet note of reviewer context), the check
   suite, the linked session (when the CR was born from one), the diff viewer,
   and the notes thread. All state lives above this component — this file is
   pure composition.
   ========================================================================= */

import { useMemo, useState } from "react";
import { ArrowUpRight, Columns2, MessagesSquare, Rows2 } from '@/components/ui/icons';
import {
  PageBody,
  PageScroll,
  SectionHeading,
  StatusBadge,
  timeAgo,
} from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type {
  ChangeRequestStatus,
  OsAgent,
  OsChangeRequest,
  OsMember,
  OsSessionSummary,
} from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { DiffStatsBar } from "@/components/diff/diff-stats";
import { UnifiedDiff } from "@/components/diff/unified-diff";
import { SideBySideDiff } from "@/components/diff/side-by-side-diff";
import type { DiffFile, DiffLine } from "@/components/diff/diff-types";
import { CrHeader } from "./cr-header";
import { ChecksRow } from "./checks-row";
import { DiffViewer } from "./diff-viewer";
import { CommentsSection } from "./comments";
import { resolveAuthor } from "./author-avatar";
import { AgentFace } from "@/components/os/modules/session/agent-face";

/* ————————————————————————————————————————————————————————
   Linked session — the CR's birthplace, one jump away
   ———————————————————————————————————————————————————————— */

function SessionLink({ session }: { session: OsSessionSummary }) {
  const openSession = useSelfImpulse((s) => s.openSession);
  const running = session.status === "running";

  return (
    <div className="panel-surface flex flex-wrap items-center gap-3 rounded-xl p-3.5">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/60 text-muted-foreground">
        <MessagesSquare className="size-4" strokeWidth={1.7} aria-hidden />
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
          Linked session
        </p>
        <p className="mt-0.5 truncate text-[length:var(--t-13)] font-medium text-foreground">
          {session.title}
        </p>
        <p className="mt-0.5 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {session.turns} turns · updated {timeAgo(session.updatedAt)}
        </p>
      </div>

      <StatusBadge status={session.status} pulse={running} />

      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={() => openSession(session.id)}
        className="h-8 gap-1.5 px-2.5 text-[length:var(--t-12)] font-medium"
      >
        <ArrowUpRight className="size-3.5" strokeWidth={1.8} />
        Open session
      </Button>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Patch section — the raw unified diff behind the change,
   rendered with the shared diff primitives (unified or
   side-by-side) below the agent's summary. A quiet note of
   reviewer context sits above the hunks; a CR without a patch
   attached says so, calmly, and defers to the files below.
   ———————————————————————————————————————————————————————— */

/** The two ways to read a patch — one pane, or two. */
type PatchViewMode = "unified" | "split";

/** One option of the segmented control — the house pill idiom. */
function PatchViewToggle({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] px-2.5 py-1 text-[length:var(--t-12)] font-medium",
        "transition-[background-color,border-color,color,box-shadow] duration-200 ease-out active:scale-[0.97]",
        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "border border-ring/25 bg-card text-foreground shadow-sm"
          : "border border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      {icon}
      {label}
    </button>
  );
}

/** The change request's own files, in the diff viewer's line shape.
    Rook's list payload carries paths and zero-count hunks, so a file with no
    hunks still renders as an acknowledged, empty patch. */
function crDiffFiles(cr: OsChangeRequest): DiffFile[] {
  return (cr.files ?? []).map((file) => {
    const lines: DiffLine[] = [];
    for (const hunk of file.hunks ?? []) {
      lines.push({ type: "hunk", text: hunk.header });
      for (const line of hunk.lines ?? []) {
        if (line.type === "meta") continue;
        lines.push({ type: line.type, text: line.text });
      }
    }
    return {
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
      lines,
    };
  });
}

function PatchSection({ cr }: { cr: OsChangeRequest }) {
  const [mode, setMode] = useState<PatchViewMode>("unified");

  /* the patch for this CR, built from its own file list */
  const files = crDiffFiles(cr);

  /* guard: no hand-authored patch lands with this change request */
  if (files.length === 0) {
    return (
      <section aria-label="Diff" className="mt-5">
        <SectionHeading label="Diff" />
        <p className="mt-2 px-1 text-[length:var(--t-13)] text-muted-foreground">
          No patch attached — read the file list below.
        </p>
      </section>
    );
  }

  return (
    <section aria-label="Diff" className="mt-5">
      <SectionHeading label="Diff" count={`${files.length} ${files.length === 1 ? "file" : "files"}`} />

      <div className="mt-2 space-y-2.5">
        {/* ——— whole-patch stats + the segmented view toggle ——— */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <DiffStatsBar file={files} />
          <div
            role="group"
            aria-label="Diff view"
            className="flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 p-0.5"
          >
            <PatchViewToggle
              active={mode === "unified"}
              onClick={() => setMode("unified")}
              icon={<Rows2 className="size-3.5" strokeWidth={1.7} aria-hidden />}
              label="Unified"
            />
            <PatchViewToggle
              active={mode === "split"}
              onClick={() => setMode("split")}
              icon={<Columns2 className="size-3.5" strokeWidth={1.7} aria-hidden />}
              label="Side-by-side"
            />
          </div>
        </div>

        {/* ——— the hunks, one pane or two ——— */}
        <div className="space-y-3">
          {files.map((file) =>
            mode === "unified" ? (
              <UnifiedDiff key={file.path} file={file} />
            ) : (
              <SideBySideDiff key={file.path} file={file} />
            ),
          )}
        </div>
      </div>
    </section>
  );
}

/* ————————————————————————————————————————————————————————
   The detail page
   ———————————————————————————————————————————————————————— */

export function CrDetail({
  cr,
  status,
  agents,
  members,
  sessions,
  reviewAvailable,
  applyAvailable,
  pending,
  onBack,
  onApprove,
  onRequestChanges,
  onMerge,
  onAddComment,
}: {
  cr: OsChangeRequest;
  /** effective status from the backend */
  status: ChangeRequestStatus;
  agents: OsAgent[];
  members: OsMember[];
  sessions: OsSessionSummary[];
  /** Rook's review API is exposed in this build */
  reviewAvailable: boolean;
  /** Rook's apply API is exposed in this build */
  applyAvailable: boolean;
  /** which backend call is in flight */
  pending: "review" | "apply" | null;
  onBack: () => void;
  onApprove: () => void;
  onRequestChanges: () => void;
  onMerge: () => void;
  onAddComment: (body: string) => void;
}) {
  const agent = useMemo(
    () => agents.find((a) => a.id === cr.agentId),
    [agents, cr.agentId],
  );
  const reviewer = useMemo(
    () => resolveAuthor(cr.reviewerId, agents, members),
    [cr.reviewerId, agents, members],
  );
  /* the session this CR was born from — freshest match wins */
  const session = useMemo(
    () =>
      sessions
        .filter((s) => s.changeRequestId === cr.id)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null,
    [sessions, cr.id],
  );

  /* summary paragraphs — blank lines split prose, single newlines fold */
  const paragraphs = useMemo(
    () =>
      cr.summary
        .split(/\n{2,}/)
        .map((p) => p.trim().replace(/\n/g, " "))
        .filter((p) => p.length > 0),
    [cr.summary],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageScroll className="min-h-0 flex-1">
        <PageBody className="pb-12">
          <CrHeader
            cr={cr}
            status={status}
            agent={agent}
            reviewer={reviewer}
            reviewAvailable={reviewAvailable}
            applyAvailable={applyAvailable}
            pending={pending}
            onBack={onBack}
            onApprove={onApprove}
            onRequestChanges={onRequestChanges}
            onMerge={onMerge}
          />

          {/* ——— the agent's summary, in prose ——— */}
          <section aria-label="Change summary" className="mt-5">
            <div className="panel-surface rounded-xl p-4 sm:p-5">
              <div className="flex items-center gap-2">
                {agent && (
                  <AgentFace agent={agent} size={24} />
                )}
                <SectionHeading label="What & why" />
              </div>
              {paragraphs.length > 0 ? (
                <div className="mt-2.5 space-y-2.5">
                  {paragraphs.map((p, i) => (
                    <p
                      key={i}
                      className="text-[length:var(--t-13)] leading-relaxed text-foreground/90"
                    >
                      {p}
                    </p>
                  ))}
                </div>
              ) : (
                <p className="mt-2.5 text-[length:var(--t-13)] text-muted-foreground">
                  No summary provided — judge it by the diff.
                </p>
              )}
            </div>
          </section>

          {/* ——— the raw patch, rendered by the diff primitives ——— */}
          <PatchSection cr={cr} />

          {/* ——— checks ——— */}
          <section aria-label="Checks" className="mt-5">
            <SectionHeading label="Checks" count={`${cr.checks?.length ?? 0}`} />
            <div className="mt-2">
              <ChecksRow checks={cr.checks} />
            </div>
          </section>

          {/* ——— linked session ——— */}
          {session && (
            <section aria-label="Linked session" className="mt-5">
              <SessionLink session={session} />
            </section>
          )}

          {/* ——— the diff ——— */}
          <section aria-label="Changed files" className="mt-6">
            <SectionHeading
              label="Files changed"
              count={cr.files?.length ? `${cr.files.length}` : undefined}
              actions={
                <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  <span className="text-success">+{cr.additions}</span>
                  <span className="text-destructive"> −{cr.deletions}</span>
                </span>
              }
            />
            <div className="mt-2">
              <DiffViewer cr={cr} />
            </div>
          </section>

          {/* ——— the thread ——— */}
          <section aria-label="Review notes" className="mt-6">
            <CommentsSection
              comments={cr.comments}
              agents={agents}
              members={members}
              onAdd={onAddComment}
            />
          </section>
        </PageBody>
      </PageScroll>
    </div>
  );
}
