"use client";

import { useEffect, useMemo, useState } from "react";
import { Info } from "@/components/ui/icons";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/orbit-toast";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import {
  contextCapFor,
  effortFor,
  effortLevel,
  isFavorite,
  isModelHidden,
  isThinkingOn,
  modelPrefKey,
  readModelPreferences,
  setContextCap,
  setModelEffort,
  setModelThinking,
  toggleModelHidden,
  useModelPreferences,
  type ModelEffort,
} from "@/lib/model-preferences";
import { ContextWindowSlider } from "../settings/context-window-slider";
import { EFFORT_CHOICES } from "./model-picker-panel";
import { cn } from "@/lib/utils";

/* ============================================================================
   MODEL SETTINGS MODAL
   ----------------------------------------------------------------------------
   Opened from the model picker's "Manage models" button. One table tunes what
   this machine prefers about every declared model: thinking, thinking effort,
   picker visibility and the context cap. Draft changes stay local until Save
   settings; Cancel and the close button restore the live store. The same
   preference store feeds the picker and Settings > Models, so there is one
   truth and no second cache. The footnote says plainly that a response already
   in progress keeps its settings.
   ========================================================================= */

type Scope = "default" | "custom";

interface DraftRow {
  thinking: boolean;
  effort: ModelEffort;
  visible: boolean;
  cap: number | null;
}

const EFFORT_LABEL: Record<string, string> = {
  default: "Default",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Maximum",
};

function customised(prefs: ReturnType<typeof readModelPreferences>, key: string): boolean {
  return (
    isFavorite(prefs, key) ||
    !isThinkingOn(prefs, key) ||
    effortLevel(effortFor(prefs, key)) !== "default" ||
    isModelHidden(prefs, key) ||
    contextCapFor(prefs, key) !== undefined
  );
}

function draftFor(
  models: OsModel[],
  prefs: ReturnType<typeof readModelPreferences>,
): Record<string, DraftRow> {
  return Object.fromEntries(
    models.map((model) => {
      const key = modelPrefKey(model.providerId, model.name);
      return [
        key,
        {
          thinking: isThinkingOn(prefs, key),
          effort: effortLevel(effortFor(prefs, key)),
          visible: !isModelHidden(prefs, key),
          cap: contextCapFor(prefs, key) ?? null,
        } satisfies DraftRow,
      ];
    }),
  );
}

function QuestionTip({ label, tip }: { label: string; tip: string }) {
  return (
    <span
      role="img"
      aria-label={label}
      title={tip}
      className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border text-[length:var(--t-10)] font-semibold leading-none text-muted-foreground"
    >
      ?
    </span>
  );
}

export interface ModelSettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  models: OsModel[];
  providers: OsProvider[];
}

