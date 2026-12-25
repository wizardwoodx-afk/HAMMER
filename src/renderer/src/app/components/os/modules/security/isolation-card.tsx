"use client";

/* ============================================================================
   SECURITY - Agent isolation
   ----------------------------------------------------------------------------
   One plain-language card for a non-technical owner. The main process decides
   what this Windows machine can do (vm:status); the card only chooses words:

     vm-ready    "Secure sandbox ready" with a quiet success badge
     can-enable  the optional extra protection, a confirm dialog, then the one
                 fixed elevated setup (vm:enable) - never a restart by itself
     unavailable "Standard protection" and one sentence why, with a Learn more
                 expander that explains isolation without virtualization terms

   A dismissible first-run notice sits above the module and is remembered
   through the existing settings bridge (isolationNoticeSeen). Every control is
   a native button or a Radix primitive, so keyboard use comes with the
   component; motion is limited to colour and the chevron, both gated behind
   prefers-reduced-motion.
   ========================================================================= */

import { useEffect, useState, type ReactNode } from "react";
import { toast } from "@/lib/orbit-toast";
import type { AgentVmEnableResult, AgentVmProbeResult } from "@shared/types";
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
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ChevronDown, Cloud, ShieldCheck, X } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

/* ------- the bridge, with a quiet fallback for every missing piece ------- */

const UNKNOWN_PROBE: AgentVmProbeResult = {
  platform: "unavailable",
  hypervisorPresent: false,
  virtualizationFirmware: null,
  osSupportsWhp: false,
  reason: "We couldn't check this computer's protection.",
};

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

async function readProbe(): Promise<AgentVmProbeResult> {
  const api = bridge();
  if (!api?.vmStatus) return UNKNOWN_PROBE;
  return api.vmStatus();
}

async function requestEnable(): Promise<AgentVmEnableResult> {
  const api = bridge();
  if (!api?.vmEnable) return { ok: false, restartRequired: false };
  return api.vmEnable();
}

async function readNoticeSeen(): Promise<boolean> {
  const api = bridge();
  if (!api?.getSettings) return true;
  const settings = await api.getSettings();
  return settings.isolationNoticeSeen === true;
}

async function markNoticeSeen(): Promise<void> {
  const api = bridge();
  if (!api?.saveSettings) return;
  await api.saveSettings({ isolationNoticeSeen: true });
}

/* ------- small shared pieces ------- */

type BadgeTone = "success" | "neutral" | "pending";

const BADGE_TONES: Record<BadgeTone, string> = {
  success: "border-success/25 bg-success/10 text-success",
  neutral: "border-border bg-secondary/60 text-muted-foreground",
  pending: "border-border bg-secondary/40 text-foreground/80",
};

const BADGE_DOTS: Record<BadgeTone, string> = {
  success: "bg-success",
  neutral: "bg-muted-foreground/50",
  pending: "bg-muted-foreground/70",
};

function QuietBadge({ tone, children }: { tone: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-[22px] items-center gap-1.5 rounded-[var(--shape-control)] border px-2 text-[length:var(--t-11)] font-medium",
        BADGE_TONES[tone],
      )}
    >
      <span className={cn("size-1.5 rounded-full", BADGE_DOTS[tone])} aria-hidden />
      {children}
    </span>
  );
}

function focusRing(): string {
  return "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
}

/** Press feedback without motion for people who ask the system for less. */
const CALM_MOTION = "motion-reduce:transition-none motion-reduce:active:scale-100";

/* ------- the card ------- */

