"use client";

/* ============================================================================
   GUIDE — Module root
   ----------------------------------------------------------------------------
   The operating manual: the milestone strip up top (onboarding progress with
   done-when criteria), the tab row (Chapters / Tours / Keyboard / Reference),
   the guide-wide search that reaches steps, stops, questions, and terms, and
   the tab bodies themselves. Tab state is module-scope; step progress inside
   the chapter reader is honest module memory that resets on reload — and the
   footer of the reader says so.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, Keyboard, Map, Search, SearchX } from '@/components/ui/icons';
import type {
  GuideChapter,
  GuideTrack,
} from "@/lib/data/company/guide-content";
import {
  chaptersByTrack,
  getChapter,
  GUIDE_FAQS,
  GLOSSARY,
  KEYBOARD_MAP,
  ONBOARDING_MILESTONES,
  searchGuide,
  TRACK_META,
} from "@/lib/data/company/guide-content";
import {
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ChapterReader, completedStepCount } from "./chapter-reader";
import { GUIDE_CHAPTERS_EXTRA } from "./guide-extra";
import { FaqGlossaryPanel } from "./faq-glossary";
import { KeyboardMapPanel } from "./keyboard-map";
import { ProgressRing } from "./shared";
import { ToursPanel } from "./tours-panel";
import { GUIDE_TOURS } from "@/lib/data/company/guide-content";

/* ————————————————————————————————————————————————————————
   Module-scope state — tab + query survive the module's unmount
   ———————————————————————————————————————————————————————— */

interface GuideViewState {
  tab: "chapters" | "tours" | "keyboard" | "reference";
  query: string;
}

let guideMemory: GuideViewState | null = null;

const DEFAULT_VIEW: GuideViewState = { tab: "chapters", query: "" };

