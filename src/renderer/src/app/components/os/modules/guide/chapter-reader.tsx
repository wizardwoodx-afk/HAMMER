"use client";

/* ============================================================================
   GUIDE — The chapter reader
   ----------------------------------------------------------------------------
   The manual as a two-pane reader: chapters left (numbered, with step counts
   and minutes), steps right (the body rendered by ManualMarkdown, the
   takeaway, the tips, the cross-link, prev/next). Step completion toggles in
   module-scope memory — honest: it resets on reload, and the header says so.
   j/k walks chapters, ArrowLeft/ArrowRight walks steps within one.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import { BookOpen, Check, ChevronLeft, ChevronRight, Lightbulb } from '@/components/ui/icons';
import type { GuideChapter, GuideStep } from "@/lib/data/company/guide-content";
import { ManualMarkdown } from "./markdown";
import { Callout, GuideHead, MinutesChip, ModuleJump } from "./shared";
import { cn } from "@/lib/utils";

/* ————————————————————————————————————————————————————————
   Module-scope progress — resets on reload, and says so
   ———————————————————————————————————————————————————————— */

let progressMemory: Record<string, boolean> = {};

export function completedStepCount(): number {
  return Object.values(progressMemory).filter(Boolean).length;
}

/* ————————————————————————————————————————————————————————
   One step card
   ———————————————————————————————————————————————————————— */

function StepCard({
  chapter,
  step,
  index,
  total,
  done,
  onToggleDone,
  onPrev,
  onNext,
  hasPrev,
  hasNext,
}: {
  chapter: GuideChapter;
  step: GuideStep;
  index: number;
  total: number;
  done: boolean;
  onToggleDone: () => void;
  onPrev: () => void;
  onNext: () => void;
  hasPrev: boolean;
  hasNext: boolean;
}) {
  return (
    <article
      aria-label={`Chapter ${chapter.number}, step ${index + 1}: ${step.title}`}
      className="panel-surface rounded-xl p-4"
    >
      {/* header: chapter, step, minutes */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
          ch.{chapter.number} · step {index + 1}/{total}
        </span>
        <MinutesChip minutes={step.minutes} />
        <span
          className={cn(
            "ml-auto inline-flex items-center gap-1.5 rounded-full border px-2 py-px text-[length:var(--t-11)] font-medium leading-[1.6] transition-colors duration-200",
            done
              ? "border-success/25 bg-success/10 text-success"
              : "border-border bg-secondary/50 text-muted-foreground",
          )}
        >
          {done ? (
            <>
              <Check className="size-2.5" strokeWidth={2.4} aria-hidden /> done
            </>
          ) : (
            "mark when done"
          )}
        </span>
      </div>

      <h4 className="mt-1.5 text-[length:var(--t-14)] font-semibold leading-snug text-foreground">
        {step.title}
      </h4>

      {/* the body — rendered markdown */}
      <div className="mt-2.5">
        <ManualMarkdown content={step.body} />
      </div>

      {/* the takeaway */}
      <div className="mt-3 rounded-xl border border-ring/25 bg-ring/5 p-2.5">
        <p className="text-[length:var(--t-12)] leading-relaxed text-foreground/85">
          <span className="font-semibold">Takeaway — </span>
          {step.takeaway}
        </p>
      </div>

      {/* tips */}
      {step.tips.length > 0 && (
        <div className="mt-2.5">
          <Callout icon={Lightbulb} label="Field notes">
            <ul className="space-y-1">
              {step.tips.map((tip, i) => (
                <li key={i} className="flex gap-2">
                  <span aria-hidden className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/50" />
                  {tip}
                </li>
              ))}
            </ul>
          </Callout>
        </div>
      )}

      {/* footer: done toggle + module jump + prev/next */}
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border/70 pt-3">
        <button
          type="button"
          onClick={onToggleDone}
          aria-pressed={done}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out",
            "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]",
            done
              ? "border-success/25 bg-success/10 text-success"
              : "border-border bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground",
          )}
        >
          <Check className="size-3" strokeWidth={2.2} aria-hidden />
          {done ? "Step done" : "Mark step done"}
        </button>
        <ModuleJump moduleId={step.targetModule} label={`Open ${step.targetModule}`} />
        <span className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={onPrev}
            disabled={!hasPrev}
            aria-label="Previous step"
            className="inline-flex size-7 items-center justify-center rounded-[var(--shape-control)] border border-border bg-card text-muted-foreground transition duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-90 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <ChevronLeft className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={onNext}
            disabled={!hasNext}
            aria-label="Next step"
            className="inline-flex size-7 items-center justify-center rounded-[var(--shape-control)] border border-border bg-card text-muted-foreground transition duration-200 ease-out hover:bg-accent/50 hover:text-foreground active:scale-90 disabled:opacity-35 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          >
            <ChevronRight className="size-3.5" aria-hidden />
          </button>
        </span>
      </div>
    </article>
  );
}

/* ————————————————————————————————————————————————————————
   The reader
   ———————————————————————————————————————————————————————— */

