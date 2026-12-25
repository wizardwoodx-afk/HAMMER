"use client";

/* ============================================================================
   GUIDE — Keyboard map
   ----------------------------------------------------------------------------
   The reference that agrees exactly with the ? overlay: four context groups,
   search by key or description, kbd chips styled like the Kbd primitive, and
   the binding count honest. If the overlay changes, this changes — they are
   written from the same list.
   ========================================================================= */

import { useMemo, useState } from "react";
import { Search } from '@/components/ui/icons';
import {
  KEYBOARD_CONTEXT_META,
  KEYBOARD_MAP,
  type KeyboardBinding,
} from "@/lib/data/company/guide-content";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { GuideHead } from "./shared";

export function KeyboardMapPanel() {
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      KEYBOARD_MAP.filter(
        (b) => !q || b.desc.toLowerCase().includes(q) || b.keys.join(" ").toLowerCase().includes(q),
      ),
    [q],
  );

  const groups = useMemo(() => {
    const contexts: KeyboardBinding["context"][] = ["global", "composer", "lists", "module-jumps"];
    return contexts
      .map((ctx) => ({ ctx, items: filtered.filter((b) => b.context === ctx) }))
      .filter((g) => g.items.length > 0);
  }, [filtered]);

  return (
    <div className="space-y-3">
      {/* search + count */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-52 sm:max-w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search keys or descriptions…"
            aria-label="Search the keyboard map"
            className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 text-[length:var(--t-13)] placeholder:text-muted-foreground"
          />
        </div>
        <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          {filtered.length} of {KEYBOARD_MAP.length} bindings
        </span>
      </div>

      {/* the groups */}
      {groups.length === 0 ? (
        <div className="panel-surface rounded-xl p-8 text-center">
          <p className="text-[length:var(--t-13)] font-medium text-foreground/80">No binding matches</p>
          <p className="mx-auto mt-1 max-w-sm text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Search keys ("G", "Enter") or descriptions ("search", "sidebar"). The
            map mirrors the ? overlay exactly — if it is not here, it is not in
            the product.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {groups.map(({ ctx, items }) => {
            const meta = KEYBOARD_CONTEXT_META[ctx];
            return (
              <section key={ctx} aria-label={`${meta.label} bindings`} className="panel-surface rounded-xl p-3.5">
                <GuideHead label={meta.label} hint={meta.hint} />
                <ul className="mt-2 divide-y divide-border/70">
                  {items.map((b) => (
                    <li key={b.id} className="flex items-center gap-3 py-2">
                      <span className="flex shrink-0 items-center gap-1">
                        {b.keys.map((k, i) => (
                          <span
                            key={i}
                            className={cn(
                              "inline-flex h-6 min-w-6 items-center justify-center rounded-full border border-border bg-secondary/60 px-2",
                              "font-mono text-[length:var(--t-11)] font-semibold text-foreground/80",
                            )}
                          >
                            {k}
                          </span>
                        ))}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground/80">
                        {b.desc}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}

      <p className="px-1 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
        This map mirrors the ? overlay binding-for-binding — one source of
        truth, rendered twice. A binding that appears in one and not the other
        is a bug, and the fix is filed from the What's new module.
      </p>
    </div>
  );
}
