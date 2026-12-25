"use client";

import { ArrowUpRight } from "@/components/ui/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

/* ============================================================================
   AGENT UI · inline citation
   ----------------------------------------------------------------------------
   The marker a sourced sentence wears: a small numbered chip that opens the
   source it cites - title, locator, the supporting passage and, when the host
   passed it, the claim the marker stands behind. The trigger is a real
   button, so Enter/Space opens the card and Escape closes it; the card is a
   disclosure, not a hover-only affordance.
   ========================================================================= */

export interface InlineCitationSource {
  id: string;
  /** the marker number the prose shows */
  index: number;
  title: string;
  locator?: string;
  href?: string;
  snippet?: string;
}

export interface InlineCitationProps {
  source: InlineCitationSource;
  /** the sentence the marker supports - shown in the card */
  claim?: string;
  onOpenSource?: (source: InlineCitationSource) => void;
  className?: string;
}

export function InlineCitation({ source, claim, onOpenSource, className }: InlineCitationProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Source ${source.index}: ${source.title}`}
          className={cn(
            "mx-0.5 inline-flex h-4 min-w-4 -translate-y-1 items-center justify-center rounded-[3px] border border-border/70 bg-secondary/50 px-1",
            "align-baseline font-mono text-[length:var(--t-11)] leading-none text-muted-foreground",
            "transition-[background-color,border-color,color,transform] duration-150 ease-out",
            "hover:border-ring/40 hover:bg-ring/10 hover:text-foreground active:scale-95",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
            "motion-reduce:transition-none",
            className,
          )}
        >
          <span aria-hidden>{source.index}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={6}
        aria-label={`Source ${source.index} details`}
        className="w-72 p-3 motion-reduce:animate-none"
      >
        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-2">
            <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
              Source {source.index}
            </span>
            {source.href ? (
              <a
                href={source.href}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open source: ${source.title}`}
                className="inline-flex items-center gap-1 rounded-[2px] text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Open
                <ArrowUpRight className="size-3" strokeWidth={1.8} aria-hidden />
              </a>
            ) : onOpenSource ? (
              <button
                type="button"
                onClick={() => onOpenSource(source)}
                className="inline-flex items-center gap-1 rounded-[2px] text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
              >
                Open
                <ArrowUpRight className="size-3" strokeWidth={1.8} aria-hidden />
              </button>
            ) : null}
          </div>

          <p className="text-[length:var(--t-12)] font-medium leading-snug text-foreground">{source.title}</p>

          {source.locator && (
            <p
              className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground"
              title={source.locator}
            >
              {source.locator}
            </p>
          )}

          {source.snippet && (
            <blockquote className="border-l border-border pl-2 text-[length:var(--t-11)] italic leading-relaxed text-muted-foreground">
              {source.snippet}
            </blockquote>
          )}

          {claim && (
            <p className="text-[length:var(--t-11)] leading-relaxed text-foreground/80">
              <span className="text-muted-foreground">Supports: </span>
              {claim}
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
