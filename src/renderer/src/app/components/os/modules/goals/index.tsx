"use client";

/* ============================================================================
   GOALS — Module root
   ----------------------------------------------------------------------------
   The long-horizon work from the GoalGraph service, grouped by its three
   honest states: Active, Done, Abandoned. Goals load from the preload
   bridge on mount — never from boot data — and every count in the header
   is computed from the loaded records. "New goal" toggles an inline
   creation panel that writes through the same bridge; a failed load says
   so and offers a retry instead of rendering placeholder goals.
   ========================================================================= */

import { LiveWord } from "@/components/loaders/fade-glow-text";
import { RingLoader } from "@/components/loaders/ring-loader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Plus,
  RefreshCw,
  Trash2,
  TriangleAlert,
  X,
} from "@/components/ui/icons";
import {
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";
import { toast } from "@/lib/orbit-toast";
import type {
  GoalCreateInput,
  GoalRecordView,
  OutcomeCriterionKindView,
} from "@shared/types";
import { cn } from "@/lib/utils";
import { GoalRow } from "./goal-row";
import {
  CRITERION_KIND_OPTIONS,
  GOAL_GROUPS,
  MetaItem,
  byUpdatedDesc,
  criterionNeedsTarget,
  targetPlaceholder,
} from "./shared";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "Get paid faster",
    prompt: "I want late payments under [amount] by [date]. Break that into steps and tell me what to do this week.",
  },
  {
    title: "Fewer lost hours",
    prompt: "I want to cut machine stops by half in three months. Look at the stops on the Desk and suggest where to begin.",
  },
];

/* ————————————————————————————————————————————————————————
   Shared field styling (house input law, local to this panel)
   ———————————————————————————————————————————————————————— */

const INPUT_CLASS =
  "h-9 w-full rounded-[var(--shape-control)] border border-border bg-background px-3 text-[length:var(--t-13)] text-foreground transition-[border-color,box-shadow] duration-150 ease-out outline-none placeholder:text-muted-foreground focus-visible:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-60";

const TEXTAREA_CLASS =
  "w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-3 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground transition-[border-color,box-shadow] duration-150 ease-out outline-none placeholder:text-muted-foreground focus-visible:border-ring/60 focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-60";

const LABEL_CLASS =
  "block text-[length:var(--t-11)] font-medium text-muted-foreground";

const ERROR_CLASS = "mt-1.5 text-[length:var(--t-11)] font-medium text-destructive";

const NEW_GOAL_BUTTON_CLASS =
  "inline-flex h-9 items-center gap-1.5 rounded-[var(--shape-control)] si-key-primary bg-primary px-3.5 text-[length:var(--t-13)] font-medium text-primary-foreground transition-[background-color,box-shadow,transform] duration-200 ease-out hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] disabled:opacity-60 disabled:active:scale-100";

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className={ERROR_CLASS}>
      {message}
    </p>
  );
}

/* ————————————————————————————————————————————————————————
   Creation panel — writes through the bridge, honestly
   ———————————————————————————————————————————————————————— */

interface CriterionDraft {
  key: string;
  description: string;
  kind: OutcomeCriterionKindView;
  target: string;
}

const MAX_CRITERIA = 10;

