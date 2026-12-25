"use client";

/* ============================================================================
   SETTINGS · READY STATE
   ----------------------------------------------------------------------------
   The zero-config path, made the loud one. The app ships with a working
   model, so the first thing a new owner should read is "Ready to go" — not a
   form asking for a key. Setting up a different model service is optional and
   lives behind OwnModelSection: one click away, never in the way.
   ========================================================================= */

import { useState, type ReactNode } from "react";
import { CheckCircle2, ChevronRight } from '@/components/ui/icons';
import { cn } from "@/lib/utils";

/** The "Ready to go" banner: what works now, before anything is configured. */
export function ReadyCard({
  title = "Ready to go",
  children,
  detail,
}: {
  title?: string;
  children: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-success/25 bg-success/[0.06] px-4 py-3.5"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-success/12 text-success"
        >
          <CheckCircle2 className="size-4" strokeWidth={2} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            {title}
          </h3>
          <div className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            {children}
          </div>
          {detail && (
            <div className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
              {detail}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * A collapsible secondary section. `defaultOpen` can flip after the settings
 * manifest loads; until the owner touches it, the section follows that truth.
 * Content stays mounted (hidden when closed) so nothing inside loses state.
 */
export function OwnModelSection({
  id,
  label,
  hint,
  defaultOpen,
  children,
}: {
  /** the id of the controlled region, unique per tab */
  id: string;
  label: string;
  hint?: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [choice, setChoice] = useState<boolean | null>(null);
  const expanded = choice ?? defaultOpen;
  return (
    <section className="rounded-xl border border-border/70">
      <h3 className="m-0">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setChoice(!expanded)}
          className="flex w-full items-center gap-2 rounded-xl px-3.5 py-3 text-left transition-colors duration-150 hover:bg-accent/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
        >
          <ChevronRight
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
          <span className="min-w-0 flex-1 text-[length:var(--t-13)] font-medium text-foreground">
            {label}
          </span>
          {hint && (
            <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
              {hint}
            </span>
          )}
        </button>
      </h3>
      <div id={id} hidden={!expanded} className="border-t border-border/60 px-3.5 py-3.5">
        {children}
      </div>
    </section>
  );
}
