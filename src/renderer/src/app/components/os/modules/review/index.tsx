"use client";

/* ============================================================================
   REVIEW — Module root
   ----------------------------------------------------------------------------
   The change-request center. Two views, one store field:
     · the QUEUE   — every CR in the window, filterable and sortable, one row
       per CR
     · the DETAIL  — one CR with its diff viewer and notes thread
   Decisions go through Rook's real preload API (review = approve / request
   changes, apply = merge) and the queue is re-read from the backend after the
   call. When the bridge is unavailable the buttons are disabled with the
   reason, never faked. Notes are the one local-only thing, and they say so.
   ========================================================================= */

import { useCallback, useMemo, useState } from "react";
import { ArrowLeft, GitPullRequest } from '@/components/ui/icons';
import { EmptyState, PageBody, PageScroll } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { toast } from "@/lib/orbit-toast";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { refreshChangeRequests } from "@/lib/api/os-bridge";
import type { OsChangeRequest, ReviewComment } from "@/lib/types/selfimpulse";
import { CrDetail } from "./cr-detail";
import { RookPanel } from "./rook-panel";
import { ReviewQueue, ME_ID } from "./review-queue";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

/* ————————————————————————————————————————————————————————
   Module-scope memory — notes survive remounts, reset on reload
   ———————————————————————————————————————————————————————— */

/** notes composed locally (crId → appended comments) */
let localCommentsMemory: Record<string, ReviewComment[]> = {};

/* ————————————————————————————————————————————————————————
   Stale-id view — active CR no longer in the boot data
   ———————————————————————————————————————————————————————— */

function CrNotFound({ onBack }: { onBack: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <PageScroll className="min-h-0 flex-1">
        <PageBody className="pt-8">
          <EmptyState
            icon={GitPullRequest}
            title="Change request not found"
            description="This change request is no longer in the queue — it may have merged or closed while you were away."
            className="py-12"
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onBack}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <ArrowLeft className="size-3.5" strokeWidth={1.7} />
                Back to the queue
              </Button>
            }
          />
        </PageBody>
      </PageScroll>
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   Helpers
   ———————————————————————————————————————————————————————— */

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "the backend did not accept the request";
}

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function ReviewModule() {
  const data = useBootData();
  const reviewLoaded = useOsBoot((s) => !!s.loaded.review);
  const activeChangeRequestId = useSelfImpulse((s) => s.activeChangeRequestId);
  const setActiveChangeRequestId = useSelfImpulse((s) => s.setActiveChangeRequestId);

  /* ——— local notes (the only local-only state left) ——— */
  const [localComments, setLocalComments] = useState<Record<string, ReviewComment[]>>(
    () => localCommentsMemory,
  );
  /** which backend call is in flight for the focused CR */
  const [pending, setPending] = useState<"review" | "apply" | null>(null);

  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  const reviewAvailable = typeof api?.rookReviewChangeRequest === "function";
  const applyAvailable = typeof api?.rookApplyChangeRequest === "function";

  /* ——— effective CRs: local notes folded over boot data ——— */
  const crs = useMemo(() => {
    if (Object.keys(localComments).length === 0) return data.changeRequests;
    return data.changeRequests.map((cr): OsChangeRequest => {
      const notes = localComments[cr.id];
      return notes ? { ...cr, comments: [...cr.comments, ...notes] } : cr;
    });
  }, [data.changeRequests, localComments]);

  const activeCr = useMemo(
    () => crs.find((c) => c.id === activeChangeRequestId) ?? null,
    [crs, activeChangeRequestId],
  );

  /* re-read Rook's queue and fold it back into the boot store */
  const refresh = useCallback(async () => {
    try {
      const next = await refreshChangeRequests();
      if (next) useOsBoot.setState((s) => ({ data: { ...s.data, changeRequests: next } }));
    } catch (err) {
      toast.error("Could not refresh the review queue", {
        description: err instanceof Error ? err.message : "the backend did not answer",
      });
    }
  }, []);

  /* ——— decisions against the real Rook API ——— */
  const review = useCallback(
    async (cr: OsChangeRequest, decision: "approved" | "rejected") => {
      if (!api || typeof api.rookReviewChangeRequest !== "function") {
        toast.error("Review backend unavailable", {
          description: "This build does not expose Rook's review API.",
        });
        return;
      }
      setPending("review");
      try {
        await api.rookReviewChangeRequest(cr.id, decision);
        await refresh();
        toast.success(decision === "approved" ? "Approved" : "Changes requested", {
          description: `#${cr.number} · ${cr.branch}`,
        });
      } catch (err) {
        toast.error("Review decision failed", {
          description: errorMessage(err),
        });
      } finally {
        setPending(null);
      }
    },
    [api, refresh],
  );

  const apply = useCallback(
    async (cr: OsChangeRequest) => {
      if (!api || typeof api.rookApplyChangeRequest !== "function") {
        toast.error("Merge backend unavailable", {
          description: "This build does not expose Rook's apply API.",
        });
        return;
      }
      setPending("apply");
      try {
        await api.rookApplyChangeRequest(cr.id);
        await refresh();
        /* the applied CR leaves the queue — return to it rather than
           landing on a stale detail id */
        setActiveChangeRequestId(null);
        toast.success("Change request applied", {
          description: `#${cr.number} · ${cr.branch}`,
        });
      } catch (err) {
        toast.error("Could not apply the change request", {
          description: errorMessage(err),
        });
      } finally {
        setPending(null);
      }
    },
    [api, refresh, setActiveChangeRequestId],
  );

  const addComment = useCallback(
    (cr: OsChangeRequest, body: string) => {
      const note: ReviewComment = {
        id: `local-${Date.now()}`,
        authorId: ME_ID,
        body,
        at: new Date().toISOString(),
        resolved: false,
      };
      const next = { ...localComments, [cr.id]: [...(localComments[cr.id] ?? []), note] };
      localCommentsMemory = next;
      setLocalComments(next);
      toast("Note added locally", {
        description: `#${cr.number} · this note is not sent to the backend in this build`,
      });
    },
    [localComments],
  );

  const backToQueue = useCallback(() => {
    setActiveChangeRequestId(null);
  }, [setActiveChangeRequestId]);

  /* ——— render ——— */

  /* the review domain hasn't booted yet and there is nothing to show yet:
     a genuine first load. A refresh keeps the queue already on screen. */
  if (!reviewLoaded && data.changeRequests.length === 0) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <PageSkeleton kind="page" label="Loading review queue" />
      </div>
    );
  }

  /* a focused CR that no longer exists */
  if (activeChangeRequestId && !activeCr) {
    return <CrNotFound onBack={backToQueue} />;
  }

  /* the detail view */
  if (activeCr) {
    return (
      <CrDetail
        cr={activeCr}
        status={activeCr.status}
        agents={data.agents}
        members={data.members}
        sessions={data.sessions}
        reviewAvailable={reviewAvailable}
        applyAvailable={applyAvailable}
        pending={pending}
        onBack={backToQueue}
        onApprove={() => void review(activeCr, "approved")}
        onRequestChanges={() => void review(activeCr, "rejected")}
        onMerge={() => void apply(activeCr)}
        onAddComment={(body) => addComment(activeCr, body)}
      />
    );
  }

  /* the queue */
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <ReviewQueue crs={crs} agents={data.agents} rook={<RookPanel />} />
    </div>
  );
}

export default ReviewModule;
