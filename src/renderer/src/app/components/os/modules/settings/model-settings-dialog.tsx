"use client";

/* ============================================================================
   SETTINGS · MANAGE MODELS
   ----------------------------------------------------------------------------
   The Manage models table inside Settings → Models. Two modes, one table:
     · Default — the one route the desktop settings really own: which model
       new sessions open on (saveSettings({ defaultProviderId, defaultModel })),
       picked with the leading radio column.
     · Custom  — this machine's per-model opinions: favorites, thinking,
       thinking effort, picker visibility and a context cap. They live in
       @/lib/model-preferences
       (one localStorage key), which the composer picker reads — visibility
       here IS the picker's visibility, there is no second truth.
   One row per declared model id, joined with the boot catalog for its window,
   tier and capability facts (real data only). Thinking effort appears only
   while Thinking is on. Every control keeps a fixed height so toggling never
   moves the table, and the footnote says plainly what happens to a turn that
   is already running. Rows are real declarations only — no invented models.
   ========================================================================= */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { toast } from "@/lib/orbit-toast";
import type { ProviderPublic, PublicSettings } from "@shared/types";
import {
  THINKING_EFFORT_LEVELS,
  type ThinkingEffortLevel,
} from "@shared/modelCatalog";
import { Info, Pin, Search } from "@/components/ui/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import type { OsModel } from "@/lib/types/selfimpulse";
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
  toggleFavorite,
  toggleModelHidden,
  useModelPreferences,
  type ModelPreferencesState,
} from "@/lib/model-preferences";
import { cn } from "@/lib/utils";
import { rovingTabKeyDown } from "@/lib/roving-tabs";
import { ContextWindowSlider } from "./context-window-slider";
import { GhostButton } from "./shared";

const TIER_ORDER = ["frontier", "balanced", "fast", "cheap", "local"] as const;

const TIER_LABEL: Record<string, string> = {
  frontier: "Frontier",
  balanced: "Balanced",
  fast: "Fast",
  cheap: "Cheap",
  local: "Local",
  declared: "Declared",
};

/* Every rung the shared vocabulary carries, in its display order. The list is
   generated from THINKING_EFFORT_LEVELS so a new rung in the catalog appears
   here without a second edit; an id without a label still renders as itself. */
