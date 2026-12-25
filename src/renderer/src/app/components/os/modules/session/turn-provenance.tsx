"use client";

import type { ReactNode } from "react";
import { RotateCcw, Square } from '@/components/ui/icons';
import { formatDuration, formatTokens } from "@/components/os/primitives";
import type { LiveTurn } from "./use-live-session";

/* ============================================================================
   SESSION MODULE — turn provenance
   ----------------------------------------------------------------------------
   The 2027 provenance law: premium interfaces show HOW work happened, not
   just what it produced. Once a turn settles, its footer stops being a
   plain metrics line and becomes a receipt — model, duration, tokens, the
   wall-clock second it finished, and the number of steps it took — all in
   the house mono, tabular, muted. One line, still calm; but now the line
   is evidence. The trailing states (stopped by you, stream interrupted,
   resume) ride the same receipt as the last entries.
   ========================================================================= */

/** wall-clock time, 14:32 */
function wallClock(iso: string, extraMs = 0): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const d = new Date(t + extraMs);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const Sep = () => <span aria-hidden className="text-muted-foreground/30">·</span>;

export interface TurnProvenanceProps {
  turn: LiveTurn;
  /** offered only when this is the last agent turn — rides the receipt */
  onRegenerate?: () => void;
  /** trailing node after the provenance entries (kept for future receipts) */
  children?: ReactNode;
}

export function TurnProvenance({ turn, onRegenerate, children }: TurnProvenanceProps) {
  const at = wallClock(turn.startedAt, turn.durationMs);
  const tokens = turn.tokens?.output ?? 0;

  /* only what is known, so no separator ever stands beside nothing */
  const facts = [
    turn.model,
    turn.durationMs > 0 && formatDuration(turn.durationMs),
    tokens > 0 && `${formatTokens(tokens)} tokens`,
    at,
  ].filter((fact): fact is string => Boolean(fact));

  return (
    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
      {facts.map((fact, index) => (
        <span key={fact} className="inline-flex items-center gap-x-1.5">
          {index > 0 && <Sep />}
          {fact}
        </span>
      ))}
      {turn.stopKind === "user" && (
        <span className="inline-flex items-center gap-1 font-sans text-muted-foreground">
          <Sep />
          <Square className="size-2 rounded-[1.5px] bg-current" strokeWidth={0} aria-hidden />
          Stopped by you
        </span>
      )}
      {turn.stopKind === "wire" && (
        <span className="inline-flex items-center gap-1.5 font-sans text-[color-mix(in_oklch,var(--warning)_85%,var(--foreground))]">
          <Sep />
          Stream interrupted
          {onRegenerate && (
            <button
              type="button"
              onClick={onRegenerate}
              className="inline-flex h-5 items-center gap-1 rounded-[var(--shape-control)] border border-border px-2 text-[length:var(--t-11)] font-medium transition-[background-color,transform] duration-150 ease-out hover:bg-accent active:scale-95 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <RotateCcw className="size-2.5" strokeWidth={2} aria-hidden />
              Resume
            </button>
          )}
        </span>
      )}
      {children}
    </div>
  );
}
