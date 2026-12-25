"use client";

/* ============================================================================
   SESSION INSPECTOR — review pane (in-session diff)
   ----------------------------------------------------------------------------
   Ported pattern from the archived SelfImpulse v1.0.0 frontend
   (archive-selfimpulse-v1/selfimpulse/src/renderer/src/selfimpulse/):
   the workbench DiffGutter (unified hunks, old/new gutters, +/- counts in
   the file header) and SkeletonDiffReview (gutter-first skeleton rows
   while the diff computes). Neither is copied verbatim: our own
   modules/review DiffLines already renders unified hunks with computed
   line numbers from theme tokens, so this pane reuses it and adds only
   what the archive had that we lacked — every changed file stacked in one
   continuous scroll, a scope header ("Last turn +N −M") with a scope
   dropdown, and a delayed labelled status while the trail loads. The pure
   derivations live in review-pane-data.ts (see its header for why).

   Data, honestly scoped to what the bridge actually exposes today:
   · the file list + per-step scope come from the snapshot trail
     (`listChanges` → SnapshotEntry[], stepId = the mutating tool call);
   · a NEW file's lines are real: the trail recorded it as `missing`
     (nothing there before), so the current content — read back through
     the contained `readWorkspaceFile` door and hash-checked against the
     captured `after` when the platform exposes SHA-256 — is the diff;
   · a MODIFIED file's before-text is NOT exposed (the trail stores
     content hashes, not bytes), so this pane never invents removed
     lines: it labels the current content as a preview and says why no
     diff is claimed. Counts stay unknown (null) instead of showing 0.
   ========================================================================= */

import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { FileDiff, Redo2, Undo2 } from "@/components/ui/icons";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type {
  ChangeRequestFile,
  DiffFileStatus,
} from "@/lib/types/selfimpulse";
import type { RevertOutcome, SnapshotEntry } from "@shared/types";
import { DiffLines } from "../../../review/diff-lines";
import {
  FILE_STATUS_LABEL,
  FILE_STATUS_LETTER,
  truncateMiddle,
} from "../../../review/diff-utils";
import type { LiveTurn } from "../../use-live-session";
import {
  lastTurnChangedPaths,
  scopeReviewEntries,
  sha256Hex,
  toReviewFile,
  type LoadedContent,
  type ReviewFileView,
  type ReviewScope,
} from "./review-pane-data";

export {
  lastTurnChangedPaths,
  scopeReviewEntries,
  toReviewFile,
  wholeFileHunks,
  type ReviewFileView,
  type ReviewScope,
} from "./review-pane-data";

/* ————————————————————————————————————————————————————————
   Loading — one calm labelled status, never a placeholder shape
   ———————————————————————————————————————————————————————— */

