"use client";

/* ============================================================================
   AGENTS module - the model picker
   ----------------------------------------------------------------------------
   One picker shared by the creation page and the settings panel: a search
   field, models grouped under their provider, the selected row checked, and
   each row's current reasoning effort on the right. The footer rows open
   hover flyouts - Effort (the four real rungs, written to the workspace's
   model preferences) and More models (jump to a provider, or open the full
   manager). Data comes from the caller's boot catalog; nothing is fetched
   here and nothing is invented.
   ========================================================================= */

import { useCallback, useMemo, useRef, useState, type KeyboardEvent } from "react";
import {
  Check,
  ChevronDown,
  Search,
  Settings,
  SlidersHorizontal,
} from "@/components/ui/icons";
import { useSelfImpulse } from "@/lib/stores/os-store";
import {
  DEFAULT_EFFORT,
  effortFor,
  isModelHidden,
  modelPrefKey,
  setModelEffort,
  useModelPreferences,
  type ModelEffort,
} from "@/lib/model-preferences";
import type { OsModel, OsProvider } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { HoverFlyout, HoverFlyoutItem } from "./hover-flyout";

/** The four effort rungs, named as the owner's design names them. */
export const EFFORT_OPTIONS = [
  { id: "low", label: "Low", blurb: "Quick answers, light deliberation." },
  {
    id: "medium",
    label: "Medium",
    blurb: "The model's own balance of speed and depth.",
  },
  { id: "high", label: "High", blurb: "Deeper deliberation for hard problems." },
  { id: "max", label: "Extra", blurb: "Every thought it can spend - slowest, heaviest." },
] as const satisfies readonly { id: ModelEffort; label: string; blurb: string }[];

export function effortLabel(effort: ModelEffort): string {
  return EFFORT_OPTIONS.find((option) => option.id === effort)?.label ?? "Medium";
}

function openSettings(tab: "models" | "providers"): void {
  const state = useSelfImpulse.getState();
  state.setModule("settings");
  state.setSettingsTab(tab);
}

export interface ModelPickerPopoverProps {
  models: OsModel[];
  providers: OsProvider[];
  /** The model the surface will use right now. */
  effective: OsModel | undefined;
  /** The workspace default's model id, for the row marker. */
  defaultModelId?: string;
  onSelect: (model: OsModel) => void;
  /** Close the surrounding popover (Escape, or a footer action). */
  onClose: () => void;
  className?: string;
}

