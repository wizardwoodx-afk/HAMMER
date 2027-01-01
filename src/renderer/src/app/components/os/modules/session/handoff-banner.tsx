"use client";

/* ============================================================================
   COMPUTER HANDOFF BANNER — the human side of the takeover state machine
   ----------------------------------------------------------------------------
   When the agent asks a person to take the desktop (sign-in, passkey, a
   judgment call — see services/computerHandoff), this banner is where the
   ask lands: requested → "Take control"; taken → you hold the desktop and
   every agent computer action refuses until you release; expired → your
   window lapsed but the agent stays paused until you release. Idle renders
   nothing and holds no layout space. Polls the same bridge the agent
   tools gate on, fail-soft to hidden when the bridge is absent.
   ============================================================================ */

import { useEffect, useState } from "react";
import { Monitor } from "../../../ui/icons";
import { cn } from "../../../../lib/utils";
import { useWaitingStore } from "@/lib/stores/waiting-store";
import type { ComputerHandoffView } from "@shared/types";

export type HandoffBannerKind = "requested" | "taken" | "expired";

export function handoffBannerView(
  status: ComputerHandoffView | null,
): { kind: HandoffBannerKind; title: string; detail: string } | null {
  const active = status?.active;
  if (!status || !active) return null;
  if (status.state === "requested") {
    return {
      kind: "requested",
      title: "The agent needs you at the computer",
      detail: active.reason,
    };
  }
  if (status.state === "taken") {
    return {
      kind: "taken",
      title: "You have control",
      detail:
        "Agent computer use is paused while you hold the desktop. Screenshot and window reads still work.",
    };
  }
  if (status.state === "expired") {
    return {
      kind: "expired",
      title: "Your control window lapsed",
      detail: `The agent stays paused until you release the desktop. Originally: ${active.reason}`,
    };
  }
  return null;
}

export function HandoffBanner({
  onVisibilityChange,
}: {
  /** Lets the session view drop the floating pills below this banner. */
  onVisibilityChange?: (visible: boolean) => void;
}) {
  /* One owner for the handoff snapshot: the shell's waiting bridge polls it
     (and feeds the header chip from the same read); the banner only reads
     and acts on it. */
  const status = useWaitingStore((s) => s.handoff);
  const setHandoff = useWaitingStore((s) => s.setHandoff);
  const refresh = useWaitingStore((s) => s.refreshHandoff);
  const [busy, setBusy] = useState(false);

  const view = handoffBannerView(status);

  useEffect(() => {
    onVisibilityChange?.(view !== null);
  }, [view, onVisibilityChange]);

  if (!view) return null;

  const act = async (action: "take" | "release") => {
    setBusy(true);
    try {
      const bridge = window.selfimpulse?.agentSystems?.computerHandoff;
      const next =
        action === "take"
          ? await bridge?.take?.({ by: "operator" })
          : await bridge?.release?.({ reason: "Released from the session banner" });
      if (next) setHandoff(next);
      else await refresh();
    } catch {
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        "mx-4 mt-3 flex items-center gap-3 rounded-[var(--shape-control)] border px-3.5 py-2.5 text-[length:var(--t-13)] @md:mx-6",
        view.kind === "requested"
          ? "border-warning/40 bg-warning/10 text-foreground"
          : "border-ring/30 bg-ring/10 text-foreground",
      )}
    >
      <Monitor className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{view.title}</span>
        <span className="block truncate text-muted-foreground">{view.detail}</span>
      </span>
      {view.kind === "requested" ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("take")}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-3.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Take control
        </button>
      ) : (
        <button
          type="button"
          disabled={busy}
          onClick={() => void act("release")}
          className="inline-flex h-8 shrink-0 cursor-pointer items-center rounded-[var(--shape-control)] border border-border bg-background/60 px-3.5 text-[length:var(--t-12)] font-medium text-foreground transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Release control
        </button>
      )}
    </div>
  );
}
