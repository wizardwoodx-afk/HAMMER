"use client";

/* ============================================================================
   SESSIONS — archived view
   ----------------------------------------------------------------------------
   Archived tasks leave the rail list but stay on disk and are readable through
   `listArchivedTasks`. This view reads them on demand, opens one, or restores
   it through `setTaskArchived(id, false)`. Loading, empty, error, and a build
   without the bridge are each said plainly.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Archive, RotateCcw } from "@/components/ui/icons";
import { EmptyState, PageBody, PageScroll, TagChip, timeAgo } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { TaskSummary } from "@shared/types";

type LoadState =
  | { status: "loading" }
  | { status: "ready"; tasks: TaskSummary[] }
  | { status: "error"; message: string }
  | { status: "unavailable"; reason: string };

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function ArchivedSessions({
  onRestored,
}: {
  /** called after the backend accepted the restore, so the active list can carry it */
  onRestored?: (task: TaskSummary) => void;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [restoringId, setRestoringId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const api = bridge();
    if (typeof api?.listArchivedTasks !== "function") {
      setState({
        status: "unavailable",
        reason: "This build does not expose the archived tasks bridge.",
      });
      return;
    }
    setState({ status: "loading" });
    void api
      .listArchivedTasks()
      .then((tasks) => {
        if (cancelled) return;
        setState({ status: "ready", tasks: tasks ?? [] });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setState({
          status: "error",
          message: errorMessage(err, "The archived sessions could not be read."),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const open = useCallback((id: string) => {
    useSelfImpulse.getState().openSession(id);
  }, []);

  const restore = useCallback(
    (task: TaskSummary) => {
      const api = bridge();
      if (restoringId) return;
      if (typeof api?.setTaskArchived !== "function") {
        toast.error("Restore is unavailable", {
          description: "This build does not expose the archive bridge.",
        });
        return;
      }
      setRestoringId(task.id);
      void api
        .setTaskArchived(task.id, false)
        .then(() => {
          setState((current) =>
            current.status === "ready"
              ? {
                  status: "ready",
                  tasks: current.tasks.filter((entry) => entry.id !== task.id),
                }
              : current,
          );
          onRestored?.(task);
          toast.success("Session restored", { description: task.title });
        })
        .catch((err: unknown) => {
          toast.error("Could not restore the session", {
            description: errorMessage(err, "The backend rejected the request."),
          });
        })
        .finally(() => setRestoringId(null));
    },
    [onRestored, restoringId],
  );

  if (state.status === "loading") {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
        <PageSkeleton kind="rows" label="Loading archived sessions" />
      </div>
    );
  }

  if (state.status === "unavailable") {
    return (
      <div className="min-h-0 flex-1">
        <EmptyState
          icon={Archive}
          title="Archive is unavailable"
          description={state.reason}
          className="py-10"
        />
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div
        role="alert"
        className="mx-auto flex w-full max-w-6xl flex-col items-start gap-2 px-4 pt-6 sm:px-6"
      >
        <p className="text-[length:var(--t-13)] font-medium text-foreground">
          Could not read archived sessions
        </p>
        <p className="text-[length:var(--t-12)] leading-relaxed text-destructive">
          {state.message}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setAttempt((value) => value + 1)}
          className="h-8 gap-1.5 text-[length:var(--t-12)]"
        >
          <RotateCcw className="size-3.5" strokeWidth={1.7} aria-hidden />
          Retry
        </Button>
      </div>
    );
  }

  if (state.tasks.length === 0) {
    return (
      <div className="min-h-0 flex-1">
        <EmptyState
          icon={Archive}
          title="No archived sessions"
          description="Sessions you archive leave the active list and wait here. Restore one to put it back."
          className="py-10"
        />
      </div>
    );
  }

  return (
    <PageScroll>
      <PageBody className="pt-5 pb-8">
        <div
          role="list"
          aria-label="Archived sessions"
          className="panel-surface si-cascade divide-y divide-border/60 overflow-hidden rounded-xl"
        >
          {state.tasks.map((task) => {
            const labels = task.labels ?? [];
            const restoring = restoringId === task.id;
            return (
              <div
                key={task.id}
                role="listitem"
                className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-3 transition-colors duration-150 hover:bg-accent/40"
              >
                <button
                  type="button"
                  onClick={() => open(task.id)}
                  className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <span className="block truncate text-[length:var(--t-13)] font-medium tracking-tight text-foreground">
                    {task.title}
                  </span>
                  <span className="mt-0.5 block text-[length:var(--t-11)] text-muted-foreground">
                    Archived {timeAgo(task.updatedAt)}
                  </span>
                </button>
                {labels.length > 0 && (
                  <span className="flex shrink-0 items-center gap-1">
                    {labels.slice(0, 2).map((label) => (
                      <TagChip key={label} colorToken="ring">
                        {label}
                      </TagChip>
                    ))}
                    {labels.length > 2 && <TagChip>+{labels.length - 2}</TagChip>}
                  </span>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => restore(task)}
                  disabled={restoringId !== null}
                  aria-label={`Restore ${task.title}`}
                  className="h-7 shrink-0 gap-1.5 text-[length:var(--t-11)]"
                >
                  <RotateCcw className="size-3" strokeWidth={1.8} aria-hidden />
                  {restoring ? "Restoring…" : "Restore"}
                </Button>
              </div>
            );
          })}
        </div>
      </PageBody>
    </PageScroll>
  );
}