export interface ChapterReaderProps {
  chapters: { track: GuideChapter["track"]; chapters: GuideChapter[] }[];
}

export function ChapterReader({ chapters }: ChapterReaderProps) {
  const flat = useMemo(() => chapters.flatMap((g) => g.chapters), [chapters]);
  const [chapterId, setChapterId] = useState(flat[0]?.id ?? "");
  const [stepIndex, setStepIndex] = useState(0);
  const [progress, setProgress] = useState<Record<string, boolean>>(() => ({ ...progressMemory }));

  /* empty guide content is a legal input (nothing to read), never a crash */
  const chapter = flat.find((c) => c.id === chapterId) ?? flat[0];
  const step: GuideStep | undefined = chapter?.steps[stepIndex];

  const syncProgress = useCallback((next: Record<string, boolean>) => {
    progressMemory = next;
    setProgress(next);
  }, []);

  const toggleDone = useCallback(() => {
    if (!step) return;
    const next = { ...progressMemory, [step.id]: !progressMemory[step.id] };
    syncProgress(next);
    /* the header's progress ring listens for this */
    window.dispatchEvent(new CustomEvent("guide:progress"));
  }, [step, syncProgress]);

  const goToChapter = useCallback((id: string) => {
    setChapterId(id);
    setStepIndex(0);
  }, []);

  const prev = useCallback(() => setStepIndex((i) => Math.max(i - 1, 0)), []);
  const next = useCallback(
    () => setStepIndex((i) => Math.min(i + 1, (chapter?.steps.length ?? 1) - 1)),
    [chapter?.steps.length],
  );

  /* keyboard: arrows walk steps within the chapter (when not in a field) */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [next, prev]);

  if (!chapter || !step) return null;

  const chapterDone = chapter.steps.filter((s) => progress[s.id]).length;

  return (
    <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
      {/* ——— chapter rail ——— */}
      <nav
        aria-label="Guide chapters"
        className="w-full shrink-0 space-y-3 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-9rem)] lg:w-64 lg:overflow-y-auto lg:pr-0.5 lg:scrollbar-minimal"
      >
        {chapters.map((group) => (
          <div key={group.track}>
            <GuideHead
              label={
                group.track === "first_week"
                  ? "First week"
                  : group.track === "running_work"
                    ? "Running work"
                    : "Administration"
              }
              hint={`${group.chapters.length} ch.`}
            />
            <ul className="mt-1.5 space-y-1">
              {group.chapters.map((c) => {
                const active = c.id === chapter.id;
                const doneCount = c.steps.filter((s) => progress[s.id]).length;
                const mins = c.steps.reduce((a, s) => a + s.minutes, 0);
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => goToChapter(c.id)}
                      aria-current={active ? "true" : undefined}
                      className={cn(
                        "flex w-full items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition duration-200 ease-out",
                        "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.98]",
                        active
                          ? "border-ring/25 bg-ring/10"
                          : "border-border bg-card hover:border-foreground/15 hover:bg-accent/50",
                      )}
                    >
                      <span
                        className={cn(
                          "mt-0.5 shrink-0 font-mono text-[length:var(--t-11)] tabular-nums",
                          active ? "text-ring" : "text-muted-foreground",
                        )}
                      >
                        {String(c.number).padStart(2, "0")}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span
                          className={cn(
                            "block truncate text-[length:var(--t-13)] font-semibold",
                            active ? "text-foreground" : "text-foreground/85",
                          )}
                        >
                          {c.title}
                        </span>
                        <span className="mt-0.5 flex items-center gap-2 text-[length:var(--t-11)] text-muted-foreground">
                          <span className="tabular-nums">
                            {doneCount}/{c.steps.length} done
                          </span>
                          <span aria-hidden className="text-border">·</span>
                          <span className="tabular-nums">{mins}m</span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* ——— the step ——— */}
      <div className="min-w-0 flex-1 space-y-2.5">
        {/* chapter header */}
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h3 className="text-[length:var(--t-15)] font-semibold tracking-tight text-foreground">
            <span className="mr-1.5 font-mono text-[length:var(--t-11)] text-muted-foreground">
              ch.{chapter.number}
            </span>
            {chapter.title}
          </h3>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            {chapterDone}/{chapter.steps.length} steps done
          </span>
        </div>
        <p className="text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
          <span className="font-medium text-foreground/75">After this chapter: </span>
          {chapter.outcome}
        </p>

        <StepCard
          chapter={chapter}
          step={step}
          index={stepIndex}
          total={chapter.steps.length}
          done={!!progress[step.id]}
          onToggleDone={toggleDone}
          onPrev={prev}
          onNext={next}
          hasPrev={stepIndex > 0}
          hasNext={stepIndex < chapter.steps.length - 1}
        />

        {/* the honest footnote about progress */}
        <p className="flex items-center gap-1.5 px-1 text-[length:var(--t-11)] text-muted-foreground">
          <BookOpen className="size-3 shrink-0" aria-hidden />
          Step progress lives in this tab's memory — it resets on reload, and
          says so, because a progress bar that lies about persistence is worse
          than none.
        </p>
      </div>
    </div>
  );
}
