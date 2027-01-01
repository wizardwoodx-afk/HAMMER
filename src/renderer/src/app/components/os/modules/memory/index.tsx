"use client";

/* ============================================================================
   MEMORY — Module root
   ----------------------------------------------------------------------------
   The company's shared knowledge base. Three surfaces: the header (stats +
   the New-doc door, which routes through a session), the toolbar (search,
   kind chips, tag select, pinned-first), and the body (pinned strip + doc
   list) that swaps wholesale for the doc reader when a doc is opened.
   All view state is local + module-scope; nothing persists, nothing writes.
   ========================================================================= */

import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Hourglass, Pin, Plus, RotateCcw, Search, SearchX } from '@/components/ui/icons';
import type { LucideIcon } from '@/components/ui/icons';
import { EmptyState, PageHeader, PageScroll, PageBody, SectionHeading } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Toggle } from "@/components/ui/toggle";
import { useBootData, useOsBoot } from "@/lib/stores/os-boot-store";
import { toMemory } from "@/lib/api/os-bridge";
import type { MemoryKind, OsMemoryDoc } from "@/lib/types/selfimpulse";
import { cn } from "@/lib/utils";
import { DocReader } from "./doc-reader";
import { MemoryDocRow, PinnedDocCard } from "./doc-row";
import { resolveAuthor, type ResolvedAuthor } from "./people";
import { MemoryEnginePanel } from "./memory-engine-panel";
import { MemorySettingsCards } from "./memory-settings-cards";
import { MemoryConflictsSurface, MemoryGraphSurface, MemoryLedgerSurface } from "./memory-intel-surfaces";
import { ContextSpinePanel } from "./context-spine-panel";
import { MemoryRetrievalPanel } from "./memory-retrieval-panel";
import { AttendantPanel } from "./attendant-panel";
import { SecureMemoryCard } from "./secure-memory";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";
import { StartHere, type Starter } from "@/components/os/start-here";

/* jobs worth giving an agent while this page is empty */
const STARTERS: Starter[] = [
  {
    title: "Tell them about the business",
    prompt: "Remember this about my business: we make [what you make], our main customers are [names], and we are closed on [day].",
  },
  {
    title: "How I like things written",
    prompt: "Remember how I like messages written: short, polite, no jargon, signed as [your name].",
  },
  {
    title: "Read what I already have",
    prompt: "Read the files in [folder] and save the facts worth remembering about how we work. Show me the list first.",
  },
  {
    title: "People to know",
    prompt: "Remember these people and what each one handles: [name, job], [name, job].",
  },
];

/* ————————————————————————————————————————————————————————
   Module-scope memory — local view state that survives the
   module's unmount/remount while the workspace stays open
   ———————————————————————————————————————————————————————— */

interface MemoryViewState {
  query: string;
  kind: MemoryKind | "all";
  tag: string | null;
  pinnedFirst: boolean;
  activeDocId: string | null;
  /** which intelligence surface is mounted below the header */
  surface: MemorySurface;
}

/** The module's surfaces: the doc library plus the intelligence panels. */
type MemorySurface =
  | "library"
  | "engine"
  | "context"
  | "retrieval"
  | "attendant"
  | "ledger"
  | "conflicts"
  | "graph"
  | "decay";

const SURFACE_CHIPS: { id: MemorySurface; label: string }[] = [
  { id: "library", label: "Library" },
  { id: "engine", label: "Facts" },
  { id: "context", label: "Context spine" },
  { id: "retrieval", label: "Retrieval" },
  { id: "attendant", label: "Attendant" },
  { id: "ledger", label: "What was saved" },
  { id: "conflicts", label: "Conflicts" },
  { id: "graph", label: "Graph" },
  { id: "decay", label: "Fading" },
];

/* The intelligence surfaces without a backend source say so plainly. Graph,
 * ledger and conflicts read the sovereign memory channels (see
 * memory-intel-surfaces); context spine, retrieval and attendant read their
 * own live panels; decay has no source at all. */
const SURFACE_EMPTY: Record<
  Exclude<
    MemorySurface,
    "library" | "engine" | "context" | "retrieval" | "attendant" | "graph" | "ledger" | "conflicts"
  >,
  { icon: LucideIcon; title: string; description: string }
> = {
  decay: {
    icon: Hourglass,
    title: "No decay report",
    description:
      "Memory retention and decay are not exposed by this backend, so no scores can be shown.",
  },
};

let viewMemory: MemoryViewState | null = null;