function CreationPanel({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (goal: GoalRecordView) => void;
}) {
  const [title, setTitle] = useState("");
  const [definitionOfDone, setDefinitionOfDone] = useState("");
  const [maxContinuations, setMaxContinuations] = useState("");
  const [criteria, setCriteria] = useState<CriterionDraft[]>([
    { key: "criterion-1", description: "", kind: "manual", target: "" },
  ]);
  const [titleError, setTitleError] = useState<string | undefined>(undefined);
  const [maxContinuationsError, setMaxContinuationsError] = useState<string | undefined>(
    undefined,
  );
  const [criterionErrors, setCriterionErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const nextKey = useRef(2);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const updateCriterion = (key: string, patch: Partial<CriterionDraft>) => {
    setCriteria((rows) => rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
    setCriterionErrors((errors) => {
      if (!errors[key]) return errors;
      const next = { ...errors };
      delete next[key];
      return next;
    });
  };

  const removeCriterion = (key: string) => {
    setCriteria((rows) => rows.filter((row) => row.key !== key));
    setCriterionErrors((errors) => {
      if (!errors[key]) return errors;
      const next = { ...errors };
      delete next[key];
      return next;
    });
  };

  const addCriterion = () => {
    if (criteria.length >= MAX_CRITERIA) return;
    const key = `criterion-${nextKey.current}`;
    nextKey.current += 1;
    setCriteria((rows) => [...rows, { key, description: "", kind: "manual", target: "" }]);
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;

    const titleTrimmed = title.trim();
    const nextTitleError = !titleTrimmed
      ? "Give the goal a title."
      : titleTrimmed.length > 200
        ? "Keep the title to 200 characters or fewer."
        : undefined;

    let maxContinuationsValue: number | undefined;
    let nextMaxError: string | undefined;
    const maxTrimmed = maxContinuations.trim();
    if (maxTrimmed !== "") {
      const parsed = Number(maxTrimmed);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
        nextMaxError = "Use a whole number from 0 to 100, or leave it blank.";
      } else {
        maxContinuationsValue = parsed;
      }
    }

    const nextCriterionErrors: Record<string, string> = {};
    const criterionInputs: NonNullable<GoalCreateInput["outcomeCriteria"]> = [];
    criteria.forEach((row, index) => {
      const description = row.description.trim();
      const target = row.target.trim();
      if (!description && !target) return; // a wholly empty row is just a blank on the page
      if (!description) {
        nextCriterionErrors[row.key] = `Criterion ${index + 1} needs a description.`;
        return;
      }
      if (description.length > 300) {
        nextCriterionErrors[row.key] = `Criterion ${index + 1} is over 300 characters.`;
        return;
      }
      if (criterionNeedsTarget(row.kind) && !target) {
        nextCriterionErrors[row.key] = `Criterion ${index + 1} needs a target for this kind of check.`;
        return;
      }
      if (target.length > 500) {
        nextCriterionErrors[row.key] = `Criterion ${index + 1}'s target is over 500 characters.`;
        return;
      }
      criterionInputs.push({
        description,
        kind: row.kind,
        ...(target ? { target } : {}),
      });
    });

    setTitleError(nextTitleError);
    setMaxContinuationsError(nextMaxError);
    setCriterionErrors(nextCriterionErrors);
    setFormError(null);

    if (
      nextTitleError ||
      nextMaxError ||
      Object.keys(nextCriterionErrors).length > 0 ||
      criterionInputs.length > MAX_CRITERIA
    ) {
      return;
    }

    const create = window.selfimpulse?.agentSystems?.goalsCreate;
    if (!create) {
      setFormError("The goals bridge isn't available in this window, so the goal was not created.");
      return;
    }

    const input: GoalCreateInput = {
      title: titleTrimmed,
      ...(definitionOfDone.trim() ? { definitionOfDone: definitionOfDone.trim() } : {}),
      ...(criterionInputs.length ? { outcomeCriteria: criterionInputs } : {}),
      ...(maxContinuationsValue !== undefined
        ? { maxContinuations: maxContinuationsValue }
        : {}),
    };

    setSubmitting(true);
    try {
      const created = await create(input);
      onCreated(created);
    } catch (error) {
      const message = error instanceof Error && error.message ? error.message : "The goal was not created.";
      setFormError(message);
      toast.error("Could not create goal", { description: message });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="New goal"
      className="panel-surface mt-4 space-y-4 rounded-xl p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
            New goal
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            A title is enough to start. Add a definition of done and outcome criteria when you
            have them — criteria say how done gets checked.
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          aria-label="Close the new goal panel"
          className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-card text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90 disabled:opacity-60"
        >
          <X className="size-4" strokeWidth={1.7} aria-hidden />
        </button>
      </div>

      {/* ——— title ——— */}
      <div>
        <label htmlFor="goal-create-title" className={LABEL_CLASS}>
          Title
        </label>
        <input
          id="goal-create-title"
          ref={titleRef}
          type="text"
          value={title}
          maxLength={200}
          onChange={(event) => {
            setTitle(event.target.value);
            if (titleError) setTitleError(undefined);
          }}
          placeholder="What does done look like?"
          aria-invalid={!!titleError}
          aria-describedby={titleError ? "goal-create-title-error" : undefined}
          disabled={submitting}
          className={cn(INPUT_CLASS, "mt-1.5")}
        />
        <FieldError id="goal-create-title-error" message={titleError} />
      </div>

      {/* ——— definition of done ——— */}
      <div>
        <label htmlFor="goal-create-dod" className={LABEL_CLASS}>
          Definition of done <span className="normal-case text-muted-foreground">(optional)</span>
        </label>
        <textarea
          id="goal-create-dod"
          value={definitionOfDone}
          maxLength={2000}
          rows={3}
          onChange={(event) => setDefinitionOfDone(event.target.value)}
          placeholder="In your own words, what has to be true for this goal to count as achieved?"
          disabled={submitting}
          className={cn(TEXTAREA_CLASS, "mt-1.5")}
        />
      </div>

      {/* ——— outcome criteria ——— */}
      <fieldset disabled={submitting} className="space-y-2.5">
        <legend className={LABEL_CLASS}>
          Outcome criteria{" "}
          <span className="normal-case text-muted-foreground">
            (optional, up to {MAX_CRITERIA})
          </span>
        </legend>

        {criteria.map((row, index) => {
          const error = criterionErrors[row.key];
          const targetId = `goal-create-criterion-${row.key}-target`;
          return (
            <div
              key={row.key}
              className="space-y-2 rounded-lg border border-border/70 bg-card/50 p-3"
            >
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_11rem_auto] sm:items-start">
                <div>
                  <label htmlFor={`goal-create-criterion-${row.key}-description`} className="sr-only">
                    Criterion {index + 1} description
                  </label>
                  <input
                    id={`goal-create-criterion-${row.key}-description`}
                    type="text"
                    value={row.description}
                    maxLength={300}
                    onChange={(event) =>
                      updateCriterion(row.key, { description: event.target.value })
                    }
                    placeholder="What must be true? — e.g. Report file exists"
                    aria-invalid={!!error}
                    aria-describedby={error ? `goal-create-criterion-${row.key}-error` : undefined}
                    className={INPUT_CLASS}
                  />
                </div>
                <div>
                  <label htmlFor={`goal-create-criterion-${row.key}-kind`} className="sr-only">
                    Criterion {index + 1} check kind
                  </label>
                  <select
                    id={`goal-create-criterion-${row.key}-kind`}
                    value={row.kind}
                    onChange={(event) =>
                      updateCriterion(row.key, {
                        kind: event.target.value as OutcomeCriterionKindView,
                      })
                    }
                    className={cn(INPUT_CLASS, "cursor-pointer")}
                  >
                    {CRITERION_KIND_OPTIONS.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => removeCriterion(row.key)}
                  aria-label={`Remove criterion ${index + 1}`}
                  title={`Remove criterion ${index + 1}`}
                  className="flex size-9 items-center justify-center justify-self-end rounded-[var(--shape-control)] border border-border text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-95"
                >
                  <Trash2 className="size-3.5" strokeWidth={1.7} aria-hidden />
                </button>
              </div>

              {criterionNeedsTarget(row.kind) && (
                <div>
                  <label htmlFor={targetId} className="sr-only">
                    Criterion {index + 1} target
                  </label>
                  <input
                    id={targetId}
                    type="text"
                    value={row.target}
                    maxLength={500}
                    onChange={(event) => updateCriterion(row.key, { target: event.target.value })}
                    placeholder={targetPlaceholder(row.kind)}
                    aria-invalid={!!error}
                    aria-describedby={error ? `goal-create-criterion-${row.key}-error` : undefined}
                    className={INPUT_CLASS}
                  />
                </div>
              )}

              <FieldError id={`goal-create-criterion-${row.key}-error`} message={error} />
            </div>
          );
        })}

        <button
          type="button"
          onClick={addCriterion}
          disabled={submitting || criteria.length >= MAX_CRITERIA}
          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)] font-medium text-muted-foreground transition-colors duration-150 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50"
        >
          <Plus className="size-3.5" strokeWidth={1.7} aria-hidden />
          Add criterion
        </button>
      </fieldset>

      {/* ——— max continuations ——— */}
      <div>
        <label htmlFor="goal-create-max-continuations" className={LABEL_CLASS}>
          Max continuations <span className="normal-case text-muted-foreground">(optional)</span>
        </label>
        <input
          id="goal-create-max-continuations"
          type="number"
          inputMode="numeric"
          min={0}
          max={100}
          step={1}
          value={maxContinuations}
          onChange={(event) => {
            setMaxContinuations(event.target.value);
            if (maxContinuationsError) setMaxContinuationsError(undefined);
          }}
          placeholder="No cap"
          aria-invalid={!!maxContinuationsError}
          aria-describedby={
            maxContinuationsError ? "goal-create-max-continuations-error" : undefined
          }
          disabled={submitting}
          className={cn(INPUT_CLASS, "mt-1.5 w-36")}
        />
        <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
          Retries allowed after a failed check, 0–100. Leave blank for no cap.
        </p>
        <FieldError id="goal-create-max-continuations-error" message={maxContinuationsError} />
      </div>

      {/* ——— bridge failure, in the panel ——— */}
      {formError && (
        <p
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2.5 text-[length:var(--t-12)] leading-relaxed text-destructive"
        >
          <TriangleAlert className="mt-px size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
          <span>{formError}</span>
        </p>
      )}

      {/* ——— actions ——— */}
      <div className="flex items-center justify-end gap-2 border-t border-border pt-3.5">
        <button
          type="button"
          onClick={onCancel}
          disabled={submitting}
          className="inline-flex h-9 items-center rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-13)] font-medium text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-60"
        >
          Cancel
        </button>
        <button type="submit" disabled={submitting} className={NEW_GOAL_BUTTON_CLASS}>
          {submitting ? <><RingLoader size={14} /><LiveWord text="Creating…" /></> : "Create goal"}
        </button>
      </div>
    </form>
  );
}

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function GoalsModule() {
  const [goals, setGoals] = useState<GoalRecordView[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const loadSeq = useRef(0);

  const load = useCallback(async () => {
    const seq = (loadSeq.current += 1);
    try {
      const list = window.selfimpulse?.agentSystems?.goalsList;
      if (!list) throw new Error("The goals bridge isn't available in this window.");
      const next = await list();
      if (seq !== loadSeq.current) return;
      setGoals(Array.isArray(next) ? next : []);
      setLoadError(null);
    } catch (error) {
      if (seq !== loadSeq.current) return;
      setLoadError(
        error instanceof Error && error.message ? error.message : "Goals could not be loaded.",
      );
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const parentTitleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const goal of goals ?? []) map.set(goal.id, goal.title);
    return map;
  }, [goals]);

  const counts = useMemo(() => {
    let active = 0;
    let achieved = 0;
    let abandoned = 0;
    for (const goal of goals ?? []) {
      if (goal.status === "active") active += 1;
      else if (goal.status === "achieved") achieved += 1;
      else if (goal.status === "abandoned") abandoned += 1;
    }
    return { active, achieved, abandoned };
  }, [goals]);

  const toggleExpanded = useCallback((id: string) => {
    setExpandedId((current) => (current === id ? null : id));
  }, []);

  const handleCreated = useCallback(
    (goal: GoalRecordView) => {
      toast.success("Goal created", { description: goal.title });
      setCreating(false);
      setExpandedId(goal.id);
      void load();
    },
    [load],
  );

  const retry = useCallback(() => {
    setLoadError(null);
    void load();
  }, [load]);

  const isInitialLoading = goals === null && !loadError;
  const showEmpty = goals !== null && goals.length === 0 && !loadError;

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0">
        <div className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6">
          <PageHeader
            title="Goals"
            subtitle="Bigger things you are working toward, and how each one is going."
            meta={
              goals !== null && goals.length > 0 ? (
                <>
                  <MetaItem>
                    <span aria-hidden className="os-status-pulse size-1.5 rounded-full bg-ring" />
                    <span className="text-foreground/80">{counts.active}</span> in progress
                  </MetaItem>
                  <MetaItem>
                    <span aria-hidden className="size-1.5 rounded-full bg-success" />
                    {counts.achieved} done
                  </MetaItem>
                  {counts.abandoned > 0 && (
                    <MetaItem>
                      <span aria-hidden className="size-1.5 rounded-full bg-muted-foreground/60" />
                      {counts.abandoned} abandoned
                    </MetaItem>
                  )}
                </>
              ) : undefined
            }
            actions={
              <button
                type="button"
                onClick={() => setCreating((open) => !open)}
                aria-expanded={creating}
                aria-controls="goal-create-panel"
                className={NEW_GOAL_BUTTON_CLASS}
              >
                <Plus className="size-3.5" strokeWidth={1.7} aria-hidden />
                New goal
              </button>
            }
          />

          {creating && (
            <div id="goal-create-panel">
              <CreationPanel onCancel={() => setCreating(false)} onCreated={handleCreated} />
            </div>
          )}
        </div>
      </div>

      <PageScroll>
        <PageBody className="pt-5 pb-10">
          {/* a refresh failure keeps the loaded list and says so */}
          {loadError && goals !== null && (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center gap-2.5 rounded-xl border border-warning/25 bg-warning/10 px-3.5 py-2.5 text-[length:var(--t-13)] text-warning"
            >
              <TriangleAlert className="size-4 shrink-0" strokeWidth={1.7} aria-hidden />
              <span className="min-w-0 flex-1">
                Couldn&apos;t refresh goals — showing the last loaded list. {loadError}
              </span>
              <button
                type="button"
                onClick={retry}
                className="inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border border-warning/30 bg-background/60 px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-[background-color,transform] duration-150 ease-out hover:bg-background active:scale-95 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                <RefreshCw className="size-3" strokeWidth={1.7} aria-hidden />
                Retry
              </button>
            </div>
          )}

          {isInitialLoading ? (
            /* a genuine first load: the shape of what is coming. A refresh keeps the loaded list on screen. */
            <PageSkeleton kind="rows" label="Loading goals" />
          ) : goals === null ? (
            /* initial load failed — honest error, never placeholder goals */
            <div className="panel-surface rounded-xl px-4 py-10 text-center">
              <span className="mx-auto flex size-11 items-center justify-center rounded-xl border border-destructive/25 bg-destructive/10 text-destructive">
                <TriangleAlert className="size-5" strokeWidth={1.5} aria-hidden />
              </span>
              <p className="mt-3 text-[length:var(--t-14)] font-medium text-foreground">
                Couldn&apos;t load goals
              </p>
              <p className="mx-auto mt-1 max-w-sm text-[length:var(--t-13)] leading-relaxed text-muted-foreground">
                {loadError}
              </p>
              <button
                type="button"
                onClick={retry}
                className={cn(NEW_GOAL_BUTTON_CLASS, "mt-4")}
              >
                <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
                Retry
              </button>
            </div>
          ) : showEmpty ? (
            <StartHere
              title="No goals yet"
              description="Something bigger you are working toward. Write what done looks like, and progress is tracked against it."
              starters={STARTERS}
            />
          ) : (
            <div className="space-y-6">
              {GOAL_GROUPS.map((group) => {
                const groupGoals = goals
                  .filter((goal) => group.statuses.includes(goal.status))
                  .sort(byUpdatedDesc);
                if (groupGoals.length === 0) return null;

                return (
                  <section key={group.id} aria-label={`${group.label} goals`} className="space-y-2.5">
                    <div className="flex items-baseline justify-between gap-3">
                      <h2 className="flex items-baseline gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
                        {group.label}
                        <span className="text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
                          {groupGoals.length}
                        </span>
                      </h2>
                      <span className="hidden truncate text-[length:var(--t-11)] text-muted-foreground sm:block">
                        {group.hint}
                      </span>
                    </div>

                    <div role="list" aria-label={`${group.label} goals`} className="space-y-2.5">
                      {groupGoals.map((goal) => (
                        <div role="listitem" key={goal.id} className="min-w-0">
                          <GoalRow
                            goal={goal}
                            parentTitle={
                              goal.parentGoalId
                                ? parentTitleById.get(goal.parentGoalId)
                                : undefined
                            }
                            expanded={expandedId === goal.id}
                            onToggle={toggleExpanded}
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </PageBody>
      </PageScroll>
    </div>
  );
}

export default GoalsModule;