const TABS: { value: GuideViewState["tab"]; label: string }[] = [
  { value: "chapters", label: "Chapters" },
  { value: "tours", label: "Tours" },
  { value: "keyboard", label: "Keyboard" },
  { value: "reference", label: "Reference" },
];

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function GuideModule() {
  const [view, setView] = useState<GuideViewState>(() => guideMemory ?? DEFAULT_VIEW);
  useEffect(() => {
    guideMemory = view;
  }, [view]);
  const patch = useCallback(
    (p: Partial<GuideViewState>) => setView((v) => ({ ...v, ...p })),
    [],
  );

  const { tab, query } = view;

  const chapterGroups = useMemo(() => {
    /* the shelf as rendered: the nine core chapters plus the eight deep-dive
       chapters appended to their tracks (the core stays in guide-content.ts;
       the assembly happens here, where the chapter list is defined) */
    const groups = chaptersByTrack();
    const merged: { track: GuideTrack; chapters: GuideChapter[] }[] = groups.map(
      (g) => ({
        track: g.track,
        chapters: [...g.chapters, ...GUIDE_CHAPTERS_EXTRA.filter((c) => c.track === g.track)],
      }),
    );
    /* if an extra ever lands on a track the core has none of, it still
       renders — guarded, never assumed away */
    const known = new Set(groups.map((g) => g.track));
    for (const track of [...new Set(GUIDE_CHAPTERS_EXTRA.map((c) => c.track))]) {
      if (known.has(track)) continue;
      const chapters = GUIDE_CHAPTERS_EXTRA.filter((c) => c.track === track);
      if (chapters.length > 0) merged.push({ track, chapters });
    }
    return merged;
  }, []);
  /* totals read the merged shelf — the header counts what the reader renders
     (tours count two minutes a stop, exactly as the core totals always did) */
  const steps = useMemo(
    () => chapterGroups.reduce((a, g) => a + g.chapters.reduce((x, c) => x + c.steps.length, 0), 0),
    [chapterGroups],
  );
  const minutes = useMemo(
    () =>
      chapterGroups.reduce(
        (a, g) => a + g.chapters.reduce((x, c) => x + c.steps.reduce((y, s) => y + s.minutes, 0), 0),
        0,
      ) + GUIDE_TOURS.reduce((acc, t) => acc + t.stops.length * 2, 0),
    [chapterGroups],
  );
  const keyboardCount = KEYBOARD_MAP.length;
  const faqCount = GUIDE_FAQS.length;
  const termCount = GLOSSARY.length;

  /* step progress from the chapter reader's module memory — the reader
     broadcasts "guide:progress" on every toggle; the ring listens and
     re-reads the count (event-driven, never effect-driven state) */
  const [doneCount, setDoneCount] = useState(() => completedStepCount());
  useEffect(() => {
    const onProgress = () => setDoneCount(completedStepCount());
    window.addEventListener("guide:progress", onProgress);
    return () => window.removeEventListener("guide:progress", onProgress);
  }, []);

  const searchMode = query.trim().length > 0;
  const hits = useMemo(() => {
    const base = searchGuide(query);
    const q = query.trim().toLowerCase();
    if (!q) return base;
    /* the deep-dive chapters search exactly the way the core nine do —
       same hit shape, same detail line, core results first */
    const extra: typeof base = [];
    for (const c of GUIDE_CHAPTERS_EXTRA) {
      for (const s of c.steps) {
        if (`${s.title} ${s.body} ${s.takeaway}`.toLowerCase().includes(q)) {
          extra.push({ kind: "step", id: s.id, label: s.title, detail: `Ch. ${c.number} · ${c.title}` });
        }
      }
    }
    return [...base, ...extra].slice(0, 24);
  }, [query]);

  const chapterLabelOf = useCallback(
    (id: string) => {
      const ch = getChapter(id);
      return ch ? `chapter ${ch.number} — ${ch.title}` : "the manual";
    },
    [],
  );

  return (
    <PageScroll>
      <PageBody>
        {/* ——— header ——— */}
        <PageHeader
          title="Guide"
          subtitle="How everything works, with short tours and the keyboard shortcuts."
          meta={
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              <span>
                <span className="font-medium text-foreground/80">{chapterGroups.reduce((a, g) => a + g.chapters.length, 0)}</span> chapters
              </span>
              <span aria-hidden className="text-border">·</span>
              <span>
                <span className="font-medium text-foreground/80">{steps}</span> steps
              </span>
              <span aria-hidden className="text-border">·</span>
              <span>~{minutes}m hands-on</span>
              <span aria-hidden className="text-border">·</span>
              <span>
                <span className="font-medium text-foreground/80">{GUIDE_TOURS.length}</span> tours
              </span>
            </span>
          }
          actions={
            <span
              className="flex items-center gap-2 rounded-[var(--shape-control)] border border-border bg-card px-3 py-1.5"
              title="Step progress in this tab — resets on reload, and says so in the reader"
            >
              <ProgressRing done={doneCount} total={steps} />
              <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">onboarding</span>
            </span>
          }
        />

        {/* ——— the milestone strip — every milestone with its done-when ——— */}
        <section aria-label="Onboarding milestones" className="panel-surface rounded-xl p-3.5">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
              The first ten miles
            </h2>
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              done-when criteria, not vibes
            </p>
          </div>
          <ul className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {ONBOARDING_MILESTONES.map((m, i) => (
              <li
                key={m.id}
                style={{ animationDelay: `${Math.min(i * 40, 200)}ms` }}
                className="animate-fade-in flex items-start gap-2 rounded-xl border border-border/70 bg-secondary/30 px-2.5 py-2 transition-colors duration-200 hover:border-foreground/15"
              >
                <span className="mt-px w-4 shrink-0 text-right font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[length:var(--t-12)] font-semibold text-foreground/90">
                    {m.title}
                  </span>
                  <span className="mt-0.5 block text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                    {m.doneWhen}
                  </span>
                </span>
                <span className="shrink-0 font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                  {m.minutes}m
                </span>
              </li>
            ))}
          </ul>
        </section>

        {/* ——— search + tabs ——— */}
        <div className="flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-0 flex-1 basis-56 sm:max-w-80">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                strokeWidth={1.7}
              />
              <Input
                value={query}
                onChange={(e) => patch({ query: e.target.value })}
                placeholder="Search the manual, tours, questions, terms…"
                aria-label="Search the guide"
                className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 text-[length:var(--t-13)] placeholder:text-muted-foreground"
              />
            </div>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {searchMode
                ? `${hits.length} ${hits.length === 1 ? "hit" : "hits"}`
                : `${faqCount} FAQs · ${termCount} terms · ${keyboardCount} keys`}
            </span>
          </div>

          {!searchMode && (
            <div
              role="group"
              aria-label="Guide sections"
              className="flex flex-wrap items-center gap-1.5"
            >
              {TABS.map((t) => {
                const active = tab === t.value;
                const icon =
                  t.value === "chapters" ? (
                    <BookOpen className="size-3" aria-hidden />
                  ) : t.value === "tours" ? (
                    <Map className="size-3" aria-hidden />
                  ) : t.value === "keyboard" ? (
                    <Keyboard className="size-3" aria-hidden />
                  ) : (
                    <Search className="size-3" aria-hidden />
                  );
                return (
                  <button
                    key={t.value}
                    type="button"
                    onClick={() => patch({ tab: t.value })}
                    aria-pressed={active}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out",
                      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
                      active
                        ? "border-ring/25 bg-ring/10 text-ring"
                        : "border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    {icon}
                    {t.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* ——— the body ——— */}
        {searchMode ? (
          hits.length === 0 ? (
            <div className="panel-surface rounded-xl p-8 text-center">
              <SearchX
                className="mx-auto size-5 text-muted-foreground/80"
                strokeWidth={1.6}
                aria-hidden
              />
              <p className="mt-2 text-[length:var(--t-13)] font-medium text-foreground/80">
                Nothing in the guide matches
              </p>
              <p className="mx-auto mt-1 max-w-sm text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                The guide search reaches chapters, steps, tour stops, questions,
                and terms. Try fewer words — or ask a session; the fleet answers,
                and good questions become FAQ entries.
              </p>
            </div>
          ) : (
            <ul className="panel-surface divide-y divide-border/70 overflow-hidden rounded-xl">
              {hits.map((h) => (
                <li
                  key={`${h.kind}-${h.id}`}
                  className="flex items-center gap-2.5 px-3.5 py-2.5"
                >
                  <span className="shrink-0 rounded-full border border-border bg-secondary/50 px-2 py-px font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {h.kind}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[length:var(--t-13)] font-semibold text-foreground/90">
                      {h.label}
                    </span>
                    <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                      {h.detail}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )
        ) : tab === "chapters" ? (
          <>
            {chapterGroups.map((g) => (
              <p key={g.track} className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                <span className="font-semibold text-foreground/80">
                  {TRACK_META[g.track]?.label ?? "More"}: </span>
                {TRACK_META[g.track]?.blurb}
              </p>
            ))}
            <ChapterReader chapters={chapterGroups} />
          </>
        ) : tab === "tours" ? (
          <ToursPanel tours={GUIDE_TOURS} />
        ) : tab === "keyboard" ? (
          <KeyboardMapPanel />
        ) : (
          <FaqGlossaryPanel
            faqs={GUIDE_FAQS}
            glossary={GLOSSARY}
            chapterLabelOf={chapterLabelOf}
          />
        )}
      </PageBody>
    </PageScroll>
  );
}

export default GuideModule;