const EFFORT_LABELS: Record<string, string> = {
  default: "Default",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

const EFFORT_OPTIONS = THINKING_EFFORT_LEVELS.map((id) => ({
  id,
  label: EFFORT_LABELS[id] ?? id,
}));

const MODE_TABS: readonly { id: "default" | "custom"; label: string }[] = [
  { id: "default", label: "Default" },
  { id: "custom", label: "Custom" },
];

interface DraftRow {
  thinking: boolean;
  effort: ThinkingEffortLevel;
  favorite: boolean;
  visible: boolean;
  cap: number | null;
}

interface ModelRow {
  key: string;
  prefKey: string;
  model: string;
  providerId: string;
  providerName: string;
  tier: string;
  reported: number;
  reasons: boolean;
}

/** The draft the table starts from: the live preference store, row by row. */
function draftFromPreferences(
  rows: ModelRow[],
  stored: ModelPreferencesState,
): Record<string, DraftRow> {
  return Object.fromEntries(
    rows.map((row) => [
      row.prefKey,
      {
        thinking: isThinkingOn(stored, row.prefKey),
        effort: effortLevel(effortFor(stored, row.prefKey)),
        favorite: isFavorite(stored, row.prefKey),
        visible: !isModelHidden(stored, row.prefKey),
        cap: contextCapFor(stored, row.prefKey) ?? null,
      },
    ]),
  );
}

export function ModelSettingsPanel({
  providers,
  catalog,
  defaultProviderId,
  defaultModel,
  onSaved,
}: {
  providers: ProviderPublic[];
  /** the boot model catalog: window, tier and capabilities; never invented */
  catalog: OsModel[];
  defaultProviderId?: string;
  defaultModel?: string;
  onSaved: (next: PublicSettings) => void;
}) {
  const prefs = useModelPreferences();

  const rows = useMemo<ModelRow[]>(() => {
    const providerOrder = providers.map((provider) => provider.id);
    const providerRank = (id: string) => {
      const at = providerOrder.indexOf(id);
      return at === -1 ? providerOrder.length : at;
    };
    const tierRank = (tier: string) => {
      const at = (TIER_ORDER as readonly string[]).indexOf(tier);
      return at === -1 ? TIER_ORDER.length : at;
    };
    return providers
      .flatMap((provider) =>
        provider.models.map((model) => {
          const meta = catalog.find(
            (m) => m.providerId === provider.id && (m.name === model || m.id === model),
          );
          return {
            key: `${provider.id}:${model}`,
            prefKey: modelPrefKey(provider.id, model),
            model,
            providerId: provider.id,
            providerName: provider.name,
            tier: meta?.tier ?? "declared",
            reported: meta?.contextWindow ?? 0,
            reasons: meta ? meta.capabilities.includes("reasoning") : true,
          };
        }),
      )
      .sort(
        (x, y) =>
          providerRank(x.providerId) - providerRank(y.providerId) ||
          tierRank(x.tier) - tierRank(y.tier) ||
          x.model.localeCompare(y.model),
      );
  }, [providers, catalog]);

  /* search narrows the table without touching the draft below: a hidden row
     keeps its edits and returns with them when the query clears */
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const needle = query.trim().toLowerCase();
  const filteredRows = useMemo(() => {
    if (!needle) return rows;
    return rows.filter((row) =>
      `${row.model} ${row.providerName}`.toLowerCase().includes(needle),
    );
  }, [rows, needle]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
    searchRef.current?.focus();
  };

  const defaultKey =
    defaultProviderId && defaultModel ? `${defaultProviderId}:${defaultModel}` : "";
  const [tab, setTab] = useState<"default" | "custom">("default");
  const [defaultChoice, setDefaultChoice] = useState("");
  const [draft, setDraft] = useState<Record<string, DraftRow>>({});
  const [saving, setSaving] = useState(false);

  /* seed the table from the live truth whenever the roster or the stored
     default changes (first mount, a save landing, a rename) */
  useEffect(() => {
    const stored = readModelPreferences();
    setDraft(draftFromPreferences(rows, stored));
    setDefaultChoice(rows.some((row) => row.key === defaultKey) ? defaultKey : "");
  }, [rows, defaultKey]);

  const dirty = useMemo(
    () =>
      rows.some((row) => {
        const next = draft[row.prefKey];
        if (!next) return false;
        return (
          next.thinking !== isThinkingOn(prefs, row.prefKey) ||
          next.effort !== effortLevel(effortFor(prefs, row.prefKey)) ||
          next.favorite !== isFavorite(prefs, row.prefKey) ||
          next.visible !== !isModelHidden(prefs, row.prefKey) ||
          next.cap !== (contextCapFor(prefs, row.prefKey) ?? null)
        );
      }),
    [rows, draft, prefs],
  );

  const canSaveDefault =
    tab === "default" && defaultChoice !== "" && defaultChoice !== defaultKey;
  const canSave = tab === "default" ? canSaveDefault || dirty : dirty;

  const setRow = (prefKey: string, patch: Partial<DraftRow>) =>
    setDraft((prev) => ({ ...prev, [prefKey]: { ...prev[prefKey], ...patch } }));

  /* write every dirty draft opinion into the one preference store the
     composer pickers read — compared against the live store row by row */
  const applyDraft = () => {
    for (const row of rows) {
      const next = draft[row.prefKey];
      if (!next) continue;
      const live = readModelPreferences();
      if (next.thinking !== isThinkingOn(live, row.prefKey)) {
        setModelThinking(row.prefKey, next.thinking);
      }
      if (next.effort !== effortLevel(effortFor(live, row.prefKey))) {
        setModelEffort(row.prefKey, next.effort);
      }
      if (next.favorite !== isFavorite(live, row.prefKey)) {
        toggleFavorite(row.prefKey);
      }
      if (next.visible !== !isModelHidden(live, row.prefKey)) {
        toggleModelHidden(row.prefKey);
      }
      if (next.cap !== (contextCapFor(live, row.prefKey) ?? null)) {
        setContextCap(row.prefKey, next.cap);
      }
    }
  };

  const cancel = () => {
    setDraft(draftFromPreferences(rows, readModelPreferences()));
    setDefaultChoice(rows.some((row) => row.key === defaultKey) ? defaultKey : "");
  };

  const save = async () => {
    if (tab === "default" && canSaveDefault) {
      const chosen = rows.find((row) => row.key === defaultChoice);
      if (!chosen) return;
      const api = window.selfimpulse;
      if (!api?.saveSettings) {
        toast.error("Desktop bridge unavailable", {
          description: "The default route is stored by the desktop app.",
        });
        return;
      }
      setSaving(true);
      try {
        const saved = await api.saveSettings({
          defaultProviderId: chosen.providerId,
          defaultModel: chosen.model,
        });
        onSaved(saved);
        if (dirty) applyDraft();
        toast.success(`${chosen.model} is the workspace default`, {
          description: "New sessions open on this model unless a routing rule says otherwise.",
        });
      } catch (err) {
        toast.error("Could not save the default route", {
          description: err instanceof Error ? err.message : "settings write failed",
        });
      } finally {
        setSaving(false);
      }
      return;
    }
    if (dirty) {
      applyDraft();
      toast.success("Model preferences saved", {
        description:
          "Favorites, visibility, thinking, effort and the context cap now shape every picker.",
      });
    }
  };

  const showDefault = tab === "default";
  const colCount = showDefault ? 6 : 5;

  return (
    <section aria-label="Model settings" className="space-y-4" onKeyDown={onKeyDown}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            Manage models
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            The route new sessions open on, and what this machine prefers about each model.
          </p>
        </div>
        <div
          role="tablist"
          aria-label="Model settings mode"
          className="inline-flex w-fit shrink-0 rounded-[var(--shape-control)] border border-border/60 bg-secondary/30 p-0.5"
        >
          {MODE_TABS.map((mode) => {
            const on = tab === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                onKeyDown={rovingTabKeyDown}
                onClick={() => setTab(mode.id)}
                className={cn(
                  "h-7 rounded-[var(--shape-chip)] px-3 text-[length:var(--t-12)] font-medium transition-colors duration-150",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  on
                    ? "bg-card text-foreground shadow-[var(--shadow-tint)]"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {mode.label}
              </button>
            );
          })}
        </div>
      </div>

      {rows.length === 0 ? (
        <p className="py-8 text-center text-[length:var(--t-13)] text-muted-foreground">
          No model ids are declared yet. Add a provider and a model under Providers first.
        </p>
      ) : (
        <>
          {/* search first, table immediately under it: no dead space above the rows */}
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70"
                strokeWidth={1.8}
                aria-hidden
              />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && query) {
                    event.preventDefault();
                    event.stopPropagation();
                    setQuery("");
                  }
                }}
                placeholder="Search models or providers…"
                aria-label="Search models"
                autoComplete="off"
                spellCheck={false}
                className="h-8 w-full rounded-[var(--shape-control)] border border-border/60 bg-secondary/40 pl-7 pr-8 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring/40"
              />
              <kbd
                aria-hidden
                className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border/60 bg-secondary/60 px-1 font-mono text-[length:var(--t-11)] leading-4 text-muted-foreground/70"
              >
                /
              </kbd>
            </div>
            <span
              aria-live="polite"
              className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground"
            >
              {needle ? `${filteredRows.length} of ${rows.length}` : `${rows.length} models`}
            </span>
          </div>

          <div className="scrollbar-minimal max-h-[420px] overflow-auto rounded-xl border border-border bg-card">
            <table className="w-full min-w-[720px] table-fixed text-left">
              <caption className="sr-only">
                {showDefault
                  ? "Workspace default and per-model preferences for this machine"
                  : "Per-model preferences for this machine"}
              </caption>
              {/* Solid opaque card background prevents scrolled rows from bleeding
                  through the sticky header. */}
              <thead className="sticky top-0 z-20 bg-card">
                <tr className="border-b border-border text-[length:var(--t-12)] font-medium leading-normal text-muted-foreground">
                  {showDefault && (
                    <th scope="col" className="w-10 px-3 py-3">
                      <span className="sr-only">Default</span>
                    </th>
                  )}
                  <th scope="col" className="px-3 py-3">Model</th>
                  <th scope="col" className="w-[84px] px-3 py-3 text-right">Thinking</th>
                  <th scope="col" className="w-[144px] px-3 py-3 text-right">
                    <span className="inline-flex items-center justify-end gap-1">
                      Thinking effort
                      <HelpHint text="How hard the model thinks before it answers. Higher effort spends more tokens and time per turn." />
                    </span>
                  </th>
                  <th scope="col" className="w-[88px] px-3 py-3 text-right">Visibility</th>
                  <th scope="col" className="w-[210px] px-4 py-3 text-right">
                    <span className="inline-flex items-center justify-end gap-1">
                      Context window
                      <HelpHint text="Caps how much of the model's reported window this machine uses in the pickers and labels. The top stop means no cap." />
                    </span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <tr>
                    <td
                      colSpan={colCount}
                      className="px-4 py-8 text-center text-[length:var(--t-12)] text-muted-foreground"
                    >
                      No models match “{query.trim()}”.{" "}
                      <button
                        type="button"
                        onClick={() => setQuery("")}
                        className="font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                      >
                        Clear search
                      </button>
                    </td>
                  </tr>
                ) : (
                  filteredRows.map((row) => {
                    const state = draft[row.prefKey];
                    if (!state) return null;
                    return (
                      <ModelTableRow
                        key={row.key}
                        row={row}
                        state={state}
                        showDefault={showDefault}
                        isDefaultChoice={defaultChoice === row.key}
                        onChooseDefault={() => setDefaultChoice(row.key)}
                        onPatch={(patch) => setRow(row.prefKey, patch)}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <p className="flex items-start gap-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
            <span>
              {"Applies to all tasks. Responses in progress keep their settings; changes apply from the next turn."}
            </span>
          </p>
        </>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <GhostButton onClick={cancel} disabled={saving}>
          Cancel
        </GhostButton>
        <button
          type="button"
          onClick={() => void save()}
          disabled={!canSave || saving}
          aria-busy={saving || undefined}
          className="inline-flex h-9 items-center justify-center rounded-[var(--shape-control)] bg-primary px-4 text-[length:var(--t-12)] font-semibold text-primary-foreground transition-opacity duration-150 hover:opacity-90 disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          {saving ? "Saving…" : "Save settings"}
        </button>
      </div>
    </section>
  );
}

function HelpHint({ text }: { text: string }) {
  return (
    <span
      title={text}
      aria-label={text}
      className="inline-flex size-3.5 cursor-help items-center justify-center rounded-full border border-border/70 text-[length:var(--t-11)] font-medium leading-none text-muted-foreground"
    >
      ?
    </span>
  );
}

/* ——— one model row: icon + name first, then the four preference cells.
       Thinking effort is only rendered while Thinking is actually on. ——— */

function ModelTableRow({
  row,
  state,
  showDefault,
  isDefaultChoice,
  onChooseDefault,
  onPatch,
}: {
  row: ModelRow;
  state: DraftRow;
  showDefault: boolean;
  isDefaultChoice: boolean;
  onChooseDefault: () => void;
  onPatch: (patch: Partial<DraftRow>) => void;
}) {
  const thinkingOn = row.reasons && state.thinking;

  return (
    <tr className="border-b border-border/40 transition-colors duration-150 last:border-b-0 hover:bg-accent/20">
      {showDefault && (
        <td className="px-3 py-3 align-middle">
          <input
            type="radio"
            name="model-settings-default"
            checked={isDefaultChoice}
            onChange={onChooseDefault}
            aria-label={`Make ${row.model} the workspace default`}
            className="size-3.5 cursor-pointer"
            style={{ accentColor: "var(--ring)" }}
          />
        </td>
      )}
      <td className="px-4 py-3 align-middle">
        <div className="flex items-center gap-2.5">
          <span
            aria-hidden
            className="flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-chip)] border border-border/60 bg-secondary/60 text-[length:var(--t-11)] font-semibold text-muted-foreground"
          >
            {(row.providerName.trim()[0] ?? "P").toUpperCase()}
          </span>
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                {row.model}
              </p>
              <button
                type="button"
                aria-pressed={state.favorite}
                aria-label={`Favorite ${row.model}`}
                title={
                  state.favorite ? "Pinned in the pickers" : "Pin this model in the pickers"
                }
                onClick={() => onPatch({ favorite: !state.favorite })}
                className={cn(
                  "inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-control)] border",
                  "transition-colors duration-150 motion-reduce:transition-none",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                  state.favorite
                    ? "border-ring/30 bg-ring/10 text-ring"
                    : "border-transparent text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Pin className="size-3" strokeWidth={1.8} aria-hidden />
              </button>
            </div>
            <p className="mt-0.5 truncate text-[length:var(--t-11)] text-muted-foreground">
              {row.providerName} · {TIER_LABEL[row.tier] ?? row.tier}
              {row.reasons ? " · reasoning" : ""}
            </p>
          </div>
        </div>
      </td>
      <td className="px-3 py-3 align-middle">
        <div className="flex justify-end">
          <Switch
            aria-label={`Thinking for ${row.model}`}
            checked={row.reasons ? state.thinking : false}
            disabled={!row.reasons}
            title={
              row.reasons
                ? "When on, the model reasons before it answers."
                : "This model answers directly — there is no thinking to switch."
            }
            onCheckedChange={(on) => onPatch({ thinking: on })}
          />
        </div>
      </td>
      <td className="px-3 py-3 align-middle">
        <div className="flex h-8 items-center justify-end">
          {thinkingOn ? (
            <Select
              value={state.effort}
              onValueChange={(value) =>
                onPatch({ effort: value as ThinkingEffortLevel })
              }
            >
              <SelectTrigger
                aria-label={`Thinking effort for ${row.model}`}
                className="h-8 w-[132px] rounded-lg border-border/70 bg-secondary/30 text-[length:var(--t-12)]"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EFFORT_OPTIONS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <span className="text-[length:var(--t-11)] text-muted-foreground">
              {row.reasons ? "Off" : "Not supported"}
            </span>
          )}
        </div>
      </td>
      <td className="px-3 py-3 align-middle">
        <div className="flex justify-end">
          <Switch
            aria-label={`Show ${row.model} in pickers`}
            checked={state.visible}
            title="When off, the model leaves the pickers."
            onCheckedChange={(on) => onPatch({ visible: on })}
          />
        </div>
      </td>
      <td className="px-3 py-3 align-middle">
        <div className="flex justify-end">
          <ContextWindowSlider
            label={`Context window for ${row.model}`}
            value={state.cap ?? undefined}
            reported={row.reported}
            onChange={(tokens) => onPatch({ cap: tokens })}
          />
        </div>
      </td>
    </tr>
  );
}