function DiffLoading() {
  return (
    <div className="min-h-24 p-3">
      <PageSkeleton kind="lines" label="Loading file changes" />
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Undo / redo outcome — what the backend actually moved
   ———————————————————————————————————————————————————————— */

export function summarizeRevertOutcome(outcome: RevertOutcome): string {
  const parts: string[] = [];
  if (outcome.restored.length > 0) {
    parts.push(`${outcome.restored.length} restored`);
  }
  if (outcome.removed.length > 0) {
    parts.push(`${outcome.removed.length} removed`);
  }
  if (outcome.left.length > 0) {
    parts.push(`${outcome.left.length} left unchanged`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Nothing changed";
}

/* ————————————————————————————————————————————————————————
   Presentational view — stacked files, scope header, empty state
   ———————————————————————————————————————————————————————— */

const STATUS_TONE: Record<DiffFileStatus, string> = {
  added: "text-success",
  modified: "text-ring",
  deleted: "text-destructive",
  renamed: "text-warning",
};

function ReviewFileCard({ file }: { file: ReviewFileView }) {
  const changeRequestFile: ChangeRequestFile = {
    path: file.path,
    status: file.status ?? "modified",
    additions: file.additions ?? 0,
    deletions: file.deletions ?? 0,
    hunks: file.hunks,
  };
  const displayPath = file.path.replace(/\\/g, "/");
  return (
    <section
      aria-label={`${file.status ? FILE_STATUS_LABEL[file.status] : "Changed"} file ${displayPath}`}
      className="overflow-hidden rounded-lg border border-border/60 bg-foreground/[0.02]"
    >
      <div className="flex items-center gap-2 border-b border-border/50 px-2.5 py-1.5">
        {file.status ? (
          <span
            aria-hidden
            className={cn(
              "flex size-4 shrink-0 items-center justify-center rounded-full border border-border bg-secondary/50 font-mono text-[length:var(--t-11)] font-bold",
              STATUS_TONE[file.status],
            )}
          >
            {FILE_STATUS_LETTER[file.status]}
          </span>
        ) : (
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60"
          />
        )}
        <span
          className="min-w-0 flex-1 truncate font-mono text-[length:var(--t-11)] text-foreground/90"
          title={file.path}
        >
          {truncateMiddle(displayPath, 44)}
        </span>
        {(file.additions !== null || file.deletions !== null) && (
          <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums">
            {file.additions !== null && (
              <span className="text-success">+{file.additions}</span>
            )}
            {file.additions !== null && file.deletions !== null && " "}
            {file.deletions !== null && (
              <span className="text-destructive">−{file.deletions}</span>
            )}
          </span>
        )}
      </div>
      {file.note && (
        <p className="border-b border-border/40 px-2.5 py-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          {file.note}
        </p>
      )}
      {file.hunks.length > 0 && <DiffLines file={changeRequestFile} />}
    </section>
  );
}

function ScopeSelect({
  scope,
  onScopeChange,
}: {
  scope: ReviewScope;
  onScopeChange: (scope: ReviewScope) => void;
}) {
  return (
    <>
      <label className="sr-only" htmlFor="review-scope">
        Review scope
      </label>
      <select
        id="review-scope"
        value={scope}
        onChange={(e) => onScopeChange(e.target.value as ReviewScope)}
        className="h-6 shrink-0 rounded-md border border-border bg-secondary/50 px-1.5 text-[length:var(--t-11)] text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/30"
      >
        <option value="last-turn">Last turn</option>
        <option value="session">Whole session</option>
      </select>
    </>
  );
}

export function ReviewPaneView({
  files,
  scope,
  onScopeChange,
  loading,
  error,
  onRetry,
  totalAdditions,
  totalDeletions,
  countsKnown,
  onUndo,
  onRedo,
  busy = null,
  canUndo = false,
  canRedo = false,
  historyError = null,
}: {
  files: ReviewFileView[];
  scope: ReviewScope;
  onScopeChange: (scope: ReviewScope) => void;
  loading: boolean;
  /** the snapshot-trail read failed: the list is unknown, not empty */
  error?: string | null;
  onRetry?: () => void;
  totalAdditions: number;
  totalDeletions: number;
  countsKnown: boolean;
  /** undo puts changed files back to the pre-task state; redo replays it */
  onUndo?: () => void;
  onRedo?: () => void;
  busy?: "undo" | "redo" | null;
  canUndo?: boolean;
  canRedo?: boolean;
  historyError?: string | null;
}) {
  /* the status replaces the pane only when there is nothing to keep: while
     file content streams in, the rows already on screen stay */
  if (loading && files.length === 0) return <DiffLoading />;

  const scopeLabel = scope === "last-turn" ? "Last turn" : "Whole session";

  const actionBar =
    onUndo || onRedo ? (
      <div
        role="group"
        aria-label="File change history"
        className="flex shrink-0 items-center gap-1"
      >
        {onUndo && (
          <button
            type="button"
            onClick={onUndo}
            disabled={!canUndo || busy !== null}
            title={
              canUndo
                ? "Restore files to how they were before the task changed them"
                : "No file changes to undo"
            }
            className="inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-card px-1.5 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-40"
          >
            <Undo2 className="size-3" strokeWidth={1.8} aria-hidden />
            {busy === "undo" ? "Undoing…" : "Undo"}
          </button>
        )}
        {onRedo && (
          <button
            type="button"
            onClick={onRedo}
            disabled={!canRedo || busy !== null}
            title={
              canRedo
                ? "Replay the last undone step"
                : "No undone step to replay"
            }
            className="inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-card px-1.5 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:pointer-events-none disabled:opacity-40"
          >
            <Redo2 className="size-3" strokeWidth={1.8} aria-hidden />
            {busy === "redo" ? "Redoing…" : "Redo"}
          </button>
        )}
      </div>
    ) : null;

  const historyErrorRow = historyError ? (
    <p
      role="alert"
      className="w-full rounded-lg border border-destructive/25 bg-destructive/5 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-destructive"
    >
      {historyError}
    </p>
  ) : null;

  const errorRow = error ? (
    <div
      role="alert"
      className="flex w-full flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-2.5 py-2 text-left"
    >
      <span className="min-w-0 flex-1 text-[length:var(--t-11)] leading-relaxed text-destructive">
        Could not read the file changes: {error}
      </span>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-6 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
        >
          Retry
        </button>
      )}
    </div>
  ) : null;

  if (files.length === 0) {
    return (
      <div className="animate-fade-in flex flex-col items-center justify-center gap-2.5 px-6 py-6 text-center">
        <div className="flex w-full items-center justify-end gap-1.5">
          {actionBar}
          <ScopeSelect scope={scope} onScopeChange={onScopeChange} />
        </div>
        {historyErrorRow}
        {errorRow ?? (
          <>
            <span className="flex size-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground">
              <FileDiff className="size-3.5" strokeWidth={1.5} aria-hidden />
            </span>
            <div className="space-y-0.5">
              <p className="text-[length:var(--t-12)] font-medium text-foreground">
                {scope === "last-turn"
                  ? "No file changes this turn"
                  : "No file changes in this session"}
              </p>
              <p className="text-[length:var(--t-11)] text-muted-foreground">
                Files the agent writes, edits or moves show here, stacked as diffs
              </p>
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2.5 p-2.5">
      {errorRow}
      {historyErrorRow}
      <div className="flex items-center gap-2 px-0.5">
        {/* scope header — the archive's "Last turn +N −M", counts only when known */}
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
          {scopeLabel}
          {countsKnown && (
            <span className="ml-1.5 font-mono text-[length:var(--t-11)] tabular-nums">
              <span className="text-success">+{totalAdditions}</span>{" "}
              <span className="text-destructive">−{totalDeletions}</span>
            </span>
          )}
        </span>
        {actionBar}
        <ScopeSelect scope={scope} onScopeChange={onScopeChange} />
      </div>
      {files.map((file) => (
        <ReviewFileCard key={file.key} file={file} />
      ))}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Container — snapshot trail in, current content where honest
   ———————————————————————————————————————————————————————— */

export function ReviewPane({
  taskId,
  turns,
}: {
  /** backend task whose snapshot trail is read (absent → turn-log fallback) */
  taskId?: string;
  turns: LiveTurn[];
}) {
  const [scope, setScope] = useState<ReviewScope>("last-turn");
  const [entries, setEntries] = useState<SnapshotEntry[] | null>(null);
  const [trailError, setTrailError] = useState<string | null>(null);
  const [trailAttempt, setTrailAttempt] = useState(0);
  const [contents, setContents] = useState<
    Record<string, { loaded: LoadedContent; hashMatches: boolean | null }>
  >({});

  /* the trail itself: a rejected read is an error row, never a fabricated
     "no changes" list */
  useEffect(() => {
    let cancelled = false;
    if (!taskId) {
      setEntries([]);
      setTrailError(null);
      return;
    }
    const api = window.selfimpulse;
    if (!api?.listChanges) {
      setEntries([]);
      setTrailError("The snapshot trail is unavailable in this build.");
      return;
    }
    setEntries(null);
    setTrailError(null);
    void api
      .listChanges(taskId)
      .then((list) => {
        if (!cancelled) setEntries(list ?? []);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setEntries([]);
        setTrailError(
          err instanceof Error && err.message
            ? err.message
            : "The snapshot trail did not answer.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, trailAttempt]);

  const scoped = useMemo(
    () => scopeReviewEntries(entries ?? [], turns, scope),
    [entries, turns, scope],
  );

  /* current content for in-scope files (added = the diff; modified = a
     labelled preview). Reads go through the contained workspace door;
     anything it refuses stays "unavailable", never guessed. */
  useEffect(() => {
    if (!taskId || entries === null) return;
    const api = window.selfimpulse;
    if (!api?.readWorkspaceFile) return;
    let cancelled = false;
    const wanted = scoped.filter(
      (entry) =>
        (entry.state === "missing" || entry.state === "file") &&
        !entry.skipped &&
        contents[entry.path] === undefined,
    );
    if (wanted.length === 0) return;
    void (async () => {
      const next: Record<
        string,
        { loaded: LoadedContent; hashMatches: boolean | null }
      > = {};
      for (const entry of wanted) {
        try {
          const result = await api.readWorkspaceFile(taskId, entry.path);
          if (cancelled) return;
          const loaded: LoadedContent =
            result.encoding === "utf8"
              ? { encoding: "utf8", content: result.content }
              : { encoding: "base64", content: result.content };
          let hashMatches: boolean | null = null;
          if (
            loaded.encoding === "utf8" &&
            entry.state === "missing" &&
            entry.after
          ) {
            const digest = await sha256Hex(loaded.content);
            hashMatches = digest === null ? null : digest === entry.after;
          }
          next[entry.path] = { loaded, hashMatches };
        } catch {
          next[entry.path] = {
            loaded: { encoding: "unavailable" },
            hashMatches: null,
          };
        }
      }
      if (!cancelled && Object.keys(next).length > 0) {
        setContents((prev) => ({ ...prev, ...next }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // contents is read for the already-loaded guard; re-running on its
    // growth is harmless (wanted shrinks to empty)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, entries, scoped]);

  const files = useMemo<ReviewFileView[]>(() => {
    if (entries === null) return [];
    if (scoped.length > 0) {
      return scoped.map((entry) => {
        const hit = contents[entry.path];
        return toReviewFile(entry, hit?.loaded, hit?.hashMatches ?? null);
      });
    }
    /* trail unreachable or silent: the turn log's own finished mutating
       calls are the honest fallback list — paths only, no invented lines */
    if (scope === "last-turn") {
      return lastTurnChangedPaths(turns).map((path, i) => ({
        key: `turn:${i}:${path}`,
        path,
        status: null,
        additions: null,
        deletions: null,
        hunks: [],
        note: "The snapshot trail has no record for this file yet, so no diff is shown.",
      }));
    }
    return [];
  }, [entries, scoped, contents, scope, turns]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    let known = false;
    for (const file of files) {
      if (file.additions !== null) {
        additions += file.additions;
        known = true;
      }
      if (file.deletions !== null) {
        deletions += file.deletions;
        known = true;
      }
    }
    return { additions, deletions, known };
  }, [files]);

  /* while contents for in-scope files are still in flight, the skeleton
     keeps the pane from flashing through "empty" before lines arrive */
  const awaitingContent =
    entries !== null &&
    scoped.some(
      (entry) =>
        (entry.state === "missing" || entry.state === "file") &&
        !entry.skipped &&
        contents[entry.path] === undefined &&
        Boolean(taskId) &&
        typeof window !== "undefined" &&
        Boolean(window.selfimpulse?.readWorkspaceFile),
    );

  /* ——— undo / redo the task's file trail ———
     The trail survives a revert so redo can replay it; both calls answer with
     what actually moved, and the pane re-reads the trail afterwards. */
  const [historyBusy, setHistoryBusy] = useState<"undo" | "redo" | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [confirmUndo, setConfirmUndo] = useState(false);
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  const hasTrail = Boolean(taskId && entries && entries.length > 0);
  const canUndo =
    hasTrail && typeof api?.revertChanges === "function";
  const canRedo = hasTrail && typeof api?.redoChanges === "function";

  const applyOutcome = (kind: "undo" | "redo", outcome: RevertOutcome) => {
    setTrailAttempt((attempt) => attempt + 1);
    const summary = summarizeRevertOutcome(outcome);
    const moved = outcome.restored.length + outcome.removed.length > 0;
    if (outcome.left.length > 0) {
      toast.error(kind === "undo" ? "Undo finished with skipped files" : "Redo finished with skipped files", {
        description: summary,
      });
    } else if (moved) {
      toast.success(kind === "undo" ? "Changes undone" : "Changes redone", {
        description: summary,
      });
    } else {
      toast.message(kind === "undo" ? "Nothing to undo" : "Nothing to redo", {
        description: "The file trail has no step left in that direction.",
      });
    }
  };

  const runHistory = (kind: "undo" | "redo") => {
    if (!taskId || historyBusy) return;
    const call =
      kind === "undo" ? api?.revertChanges : api?.redoChanges;
    if (typeof call !== "function") {
      setHistoryError(
        kind === "undo"
          ? "Undo is unavailable in this build."
          : "Redo is unavailable in this build.",
      );
      return;
    }
    setHistoryBusy(kind);
    setHistoryError(null);
    void Promise.resolve()
      .then(() => call(taskId))
      .then((outcome) => applyOutcome(kind, outcome))
      .catch((err: unknown) => {
        setHistoryError(
          err instanceof Error && err.message
            ? err.message
            : kind === "undo"
              ? "The file changes could not be undone."
              : "The file changes could not be redone.",
        );
      })
      .finally(() => setHistoryBusy(null));
  };

  return (
    <>
      <ReviewPaneView
        files={files}
        scope={scope}
        onScopeChange={setScope}
        loading={entries === null || awaitingContent}
        error={trailError}
        onRetry={() => setTrailAttempt((attempt) => attempt + 1)}
        totalAdditions={totals.additions}
        totalDeletions={totals.deletions}
        countsKnown={totals.known}
        onUndo={taskId ? () => setConfirmUndo(true) : undefined}
        onRedo={taskId ? () => runHistory("redo") : undefined}
        busy={historyBusy}
        canUndo={canUndo}
        canRedo={canRedo}
        historyError={historyError}
      />

      <AlertDialog open={confirmUndo} onOpenChange={setConfirmUndo}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo these file changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Files the task changed are put back to how they were before it
              touched them. The trail stays, so redo can replay the step.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={historyBusy !== null}>Keep changes</AlertDialogCancel>
            <AlertDialogAction
              disabled={historyBusy !== null}
              onClick={(event) => {
                event.preventDefault();
                setConfirmUndo(false);
                runHistory("undo");
              }}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Undo changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