export function ModelPickerPopover({
  models,
  providers,
  effective,
  defaultModelId,
  onSelect,
  onClose,
  className,
}: ModelPickerPopoverProps) {
  const prefs = useModelPreferences();
  const [query, setQuery] = useState("");
  const [activeId, setActiveId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const groupRefs = useRef(new Map<string, HTMLDivElement>());

  const providerName = useCallback(
    (id: string): string => providers.find((provider) => provider.id === id)?.name ?? id,
    [providers],
  );

  const visible = useMemo(
    () =>
      models.filter(
        (model) => !isModelHidden(prefs, modelPrefKey(model.providerId, model.name)),
      ),
    [models, prefs],
  );

  const needle = query.trim().toLowerCase();
  const matched = useMemo(
    () =>
      needle
        ? visible.filter((model) =>
            `${model.name} ${providerName(model.providerId)}`
              .toLowerCase()
              .includes(needle),
          )
        : visible,
    [visible, needle, providerName],
  );

  /** Provider groups in the operator's manifest order, empty ones dropped. */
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
      .sort(
        (a, b) =>
          rank(a[0]) - rank(b[0]) ||
          providerName(a[0]).localeCompare(providerName(b[0])),
      )
      .map(([providerId, rows]) => ({ providerId, rows }));
  }, [matched, providers, providerName]);

  const navModels = matched;

  const active =
    navModels.find((model) => model.id === activeId) ??
    navModels.find((model) => model.id === effective?.id) ??
    navModels[0];

  const activeKey = active ? modelPrefKey(active.providerId, active.name) : "";
  const activeEffort = activeKey ? effortFor(prefs, activeKey) : DEFAULT_EFFORT;
  const activeReasons = active?.capabilities.includes("reasoning") ?? false;

  const focusAt = (index: number) => {
    if (navModels.length === 0) return;
    const next = navModels[((index % navModels.length) + navModels.length) % navModels.length];
    if (!next) return;
    setActiveId(next.id);
    document.getElementById(`agent-model-nav-${next.id}`)?.focus();
  };
  const activeIndex = active ? navModels.findIndex((model) => model.id === active.id) : -1;

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusAt(activeIndex < 0 ? 0 : activeIndex);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusAt(navModels.length - 1);
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      onSelect(active);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  const onRowKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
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
      case "Escape":
        event.preventDefault();
        onClose();
        break;
      default:
        break;
    }
  };

  const onRootKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target;
    const typing =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;
    if (event.key === "/" && !typing) {
      event.preventDefault();
      searchRef.current?.focus();
    }
  };

  return (
    <div className={cn("flex min-w-0 flex-col", className)} onKeyDown={onRootKeyDown}>
      {/* search */}
      <div className="relative px-2 pb-1 pt-2">
        <Search
          className="pointer-events-none absolute left-4 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70"
          strokeWidth={1.8}
          aria-hidden
        />
        <input
          ref={searchRef}
          type="text"
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="Search models…"
          aria-label="Search models"
          autoComplete="off"
          spellCheck={false}
          className="h-8 w-full rounded-[var(--shape-control)] border border-border/60 bg-secondary/40 pl-7 pr-8 text-[length:var(--t-12)] text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring/50 focus-visible:ring-2 focus-visible:ring-ring/40"
        />
        <kbd
          aria-hidden
          className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 rounded border border-border/60 bg-secondary/60 px-1 font-mono text-[length:var(--t-11)] leading-4 text-muted-foreground/70"
        >
          /
        </kbd>
      </div>

      {/* the list */}
      <div
        role="group"
        aria-label="Models"
        className="scrollbar-minimal max-h-[min(320px,calc(100dvh-18rem))] overflow-y-auto px-1.5 pb-1.5"
      >
        {navModels.length === 0 ? (
          <div className="flex flex-col items-center gap-1 px-6 py-8 text-center">
            <p className="text-[length:var(--t-12)] text-muted-foreground">
              {needle ? "No models match that search." : "No models yet."}
            </p>
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              {needle ? "Try another word." : "Open Settings → Models to add one."}
            </p>
          </div>
        ) : (
          groups.map((group) => {
            const labelId = `agent-model-provider-${group.providerId}`;
            return (
              <section key={group.providerId} role="group" aria-labelledby={labelId}>
                <div
                  ref={(node) => {
                    if (node) groupRefs.current.set(group.providerId, node);
                    else groupRefs.current.delete(group.providerId);
                  }}
                  id={labelId}
                  className="flex items-baseline gap-1.5 px-2 pb-0.5 pt-2 text-[length:var(--t-11)] font-medium text-muted-foreground"
                >
                  <span className="truncate">{providerName(group.providerId)}</span>
                  <span aria-hidden className="shrink-0 tabular-nums text-muted-foreground/60">
                    {group.rows.length}
                  </span>
                </div>
                {group.rows.map((model) => {
                  const index = navModels.findIndex((entry) => entry.id === model.id);
                  const on = effective?.id === model.id;
                  const isDefault = defaultModelId === model.id;
                  const key = modelPrefKey(model.providerId, model.name);
                  return (
                    <button
                      key={model.id}
                      id={`agent-model-nav-${model.id}`}
                      type="button"
                      tabIndex={active?.id === model.id ? 0 : -1}
                      aria-pressed={on}
                      aria-label={`${model.name}, ${providerName(model.providerId)}${
                        isDefault ? ", workspace default" : ""
                      }`}
                      onClick={() => onSelect(model)}
                      onFocus={() => setActiveId(model.id)}
                      onKeyDown={(event) => onRowKeyDown(event, index)}
                      className={cn(
                        "flex min-h-11 w-full items-center gap-2 rounded-[var(--shape-control)] px-2 py-1.5 text-left",
                        "transition-colors duration-150 motion-reduce:transition-none",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                        on ? "bg-ring/10" : "hover:bg-secondary/60",
                      )}
                    >
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-chip)] border border-border/60 bg-secondary/60 text-[length:var(--t-11)] font-semibold text-muted-foreground">
                        {(providerName(model.providerId).trim()[0] ?? "M").toUpperCase()}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
                            {model.name}
                          </span>
                          {isDefault && (
                            <span className="shrink-0 rounded-[var(--shape-chip)] border border-border/60 px-1.5 py-px text-[length:var(--t-11)] leading-4 text-muted-foreground">
                              Default
                            </span>
                          )}
                        </span>
                        <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                          {providerName(model.providerId)}
                        </span>
                      </span>
                      <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                        {effortLabel(effortFor(prefs, key))}
                      </span>
                      {on && (
                        <Check className="size-3.5 shrink-0 text-ring" strokeWidth={2.2} aria-hidden />
                      )}
                    </button>
                  );
                })}
              </section>
            );
          })
        )}
      </div>

      {/* footer: the two hover flyouts */}
      <div className="border-t border-border/60 p-1">
        <HoverFlyout
          label="Effort"
          disabled={!active}
          trigger={
            <>
              <SlidersHorizontal className="size-3.5 shrink-0 opacity-70" strokeWidth={1.8} aria-hidden />
              <span className="min-w-0 flex-1 truncate">Effort</span>
              <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                {effortLabel(activeEffort)}
              </span>
              <ChevronDown className="size-3 shrink-0 opacity-60" strokeWidth={1.8} aria-hidden />
            </>
          }
        >
          {activeReasons && activeKey ? (
            EFFORT_OPTIONS.map((option) => (
              <HoverFlyoutItem
                key={option.id}
                label={option.label}
                description={option.blurb}
                selected={activeEffort === option.id}
                onSelect={() => setModelEffort(activeKey, option.id)}
              />
            ))
          ) : (
            <p className="px-2 py-1.5 text-[length:var(--t-11)] leading-snug text-muted-foreground">
              This model answers directly - there is no thinking effort to tune.
            </p>
          )}
        </HoverFlyout>

        <HoverFlyout
          label="More models"
          trigger={
            <>
              <ChevronDown className="size-3.5 shrink-0 opacity-70" strokeWidth={1.8} aria-hidden />
              <span className="min-w-0 flex-1 truncate">More models</span>
              <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                {navModels.length}
              </span>
            </>
          }
        >
          {groups.map((group) => (
            <HoverFlyoutItem
              key={group.providerId}
              label={providerName(group.providerId)}
              description={`${group.rows.length} model${group.rows.length === 1 ? "" : "s"} available`}
              onSelect={() =>
                groupRefs.current
                  .get(group.providerId)
                  ?.scrollIntoView?.({ block: "nearest" })
              }
            />
          ))}
          <HoverFlyoutItem
            label="Manage models"
            description="Open Settings → Models."
            icon={<Settings className="size-3.5" strokeWidth={1.8} aria-hidden />}
            onSelect={() => {
              openSettings("models");
              onClose();
            }}
          />
        </HoverFlyout>
      </div>
    </div>
  );
}
