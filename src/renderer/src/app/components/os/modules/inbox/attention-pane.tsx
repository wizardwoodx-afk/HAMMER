"use client";

/* ============================================================================
   MY ATTENTION — item list (Now + History)
   ----------------------------------------------------------------------------
   One calm list, two tempers: Now rows carry a primary action wired to the
   real destination (act on the finding, open its task, resolve the budget
   incident through its own bridge, take/release the computer, or step into
   Mission Control where the approval queues live). History rows are settled
   record — a status word, no invented next step. Every button here calls a
   callback the module owns; this pane only renders and collects the one
   form a resolution needs (who is resolving, and any raise), mirroring the
   Mission Control resolve form rather than inventing an approver.
   ========================================================================= */

import { useState } from "react";
import { OsLoader } from "@/components/loaders";
import {
  ArrowRightLeft,
  Bell,
  History as HistoryIcon,
  ListChecks,
  Monitor,
  Play,
  ShieldCheck,
  Wallet,
  type LucideIcon,
} from "@/components/ui/icons";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AttentionItem, AttentionSource } from "./attention";

export interface AttentionPaneActions {
  onInsightAct: (insightId: string) => void;
  onInsightDismiss: (insightId: string) => void;
  onInsightDismissAll: (itemId: string, insightIds: string[]) => void;
  onOpenSession: (sessionId: string) => void;
  onOpenModule: (moduleId: "enterprise") => void;
  onResolveIncident: (incidentId: string, approver: string, raiseLimitUsd?: number) => Promise<void>;
  onComputerTake: () => void;
  onComputerRelease: () => void;
}

const SOURCE_ICONS: Record<AttentionSource, LucideIcon> = {
  tasks: ListChecks,
  approvals: ShieldCheck,
  budgets: Wallet,
  handoffs: ArrowRightLeft,
};

function SourceChip({ source, label }: { source: AttentionSource; label: string }) {
  const Icon = SOURCE_ICONS[source];
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/50 px-1.5 py-px text-[length:var(--t-11)] font-medium text-muted-foreground">
      <Icon className="size-3" strokeWidth={1.7} aria-hidden />
      {label}
    </span>
  );
}

/* ——— the inline incident resolution (approver + optional raise) ——— */

function IncidentResolveForm({
  busy,
  onConfirm,
  onCancel,
}: {
  busy: boolean;
  onConfirm: (approver: string, raiseLimitUsd?: number) => void;
  onCancel: () => void;
}) {
  const [approver, setApprover] = useState("");
  const [raise, setRaise] = useState("");
  const parsedRaise = raise.trim() === "" ? undefined : Number(raise);
  const valid =
    approver.trim().length > 0 &&
    (parsedRaise === undefined || (Number.isFinite(parsedRaise) && parsedRaise >= 0));
  return (
    <form
      className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid && !busy) onConfirm(approver.trim(), parsedRaise);
      }}
    >
      <Input
        value={approver}
        onChange={(e) => setApprover(e.target.value)}
        placeholder="Your name, as approver"
        aria-label="Approver name"
        className="h-8 w-44 rounded-[var(--shape-control)] border-border bg-background px-2.5 text-[length:var(--t-13)]"
      />
      <Input
        value={raise}
        onChange={(e) => setRaise(e.target.value.replace(/[^0-9.]/g, ""))}
        inputMode="decimal"
        placeholder="Raise limit to (optional)"
        aria-label="New monthly limit in USD (optional)"
        className="h-8 w-44 rounded-[var(--shape-control)] border-border bg-background px-2.5 text-[length:var(--t-13)]"
      />
      <Button type="submit" size="sm" disabled={!valid || busy} className="h-8 px-3 text-[length:var(--t-12)]">
        Resolve incident
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={busy}
        onClick={onCancel}
        className="h-8 px-3 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
      >
        Cancel
      </Button>
    </form>
  );
}

/* ——— one row ——— */

