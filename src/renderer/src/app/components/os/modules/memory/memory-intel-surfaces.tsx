"use client";

/* ============================================================================
   MEMORY — intelligence surfaces backed by the sovereign memory channels
   ----------------------------------------------------------------------------
   The memory module's Graph, Write ledger and Conflicts surfaces read the
   same local memory store the agent does, through the declared preload
   channels (memory.graph / memory.facts / memory.notes / memory.layers).
   Each surface renders exactly what the channel returns: entity nodes,
   recorded facts and notes, and the conflicted-key count from the layer
   stats. A channel that refuses is shown as its own plain error line.
   ========================================================================= */

import { useEffect, useState, type ReactNode } from "react";
import { Network, Scale, ScrollText } from "@/components/ui/icons";
import type { LucideIcon } from "@/components/ui/icons";
import type { EntityNode, NoteRef, VerifiedFact } from "@shared/sovereign";
import { invokeSovereign, SOVEREIGN_CHANNELS } from "@/lib/sovereign-bridge";

type View<T> =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: T };

function useChannel<T>(channel: string, select: (raw: unknown) => T): View<T> {
  const [view, setView] = useState<View<T>>({ status: "loading" });
  useEffect(() => {
    let active = true;
    setView({ status: "loading" });
    void invokeSovereign(channel).then((result) => {
      if (!active) return;
      setView(
        result.ok
          ? { status: "ready", data: select(result.data) }
          : { status: "error", message: result.error.message },
      );
    });
    return () => {
      active = false;
    };
  }, [channel, select]);
  return view;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function arrayOf(raw: unknown, key: string): unknown[] {
  const value = record(raw)[key];
  return Array.isArray(value) ? value : [];
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

/* ——— stable selectors (a new function per render would re-run the read) ——— */

function selectGraphNodes(raw: unknown): EntityNode[] {
  return arrayOf(raw, "nodes")
    .map((entry) => {
      const node = record(entry);
      return {
        id: text(node.id),
        kind: text(node.kind, "system") as EntityNode["kind"],
        name: text(node.name, "unnamed"),
        attrs: node.attrs,
        firstSeenAt: text(node.firstSeenAt),
      };
    })
    .filter((node) => node.id && node.name);
}

function selectFacts(raw: unknown): Array<{ fact: VerifiedFact; conflicted: boolean }> {
  return arrayOf(raw, "facts")
    .map((entry) => {
      const hit = record(entry);
      const fact = record(hit.fact);
      return {
        fact: {
          id: text(fact.id),
          key: text(fact.key, "untitled"),
          value: fact.value,
          source: text(fact.source, "unknown"),
          confidence: typeof fact.confidence === "number" ? fact.confidence : 0,
          verifiedAt: text(fact.verifiedAt),
          supersededBy: typeof fact.supersededBy === "string" ? fact.supersededBy : null,
        },
        conflicted: hit.conflicted === true,
      };
    })
    .filter((hit) => hit.fact.id);
}

function selectNotes(raw: unknown): NoteRef[] {
  return arrayOf(raw, "notes")
    .map((entry) => {
      const note = record(entry);
      return {
        id: text(note.id),
        title: text(note.title, "Untitled note"),
        excerpt: text(note.excerpt),
        tokens: typeof note.tokens === "number" ? note.tokens : 0,
        createdAt: text(note.createdAt),
        updatedAt: text(note.updatedAt),
        tags: Array.isArray(note.tags) ? note.tags.map(String) : [],
      };
    })
    .filter((note) => note.id);
}

interface LayerStats {
  layers: Record<string, number>;
  conflictedKeys: number;
}

function selectLayerStats(raw: unknown): LayerStats {
  const stats = record(record(raw).stats);
  const layers = record(stats.layers);
  const facts = record(stats.facts);
  const out: Record<string, number> = {};
  for (const [key, value] of Object.entries(layers)) {
    if (typeof value === "number") out[key] = value;
  }
  return {
    layers: out,
    conflictedKeys: typeof facts.conflictedKeys === "number" ? facts.conflictedKeys : 0,
  };
}

/* ——— shared frame + states ——— */

const EMPTY_LINE = "text-[length:var(--t-12)] leading-relaxed text-muted-foreground";

function Frame({
  icon: Icon,
  title,
  description,
  children,
}: {
  icon: LucideIcon;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="mx-auto w-full max-w-3xl">
      <section className="rounded-xl border border-border bg-card/45 p-4">
        <h2 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          <Icon className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
          {title}
        </h2>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          {description}
        </p>
        <div className="mt-3">{children}</div>
      </section>
    </div>
  );
}

function Loading() {
  return <p className={EMPTY_LINE}>Reading memory…</p>;
}

function ErrorLine({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-[var(--shape-control)] border border-destructive/25 bg-destructive/8 px-2.5 py-1.5 text-[length:var(--t-12)] leading-relaxed text-destructive"
    >
      {message}
    </p>
  );
}

/* ——— Graph ← memory.graph (entity nodes) ——— */

export function MemoryGraphSurface() {
  const view = useChannel(SOVEREIGN_CHANNELS.memoryGraph, selectGraphNodes);
  return (
    <Frame
      icon={Network}
      title="Entity graph"
      description="People, projects, repos, decisions and documents the memory store has resolved, grouped by kind."
    >
      {view.status === "loading" ? (
        <Loading />
      ) : view.status === "error" ? (
        <ErrorLine message={view.message} />
      ) : view.data.length === 0 ? (
        <p className={EMPTY_LINE}>
          The graph has no entities yet. It fills as facts and notes mention people, projects,
          repos, or decisions.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {[...new Set(view.data.map((node) => node.kind))].sort().map((kind) => {
            const nodes = view.data.filter((node) => node.kind === kind);
            return (
              <div key={kind}>
                <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                  {kind}
                  <span className="ml-1.5 tabular-nums text-muted-foreground">{nodes.length}</span>
                </p>
                <ul className="mt-1.5 flex flex-wrap gap-1.5">
                  {nodes.map((node) => (
                    <li
                      key={node.id}
                      title={node.id}
                      className="rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2 py-0.5 text-[length:var(--t-12)] text-foreground"
                    >
                      {node.name}
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      )}
    </Frame>
  );
}

/* ——— Write ledger ← memory.facts + memory.notes (what was recorded) ——— */

export function MemoryLedgerSurface() {
  const facts = useChannel(SOVEREIGN_CHANNELS.memoryFacts, selectFacts);
  const notes = useChannel(SOVEREIGN_CHANNELS.memoryNotes, selectNotes);

  return (
    <Frame
      icon={ScrollText}
      title="Write ledger"
      description="What the memory store has recorded: verified facts with their source and confidence, and searchable notes."
    >
      <div className="flex flex-col gap-4">
        <div>
          <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
            Facts
          </p>
          {facts.status === "loading" ? (
            <Loading />
          ) : facts.status === "error" ? (
            <ErrorLine message={facts.message} />
          ) : facts.data.length === 0 ? (
            <p className={EMPTY_LINE}>No facts recorded yet.</p>
          ) : (
            <ul className="mt-1.5 flex flex-col divide-y divide-border/70">
              {facts.data.map(({ fact, conflicted }) => (
                <li key={fact.id} className="flex items-baseline gap-2 py-1.5 text-[length:var(--t-12)]">
                  <span className="min-w-0 flex-1 truncate font-mono text-foreground/90">{fact.key}</span>
                  {conflicted && (
                    <span className="shrink-0 font-medium text-warning">conflicted</span>
                  )}
                  <span className="shrink-0 text-muted-foreground">{fact.source}</span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {Math.round(fact.confidence * 100)}%
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
            Notes
          </p>
          {notes.status === "loading" ? (
            <Loading />
          ) : notes.status === "error" ? (
            <ErrorLine message={notes.message} />
          ) : notes.data.length === 0 ? (
            <p className={EMPTY_LINE}>No notes recorded yet.</p>
          ) : (
            <ul className="mt-1.5 flex flex-col divide-y divide-border/70">
              {notes.data.map((note) => (
                <li key={note.id} className="py-1.5">
                  <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                    {note.title}
                  </p>
                  {note.excerpt && (
                    <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
                      {note.excerpt}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Frame>
  );
}

/* ——— Conflicts ← memory.layers (conflicted-key count from the fact stats) ——— */

export function MemoryConflictsSurface() {
  const view = useChannel(SOVEREIGN_CHANNELS.memoryLayers, selectLayerStats);
  return (
    <Frame
      icon={Scale}
      title="Conflicts"
      description="Fact keys holding contradictory values from different sources. Both rows are kept; the store never silently picks one."
    >
      {view.status === "loading" ? (
        <Loading />
      ) : view.status === "error" ? (
        <ErrorLine message={view.message} />
      ) : view.data.conflictedKeys === 0 ? (
        <p className={EMPTY_LINE}>
          No conflicted fact keys. When two sources disagree about the same key, both values are
          kept and the key is counted here.
        </p>
      ) : (
        <p className="text-[length:var(--t-12)] leading-relaxed text-warning">
          {view.data.conflictedKeys} fact key{view.data.conflictedKeys === 1 ? " holds" : "s hold"}{" "}
          contradictory values. The Write ledger marks each conflicted fact; arbitrate through the
          agent's memory tools.
        </p>
      )}
    </Frame>
  );
}
