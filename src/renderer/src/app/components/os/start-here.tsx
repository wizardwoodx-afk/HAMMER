"use client";

/* What an empty page says: one line on what will live here, then real jobs to
   give an agent. Choosing one opens a new chat with the words already written,
   so nothing is sent until the person sends it. */

import type { ReactNode } from "react";
import { ArrowUpRight } from "@/components/ui/icons";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

export interface Starter {
  title: string;
  /** The words put into the new chat. Square brackets mark what to fill in. */
  prompt: string;
}

export function StartHere({
  title,
  description,
  starters,
  action,
  className,
}: {
  title: string;
  description: string;
  starters: readonly Starter[];
  action?: ReactNode;
  className?: string;
}) {
  const setComposerDraft = useSelfImpulse((state) => state.setComposerDraft);
  const requestNewSession = useSelfImpulse((state) => state.requestNewSession);
  return (
    <section aria-label={title} className={cn("py-8", className)}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-serif text-[length:var(--t-18)] text-foreground">{title}</p>
          <p className="mt-1 max-w-[60ch] text-[length:var(--t-13)] leading-relaxed text-muted-foreground">{description}</p>
        </div>
        {action}
      </div>
      <ul className="mt-5 grid gap-x-8 sm:grid-cols-2">
        {starters.map((starter) => (
          <li key={starter.title} className="border-t border-border/60">
            <button
              type="button"
              onClick={() => {
                requestNewSession();
                setComposerDraft(starter.prompt);
              }}
              className="group flex w-full items-start gap-3 rounded-lg py-3.5 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[length:var(--t-14)] font-medium text-foreground">{starter.title}</span>
                <span className="mt-0.5 line-clamp-2 block text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{starter.prompt}</span>
              </span>
              <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" strokeWidth={1.7} aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