export function IsolationCard() {
  const [probe, setProbe] = useState<AgentVmProbeResult | null>(null);
  const [deferred, setDeferred] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [restartPending, setRestartPending] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    readProbe()
      .then((next) => {
        if (alive) setProbe(next);
      })
      .catch(() => {
        if (alive) setProbe(UNKNOWN_PROBE);
      });
    return () => {
      alive = false;
    };
  }, []);

  const platform = probe?.platform ?? null;

  const turnOn = async (): Promise<void> => {
    setEnabling(true);
    try {
      const outcome = await requestEnable();
      if (outcome.ok) {
        setRestartPending(true);
      } else {
        /* a cancelled Windows prompt is a refusal, not a success: say so */
        toast.error("Protection wasn't turned on", {
          description:
            "Nothing changed on this computer. You can try again any time.",
        });
      }
    } catch (err) {
      toast.error("Protection wasn't turned on", {
        description:
          err instanceof Error && err.message
            ? err.message
            : "The setup did not answer. You can try again.",
      });
    } finally {
      setEnabling(false);
    }
  };

  const heading = restartPending
    ? "Restart to finish"
    : platform === "vm-ready"
      ? "Secure sandbox ready"
      : "Agent isolation";

  const description = restartPending
    ? "Your agents keep working normally until then."
    : probe === null
      ? "Checking this computer's protection…"
      : platform === "vm-ready"
        ? "Your agents run inside an isolated sandbox on this computer."
        : platform === "can-enable"
          ? "Extra protection for your agents. One-time setup, needs a restart."
          : (probe.reason ?? "Standard protection is on. Nothing else is needed.");

  const badge = restartPending ? (
    <QuietBadge tone="pending">Almost on</QuietBadge>
  ) : platform === "vm-ready" ? (
    <QuietBadge tone="success">Protected</QuietBadge>
  ) : platform === "can-enable" ? (
    deferred ? (
      <QuietBadge tone="neutral">Standard protection</QuietBadge>
    ) : (
      <QuietBadge tone="pending">Extra protection available</QuietBadge>
    )
  ) : platform === "unavailable" ? (
    <QuietBadge tone="neutral">Standard protection</QuietBadge>
  ) : null;

  return (
    <section
      aria-labelledby="agent-isolation-title"
      aria-busy={probe === null || enabling}
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-[var(--shape-control)] border border-border bg-secondary/50 text-muted-foreground"
            aria-hidden
          >
            <ShieldCheck className="size-4" strokeWidth={1.7} />
          </span>
          <div className="min-w-0">
            <h3
              id="agent-isolation-title"
              className="text-[length:var(--t-13)] font-semibold text-foreground"
            >
              {heading}
            </h3>
            <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              {description}
            </p>
          </div>
        </div>
        {badge}
      </div>

      {platform === "can-enable" && !restartPending && (
        <div className="mt-3 border-t border-border/60 pt-3">
          {deferred ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                You can turn this on any time from here.
              </p>
              <Button variant="outline" size="sm" onClick={() => setDeferred(false)} className={CALM_MOTION}>
                Turn on protection
              </Button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                onClick={() => setConfirmOpen(true)}
                disabled={enabling}
                className={CALM_MOTION}
              >
                {enabling ? "Turning on protection…" : "Turn on protection"}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDeferred(true)}
                disabled={enabling}
                className={CALM_MOTION}
              >
                Not now
              </Button>
            </div>
          )}
        </div>
      )}

      {restartPending && (
        <p className="mt-3 border-t border-border/60 pt-3 text-[length:var(--t-12)] text-muted-foreground">
          Protection turns on after you restart this computer. Nothing else is needed.
        </p>
      )}

      {platform === "unavailable" && (
        <div className="mt-3 border-t border-border/60 pt-3">
          <Collapsible>
            <CollapsibleTrigger asChild>
              <button
                type="button"
                className={cn(
                  "group inline-flex items-center gap-1 rounded-[var(--shape-control)] px-1 py-0.5 text-[length:var(--t-12)] font-medium text-foreground/80 hover:text-foreground",
                  focusRing(),
                )}
              >
                Learn more
                <ChevronDown
                  className="size-3.5 transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                  strokeWidth={1.7}
                  aria-hidden
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-2 rounded-[var(--shape-control)] border border-border bg-secondary/30 p-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                <p>
                  Standard protection keeps agents inside the app's own guardrails: they can only
                  use the tools you allow, and every action is checked before it runs.
                </p>
                <p className="mt-2">
                  The optional extra protection adds a separate virtual computer around each
                  agent, so a mistake inside one agent cannot reach another agent's files or the
                  rest of this PC.
                </p>
                <p className="mt-2">How you use the app is the same in either mode.</p>
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      )}

      <CloudRow />

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent className="motion-reduce:animate-none">
          <AlertDialogHeader>
            <AlertDialogTitle>Turn on extra protection?</AlertDialogTitle>
            <AlertDialogDescription>
              Windows will ask you to approve this change. Your agents and files stay as they
              are. You will need to restart this computer afterwards.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={enabling} className={CALM_MOTION}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={enabling}
              className={CALM_MOTION}
              onClick={() => {
                void turnOn();
              }}
            >
              Turn it on
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/* ------- the cloud option: honest about what this build has ------- */

function CloudRow() {
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 px-3 py-2">
      <span className="inline-flex items-center gap-2 text-[length:var(--t-12)] font-medium text-foreground">
        <Cloud className="size-3.5 text-muted-foreground" strokeWidth={1.7} aria-hidden />
        Run agents in the cloud instead
      </span>
      <span className="inline-flex flex-wrap items-center gap-2">
        <span className="text-[length:var(--t-11)] text-muted-foreground">
          Cloud agents aren't available in this build.
        </span>
        <button
          type="button"
          disabled
          aria-disabled="true"
          className="cursor-not-allowed rounded-[var(--shape-control)] border border-border bg-background/60 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground opacity-60"
        >
          Not available
        </button>
      </span>
    </div>
  );
}

/* ------- one-time notice ------- */

export function IsolationNoticeBanner() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    let alive = true;
    Promise.all([readProbe(), readNoticeSeen()])
      .then(([probe, seen]) => {
        if (!alive) return;
        if (probe.platform !== "vm-ready" && !seen) setVisible(true);
      })
      .catch(() => {
        /* No notice is better than an error for a first-run read failure. */
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!visible) return null;

  const dismiss = (): void => {
    setVisible(false);
    void markNoticeSeen().catch(() => undefined);
  };

  return (
    <div
      role="region"
      aria-label="Agent protection notice"
      className="flex items-start justify-between gap-3 rounded-xl border border-border bg-secondary/40 px-3 py-2.5"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <ShieldCheck
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
          strokeWidth={1.7}
          aria-hidden
        />
        <div className="min-w-0">
          <p className="text-[length:var(--t-12)] font-medium text-foreground">
            Agent protection on this computer
          </p>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Review how your agents are isolated. This notice appears once.
          </p>
        </div>
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss agent protection notice"
        className={cn(
          "rounded-[var(--shape-control)] p-1 text-muted-foreground hover:bg-accent/60 hover:text-foreground",
          focusRing(),
        )}
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
