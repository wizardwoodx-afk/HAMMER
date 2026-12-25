"use client";

/* ============================================================================
   GUIDE — FAQ & glossary
   ----------------------------------------------------------------------------
   Two references in one surface: the FAQ as an accordion of honest answers
   (each linking the chapter that covers it), and the glossary as the
   company's working vocabulary with see-also spine. Search covers both; the
   tab switch remembers which side you were on.
   ========================================================================= */

import { useMemo, useState } from "react";
import { BookMarked, HelpCircle, Search } from '@/components/ui/icons';
import type { FaqEntry, GlossaryTerm } from "@/lib/data/company/guide-content";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { GuideHead } from "./shared";

/* ————————————————————————————————————————————————————————
   The FAQ accordion
   ———————————————————————————————————————————————————————— */

function FaqList({
  faqs,
  chapterLabelOf,
}: {
  faqs: FaqEntry[];
  chapterLabelOf: (id: string) => string;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  if (faqs.length === 0) {
    return (
      <p className="panel-surface rounded-xl p-6 text-center text-[length:var(--t-12)] text-muted-foreground">
        No question matches — try fewer words, or ask in a session; the fleet
        answers, and good questions become FAQ entries by change request.
      </p>
    );
  }

  return (
    <div className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl">
      {faqs.map((f) => {
        const open = openId === f.id;
        return (
          <div key={f.id}>
            <button
              type="button"
              onClick={() => setOpenId(open ? null : f.id)}
              aria-expanded={open}
              className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
            >
              <HelpCircle
                className={cn(
                  "mt-0.5 size-3.5 shrink-0 transition-colors",
                  open ? "text-ring" : "text-muted-foreground/80",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="block text-[length:var(--t-13)] font-semibold leading-snug text-foreground/90">
                  {f.question}
                </span>
                {open && (
                  <span className="mt-1.5 block">
                    <span className="block text-[length:var(--t-12)] leading-relaxed text-foreground/75">
                      {f.answer}
                    </span>
                    <span className="mt-1.5 block text-[length:var(--t-11)] text-muted-foreground">
                      Covered by {chapterLabelOf(f.chapterId)}
                    </span>
                  </span>
                )}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The glossary list
   ———————————————————————————————————————————————————————— */

function GlossaryList({ terms }: { terms: GlossaryTerm[] }) {
  const [openId, setOpenId] = useState<string | null>(null);

  if (terms.length === 0) {
    return (
      <p className="panel-surface rounded-xl p-6 text-center text-[length:var(--t-12)] text-muted-foreground">
        No term matches. The glossary grows by change request — new vocabulary
        that sticks gets an entry with its see-also spine.
      </p>
    );
  }

  return (
    <div className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl">
      {terms.map((t) => {
        const open = openId === t.id;
        return (
          <div key={t.id}>
            <button
              type="button"
              onClick={() => setOpenId(open ? null : t.id)}
              aria-expanded={open}
              className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors duration-150 hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/30"
            >
              <BookMarked
                className={cn(
                  "mt-0.5 size-3.5 shrink-0 transition-colors",
                  open ? "text-ring" : "text-muted-foreground/80",
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-baseline gap-2">
                  <span className="text-[length:var(--t-13)] font-semibold text-foreground/90">{t.term}</span>
                  <span className="font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {t.usedIn.join(" · ")}
                  </span>
                </span>
                {open && (
                  <span className="mt-1 block">
                    <span className="block text-[length:var(--t-12)] leading-relaxed text-foreground/75">
                      {t.definition}
                    </span>
                    {t.seeAlso.length > 0 && (
                      <span className="mt-1.5 block text-[length:var(--t-11)] text-muted-foreground">
                        See also: {t.seeAlso.map((id) => id.replace(/^gl-/, "")).join(", ")}
                      </span>
                    )}
                  </span>
                )}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/* ————————————————————————————————————————————————————————
   The combined panel
   ———————————————————————————————————————————————————————— */

export interface FaqGlossaryProps {
  faqs: FaqEntry[];
  glossary: GlossaryTerm[];
  chapterLabelOf: (id: string) => string;
}

export function FaqGlossaryPanel({ faqs, glossary, chapterLabelOf }: FaqGlossaryProps) {
  const [tab, setTab] = useState<"faq" | "glossary">("faq");
  const [query, setQuery] = useState("");

  const q = query.trim().toLowerCase();

  const filteredFaqs = useMemo(
    () =>
      faqs.filter((f) => !q || `${f.question} ${f.answer}`.toLowerCase().includes(q)),
    [faqs, q],
  );
  const filteredTerms = useMemo(
    () =>
      glossary.filter(
        (t) => !q || `${t.term} ${t.definition}`.toLowerCase().includes(q),
      ),
    [glossary, q],
  );

  return (
    <div className="space-y-3">
      {/* the tab switch + search */}
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="group"
          aria-label="Reference type"
          className="flex items-center gap-0.5 rounded-[var(--shape-control)] border border-border bg-secondary/60 p-0.5"
        >
          <button
            type="button"
            onClick={() => setTab("faq")}
            aria-pressed={tab === "faq"}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
              tab === "faq"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            FAQ
            <span className="font-mono text-[length:var(--t-11)] tabular-nums opacity-70">
              {filteredFaqs.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setTab("glossary")}
            aria-pressed={tab === "glossary"}
            className={cn(
              "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out",
              "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
              tab === "glossary"
                ? "bg-card text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Glossary
            <span className="font-mono text-[length:var(--t-11)] tabular-nums opacity-70">
              {filteredTerms.length}
            </span>
          </button>
        </div>

        <div className="relative min-w-0 flex-1 basis-52 sm:max-w-72">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.7}
          />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tab === "faq" ? "Search questions…" : "Search terms…"}
            aria-label={tab === "faq" ? "Search the FAQ" : "Search the glossary"}
            className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 text-[length:var(--t-13)] placeholder:text-muted-foreground"
          />
        </div>
      </div>

      {/* the lists */}
      {tab === "faq" ? (
        <>
          <GuideHead label="Frequently asked" hint="honest answers only" />
          <FaqList faqs={filteredFaqs} chapterLabelOf={chapterLabelOf} />
        </>
      ) : (
        <>
          <GuideHead label="Working vocabulary" hint="the glossary" />
          <GlossaryList terms={filteredTerms} />
        </>
      )}
    </div>
  );
}
