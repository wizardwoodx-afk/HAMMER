"use client";

/* ============================================================================
   ORBIT — the island
   ----------------------------------------------------------------------------
   Round eleven replaces the bottom-right toast stack with one morphing pill
   at the top center of the window, in the Dynamic Island shape: a small
   quiet pill at rest, a frosted card when something needs saying, a compact
   badge when the board has work waiting. It grows out of the top edge the
   way macOS banners arrive, but it never stacks, never covers the composer,
   and settles into a small quiet resting pill when there is nothing to say.

   The queue fronts the newest note; older notes peek behind the card and
   step forward as each is dismissed. Hover pauses the front note's clock
   and lists the queue. Escape (focus inside the island) dismisses the
   front note; Alt+T puts focus on its close key. The component is a portal
   at the document body — transforms on ancestors can never trap it.
   ========================================================================= */

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  CheckCircle2,
  Info,
  MessageSquare,
  ShieldCheck,
  X,
} from "@/components/ui/icons";
import type { LucideIcon } from "@/components/ui/icons";
import { useOrbitStore, type OrbitKind, type OrbitNote } from "@/lib/orbit-store";
import { useOrgStore } from "@/components/os/modules/organizations/org-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { SelfImpulseMark } from "./os-brand";
import "./orbit.css";

const KIND_ICON: Record<Exclude<OrbitKind, "custom">, LucideIcon> = {
  success: CheckCircle2,
  error: AlertTriangle,
  warning: AlertTriangle,
  info: Info,
  message: MessageSquare,
};

function NoteFace({ note }: { note: OrbitNote }) {
  if (note.kind === "custom") return <>{note.node}</>;
  const Icon = KIND_ICON[note.kind];
  return (
    <>
      <span className="si-orbit-icon" data-kind={note.kind} aria-hidden>
        <Icon className="size-[18px]" strokeWidth={1.9} />
      </span>
      <span className="si-orbit-text">
        <span className="si-orbit-title" role="status" aria-live="polite">
          {note.title}
        </span>
        {note.description && <span className="si-orbit-desc">{note.description}</span>}
        {note.action && (
          <button
            type="button"
            className="si-orbit-action"
            onClick={(event) => {
              event.stopPropagation();
              note.action?.onClick();
            }}
          >
            {note.action.label}
          </button>
        )}
      </span>
    </>
  );
}

export function OrbitHost() {
  const notes = useOrbitStore((state) => state.notes);
  const dismiss = useOrbitStore((state) => state.dismiss);
  const pendingApprovals = useOrgStore(
    (state) => state.approvals.reduce((count, a) => count + (a.status === "pending" ? 1 : 0), 0),
  );
  const [hover, setHover] = useState(false);
  const current = notes[0] as OrbitNote | undefined;
  const queued = notes.slice(1, 3);
  const state = current ? "note" : pendingApprovals > 0 ? "activity" : "idle";

  /* the front note's clock; hovering the island stops time */
  const currentId = current?.id;
  const currentDuration = current?.duration ?? 0;
  useEffect(() => {
    if (!currentId || currentDuration <= 0 || hover) return;
    const timer = window.setTimeout(() => dismiss(currentId), currentDuration);
    return () => window.clearTimeout(timer);
  }, [currentId, currentDuration, hover, dismiss]);

  /* Alt+T: hands to the island's close key (the old stack's one shortcut) */
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || (event.key !== "t" && event.key !== "T")) return;
      const close = document.querySelector<HTMLElement>("[data-orbit-close]");
      if (close) {
        event.preventDefault();
        close.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (typeof document === "undefined") return null;

  const openBoard = () => useSelfImpulse.getState().setModule("organizations");

  return createPortal(
    <div
      className="si-orbit-host"
      data-orbit-host
      data-state={state}
      data-hover={hover || undefined}
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      <span className="si-orbit-ghost" data-ghost="1" aria-hidden />
      <span className="si-orbit-ghost" data-ghost="2" aria-hidden />
      <div
        className="si-orbit-pill"
        data-state={state}
        data-kind={current?.kind}
        tabIndex={current ? 0 : -1}
        role="region"
        aria-label="Notifications"
        onKeyDown={(event) => {
          if (event.key === "Escape" && current) {
            event.preventDefault();
            dismiss(current.id);
          }
        }}
      >
        <div className="si-orbit-stack">
          <div className="si-orbit-row" data-row="idle">
            <div className="si-orbit-clip">
              <div className="si-orbit-rest" aria-hidden>
                <SelfImpulseMark size={16} />
              </div>
            </div>
          </div>
          <div className="si-orbit-row" data-row="activity">
            <div className="si-orbit-clip">
              <button
                type="button"
                className="si-orbit-activity"
                onClick={openBoard}
                aria-label={`${pendingApprovals} approval${pendingApprovals === 1 ? "" : "s"} waiting on the board. Open Organizations.`}
              >
                <ShieldCheck className="size-4 shrink-0 text-warning" strokeWidth={1.9} aria-hidden />
                <span className="truncate">
                  {pendingApprovals} approval{pendingApprovals === 1 ? "" : "s"} waiting
                </span>
                <span className="si-orbit-dot" aria-hidden />
              </button>
            </div>
          </div>
          <div className="si-orbit-row" data-row="note">
            <div className="si-orbit-clip">
              {current && (
                <div className="si-orbit-card" key={current.id}>
                  <NoteFace note={current} />
                  {current.kind !== "custom" && (
                    <button
                      type="button"
                      className="si-orbit-close"
                      data-orbit-close
                      aria-label="Dismiss notification"
                      title="Dismiss"
                      onClick={() => dismiss(current.id)}
                    >
                      <X className="size-3.5" strokeWidth={2.1} aria-hidden />
                    </button>
                  )}
                  {hover && queued.length > 0 && (
                    <span className="si-orbit-queue">
                      {queued.map((note) => (
                        <span key={note.id} className="si-orbit-queue-row">
                          <span className="min-w-0 flex-1 truncate">
                            {note.kind === "custom" ? "Earlier notice" : note.title}
                          </span>
                          <button
                            type="button"
                            aria-label={`Dismiss ${note.kind === "custom" ? "earlier notice" : note.title}`}
                            onClick={() => dismiss(note.id)}
                          >
                            <X className="size-3" strokeWidth={2.1} aria-hidden />
                          </button>
                        </span>
                      ))}
                    </span>
                  )}
                  {current.duration > 0 && (
                    <span className="si-orbit-progress" aria-hidden>
                      <span
                        key={current.id}
                        className="si-orbit-progress-fill"
                        style={{ animationDuration: `${current.duration}ms` }}
                      />
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default OrbitHost;
