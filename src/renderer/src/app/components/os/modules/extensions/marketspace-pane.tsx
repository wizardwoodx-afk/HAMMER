"use client";

/* ============================================================================
   EXTENSIONS · DESIGN SYSTEMS (Marketspace)
   ----------------------------------------------------------------------------
   Reads the real Marketspace catalog through the preload bridge:

     marketspaceList(query?)      rows: name, description, version, source,
                                  trust, installed, capabilities
     marketspaceRead(id)          detail: design spec, preview, files
     marketspaceInstall(id)       writes a reviewed built-in design system
     marketspaceCreate(input)     writes a local design system
     marketspaceRemove(id)        deletes an installed design system
     marketspaceApply(taskId, id, overwrite?)  copies an installed design
                                  system into a task workspace

   Installed state is whatever the service reports. There is no optimistic
   install and no invented row: a missing bridge renders an honest
   unavailable note, and a rejected read keeps its error with a retry.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  MarketspaceApplyResult,
  MarketspaceCreateInput,
  MarketspaceDetail,
  MarketspaceEntry,
} from "@shared/marketspace";
import {
  Check,
  ChevronDown,
  Palette,
  Plus,
  RefreshCw,
  Search,
  SearchX,
  Trash2,
  X,
} from "@/components/ui/icons";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "../../shared/vocab";
import { GhostButton, PrimaryButton, TextInput } from "../settings/shared";

interface MarketspaceBridge {
  marketspaceList?: (query?: string) => Promise<MarketspaceEntry[]>;
  marketspaceRead?: (id: string) => Promise<MarketspaceDetail | null>;
  marketspaceInstall?: (id: string) => Promise<MarketspaceDetail>;
  marketspaceCreate?: (input: MarketspaceCreateInput) => Promise<MarketspaceDetail>;
  marketspaceRemove?: (id: string) => Promise<MarketspaceEntry[]>;
  marketspaceApply?: (
    taskId: string,
    id: string,
    overwrite?: boolean,
  ) => Promise<MarketspaceApplyResult>;
}

function marketspaceBridge(): MarketspaceBridge {
  if (typeof window === "undefined") return {};
  const api = window.selfimpulse as unknown as MarketspaceBridge | undefined;
  return api ?? {};
}

type ListState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error"; message: string }
  | { kind: "ready"; entries: MarketspaceEntry[] };

type DetailState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; detail: MarketspaceDetail };

type ApplyOutcome =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "error"; message: string }
  | { kind: "done"; result: MarketspaceApplyResult };

const EMPTY_DRAFT: MarketspaceCreateInput = { name: "", description: "", design: "" };

export function MarketspacePane() {
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, DetailState>>({});
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<MarketspaceCreateInput>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);
  const [applyOpenId, setApplyOpenId] = useState<string | null>(null);
  const [applyTaskId, setApplyTaskId] = useState("");
  const [applyOverwrite, setApplyOverwrite] = useState(false);
  const [applyOutcome, setApplyOutcome] = useState<ApplyOutcome>({ kind: "idle" });

  const load = useCallback(async (showSpinner: boolean) => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceList !== "function") {
      setState({ kind: "unavailable" });
      return;
    }
    if (showSpinner) setRefreshing(true);
    else setState({ kind: "loading" });
    try {
      const entries = await bridge.marketspaceList();
      setState({ kind: "ready", entries: Array.isArray(entries) ? entries : [] });
    } catch (err) {
      setState({
        kind: "error",
        message: err instanceof Error && err.message ? err.message : "the design system store did not answer",
      });
    } finally {
      if (showSpinner) setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void load(false);
  }, [load]);

  const entries = useMemo(
    () => (state.kind === "ready" ? state.entries : []),
    [state],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) =>
      `${entry.name} ${entry.description} ${entry.id} ${entry.version}`.toLowerCase().includes(q),
    );
  }, [entries, query]);

  const loadDetail = useCallback(async (id: string) => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceRead !== "function") {
      setDetails((prev) => ({
        ...prev,
        [id]: { kind: "error", message: "Design system details are not available in this build." },
      }));
      return;
    }
    setDetails((prev) => ({ ...prev, [id]: { kind: "loading" } }));
    try {
      const detail = await bridge.marketspaceRead(id);
      setDetails((prev) => ({
        ...prev,
        [id]: detail
          ? { kind: "ready", detail }
          : { kind: "error", message: "That design system is no longer available." },
      }));
    } catch (err) {
      setDetails((prev) => ({
        ...prev,
        [id]: {
          kind: "error",
          message: err instanceof Error && err.message ? err.message : "could not read the design system",
        },
      }));
    }
  }, []);

  const toggleDetail = (id: string) => {
    if (expandedId === id) {
      setExpandedId(null);
      if (applyOpenId === id) setApplyOpenId(null);
      return;
    }
    setExpandedId(id);
    if (!details[id] || details[id]?.kind === "error") void loadDetail(id);
  };

  const openApply = (id: string) => {
    setApplyOpenId(id);
    setApplyOutcome({ kind: "idle" });
    setExpandedId(id);
    if (!details[id] || details[id]?.kind === "error") void loadDetail(id);
  };

  const apply = async (entry: MarketspaceEntry) => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceApply !== "function") {
      setApplyOutcome({
        kind: "error",
        message: "Applying design systems to a task is not available in this build.",
      });
      return;
    }
    const taskId = applyTaskId.trim();
    if (!taskId) {
      setApplyOutcome({ kind: "error", message: "Enter a task id before applying." });
      return;
    }
    setApplyOutcome({ kind: "busy" });
    try {
      const result = await bridge.marketspaceApply(taskId, entry.id, applyOverwrite);
      setApplyOutcome({ kind: "done", result });
      toast.success(`${entry.name} applied`, { description: result.directory });
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : "the design system could not be applied";
      setApplyOutcome({ kind: "error", message });
      toast.error(`Could not apply ${entry.name}`, { description: message });
    }
  };

  const install = async (entry: MarketspaceEntry) => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceInstall !== "function") {
      toast.error("Desktop bridge unavailable", {
        description: "Design systems are installed by the desktop app.",
      });
      return;
    }
    setBusyId(entry.id);
    try {
      await bridge.marketspaceInstall(entry.id);
      toast.success(`${entry.name} installed`);
      await load(true);
      if (expandedId === entry.id) void loadDetail(entry.id);
    } catch (err) {
      toast.error(`Could not install ${entry.name}`, {
        description: err instanceof Error && err.message ? err.message : "the design system store did not answer",
      });
    } finally {
      setBusyId(null);
    }
  };

  const remove = async (entry: MarketspaceEntry) => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceRemove !== "function") {
      toast.error("Desktop bridge unavailable", {
        description: "Design systems are removed by the desktop app.",
      });
      return;
    }
    setRemovingId(entry.id);
    try {
      const next = await bridge.marketspaceRemove(entry.id);
      if (Array.isArray(next)) setState({ kind: "ready", entries: next });
      else await load(true);
      setExpandedId((current) => (current === entry.id ? null : current));
      setDetails((prev) => {
        if (!(entry.id in prev)) return prev;
        const copy = { ...prev };
        delete copy[entry.id];
        return copy;
      });
      toast.success(`${entry.name} removed`);
    } catch (err) {
      toast.error(`Could not remove ${entry.name}`, {
        description: err instanceof Error && err.message ? err.message : "the design system store did not answer",
      });
    } finally {
      setRemovingId(null);
    }
  };

  const create = async () => {
    const bridge = marketspaceBridge();
    if (typeof bridge.marketspaceCreate !== "function") {
      toast.error("Desktop bridge unavailable", {
        description: "Design systems are saved by the desktop app.",
      });
      return;
    }
    const name = draft.name.trim();
    const description = draft.description.trim();
    const design = draft.design.trim();
    if (!name || !description || !design) return;
    setSaving(true);
    try {
      const created = await bridge.marketspaceCreate({ name, description, design });
      toast.success(`${created.name} saved`, { description: "Stored as a local design system" });
      setDraft(EMPTY_DRAFT);
      setCreating(false);
      await load(true);
    } catch (err) {
      toast.error("Could not save the design system", {
        description: err instanceof Error && err.message ? err.message : "the design system store refused it",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[length:var(--t-20)] font-semibold tracking-tight text-foreground sm:text-[length:var(--t-24)]">
            Design systems
          </h2>
          <p className="mt-1.5 max-w-2xl text-[length:var(--t-13)] text-muted-foreground">
            Reviewed design specifications from Marketspace, plus any local systems saved in this
            workspace. Install one to keep it ready for artifact work.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={refreshing || state.kind === "unavailable"}
            aria-label="Refresh design systems"
            title="Refresh"
            className="flex size-8 items-center justify-center rounded-lg border border-border/70 bg-secondary/50 text-muted-foreground transition duration-150 ease-out hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-90 disabled:opacity-60"
          >
            {refreshing ? (
              <span className="shine-text text-[length:var(--t-11)] leading-none">···</span>
            ) : (
              <RefreshCw className="size-4" strokeWidth={1.8} aria-hidden />
            )}
          </button>
          <PrimaryButton
            icon={Plus}
            onClick={() => setCreating((open) => !open)}
            aria-expanded={creating}
          >
            New design system
          </PrimaryButton>
        </div>
      </div>

      {creating && (
        <div className="mt-5 rounded-xl border border-border bg-card/50 p-3.5" aria-label="New design system">
          <p className="text-[length:var(--t-13)] font-medium text-foreground">New design system</p>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Saves a local DESIGN.md and a static preview into this workspace's Marketspace folder.
          </p>
          <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
            <TextInput
              aria-label="Design system name"
              value={draft.name}
              onChange={(event) => setDraft((d) => ({ ...d, name: event.target.value }))}
              placeholder="Name, e.g. Studio brand"
              disabled={saving}
            />
            <TextInput
              aria-label="Design system description"
              value={draft.description}
              onChange={(event) => setDraft((d) => ({ ...d, description: event.target.value }))}
              placeholder="What this system is for"
              disabled={saving}
            />
            <textarea
              aria-label="Design specification"
              rows={5}
              value={draft.design}
              onChange={(event) => setDraft((d) => ({ ...d, design: event.target.value }))}
              placeholder="The design specification in Markdown…"
              disabled={saving}
              className="w-full resize-y rounded-lg border border-border bg-secondary/50 px-3.5 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground placeholder:text-muted-foreground/80 focus:border-ring/40 focus:outline-none disabled:opacity-60 sm:col-span-2"
            />
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <GhostButton
              disabled={saving}
              onClick={() => {
                setCreating(false);
                setDraft(EMPTY_DRAFT);
              }}
            >
              Cancel
            </GhostButton>
            <PrimaryButton
              icon={Plus}
              disabled={saving || !draft.name.trim() || !draft.description.trim() || !draft.design.trim()}
              spinning={saving}
              onClick={() => void create()}
            >
              {saving ? "Saving…" : "Save design system"}
            </PrimaryButton>
          </div>
        </div>
      )}

      {state.kind === "unavailable" ? (
        <p
          role="status"
          className="mt-5 rounded-xl border border-border/60 bg-card/40 px-4 py-6 text-center text-[length:var(--t-13)] text-muted-foreground"
        >
          Design systems are not available in this build.
        </p>
      ) : state.kind === "loading" ? (
        <div className="mt-5 flex items-center justify-center rounded-xl border border-border/60 bg-card/40 py-20">
          <OsLoader label="Reading design systems" />
        </div>
      ) : state.kind === "error" ? (
        <div
          role="alert"
          className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-3"
        >
          <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
            Could not read design systems: {state.message}
          </span>
          <GhostButton className="h-7 px-2 text-[length:var(--t-12)]" onClick={() => void load(false)}>
            Retry
          </GhostButton>
        </div>
      ) : entries.length === 0 ? (
        <div className="mt-5">
          <EmptyState
            icon={Palette}
            title="No design systems yet"
            description="Marketspace reports no entries on this device, and no local design system has been saved."
            actionLabel="New design system"
            onAction={() => setCreating(true)}
            className="py-14"
          />
        </div>
      ) : (
        <>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                strokeWidth={1.7}
                aria-hidden
              />
              <input
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => event.key === "Escape" && setQuery("")}
                placeholder="Search design systems"
                aria-label="Search design systems"
                className="h-8 w-52 rounded-lg border border-border bg-secondary/50 pl-8 pr-7 text-[length:var(--t-13)] text-foreground placeholder:text-muted-foreground focus:border-ring/40 focus:outline-none sm:w-64"
              />
              {query.trim() && (
                <button
                  type="button"
                  onClick={() => setQuery("")}
                  aria-label="Clear design system search"
                  className="absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                >
                  <X className="size-3" strokeWidth={1.8} aria-hidden />
                </button>
              )}
            </div>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {filtered.length} of {entries.length}
            </span>
          </div>

          {filtered.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                icon={SearchX}
                title="Nothing matches"
                description={`No design system matches “${query.trim()}”.`}
                actionLabel="Clear search"
                onAction={() => setQuery("")}
                className="py-12"
              />
            </div>
          ) : (
            <ul className="mt-4 space-y-3">
              {filtered.map((entry) => {
                const expanded = expandedId === entry.id;
                const detail = details[entry.id];
                const installing = busyId === entry.id;
                const removing = removingId === entry.id;
                return (
                  <li
                    key={entry.id}
                    className="panel-surface rounded-xl border border-border/70 bg-card p-3.5 transition-colors duration-150 hover:border-foreground/20"
                  >
                    <div className="flex flex-wrap items-start gap-3">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-secondary/50 text-muted-foreground">
                        <Palette className="size-5" strokeWidth={1.7} aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                            {entry.name}
                          </h3>
                          <span className="inline-flex items-center rounded-full border border-border/70 bg-secondary/60 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
                            v{entry.version}
                          </span>
                          <span className="inline-flex items-center rounded-full border border-border/70 bg-secondary/60 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
                            {entry.source === "builtin" ? "Built-in" : "Local"}
                          </span>
                          <span className="inline-flex items-center rounded-full border border-border/70 bg-secondary/60 px-1.5 py-px text-[length:var(--t-11)] text-muted-foreground">
                            {entry.trust === "reviewed" ? "Reviewed" : "Local only"}
                          </span>
                          {entry.installed && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-success/25 bg-success/10 px-1.5 py-px text-[length:var(--t-11)] font-medium text-success">
                              <Check className="size-3" strokeWidth={2.4} aria-hidden />
                              Installed
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                          {entry.description || "No description reported"}
                        </p>
                        <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                          Updated {timeAgo(entry.updatedAt)}
                        </p>
                      </div>

                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 self-center">
                        {!entry.installed && entry.source === "builtin" && (
                          <button
                            type="button"
                            disabled={installing}
                            aria-label={`Install ${entry.name}`}
                            onClick={() => void install(entry)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95] disabled:cursor-wait disabled:opacity-70"
                          >
                            <Plus className="size-3.5" strokeWidth={2.2} aria-hidden />
                            {installing ? "Installing…" : "Install"}
                          </button>
                        )}
                        {entry.installed && entry.trust === "reviewed" && (
                          <button
                            type="button"
                            aria-label={`Apply ${entry.name} to a task`}
                            aria-expanded={expanded && applyOpenId === entry.id}
                            onClick={() => openApply(entry.id)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95]"
                          >
                            Apply
                          </button>
                        )}
                        <button
                          type="button"
                          aria-expanded={expanded}
                          aria-label={`${expanded ? "Hide" : "Show"} details for ${entry.name}`}
                          onClick={() => toggleDetail(entry.id)}
                          className="inline-flex items-center gap-1 rounded-lg border border-border/80 bg-secondary/60 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-foreground transition duration-150 ease-out hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95]"
                        >
                          Details
                          <ChevronDown
                            className={cn("size-3.5 transition-transform duration-200", expanded && "rotate-180")}
                            strokeWidth={1.8}
                            aria-hidden
                          />
                        </button>
                        {entry.installed && (
                          <ConfirmDialog
                            trigger={
                              <button
                                type="button"
                                disabled={removing}
                                aria-label={`Remove ${entry.name}`}
                                title="Remove design system"
                                className="inline-flex items-center gap-1 rounded-lg border border-destructive/25 px-2.5 py-1.5 text-[length:var(--t-12)] font-medium text-destructive transition duration-150 ease-out hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.95] disabled:opacity-50"
                              >
                                <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
                                Remove
                              </button>
                            }
                            title={`Remove ${entry.name}?`}
                            description={
                              entry.source === "builtin"
                                ? "The installed copy is deleted from Marketspace. The reviewed entry stays in the catalog so you can install it again."
                                : "The local design system and its files are deleted from this workspace. This cannot be undone."
                            }
                            confirmLabel="Remove design system"
                            onConfirm={() => void remove(entry)}
                          />
                        )}
                      </div>
                    </div>

                    {expanded && (
                      <div className="mt-3 border-t border-border/60 pt-3">
                        {applyOpenId === entry.id && entry.installed && entry.trust === "reviewed" && (
                          <div
                            className="mb-3 rounded-lg border border-border/70 bg-secondary/30 p-3"
                            aria-label={`Apply ${entry.name} to a task`}
                          >
                            <p className="text-[length:var(--t-12)] font-medium text-foreground">
                              Apply to a task
                            </p>
                            <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                              Writes this design system's files into the task workspace and registers
                              them as task artifacts.
                            </p>
                            <div className="mt-2 flex flex-wrap items-end gap-2">
                              <label className="flex min-w-[12rem] flex-1 flex-col gap-1">
                                <span className="text-[length:var(--t-11)] text-muted-foreground">
                                  Task id
                                </span>
                                <TextInput
                                  aria-label={`Task id for ${entry.name}`}
                                  value={applyTaskId}
                                  onChange={(event) => setApplyTaskId(event.target.value)}
                                  placeholder="Paste the task id"
                                  disabled={applyOutcome.kind === "busy"}
                                />
                              </label>
                              <label className="flex h-8 items-center gap-1.5 text-[length:var(--t-12)] text-muted-foreground">
                                <input
                                  type="checkbox"
                                  aria-label={`Overwrite existing files for ${entry.name}`}
                                  checked={applyOverwrite}
                                  onChange={(event) => setApplyOverwrite(event.target.checked)}
                                  disabled={applyOutcome.kind === "busy"}
                                  className="size-3.5 accent-current"
                                />
                                Overwrite existing files
                              </label>
                              <GhostButton
                                disabled={applyOutcome.kind === "busy"}
                                onClick={() => {
                                  setApplyOpenId(null);
                                  setApplyOutcome({ kind: "idle" });
                                }}
                              >
                                Cancel
                              </GhostButton>
                              <PrimaryButton
                                icon={Check}
                                disabled={applyOutcome.kind === "busy" || !applyTaskId.trim()}
                                spinning={applyOutcome.kind === "busy"}
                                onClick={() => void apply(entry)}
                              >
                                {applyOutcome.kind === "busy" ? "Applying…" : "Apply"}
                              </PrimaryButton>
                            </div>
                            {applyOutcome.kind === "error" && (
                              <p
                                role="alert"
                                className="mt-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive"
                              >
                                Could not apply: {applyOutcome.message}
                              </p>
                            )}
                            {applyOutcome.kind === "done" && (
                              <div
                                role="status"
                                className="mt-2 rounded-lg border border-success/25 bg-success/10 px-3 py-2 text-[length:var(--t-12)] text-foreground"
                              >
                                <p className="font-medium text-success">Applied to task</p>
                                <p className="mt-1 break-all font-mono text-[length:var(--t-11)] text-muted-foreground">
                                  Directory: {applyOutcome.result.directory}
                                </p>
                                <p className="mt-1 break-words text-[length:var(--t-11)] text-muted-foreground">
                                  Files:{" "}
                                  {applyOutcome.result.files.length
                                    ? applyOutcome.result.files.join(", ")
                                    : "none reported"}
                                </p>
                                <p className="mt-0.5 text-[length:var(--t-11)] text-muted-foreground">
                                  {applyOutcome.result.overwritten
                                    ? "Existing files were overwritten."
                                    : "No existing files were overwritten."}
                                </p>
                              </div>
                            )}
                          </div>
                        )}
                        {!detail || detail.kind === "loading" ? (
                          <div className="flex items-center justify-center rounded-lg border border-border/50 bg-secondary/30 py-8">
                            <OsLoader label="Reading the design specification" />
                          </div>
                        ) : detail.kind === "error" ? (
                          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2">
                            <span className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">
                              {detail.message}
                            </span>
                            <GhostButton
                              className="h-7 px-2 text-[length:var(--t-12)]"
                              onClick={() => void loadDetail(entry.id)}
                            >
                              Retry
                            </GhostButton>
                          </div>
                        ) : (
                          <div className="space-y-2">
                            <p className="text-[length:var(--t-11)] text-muted-foreground">
                              Files: {detail.detail.files.join(", ") || "none reported"}
                            </p>
                            <pre className="scrollbar-minimal max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-secondary/40 p-3 font-mono text-[length:var(--t-12)] leading-relaxed text-foreground/90">
                              {detail.detail.design}
                            </pre>
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