const DEFAULT_VIEW: MemoryViewState = {
  query: "",
  kind: "all",
  tag: null,
  pinnedFirst: true,
  activeDocId: null,
  surface: "library",
};

/* ——— the kind filter vocabulary ——— */

const KIND_CHIPS: { value: MemoryKind | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "doc", label: "Docs" },
  { value: "note", label: "Notes" },
  { value: "thread_summary", label: "Chat summaries" },
  { value: "skill_proposal", label: "Suggested skills" },
];

/* ——— the module ——— */

export function MemoryModule() {
  const data = useBootData();
  const memoryLoaded = useOsBoot((s) => !!s.loaded.memory);
  const memoryError = useOsBoot((s) => s.domainErrors.memory ?? null);
  const reloadBoot = useOsBoot((s) => s.reload);

  const [view, setView] = useState<MemoryViewState>(() => viewMemory ?? DEFAULT_VIEW);
  const [composing, setComposing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  useEffect(() => {
    viewMemory = view;
  }, [view]);
  const patch = useCallback(
    (p: Partial<MemoryViewState>) => setView((v) => ({ ...v, ...p })),
    [],
  );

  /* The New-memory form writes through the real memory bridge; the boot
     store is folded forward with the store's own returned list. */
  const saveMemory = useCallback(async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    const text = draft.trim();
    if (!text) return;
    if (!api?.addMemory) {
      toast.error("Memory bridge unavailable", {
        description: "Notes are stored by the desktop app.",
      });
      return;
    }
    setSaving(true);
    try {
      const notes = await api.addMemory({ text });
      useOsBoot.setState((s) => ({
        data: { ...s.data, memoryDocs: notes.map(toMemory) },
      }));
      toast.success("Memory saved");
      setDraft("");
      setComposing(false);
    } catch (err) {
      toast.error("Could not save the memory", {
        description: err instanceof Error ? err.message : "the memory store refused it",
      });
    } finally {
      setSaving(false);
    }
  }, [draft]);

  /* Removal writes through the same real memory bridge the library is read
     from, so the returned list replaces the boot docs without a guess. */
  const removeMemoryDoc = useCallback(async (id: string) => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (!api?.removeMemory) {
      toast.error("Memory bridge unavailable", {
        description: "Removing notes needs the desktop app.",
      });
      return;
    }
    setRemovingId(id);
    try {
      const notes = await api.removeMemory(id);
      useOsBoot.setState((s) => ({
        data: { ...s.data, memoryDocs: notes.map(toMemory) },
      }));
      toast.success("Memory removed");
      setConfirmRemoveId(null);
    } catch (err) {
      toast.error("Could not remove the memory", {
        description: err instanceof Error ? err.message : "the memory store refused it",
      });
    } finally {
      setRemovingId(null);
    }
  }, []);

  const removeBridgeAvailable =
    typeof window !== "undefined" && typeof window.selfimpulse?.removeMemory === "function";

  const { query, kind, tag, pinnedFirst, activeDocId, surface } = view;

  /* ——— authors — resolved once per (agent, member, doc) combination ——— */
  const authorsById = useMemo(() => {
    const map = new Map<string, ResolvedAuthor>();
    for (const doc of data.memoryDocs) {
      if (!map.has(doc.authorId)) {
        map.set(doc.authorId, resolveAuthor(doc.authorId, data.agents, data.members));
      }
    }
    return map;
  }, [data.memoryDocs, data.agents, data.members]);
  const authorOf = (id: string): ResolvedAuthor =>
    authorsById.get(id) ?? resolveAuthor(id, data.agents, data.members);

  /* ——— the filtered window ——— */
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const docs = data.memoryDocs.filter((d) => {
      if (kind !== "all" && d.kind !== kind) return false;
      if (tag !== null && !d.tags.includes(tag)) return false;
      if (q) {
        const haystack = [d.title, d.content, ...d.tags].join(" ").toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
    return docs.sort((a, b) => {
      if (pinnedFirst && a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [data.memoryDocs, query, kind, tag, pinnedFirst]);

  const pinnedFiltered = useMemo(() => filtered.filter((d) => d.pinned), [filtered]);

  /* ——— header stats ——— */
  const stats = useMemo(() => {
    let docs = 0;
    let notes = 0;
    let summaries = 0;
    let proposals = 0;
    let words = 0;
    for (const d of data.memoryDocs) {
      if (d.kind === "doc") docs += 1;
      else if (d.kind === "note") notes += 1;
      else if (d.kind === "thread_summary") summaries += 1;
      else proposals += 1;
      words += d.words;
    }
    return { docs, notes, summaries, proposals, total: data.memoryDocs.length, words };
  }, [data.memoryDocs]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const d of data.memoryDocs) for (const t of d.tags ?? []) set.add(t);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [data.memoryDocs]);

  const kindCount = (value: MemoryKind | "all"): number =>
    value === "all" ? stats.total : data.memoryDocs.filter((d) => d.kind === value).length;

  const hasActiveFilters = query.trim() !== "" || kind !== "all" || tag !== null;

  /* ——— reader plumbing ——— */
  const openDoc = (id: string) => patch({ activeDocId: id });
  const closeReader = () => patch({ activeDocId: null });

  const activeIndex = activeDocId
    ? filtered.findIndex((d) => d.id === activeDocId)
    : -1;
  const activeDoc: OsMemoryDoc | null =
    activeIndex >= 0 ? (filtered[activeIndex] ?? null) : null;
  const prevDoc: OsMemoryDoc | null =
    activeIndex > 0 ? (filtered[activeIndex - 1] ?? null) : null;
  const nextDoc: OsMemoryDoc | null =
    activeIndex >= 0 && activeIndex < filtered.length - 1
      ? (filtered[activeIndex + 1] ?? null)
      : null;

  /* ——— reader ——— */
  if (activeDoc) {
    return (
      <DocReader
        doc={activeDoc}
        author={authorOf(activeDoc.authorId)}
        prevDoc={prevDoc}
        nextDoc={nextDoc}
        onBack={closeReader}
        onOpen={openDoc}
      />
    );
  }

  /* ——— the memory engine surface: live four-bank memory ——— */
  if (surface === "engine") {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="shrink-0">
          <div className="mx-auto w-full max-w-6xl space-y-4 px-4 pt-6 sm:px-6">
            <PageHeader title="Memory" subtitle="What your agents remember, so you never explain it twice." />
            <ViewTabs label="Memory surfaces" tabs={SURFACE_CHIPS} value={surface} onChange={(next) => patch({ surface: next })} />
          </div>
        </div>
        <div className="min-h-0 flex-1">
          <MemoryEnginePanel />
        </div>
      </div>
    );
  }

  /* ——— the intelligence surfaces — ledger, conflicts, graph read the
         sovereign memory channels; context spine, retrieval and attendant
         render their own live panels; decay has no backend source and says so ——— */
  if (surface !== "library") {
    const liveSurface =
      surface === "graph" ||
      surface === "ledger" ||
      surface === "conflicts" ||
      surface === "context" ||
      surface === "retrieval" ||
      surface === "attendant";
    const panel = liveSurface ? null : SURFACE_EMPTY[surface];
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="shrink-0">
          <div className="mx-auto w-full max-w-6xl space-y-4 px-4 pt-6 sm:px-6">
            <PageHeader title="Memory" subtitle="What your agents remember, so you never explain it twice." />
            <ViewTabs label="Memory surfaces" tabs={SURFACE_CHIPS} value={surface} onChange={(next) => patch({ surface: next })} />
          </div>
        </div>
        <div
          className={
            panel
              ? "flex min-h-0 flex-1 items-center justify-center px-6"
              : "scrollbar-minimal min-h-0 flex-1 overflow-y-auto px-6 py-4"
          }
        >
          {surface === "graph" ? (
            <MemoryGraphSurface />
          ) : surface === "ledger" ? (
            <MemoryLedgerSurface />
          ) : surface === "conflicts" ? (
            <MemoryConflictsSurface />
          ) : surface === "context" ? (
            <ContextSpinePanel />
          ) : surface === "retrieval" ? (
            <MemoryRetrievalPanel />
          ) : surface === "attendant" ? (
            <AttendantPanel />
          ) : panel ? (
            <EmptyState icon={panel.icon} title={panel.title} description={panel.description} />
          ) : null}
        </div>
      </div>
    );
  }

  /* ——— the library ——— */
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* header + toolbar */}
      <div className="shrink-0">
        <div className="mx-auto w-full max-w-6xl space-y-4 px-4 pt-6 sm:px-6">
          <PageHeader
            title="Memory"
            subtitle="What your agents remember, so you never explain it twice."
            meta={
              stats.total > 0 && (
                <span className="text-[length:var(--t-12)] tabular-nums text-muted-foreground">
                  {[
                    [stats.docs, "docs"],
                    [stats.notes, "notes"],
                    [stats.summaries, "chat summaries"],
                    [stats.proposals, "suggested skills"],
                    [stats.words, "words"],
                  ]
                    .filter(([n]) => Number(n) > 0)
                    .map(([n, word]) => `${Number(n).toLocaleString()} ${word}`)
                    .join(", ")}
                </span>
              )
            }
            actions={
              <Button
                size="sm"
                onClick={() => setComposing((open) => !open)}
                aria-expanded={composing}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <Plus className="size-3.5" strokeWidth={1.7} />
                New memory
              </Button>
            }
          />

          {composing && (
            <form
              aria-label="New memory"
              onSubmit={(event) => {
                event.preventDefault();
                void saveMemory();
              }}
              className="flex flex-col gap-2 rounded-xl border border-border bg-card/50 p-3"
            >
              <label htmlFor="new-memory-text" className="sr-only">
                Memory text
              </label>
              <textarea
                id="new-memory-text"
                autoFocus
                rows={3}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="What should this workspace remember? One durable note per entry."
                className="w-full resize-y rounded-[var(--shape-control)] border border-border bg-background px-3 py-2 text-[length:var(--t-13)] leading-relaxed text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring/60"
              />
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    setComposing(false);
                    setDraft("");
                  }}
                  className="h-8 text-[length:var(--t-12)]"
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  disabled={saving || !draft.trim()}
                  className="h-8 text-[length:var(--t-12)]"
                >
                  {saving ? "Saving…" : "Save memory"}
                </Button>
              </div>
            </form>
          )}

          {/* surface switch + toolbar */}
          <div role="search" aria-label="Memory filters" className="flex flex-col gap-2.5">
            {/* surfaces */}
            <ViewTabs label="Memory surfaces" tabs={SURFACE_CHIPS} value={surface} onChange={(next) => patch({ surface: next })} />

            {/* nothing to search or sort through until something is saved */}
            {stats.total > 0 && <>
            <div className="flex flex-wrap items-center gap-2">
              {/* search */}
              <div className="relative min-w-0 flex-1 basis-56 sm:max-w-80">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/80"
                  strokeWidth={1.7}
                />
                <Input
                  value={query}
                  onChange={(e) => patch({ query: e.target.value })}
                  placeholder="Search titles, content, tags…"
                  aria-label="Search memory"
                  className="h-9 rounded-[var(--shape-control)] border-border bg-card pl-8 pr-4 text-[length:var(--t-13)] placeholder:text-muted-foreground"
                />
              </div>

              {/* tag select */}
              <Select value={tag ?? "all"} onValueChange={(v) => patch({ tag: v === "all" ? null : v })}>
                <SelectTrigger
                  aria-label="Filter by tag"
                  className="h-9 w-[9.5rem] rounded-[var(--shape-control)] text-[length:var(--t-13)]"
                >
                  <SelectValue placeholder="Tag" />
                </SelectTrigger>
                <SelectContent className="rounded-xl">
                  <SelectItem value="all" className="text-[length:var(--t-13)]">
                    All tags
                  </SelectItem>
                  {allTags.map((t) => (
                    <SelectItem key={t} value={t} className="text-[length:var(--t-13)]">
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {/* pinned-first toggle */}
              <Toggle
                pressed={pinnedFirst}
                onPressedChange={(v) => patch({ pinnedFirst: v })}
                variant="outline"
                aria-label="Pinned docs first"
                className={cn(
                  "h-9 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
                  pinnedFirst && "border-ring/25 bg-ring/10 text-ring hover:bg-ring/15 hover:text-ring",
                )}
              >
                <Pin
                  className={cn("size-3.5 transition-colors", pinnedFirst && "fill-ring/30")}
                  strokeWidth={1.7}
                />
                Pinned first
              </Toggle>

              {/* reset */}
              {hasActiveFilters && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => patch({ query: "", kind: "all", tag: null })}
                  aria-label="Reset memory filters"
                  className="h-9 gap-1.5 px-2.5 text-[length:var(--t-12)] text-muted-foreground hover:text-foreground"
                >
                  <RotateCcw className="size-3.5" strokeWidth={1.7} />
                  Reset
                </Button>
              )}
            </div>

            {/* kind chips */}
            <div
              role="group"
              aria-label="Filter by kind"
              className="flex flex-wrap items-center gap-1.5"
            >
              {KIND_CHIPS.map((chip) => {
                const active = kind === chip.value;
                return (
                  <button
                    key={chip.value}
                    type="button"
                    onClick={() => patch({ kind: chip.value })}
                    aria-pressed={active}
                    className={cn(
                      "inline-flex h-7 items-center gap-1.5 rounded-[var(--shape-control)] border px-3 text-[length:var(--t-12)] font-medium transition duration-200 ease-out active:scale-[0.97]",
                      "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
                      active
                        ? "border-ring/25 bg-ring/10 text-ring"
                        : "border-border bg-card text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                    )}
                  >
                    {chip.label}
                    <span className="font-mono text-[length:var(--t-11)] tabular-nums opacity-70">
                      {kindCount(chip.value)}
                    </span>
                  </button>
                );
              })}
            </div>
            </>}
          </div>
        </div>
      </div>

      {/* body */}
      {memoryError && memoryLoaded && (
        <div className="mx-auto w-full max-w-6xl shrink-0 px-4 pb-2 sm:px-6">
          <div
            role="alert"
            className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
          >
            <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
              Could not read memory: {memoryError}
            </span>
            <button
              type="button"
              onClick={() => void reloadBoot()}
              className="inline-flex h-7 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
            >
              Retry
            </button>
          </div>
        </div>
      )}
      {!memoryLoaded && filtered.length === 0 ? (
        /* a genuine first load: the shape of what is coming. A refresh keeps the library already on screen. */
        <PageSkeleton kind="rows" label="Loading memory" />
      ) : filtered.length === 0 ? (
        <div className="min-h-0 flex-1">
          {memoryError ? null : hasActiveFilters ? (
            <EmptyState
              icon={SearchX}
              title="No docs match"
              description="The current search and filters narrow the library to zero. Loosen a filter or clear the search."
              className="py-10"
              action={
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => patch({ query: "", kind: "all", tag: null })}
                  className="h-8 gap-1.5 text-[length:var(--t-12)]"
                >
                  <RotateCcw className="size-3.5" strokeWidth={1.7} />
                  Reset filters
                </Button>
              }
            />
          ) : (
            <StartHere
              title="No memory yet"
              description="Notes your agents keep, so you never explain the same thing twice."
              starters={STARTERS}
              className="mx-auto w-full max-w-6xl px-4 pt-6 sm:px-6"
            />
          )}
        </div>
      ) : (
        <PageScroll>
          <PageBody className="space-y-5 pt-5 pb-10">
            {/* memory behavior, instructions, and the door to editable memory */}
            <MemorySettingsCards onOpenEngine={() => patch({ surface: "engine" })} />

            {/* secured memory — the encrypted credential vault */}
            <SecureMemoryCard />

            {/* pinned strip */}
            {pinnedFiltered.length > 0 && (
              <section aria-label="Pinned docs">
                <SectionHeading label="Pinned" count={`${pinnedFiltered.length} of ${stats.total}`} />
                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {pinnedFiltered.map((doc, i) => (
                    <div
                      key={doc.id}
                      className="animate-fade-in"
                      style={{ animationDelay: `${Math.min(i * 40, 200)}ms` }}
                    >
                      <PinnedDocCard
                        doc={doc}
                        author={authorOf(doc.authorId)}
                        onOpen={openDoc}
                      />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* doc list */}
            <section aria-label="All docs">
              <SectionHeading
                label={hasActiveFilters ? "Matching docs" : "All docs"}
                count={filtered.length}
              />
              <div className="panel-surface mt-2 divide-y divide-border overflow-hidden rounded-xl">
                {filtered.map((doc) => {
                  const removable =
                    doc.kind === "note" &&
                    typeof doc.id === "string" &&
                    doc.id.trim().length > 0;
                  return (
                    <MemoryDocRow
                      key={doc.id}
                      doc={doc}
                      author={authorOf(doc.authorId)}
                      active={false}
                      onOpen={openDoc}
                      removal={
                        removable
                          ? {
                              confirming: confirmRemoveId === doc.id,
                              busy: removingId === doc.id,
                              unavailable: !removeBridgeAvailable,
                              onRequest: () => setConfirmRemoveId(doc.id),
                              onConfirm: () => void removeMemoryDoc(doc.id),
                              onCancel: () => setConfirmRemoveId(null),
                            }
                          : undefined
                      }
                    />
                  );
                })}
              </div>
            </section>
          </PageBody>
        </PageScroll>
      )}
    </div>
  );
}

export default MemoryModule;