function AttentionRow({
  item,
  busy,
  resolveOpen,
  onToggleResolve,
  actions,
}: {
  item: AttentionItem;
  busy: boolean;
  resolveOpen: boolean;
  onToggleResolve: () => void;
  actions: AttentionPaneActions;
}) {
  const isInsight = item.action?.kind === "insight-act";
  /* narrowed views of the discriminated union for the JSX below — a
     boolean kind-check alone does not narrow `item.action` for TS. */
  const insightAction = item.action?.kind === "insight-act" ? item.action : null;
  const incidentAction = item.action?.kind === "incident-resolve" ? item.action : null;
  const settled = item.statusLabel !== undefined;
  const [placesOpen, setPlacesOpen] = useState(false);

  const primary = () => {
    const action = item.action;
    if (!action) return;
    if (item.places) {
      setPlacesOpen((open) => !open);
      return;
    }
    switch (action.kind) {
      case "insight-act":
        actions.onInsightAct(action.insightId);
        break;
      case "open-session":
        actions.onOpenSession(action.sessionId);
        break;
      case "open-module":
        actions.onOpenModule(action.moduleId);
        break;
      case "computer-take":
        actions.onComputerTake();
        break;
      case "computer-release":
        actions.onComputerRelease();
        break;
      case "incident-resolve":
        onToggleResolve();
        break;
    }
  };

  return (
    <li className="rounded-xl border border-border/70 bg-card/40 px-4 py-3.5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 text-[length:var(--t-13)] font-medium text-foreground">
            <SourceChip source={item.source} label={item.sourceLabel} />
            <span className="min-w-0">{item.title}</span>
            {item.statusLabel && (
              <span className="rounded-full border border-border/70 px-1.5 py-px text-[length:var(--t-11)] font-normal text-muted-foreground">
                {item.statusLabel}
              </span>
            )}
          </p>
          <p className="mt-1.5 line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {item.detail}
          </p>
          {item.at && (
            <p className="mt-1 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {timeAgo(item.at)}
            </p>
          )}
        </div>
        {item.actionLabel && item.action && (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              disabled={busy}
              onClick={primary}
              variant={item.places ? "outline" : "default"}
              aria-expanded={item.places ? placesOpen : item.action.kind === "incident-resolve" ? resolveOpen : undefined}
              className="h-8 gap-1.5 px-3 text-[length:var(--t-12)]"
            >
              {item.action.kind === "insight-act" && !item.places && <Play className="size-3.5" aria-hidden />}
              {item.action.kind === "computer-take" && <Monitor className="size-3.5" aria-hidden />}
              {item.actionLabel}
            </Button>
            {isInsight && insightAction && (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() =>
                  item.places
                    ? actions.onInsightDismissAll(item.id, item.places.map((place) => place.insightId))
                    : actions.onInsightDismiss(insightAction.insightId)
                }
                className="h-8 px-3 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
              >
                {item.places ? "Dismiss all" : "Dismiss"}
              </Button>
            )}
            {settled === false && item.action.kind === "incident-resolve" && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => actions.onOpenModule("enterprise")}
                className="hidden h-8 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground sm:inline-flex"
              >
                Mission Control
              </Button>
            )}
          </div>
        )}
      </div>
      {placesOpen && item.places && (
        <ul aria-label="Where it was found" className="mt-3 divide-y divide-border/60 border-t border-border/60">
          {item.places.map((place) => (
            <li key={place.insightId} className="flex items-center gap-2 py-1.5 text-[length:var(--t-13)]">
              <span className="min-w-0 flex-1 first-letter:uppercase">{place.name}</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => actions.onInsightAct(place.insightId)}>
                Act
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => actions.onInsightDismiss(place.insightId)} className="text-muted-foreground">
                Dismiss
              </Button>
            </li>
          ))}
        </ul>
      )}
      {resolveOpen && incidentAction && (
        <IncidentResolveForm
          busy={busy}
          onCancel={onToggleResolve}
          onConfirm={(approver, raiseLimitUsd) => {
            void actions
              .onResolveIncident(incidentAction.incidentId, approver, raiseLimitUsd)
              .then(() => onToggleResolve())
              .catch(() => undefined);
          }}
        />
      )}
    </li>
  );
}

/* ——— the pane ——— */

export function AttentionPane({
  items,
  mode,
  loading,
  busyId,
  hiddenCount,
  unreadable,
  actions,
}: {
  items: AttentionItem[];
  mode: "now" | "history";
  loading: boolean;
  busyId: string | null;
  /** items the source toggles hid from this list (Now only) */
  hiddenCount: number;
  /** a read failed, so the list may be incomplete */
  unreadable: boolean;
  actions: AttentionPaneActions;
}) {
  const [resolveOpenId, setResolveOpenId] = useState<string | null>(null);

  if (loading) {
    return (
      <div className="flex justify-center py-10">
        <OsLoader label="Reading what needs you" />
      </div>
    );
  }

  if (items.length === 0) {
    return mode === "now" ? (
      <div>
        <EmptyState
          icon={Bell}
          title="Nothing needs your attention"
          description="Come back when you're ready."
        />
        {hiddenCount > 0 && (
          <p className="-mt-8 pb-10 text-center text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {hiddenCount} {hiddenCount === 1 ? "item is" : "items are"} hidden by the attention
            sources in Settings → Proactive.
          </p>
        )}
      </div>
    ) : (
      <EmptyState
        icon={HistoryIcon}
        title="Nothing here yet"
        description="Findings you dismiss or act on, and finished handoffs, will settle here."
      />
    );
  }

  return (
    <div className="space-y-3">
      {unreadable && (
        <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Some sources could not be read just now, so this list may be incomplete. Use the refresh
          button above to try again.
        </p>
      )}
      <ul className="space-y-2" aria-label={mode === "now" ? "Needs your attention" : "Attention history"}>
        {items.map((item) => (
          <AttentionRow
            key={item.id}
            item={item}
            busy={
              busyId !== null &&
              (busyId === item.id ||
                (item.action?.kind === "incident-resolve" && busyId === item.action.incidentId))
            }
            resolveOpen={resolveOpenId === item.id}
            onToggleResolve={() =>
              setResolveOpenId((current) => (current === item.id ? null : item.id))
            }
            actions={actions}
          />
        ))}
      </ul>
      {hiddenCount > 0 && mode === "now" && (
        <p className="pt-1 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          {hiddenCount} {hiddenCount === 1 ? "item is" : "items are"} hidden by the attention
          sources in Settings → Proactive.
        </p>
      )}
    </div>
  );
}