export function ModelSettingsModal({
  open,
  onOpenChange,
  models,
  providers,
}: ModelSettingsModalProps) {
  const prefs = useModelPreferences();
  const [scope, setScope] = useState<Scope>("default");
  const [draft, setDraft] = useState<Record<string, DraftRow>>({});

  const providerName = useMemo(() => {
    const byId = new Map(providers.map((provider) => [provider.id, provider.name]));
    return (id: string) => byId.get(id) ?? id;
  }, [providers]);

  const rows = useMemo(() => {
    const list = models.filter((model) => {
      if (scope === "default") return true;
      return customised(prefs, modelPrefKey(model.providerId, model.name));
    });
    return list
      .slice()
      .sort(
        (a, b) =>
          providerName(a.providerId).localeCompare(providerName(b.providerId)) ||
          a.name.localeCompare(b.name),
      );
  }, [models, scope, prefs, providerName]);

  /* seed the draft from the live store whenever the dialog opens or the
     catalog changes, so it never shows stale opinions */
  useEffect(() => {
    if (!open) return;
    setDraft(draftFor(models, readModelPreferences()));
  }, [open, models]);

  const setRow = (key: string, patch: Partial<DraftRow>) =>
    setDraft((prev) => ({ ...prev, [key]: { ...prev[key], ...patch } }));

  const close = () => {
    setDraft(draftFor(models, readModelPreferences()));
    onOpenChange(false);
  };

  const save = () => {
    const live = readModelPreferences();
    for (const model of models) {
      const key = modelPrefKey(model.providerId, model.name);
      const next = draft[key];
      if (!next) continue;
      if (next.thinking !== isThinkingOn(live, key)) setModelThinking(key, next.thinking);
      if (next.effort !== effortLevel(effortFor(live, key))) setModelEffort(key, next.effort);
      if (next.visible !== !isModelHidden(live, key)) toggleModelHidden(key);
      if (next.cap !== (contextCapFor(live, key) ?? null)) setContextCap(key, next.cap);
    }
    toast.success("Model settings saved", {
      description: "The composer picker reflects the changes from the next turn.",
    });
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent
        className="flex max-h-[min(86dvh,760px)] w-[min(920px,calc(100vw-2rem))] max-w-none flex-col gap-0 overflow-hidden rounded-[14px] border border-border bg-card p-0 shadow-[0_28px_80px_-20px_var(--elev-shade)] sm:max-w-[920px]"
        showCloseButton
      >
        <DialogTitle className="sr-only">Model settings</DialogTitle>
        <DialogDescription className="sr-only">
          Configure thinking, effort, visibility and context window per model.
        </DialogDescription>

        {/* header: clean underline tabs on the left, close button top-right */}
        <div className="flex shrink-0 items-center gap-6 px-5 pt-3 pr-12">
          <div
            role="tablist"
            aria-label="Model settings scope"
            className="flex items-center gap-5"
          >
            {(
              [
                { id: "default" as const, label: "Default" },
                { id: "custom" as const, label: "Custom" },
              ]
            ).map((tab) => {
              const on = scope === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  onClick={() => setScope(tab.id)}
                  onKeyDown={(event) => {
                    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                    event.preventDefault();
                    setScope(scope === "default" ? "custom" : "default");
                  }}
                  className={cn(
                    "relative pb-3 text-[length:var(--t-13)] font-medium transition-colors duration-150 motion-reduce:transition-none",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    on
                      ? "text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {tab.label}
                  {on && (
                    <span
                      aria-hidden
                      className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-foreground"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* configuration table */}
        <div className="scrollbar-minimal min-h-0 flex-1 overflow-auto border-t border-border px-5 pb-3">
          {rows.length === 0 ? (
            <p className="py-12 text-center text-[length:var(--t-13)] text-muted-foreground">
              {scope === "custom"
                ? "No customized models yet. Change a setting in Default and save it."
                : "No models declared yet."}
            </p>
          ) : (
            <table className="w-full min-w-[700px] border-collapse text-left">
              <thead className="sticky top-0 z-20 bg-card">
                <tr className="border-b border-border">
                  <th className="py-3 pr-3 text-[length:var(--t-12)] font-medium text-muted-foreground">
                    Model
                  </th>
                  <th className="w-24 px-3 py-3 text-[length:var(--t-12)] font-medium text-muted-foreground">
                    Thinking
                  </th>
                  <th className="w-40 px-3 py-3 text-[length:var(--t-12)] font-medium text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      Thinking effort
                      <QuestionTip
                        label="About thinking effort"
                        tip="How much deliberation the model spends before answering."
                      />
                    </span>
                  </th>
                  <th className="w-24 px-3 py-3 text-[length:var(--t-12)] font-medium text-muted-foreground">
                    Visibility
                  </th>
                  <th className="w-56 py-3 pl-3 text-[length:var(--t-12)] font-medium text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      Context window
                      <QuestionTip
                        label="About context window"
                        tip="The most context this workspace allows the model to spend."
                      />
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/50">
                {rows.map((model) => {
                  const key = modelPrefKey(model.providerId, model.name);
                  const row = draft[key] ?? {
                    thinking: isThinkingOn(prefs, key),
                    effort: effortLevel(effortFor(prefs, key)),
                    visible: !isModelHidden(prefs, key),
                    cap: contextCapFor(prefs, key) ?? null,
                  };
                  const reasons = (model.capabilities ?? []).includes("reasoning");
                  return (
                    <tr
                      key={`${model.providerId}:${model.name}`}
                      className="transition-colors duration-120 hover:bg-secondary/25"
                    >
                      <td className="py-3.5 pr-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            aria-hidden
                            className="flex size-8 shrink-0 items-center justify-center rounded-[9px] border border-border bg-secondary/50 text-[length:var(--t-12)] font-semibold text-foreground"
                          >
                            {(providerName(model.providerId).trim()[0] ?? model.name[0] ?? "M").toUpperCase()}
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-[length:var(--t-13)] font-medium text-foreground">
                              {model.name}
                            </span>
                            <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                              {providerName(model.providerId)}
                            </span>
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-3.5">
                        {reasons ? (
                          <Switch
                            aria-label={`Thinking for ${model.name}`}
                            checked={row.thinking}
                            onCheckedChange={(checked) => setRow(key, { thinking: checked })}
                          />
                        ) : (
                          <span className="text-[length:var(--t-13)] text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5">
                        {reasons && row.thinking ? (
                          <Select
                            value={row.effort}
                            onValueChange={(value) =>
                              setRow(key, { effort: value as ModelEffort })
                            }
                          >
                            <SelectTrigger
                              aria-label={`Thinking effort for ${model.name}`}
                              className="h-8 w-full rounded-[var(--shape-control)] border-border bg-secondary/40 text-[length:var(--t-12)]"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {EFFORT_CHOICES.map((choice) => (
                                <SelectItem key={choice.id} value={choice.id}>
                                  {EFFORT_LABEL[choice.id] ?? choice.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        ) : (
                          <span className="text-[length:var(--t-13)] text-muted-foreground">-</span>
                        )}
                      </td>
                      <td className="px-3 py-3.5">
                        <Switch
                          aria-label={`Visibility for ${model.name}`}
                          checked={row.visible}
                          onCheckedChange={(checked) => setRow(key, { visible: checked })}
                        />
                      </td>
                      <td className="py-3.5 pl-3">
                        <ContextWindowSlider
                          label={`Context window for ${model.name}`}
                          value={row.cap ?? undefined}
                          reported={model.contextWindow}
                          onChange={(next) => setRow(key, { cap: next })}
                          className="max-w-none"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* footer: one honest sentence, then cancel and save */}
        <div className="flex shrink-0 flex-col gap-3 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-[length:var(--t-11)] text-muted-foreground">
            <Info className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
            <span>Applies to all tasks. Responses in progress keep their settings; changes apply from the next turn.</span>
          </p>
          <div className="flex shrink-0 items-center justify-end gap-2">
            <button
              type="button"
              onClick={close}
              className="inline-flex h-9 items-center justify-center rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors duration-150 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 motion-reduce:transition-none"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              className="inline-flex h-9 items-center justify-center rounded-[var(--shape-control)] bg-primary px-3.5 text-[length:var(--t-12)] font-semibold text-primary-foreground transition-opacity duration-150 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-offset-2 focus-visible:ring-offset-card motion-reduce:transition-none"
            >
              Save settings
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
