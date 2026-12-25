"use client";

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { useState } from "react";
import { ChevronRight } from '@/components/ui/icons';
import { formatDuration } from "@/components/os/primitives";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { LedgerNode } from "./run-ledger";

/* ============================================================================
   SESSION MODULE — thinking block
   ----------------------------------------------------------------------------
   One row of the run ledger: a node on the rail, "Thought", a one-line
   preview of the reasoning, and the span it took. Clicking opens the full
   reasoning under the label. While reasoning still streams the node is the
   activity radar and the label breathes letter by letter (LiveWord); it settles into the
   check node the moment thinking ends.
   ========================================================================= */

export interface ThinkingBlockProps {
  thinking: string;
  /** measured (live) or turn-estimated (seeded) reasoning span */
  durationMs: number;
  /** open by default — live turns open while the reasoning streams in */
  defaultOpen?: boolean;
  /** true while the reasoning is still streaming (before thinking_end) */
  streaming?: boolean;
}

export function ThinkingBlock({
  thinking,
  durationMs,
  defaultOpen = false,
  streaming = false,
}: ThinkingBlockProps) {
  const [open, setOpen] = useState(defaultOpen);
  const preview = thinking.replace(/\s+/g, " ").trim();

  return (
    <Collapsible open={open} onOpenChange={setOpen} className="ledger-row">
      <LedgerNode status={streaming ? "running" : "done"} label={streaming ? "Thinking" : "Thought"} />
      <div className="ledger-body">
        <CollapsibleTrigger
          className="group -mx-1.5 flex min-h-7 w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left text-[length:var(--t-12)] transition-colors duration-150 ease-out hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label={open ? "Collapse reasoning" : "Show reasoning"}
        >
          <span
            className={cn(
              "shrink-0 font-medium",
              streaming ? "text-foreground" : "text-foreground/80",
            )}
          >
            {streaming ? <LiveWord text="Thinking…" /> : "Thought"}
          </span>
          {preview.length > 0 && (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">
              {preview}
            </span>
          )}
          <span className="ml-auto shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {formatDuration(durationMs > 0 ? durationMs : 1200)}
          </span>
          <ChevronRight
            className={cn(
              "size-3 shrink-0 text-muted-foreground transition-transform duration-150 ease-out",
              open && "rotate-90",
            )}
            strokeWidth={1.8}
            aria-hidden
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <blockquote className="mb-1.5 mt-0.5 border-l border-border pl-3 text-[length:var(--t-13)] italic leading-relaxed text-muted-foreground">
            <span className="whitespace-pre-wrap">{thinking}</span>
          </blockquote>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
