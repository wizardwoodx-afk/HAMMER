"use client";

/* ============================================================================
   COMPUTER module — ports panel
   ----------------------------------------------------------------------------
   Each forwarded port on the machine: mono port chip, service, status, and
   the public URL when one exists (copy → clipboard → toast). Sleeping
   machines keep their disk but open no sockets — the panel says exactly that.
   The ports are the machine record's own; nothing here is generated.
   ========================================================================= */

import { Check, Copy, ExternalLink, Moon, Radio } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import type { ComputerStatus, OsComputer } from "@/lib/types/selfimpulse";

function copyPublicUrl(url: string) {
  void navigator.clipboard
    .writeText(url)
    .then(() => toast(`Copied ${url}`, { description: "The preview URL is session-scoped." }))
    .catch(() => toast("Clipboard unavailable", { description: url }));
}

/** Open the preview through the validated external-link door; when the
 *  desktop refuses (or is absent) the URL is shown plainly instead. */
async function openPublicUrl(url: string) {
  const api = typeof window === "undefined" ? undefined : window.selfimpulse;
  try {
    if (api?.openExternal && (await api.openExternal(url))) return;
  } catch {
    /* fall through to naming the URL */
  }
  toast("Preview URL", {
    description: `${url} — session-scoped, dies with the machine.`,
  });
}

export function PortsPanel({
  computer,
  status,
}: {
  computer: OsComputer;
  status: ComputerStatus;
}) {
  const asleep = status === "sleeping";
  const stopped = status === "stopped";
  const provisioning = status === "provisioning";

  /* ——— honest closed-ports panel ——— */
  if (asleep || stopped || provisioning) {
    return (
      <div className="panel-surface flex flex-col items-center justify-center gap-3 rounded-xl px-6 py-12 text-center">
        <div className="flex size-11 items-center justify-center rounded-full border border-border bg-card text-muted-foreground">
          <Moon className="size-5" strokeWidth={1.5} aria-hidden />
        </div>
        <div className="space-y-1">
          <p className="text-[length:var(--t-14)] font-medium text-foreground">
            {provisioning ? "Not yet addressable" : asleep ? "Ports closed" : "Machine stopped — no sockets"}
          </p>
          <p className="mx-auto max-w-sm text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
            {provisioning
              ? "Provisioning layers the template image first; ports attach once the machine boots."
              : asleep
                ? `The machine slept after ${computer.idleSleepMin} idle minutes. Its ports re-open when it wakes with its full history.`
                : "The disk is archived. A cold start reattaches the ports when the machine is needed again."}
          </p>
        </div>
      </div>
    );
  }

  const ports = computer.ports ?? [];

  if (ports.length === 0) {
    return (
      <div className="panel-surface flex flex-col items-center justify-center gap-2 rounded-xl px-6 py-12 text-center">
        <div className="flex size-11 items-center justify-center rounded-full border border-border bg-card text-muted-foreground">
          <Radio className="size-5" strokeWidth={1.5} aria-hidden />
        </div>
        <p className="text-[length:var(--t-14)] font-medium text-foreground">No forwarded ports</p>
        <p className="max-w-sm text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          This machine never started a listener.
        </p>
      </div>
    );
  }

  return (
    <div className="panel-surface divide-y divide-border overflow-hidden rounded-xl">
      <div className="flex items-baseline justify-between gap-2 px-4 py-2.5">
        <p className="font-mono text-[length:var(--t-11)] text-muted-foreground">
          <span className="text-foreground/80">{ports.length} socket{ports.length === 1 ? "" : "s"}</span>
          <span className="text-muted-foreground"> on {computer.id}</span>
        </p>
        <p className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">forwarded through the sandbox bridge</p>
      </div>

      {ports.map((p) => (
        <div
          key={p.port}
          className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 transition-colors duration-150 hover:bg-accent/40"
        >
          {/* port chip */}
          <span className="rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2.5 py-1 font-mono text-[length:var(--t-12)] font-semibold tabular-nums text-foreground/90">
            {p.port}
          </span>

          {/* service */}
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-[length:var(--t-12)] text-foreground/90">{p.service}</p>
            {p.publicUrl && (
              <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">{p.publicUrl}</p>
            )}
          </div>

          {/* status: the record carries a forwarded port, not a liveness probe */}
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-success/25 bg-success/10 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-success">
            <span className="size-1.5 rounded-full bg-success" aria-hidden />
            forwarded
          </span>

          {/* actions */}
          <div className="flex shrink-0 items-center gap-1">
            {p.publicUrl && (
              <>
                <button
                  type="button"
                  onClick={() => copyPublicUrl(p.publicUrl!)}
                  aria-label={`Copy public URL for port ${p.port}`}
                  className="flex size-7 items-center justify-center rounded-[var(--shape-control)] border border-border bg-secondary/50 text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <Copy className="size-3.5" strokeWidth={1.7} aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => void openPublicUrl(p.publicUrl!)}
                  aria-label={`Open service ${p.service} on port ${p.port}`}
                  className="flex size-7 items-center justify-center rounded-[var(--shape-control)] border border-border bg-secondary/50 text-muted-foreground transition duration-200 ease-out hover:bg-accent/60 hover:text-foreground active:scale-90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                >
                  <ExternalLink className="size-3.5" strokeWidth={1.7} aria-hidden />
                </button>
              </>
            )}
            {!p.publicUrl && (
              <span className="inline-flex items-center gap-1 font-mono text-[length:var(--t-11)] text-muted-foreground">
                <Check className="size-3" strokeWidth={1.8} aria-hidden />
                bridge-only
              </span>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
