"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  Check,
  ChevronRight,
  Pin,
  Plus,
  Search,
  Settings,
  SlidersHorizontal,
} from "@/components/ui/icons";
import { BACKBONE } from "@shared/providerPresets";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  DEFAULT_EFFORT,
  contextCapFor,
  effectiveWindow,
  effortFor,
  effortLevel,
  isFavorite,
  isModelHidden,
  isThinkingOn,
  modelPrefKey,
  recordRecentModel,
  setModelEffort,
  setModelThinking,
  toggleFavorite,
  useModelPreferences,
  type ModelEffort,
  type ModelPreferencesState,
} from "@/lib/model-preferences";
import type { Capability, OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";

/* ============================================================================
   MODEL PICKER PANEL — the palette: search, recents, providers, and the
   highlighted model's own menu
   ----------------------------------------------------------------------------
   Two surfaces. The list: one search field with the / shortcut, a plus (add
   a model) and the sliders (filters that narrow the list in place), then
   Recent and every visible model under its provider. A row is its name, with
   the provider said only where the heading above does not, a check at the
   left when it is the one in use, and Free only where that is true.

   Beside it, level with the row in hand, a small card: the six effort rows
   (Default / Low / Medium / High / XHigh / Max), Favorite with Ctrl F, and
   what the catalog really declares (provider, context, abilities). A model
   that answers directly says so instead of offering dead rungs.

   Keyboard: "/" focuses search, ↑/↓ rove the rows, Enter picks the focused
   row, Ctrl/⌘ F toggles favorite, ⌘/Ctrl+1..9 picks the first nine, Esc closes
   one level.

   Effort and favorite are client-side preferences only (see
   @/lib/model-preferences, the same store Settings → Models writes); the
   model choice itself is the caller's real route write.
   ========================================================================= */

/* ——— honest facts helpers (shared with the composer trigger) ——— */

/** Local inference servers bill nothing per token. A hosted model's pricing
    is not in the boot data at all, so it stays unlabeled rather than claiming
    "Free" from a zero that only means "unknown". */
export function isFreeModel(model: OsModel, provider: OsProvider | undefined): boolean {
  if (model.tier === "local") return true;
  const raw = provider?.defaultBaseUrl?.trim();
  if (!raw) return false;
  let host: string;
  try {
    host = new URL(raw.includes("://") ? raw : `http://${raw}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "host.docker.internal" ||
    host === "gateway.docker.internal" ||
    host.endsWith(".local") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

export function formatWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`;
  return `${Math.round(tokens / 1000)}K`;
}

/** one honest line under a model name: only facts the row actually carries,
    with the workspace's context cap applied where it bites */
export function modelBlurb(
  model: OsModel,
  providerName: string,
  cap?: number,
): string {
  const bits: string[] = [];
  if (model.contextWindow > 0 || cap !== undefined) {
    const window = effectiveWindow(model.contextWindow, cap);
    bits.push(
      cap !== undefined && model.contextWindow > cap
        ? `${formatWindow(window)} of ${formatWindow(model.contextWindow)} context`
        : `${formatWindow(window)} context`,
    );
  }
  if (model.capabilities.includes("reasoning")) bits.push("reasoning");
  if (model.pricing.input > 0 || model.pricing.output > 0) {
    bits.push(`$${model.pricing.input} / $${model.pricing.output} per Mtok`);
  }
  return bits.length > 0 ? bits.join(" · ") : `via ${providerName}`;
}

/** the Free badge: only ever worn where the cost is truly zero */
export function FreeBadge() {
  return (
    <span
      title="Runs on a local endpoint — no per-token cost"
      className="shrink-0 rounded-[var(--shape-chip)] bg-secondary px-1.5 py-px text-[length:var(--t-11)] font-medium leading-4 text-foreground/85"
    >
      Free
    </span>
  );
}

/* ——— capability vocabulary — the footer says only what the catalog declares */

const CAPABILITY_LABEL: Record<Capability, string> = {
  text: "Text",
  vision: "Image",
  audio: "Audio",
  video: "Video",
  tools: "Tools",
  reasoning: "Reasoning",
  json: "JSON",
  embeddings: "Embeddings",
};

/** The declared capabilities as words, deduped; unknown future values are
    skipped instead of guessed. A capability with no declared field simply
    never appears, so no surface can claim it. */
export function capabilityLabels(model: OsModel): string[] {
  const labels: string[] = [];
  for (const capability of model.capabilities) {
    const label = CAPABILITY_LABEL[capability];
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** the context menu's footer: provider · context window · capabilities,
    each part only when the data really carries it */
export function modelMetaLine(
  model: OsModel,
  providerName: string,
  cap?: number,
): string {
  const parts: string[] = [providerName];
  const window = effectiveWindow(model.contextWindow, cap);
  if (window > 0) parts.push(`${formatWindow(window)} context`);
  const capabilities = capabilityLabels(model);
  if (capabilities.length > 0) parts.push(capabilities.join(", "));
  return parts.join(" · ");
}

/* ——— filters behind the sliders key ——— */
type ModelFilter = "favorite" | "free" | "reasoning" | "vision" | "tools";
const MODEL_FILTERS: readonly { id: ModelFilter; label: string }[] = [
  { id: "favorite", label: "Favorites" },
  { id: "free", label: "Free" },
  { id: "reasoning", label: "Thinks" },
  { id: "vision", label: "Sees images" },
  { id: "tools", label: "Uses tools" },
];

/* ——— the effort vocabulary ———
   The stored vocabulary is the shared six-rung set
   (default | low | medium | high | xhigh | max). "Default" is the absence of
   an override; every other row writes its rung directly (setModelEffort maps
   "default" back to null). */

export interface EffortChoice {
  id: ModelEffort;
  label: string;
  blurb: string;
}

export const EFFORT_CHOICES: readonly EffortChoice[] = [
  {
    id: "default",
    label: "Default",
    blurb: "The model's own balance of speed and depth.",
  },
  { id: "low", label: "Low", blurb: "Quick answers, light deliberation." },
  { id: "medium", label: "Medium", blurb: "A steady middle: more care than Low, less than High." },
  { id: "high", label: "High", blurb: "Deeper deliberation for hard problems. Slower." },
  { id: "xhigh", label: "XHigh", blurb: "Extra deliberation for the hardest problems." },
  {
    id: "max",
    label: "Max",
    blurb: "Every thought it can spend — slowest, heaviest on tokens.",
  },
];

/** The five explicit rungs shown horizontally in the selector's detail card. */
export const PICKER_EFFORT_LEVELS: readonly { id: ModelEffort; label: string; blurb: string }[] = [
  { id: "low", label: "Low", blurb: "Quick answers, light deliberation." },
  { id: "medium", label: "Medium", blurb: "A steady middle: more care than Low, less than High." },
  { id: "high", label: "High", blurb: "Deeper deliberation for hard problems. Slower." },
  { id: "xhigh", label: "Extra high", blurb: "Extra deliberation for the hardest problems." },
  { id: "max", label: "Maximum", blurb: "Every thought it can spend — slowest, heaviest on tokens." },
];

/** A model counts as customised when any per-model preference is set for it. */
function hasCustomPreference(prefs: ModelPreferencesState, key: string): boolean {
  return (
    isFavorite(prefs, key) ||
    !isThinkingOn(prefs, key) ||
    effortLevel(effortFor(prefs, key)) !== "default" ||
    isModelHidden(prefs, key) ||
    contextCapFor(prefs, key) !== undefined
  );
}

/**
 * The effort levels one model actually supports. The catalog reports a single
 * reasoning capability (no per-level support yet), so a reasoning model gets
 * every level and a model that answers directly gets none — the menu then
 * says so instead of offering dead rungs.
 */
export function effortChoicesFor(model: OsModel | undefined): readonly EffortChoice[] {
  return model?.capabilities.includes("reasoning") ? EFFORT_CHOICES : [];
}

/** the effort word a trigger or menu wears: Default means no override */
export function effortLabel(effort: ModelEffort): string {
  const level = effortLevel(effort);
  return EFFORT_CHOICES.find((choice) => choice.id === level)?.label ?? "Default";
}

/* ——— the panel's small parts ——— */

/** the workspace route marker, quieter than the selection check */
function DefaultBadge() {
  return (
    <span className="shrink-0 rounded-[var(--shape-chip)] border border-border/60 px-1.5 py-px text-[length:var(--t-11)] font-medium leading-4 text-muted-foreground">
      Default
    </span>
  );
}

/** a model missing its credential gets a local-first CTA, never a sales line;
    the shipped built-in provider is already usable and asks for nothing */
function connectChip(
  model: OsModel,
  provider: OsProvider | undefined,
): { label: string; tab: "providers" | "secrets" } | null {
  if (!provider || provider.hasCredential) return null;
  if (provider.id === BACKBONE.providerId) return null;
  if (isFreeModel(model, provider)) return null;
  return {
    label: "Set up",
    tab: provider.authKind === "api_key" ? "secrets" : "providers",
  };
}

function openSettings(tab: "models" | "providers" | "secrets"): void {
  const state = useSelfImpulse.getState();
  state.setModule("settings");
  state.setSettingsTab(tab);
}

/* ============================================================================
   the panel
   ========================================================================= */

export interface ModelPickerPanelProps {
  models: OsModel[];
  providers: OsProvider[];
  /** the model the composer will send right now */
  effective: OsModel | undefined;
  /** the workspace default's model id, for the row marker */
  defaultModelId: string | undefined;
  onSelect: (model: OsModel) => void;
  onMakeDefault?: (model: OsModel) => void;
  onClose: () => void;
  /** opens the model settings modal; standalone callers fall back to Settings */
  onManageModels?: () => void;
}

export function ModelPickerPanel({
  models,
  providers,
  effective,
  defaultModelId,
  onSelect,
  onMakeDefault,
  onClose,
  onManageModels,
}: ModelPickerPanelProps) {
  const prefs = useModelPreferences();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<"default" | "custom">("default");
  /* the row the keyboard and the context menu follow; null follows the route */
  const [activeId, setActiveId] = useState<string | null>(null);
  /* the filters behind the sliders key: each narrows, none hides why */
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filters, setFilters] = useState<ReadonlySet<ModelFilter>>(new Set());
  /* the side card sits level with the row in hand */
  const listRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLElement>(null);
  const hoverTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    },
    [],
  );
  /* a short rest before the card follows the pointer, so crossing other rows
     on the way to it does not change what it shows */
  const restOn = (id: string | null) => {
    if (hoverTimer.current !== null) window.clearTimeout(hoverTimer.current);
    hoverTimer.current = id === null ? null : window.setTimeout(() => setActiveId(id), 90);
  };
  const searchRef = useRef<HTMLInputElement>(null);

  const providerById = useMemo(
    () => new Map(providers.map((provider) => [provider.id, provider])),
    [providers],
  );
  const providerName = useCallback(
    (providerId: string) => providerById.get(providerId)?.name ?? providerId,
    [providerById],
  );

  /* visibility is whatever Settings → Models says — the single source */
  const visible = useMemo(
    () => models.filter((m) => !isModelHidden(prefs, modelPrefKey(m.providerId, m.name))),
    [models, prefs],
  );
  /* Default is the visible catalog; Custom is whichever rows carry a custom
     preference (favorites, hidden, effort, thinking or context cap). */
  const scoped = useMemo(
    () =>
      scope === "default"
        ? visible
        : models.filter((m) => hasCustomPreference(prefs, modelPrefKey(m.providerId, m.name))),
    [scope, visible, models, prefs],
  );

  const needle = query.trim().toLowerCase();

  const matches = useCallback(
    (model: OsModel) =>
      (!needle ||
        `${model.name} ${providerName(model.providerId)}`.toLowerCase().includes(needle)) &&
      [...filters].every((filter) =>
        filter === "favorite"
          ? isFavorite(prefs, modelPrefKey(model.providerId, model.name))
          : filter === "free"
            ? isFreeModel(model, providerById.get(model.providerId))
            : model.capabilities.includes(filter),
      ),
    [needle, providerName, providerById, filters, prefs],
  );

  const matched = useMemo(() => scoped.filter(matches), [scoped, matches]);

  /* recently picked models, newest first, resolved against the live catalog */
  const recentRows = useMemo(() => {
    const byKey = new Map(scoped.map((m) => [modelPrefKey(m.providerId, m.name), m]));
    return prefs.recent
      .map((key) => byKey.get(key))
      .filter((m): m is OsModel => Boolean(m))
      .filter(matches);
  }, [prefs.recent, scoped, matches]);
  const recentIds = useMemo(() => new Set(recentRows.map((m) => m.id)), [recentRows]);

  /* grouped by provider, in the operator's manifest order; a provider the
     boot data knows but the list does not is appended by name */
  const groups = useMemo(() => {
    const order = providers.map((provider) => provider.id);
    const rank = (id: string) => {
      const at = order.indexOf(id);
      return at === -1 ? order.length : at;
    };
    const by = new Map<string, OsModel[]>();
    for (const model of matched) {
      const list = by.get(model.providerId) ?? [];
      list.push(model);
      by.set(model.providerId, list);
    }
    return [...by.entries()]
      .sort((a, b) => rank(a[0]) - rank(b[0]) || providerName(a[0]).localeCompare(providerName(b[0])))
      .map(([providerId, rows]) => ({ providerId, rows }));
  }, [matched, providers, providerName]);

  /* one keyboard order: recents first, then the groups, every model once */
  const navModels = useMemo(() => {
    const seen = new Set<string>();
    const out: OsModel[] = [];
    for (const model of [...recentRows, ...matched]) {
      if (seen.has(model.id)) continue;
      seen.add(model.id);
      out.push(model);
    }
    return out;
  }, [recentRows, matched]);

  /* one active row for roving tabindex, the context menu and ⌘1-9 order */
  const active = useMemo(
    () =>
      navModels.find((model) => model.id === activeId) ??
      navModels.find((model) => model.id === effective?.id) ??
      navModels[0],
    [navModels, activeId, effective],
  );
  const activeIndex = active ? navModels.findIndex((model) => model.id === active.id) : -1;

  const activeKey = active ? modelPrefKey(active.providerId, active.name) : "";
  const activeEffort = activeKey ? effortFor(prefs, activeKey) : DEFAULT_EFFORT;
  const activeEffortRow = effortLevel(activeEffort);
  const activeReasons = active?.capabilities.includes("reasoning") ?? false;
  const activeThinking = activeKey ? isThinkingOn(prefs, activeKey) : true;
  const activeFavorite = activeKey ? isFavorite(prefs, activeKey) : false;

  /* level with its row, but never past the list's own edges */
  const placeCard = useCallback(() => {
    const list = listRef.current;
    const card = cardRef.current;
    if (!list || !card) return;
    const row = list.querySelector<HTMLElement>("[data-in-hand]");
    const frame = card.parentElement?.getBoundingClientRect();
    if (!row || !frame) return;
    const wanted = row.getBoundingClientRect().top - frame.top;
    const room = Math.max(0, frame.height - card.offsetHeight);
    card.style.setProperty("--card-y", `${Math.round(Math.min(room, Math.max(0, wanted)))}px`);
  }, []);
  useLayoutEffect(placeCard);

  const chooseEffort = (choice: EffortChoice) => {
    if (!activeKey) return;
    setModelEffort(activeKey, choice.id);
  };

  /* every pick is also the Recent section's next first row */
  const pick = (model: OsModel) => {
    recordRecentModel(modelPrefKey(model.providerId, model.name));
    onSelect(model);
  };

  /* roving focus over the row buttons (the connect chips stay outside them) */
  const focusAt = (index: number) => {
    if (navModels.length === 0) return;
    const next = navModels[((index % navModels.length) + navModels.length) % navModels.length];
    if (!next) return;
    setActiveId(next.id);
    document.getElementById(`model-nav-${next.id}`)?.focus();
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusAt(activeIndex < 0 ? 0 : activeIndex);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusAt(navModels.length - 1);
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      pick(active);
    }
  };

  const onRowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusAt(index + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        if (index === 0) searchRef.current?.focus();
        else focusAt(index - 1);
        break;
      case "Home":
        event.preventDefault();
        focusAt(0);
        break;
      case "End":
        event.preventDefault();
        focusAt(navModels.length - 1);
        break;
      default:
        break;
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      /* one level: a search with text clears first, then the panel closes */
      if (event.target === searchRef.current && query) {
        setQuery("");
        return;
      }
      onClose();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") {
      if (!activeKey) return;
      event.preventDefault();
      toggleFavorite(activeKey);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && /^[1-9]$/.test(event.key)) {
      const choose = navModels[Number(event.key) - 1];
      if (choose) {
        event.preventDefault();
        pick(choose);
      }
      return;
    }
    const target = event.target;
    const typing =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    if (event.key === "/" && !typing) {
      event.preventDefault();
      searchRef.current?.focus();
    }
  };

  /** one model row, shared by Recent and the provider groups */
  const renderRow = (model: OsModel, recent = false) => {
    const index = navModels.findIndex((row) => row.id === model.id);
    const key = modelPrefKey(model.providerId, model.name);
    const on = effective?.id === model.id;
    const isDefault = defaultModelId === model.id;
    const provider = providerById.get(model.providerId);
    const chip = connectChip(model, provider);
    const cap = contextCapFor(prefs, key);
    const windowTokens = effectiveWindow(model.contextWindow, cap);
    const free = isFreeModel(model, provider);
    const inHand = active?.id === model.id;
    /* the right edge speaks for the row in hand only: its effort when it has
       one, else its window. A list of numbers down the side is noise. */
    const trailing = model.capabilities.includes("reasoning")
      ? effortLabel(effortFor(prefs, key))
      : windowTokens > 0
        ? formatWindow(windowTokens)
        : null;
    /* a model appears at most once as a tab stop: its first surface (Recent) */
    const firstSurface = recent || !recentIds.has(model.id);
    return (
      <div
        key={`${recent ? "recent" : "group"}-${model.id}`}
        data-in-hand={inHand && firstSurface ? "" : undefined}
        className="flex items-stretch gap-0.5"
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") restOn(model.id);
        }}
        onPointerLeave={() => restOn(null)}
      >
        <button
          type="button"
          id={firstSurface ? `model-nav-${model.id}` : undefined}
          tabIndex={active?.id === model.id && firstSurface ? 0 : -1}
          aria-pressed={on}
          aria-label={`${model.name}, ${providerName(model.providerId)}${
            isDefault ? ", workspace default" : ""
          }${free ? ", free" : ""}`}
          title={modelBlurb(model, providerName(model.providerId), cap)}
          onClick={() => pick(model)}
          onFocus={() => setActiveId(model.id)}
          onKeyDown={(event) => onRowKeyDown(event, index)}
          aria-keyshortcuts="ArrowUp ArrowDown Home End"
          className={cn(
            "flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--shape-control)] pl-1.5 pr-2 text-left",
            "transition-colors duration-100 motion-reduce:transition-none",
            "focus-visible:outline-none",
            inHand ? "bg-secondary/70" : "hover:bg-secondary/40",
          )}
        >
          <span aria-hidden className="flex w-5 shrink-0 justify-center">
            {on && <Check className="si-pop-in size-3.5 text-foreground" strokeWidth={2.2} />}
          </span>
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-[6px] border border-border bg-card text-[length:var(--t-10)] font-semibold text-muted-foreground"
          >
            {(providerById.get(model.providerId)?.glyph ?? providerName(model.providerId).trim()[0] ?? "M").toUpperCase()}
          </span>
          <span className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
            {model.name}
          </span>
          {(recent || needle) && (
            <span className="min-w-0 shrink-[2] truncate text-[length:var(--t-13)] text-muted-foreground">
              {providerName(model.providerId)}
            </span>
          )}
          {free && <FreeBadge />}
          {isDefault && <DefaultBadge />}
          {inHand && trailing && (
            <span className="ml-auto flex shrink-0 items-center gap-1 pl-2 text-[length:var(--t-12)] tabular-nums text-muted-foreground">
              {trailing}
              <ChevronRight className="size-3.5" strokeWidth={1.7} aria-hidden />
            </span>
          )}
        </button>
        {chip && (
          <button
            type="button"
            onClick={() => {
              openSettings(chip.tab);
              onClose();
            }}
            title={`Finish setting up ${providerName(model.providerId)} in Settings → ${
              chip.tab === "secrets" ? "Secrets" : "Providers"
            }`}
            className="self-center shrink-0 rounded-[var(--shape-chip)] border border-warning/30 bg-warning/10 px-1.5 py-px text-[length:var(--t-11)] font-medium text-warning transition-colors duration-150 hover:bg-warning/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 motion-reduce:transition-none"
          >
            {chip.label}
          </button>
        )}
      </div>
    );
  };

  return (
    <div
      className="@container"
      onKeyDown={onKeyDown}
      aria-keyshortcuts="Escape Control+F Meta+F ArrowUp ArrowDown Enter Control+1 Control+2 Control+3 Control+4 Control+5 Control+6 Control+7 Control+8 Control+9 Meta+1 Meta+2 Meta+3 Meta+4 Meta+5 Meta+6 Meta+7 Meta+8 Meta+9"
    >
      <div className="flex flex-col items-stretch gap-2 @min-[560px]:flex-row">
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-[14px] border border-border bg-popover shadow-[0_16px_40px_-20px_var(--elev-shade)]">
      {/* —— source switcher: Default catalog or the rows carrying custom prefs —— */}
      <div
        role="tablist"
        aria-label="Model source"
        className="grid shrink-0 grid-cols-2 gap-1 border-b border-border p-1.5"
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
              onClick={() => {
                setScope(tab.id);
                setActiveId(null);
              }}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                event.preventDefault();
                const next = scope === "default" ? "custom" : "default";
                setScope(next);
                setActiveId(null);
              }}
              className={cn(
                "h-8 rounded-[var(--shape-control)] text-[length:var(--t-12)] font-medium transition-colors duration-150 motion-reduce:transition-none",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                on
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      {/* —— search header: the field plus the two management keys —— */}
      <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-border px-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-muted-foreground/80"
            strokeWidth={1.8}
            aria-hidden
          />
          <input
            ref={searchRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder="Search models…"
            aria-label="Search models"
            aria-keyshortcuts="ArrowUp ArrowDown Enter"
            autoComplete="off"
            spellCheck={false}
            className="composer-quiet h-9 w-full rounded-[var(--shape-control)] border-0 bg-transparent pl-8 pr-8 text-[length:var(--t-14)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          />
          <kbd
            aria-hidden
            className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-border/60 bg-secondary/60 px-1 font-mono text-[length:var(--t-11)] leading-4 text-muted-foreground/80"
          >
            /
          </kbd>
        </div>
        <button
          type="button"
          aria-label="Add a model"
          title="Add a model"
          onClick={() => {
            openSettings("models");
            onClose();
          }}
          className="flex size-9 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
        >
          <Plus className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Filter models"
          title="Filter models"
          aria-expanded={filtersOpen}
          onClick={() => setFiltersOpen((open) => !open)}
          className={cn(
            "relative flex size-9 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors duration-150 hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none",
            (filtersOpen || filters.size > 0) && "text-foreground",
          )}
        >
          {filters.size > 0 && (
            <span aria-hidden className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-foreground" />
          )}
          <SlidersHorizontal className="size-4" strokeWidth={1.8} aria-hidden />
        </button>
      </div>

      {filtersOpen && (
        <div role="group" aria-label="Filters" className="flex flex-wrap gap-1 border-b border-border px-2.5 py-2">
          {MODEL_FILTERS.map(({ id, label }) => {
            const chosen = filters.has(id);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={chosen}
                onClick={() =>
                  setFilters((current) => {
                    if (current.has(id)) {
                      return new Set([...current].filter((filter) => filter !== id));
                    }
                    return new Set([...current, id]);
                  })
                }
                className={cn(
                  "h-8 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring/50",
                  chosen
                    ? "bg-foreground text-background"
                    : "bg-secondary/60 text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

        <div
          ref={listRef}
          role="group"
          aria-label="Models"
          onScroll={placeCard}
          className="scrollbar-minimal max-h-[min(400px,calc(100dvh-16rem))] min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5"
        >
          {navModels.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1 px-6 py-8 text-center">
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                {needle || filters.size > 0
                  ? "No models match that."
                  : scope === "custom"
                    ? "No customized models yet."
                    : "No models yet."}
              </p>
              <p className="text-[length:var(--t-11)] text-muted-foreground">
                {needle || filters.size > 0
                  ? "Try another word, or fewer filters."
                  : scope === "custom"
                    ? "Pick a model in Default and tune its thinking, visibility or context."
                    : "Open Settings → Models to choose or add one."}
              </p>
            </div>
          ) : (
            <>
              {recentRows.length > 0 && (
                <section role="group" aria-labelledby="model-recent-label">
                  <div
                    id="model-recent-label"
                    className="px-8 pb-1 pt-3 text-[length:var(--t-12)] text-muted-foreground"
                  >
                    <span className="truncate">Recent</span>
                  </div>
                  {recentRows.map((model) => renderRow(model, true))}
                </section>
              )}
              {groups.map((group) => {
                const labelId = `model-provider-${group.providerId}`;
                return (
                  <section key={group.providerId} role="group" aria-labelledby={labelId}>
                    <div
                      id={labelId}
                      className="px-8 pb-1 pt-3 text-[length:var(--t-12)] text-muted-foreground"
                    >
                      <span className="truncate">{providerName(group.providerId)}</span>
                    </div>
                    {group.rows.map((model) => renderRow(model))}
                  </section>
                );
              })}
            </>
          )}
        </div>

      {/* —— footer: default action + the full manager. The key hints live
            on the controls themselves (aria-keyshortcuts), never as a
            visible legend row. —— */}
      <div className="shrink-0 border-t border-border p-1.5">
        {onMakeDefault && effective && defaultModelId !== effective.id && (
          <button
            type="button"
            onClick={() => {
              onMakeDefault(effective);
              onClose();
            }}
            className="flex h-9 w-full items-center gap-2 rounded-[var(--shape-control)] px-2 text-left text-[length:var(--t-12)] text-muted-foreground transition-colors duration-150 hover:bg-secondary/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
          >
            <Check className="size-3.5 shrink-0 opacity-70" strokeWidth={2} aria-hidden />
            Make {effective.name} default
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            if (onManageModels) onManageModels();
            else openSettings("models");
            onClose();
          }}
          className="flex h-9 w-full items-center gap-2 rounded-[var(--shape-control)] border border-border px-2 text-left text-[length:var(--t-12)] font-medium text-foreground transition-colors duration-150 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
        >
          <Settings className="size-3.5 shrink-0" strokeWidth={1.8} aria-hidden />
          Manage models
        </button>
      </div>
      </div>

        {/* the highlighted model's context menu: effort, favorite, metadata */}
        <aside
          aria-label="Model details"
          ref={cardRef}
          className="si-follow-card flex max-h-64 w-full shrink-0 flex-col self-start overflow-hidden rounded-[14px] border border-border bg-popover shadow-[0_16px_40px_-20px_var(--elev-shade)] @min-[560px]:order-first @min-[560px]:max-h-[min(400px,calc(100dvh-16rem))] @min-[560px]:w-[min(248px,calc(100vw-2rem))]"
        >
          {active ? (
            <>
              <div className="flex items-start justify-between gap-2 px-3 pb-2.5 pt-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[length:var(--t-13)] font-semibold text-foreground">
                    {active.name}
                  </p>
                  <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
                    {providerName(active.providerId)}
                  </p>
                </div>
                {activeFavorite && (
                  <Pin
                    className="mt-0.5 size-3.5 shrink-0 text-ring"
                    strokeWidth={2}
                    aria-hidden
                  />
                )}
              </div>

              <div className="mx-3 border-t border-dashed border-border" aria-hidden />

              <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-3 pb-2 pt-2.5">
                {activeReasons && activeThinking ? (
                  <div role="group" aria-label="Thinking effort">
                    <div className="flex items-center gap-1">
                      <span className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                        Thinking effort
                      </span>
                      <span
                        role="img"
                        aria-label="About thinking effort"
                        title="How much deliberation the model spends before answering."
                        className="inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border text-[length:var(--t-10)] font-semibold leading-none text-muted-foreground"
                      >
                        ?
                      </span>
                    </div>
                    <div className="mt-2 flex items-start justify-between gap-0.5">
                      {PICKER_EFFORT_LEVELS.map((choice) => {
                        const checked = activeEffortRow === choice.id;
                        return (
                          <button
                            key={choice.id}
                            type="button"
                            aria-pressed={checked}
                            title={choice.blurb}
                            onClick={() => chooseEffort(choice)}
                            className={cn(
                              "flex min-w-0 flex-1 flex-col items-center gap-1 rounded-[var(--shape-control)] px-0.5 py-1.5 text-center text-[length:var(--t-11)]",
                              "transition-colors duration-150 motion-reduce:transition-none",
                              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                              checked
                                ? "font-semibold text-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <span className="truncate">{choice.label}</span>
                            <span
                              aria-hidden
                              className={cn(
                                "size-1 rounded-full",
                                checked ? "bg-ring" : "bg-transparent",
                              )}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : !activeReasons ? (
                  <p className="text-[length:var(--t-11)] leading-snug text-muted-foreground">
                    This model answers directly — there is no thinking effort to tune.
                  </p>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 text-[length:var(--t-11)] leading-snug text-muted-foreground">
                      Thinking is off.
                    </p>
                    <button
                      type="button"
                      onClick={() => setModelThinking(activeKey, true)}
                      className="shrink-0 rounded-[var(--shape-control)] border border-border px-2.5 py-1.5 text-[length:var(--t-11)] font-medium text-foreground transition-colors duration-150 hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 motion-reduce:transition-none"
                    >
                      Turn on
                    </button>
                  </div>
                )}

                {activeKey && (
                  <button
                    type="button"
                    aria-pressed={activeFavorite}
                    aria-keyshortcuts="Control+F"
                    title="Pin this model in the pickers"
                    onClick={() => toggleFavorite(activeKey)}
                    className={cn(
                      "mt-1 flex w-full items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left text-[length:var(--t-12)]",
                      "transition-colors duration-150 motion-reduce:transition-none",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                      activeFavorite
                        ? "bg-ring/10 font-medium text-foreground"
                        : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                    )}
                  >
                    <Pin
                      className={cn("size-3.5 shrink-0", activeFavorite ? "text-ring" : "opacity-70")}
                      strokeWidth={1.8}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">Favorite</span>
                    {activeFavorite && (
                      <Check className="size-3.5 shrink-0 text-ring" strokeWidth={2.2} aria-hidden />
                    )}
                    <kbd
                      aria-hidden
                      className="shrink-0 rounded border border-border bg-secondary/60 px-1 font-mono text-[length:var(--t-11)] leading-4 text-muted-foreground"
                    >
                      Ctrl F
                    </kbd>
                  </button>
                )}
              </div>

              <div className="border-t border-border px-3 py-2">
                <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {modelMetaLine(
                    active,
                    providerName(active.providerId),
                    contextCapFor(prefs, activeKey),
                  )}
                </p>
              </div>
            </>
          ) : (
            <p className="px-3 py-3 text-[length:var(--t-11)] text-muted-foreground">
              Pick a model to see its details.
            </p>
          )}
        </aside>
      </div>
    </div>
  );
}
