"use client";

import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageTitle } from "@/components/os/primitives/page-title";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import {
  Copy,
  Download,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Upload,
} from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { AssemblerCanvas } from "./canvas/AssemblerCanvas";
import type { NodeExecutionState } from "./canvas/NodeCard";
import type { AssemblerGraph } from "./graph/model";
import { selectActiveAssembly, serializeAssemblers, useAssemblersStore } from "./store";
import { buildTeamStackGraph } from "./team-stack";

/* ============================================================================
   ASSEMBLERS module
   ----------------------------------------------------------------------------
   The module is a quiet workbench: one header line (title, tagline, an
   overflow for import / export and one primary action), the saved-assembly
   pill strip, and the canvas filling everything below it. The palette and the
   node inspector belong to the canvas; this surface only feeds it the active
   graph and applies its edits back to the store.

   The empty state is honest: one card explaining what an assembly is and the
   one action that creates a real graph (a Trigger node on a blank canvas) -
   no sample data pretending to be a saved assembly.
   ========================================================================= */

const STRIP_FIELD =
  "h-7 shrink-0 rounded-[var(--shape-control)] border border-border bg-background px-2 text-[length:var(--t-12)] text-foreground focus-visible:border-ring focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

const PRIMARY_ACTION =
  "inline-flex h-7 items-center gap-1 rounded-[var(--shape-control)] bg-primary px-2.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";

const GHOST_ACTION =
  "inline-flex h-7 items-center gap-1 rounded-[var(--shape-control)] px-2 text-[length:var(--t-12)] font-medium text-foreground transition-colors duration-150 hover:bg-secondary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/* ——— the first page: what this is, and three ways to begin ——— */

const READY_MADE = [
  { title: "A support team", goal: "SaaS Growth & Support Team", says: "One agent sorts questions, others answer, and you check before anything goes out." },
  { title: "Home and money", goal: "Personal Life & Finance Stack", says: "Bills, plans and reminders, each with its own agent." },
];

function FirstPage({ onBlank, onBuild, onImport }: { onBlank: () => void; onBuild: (goal: string) => void; onImport: () => void }) {
  const [goal, setGoal] = useState("");
  const row = "group block w-full rounded-lg py-3.5 text-left focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30";
  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Assemblers"
          subtitle="Draw how a job passes from one agent to the next. It is a drawing to think with; nothing runs from here."
          actions={
            <>
              <Button variant="ghost" size="sm" onClick={onImport}>Open a saved one</Button>
              <Button size="sm" onClick={onBlank}>
                <Plus className="size-3.5" strokeWidth={1.8} aria-hidden />
                New drawing
              </Button>
            </>
          }
        />
        <section aria-label="Start a drawing" className="py-8">
          <p className="font-serif text-[length:var(--t-18)] text-foreground">Nothing drawn yet</p>
          <form
            className="mt-4 flex max-w-xl items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (goal.trim()) onBuild(goal);
            }}
          >
            <Input value={goal} onChange={(event) => setGoal(event.target.value)} aria-label="What the team is for" placeholder="What is the team for?" />
            <Button type="submit" variant="outline" disabled={!goal.trim()}>Draw it</Button>
          </form>
          <ul className="mt-6 grid gap-x-8 sm:grid-cols-2">
            {READY_MADE.map((one) => (
              <li key={one.title} className="border-t border-border/60">
                <button type="button" className={row} onClick={() => onBuild(one.goal)}>
                  <span className="block text-[length:var(--t-14)] font-medium text-foreground">{one.title}</span>
                  <span className="mt-0.5 block text-[length:var(--t-12)] leading-relaxed text-muted-foreground">{one.says}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </PageBody>
    </PageScroll>
  );
}

/* ——— the saved-assembly strip: pill tabs, switch, rename inline, overflow ——— */

function AssemblyStrip() {
  const assemblies = useAssemblersStore((s) => s.assemblies);
  const activeAssemblyId = useAssemblersStore((s) => s.activeAssemblyId);
  const setActiveAssembly = useAssemblersStore((s) => s.setActiveAssembly);
  const renameAssembly = useAssemblersStore((s) => s.renameAssembly);
  const duplicateAssembly = useAssemblersStore((s) => s.duplicateAssembly);
  const removeAssembly = useAssemblersStore((s) => s.removeAssembly);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  /* A rename can end three ways (Enter, Escape, blur). The ref is cleared
     synchronously on Escape so the blur that follows cannot commit a draft
     the operator just cancelled. */
  const renamingRef = useRef<string | null>(null);

  const active = useMemo(
    () => selectActiveAssembly({ assemblies, activeAssemblyId }),
    [assemblies, activeAssemblyId],
  );

  const beginRename = useCallback((id: string, name: string) => {
    renamingRef.current = id;
    setRenamingId(id);
    setRenameDraft(name);
  }, []);

  const commitRename = useCallback(() => {
    const id = renamingRef.current;
    renamingRef.current = null;
    if (id) renameAssembly(id, renameDraft);
    setRenamingId(null);
  }, [renameAssembly, renameDraft]);

  const cancelRename = useCallback(() => {
    renamingRef.current = null;
    setRenamingId(null);
  }, []);

  return (
    <nav
      aria-label="Saved drawings"
      className="flex shrink-0 items-center gap-1 border-b border-border px-3 py-1.5"
    >
      <div className="scrollbar-minimal flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {assemblies.map((assembly) => {
          const isActive = assembly.id === active?.id;
          if (renamingId === assembly.id) {
            return (
              <input
                key={assembly.id}
                autoFocus
                value={renameDraft}
                onChange={(event) => setRenameDraft(event.target.value)}
                onBlur={commitRename}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitRename();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename();
                  }
                }}
                aria-label={`Rename ${assembly.name}`}
                className={cn(STRIP_FIELD, "w-40")}
              />
            );
          }
          return (
            <button
              key={assembly.id}
              type="button"
              onClick={() => setActiveAssembly(assembly.id)}
              aria-current={isActive ? "true" : undefined}
              className={cn(
                "h-7 max-w-52 shrink-0 truncate rounded-full px-2.5 text-[length:var(--t-12)] transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                isActive
                  ? "bg-secondary text-foreground"
                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
              )}
            >
              {assembly.name}
            </button>
          );
        })}
      </div>

      {active && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={`Actions for ${active.name}`}
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground",
                "transition-colors duration-150 hover:bg-secondary hover:text-foreground",
                "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
              )}
            >
              <MoreHorizontal className="size-4" strokeWidth={1.8} aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem onSelect={() => beginRename(active.id, active.name)}>
              <Pencil className="size-3.5" strokeWidth={1.8} aria-hidden />
              Rename
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => duplicateAssembly(active.id)}>
              <Copy className="size-3.5" strokeWidth={1.8} aria-hidden />
              Duplicate
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => removeAssembly(active.id)}>
              <Trash2 className="size-3.5" strokeWidth={1.8} aria-hidden />
              Remove
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}

/** Compute topological execution order for a DAG, breaking ties left-to-right. */
export function topologicalOrder(graph: AssemblerGraph): string[] {
  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();
  const nodesById = new Map(graph.nodes.map((n) => [n.id, n]));

  for (const node of graph.nodes) {
    inDegree.set(node.id, 0);
    adjacency.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (!nodesById.has(edge.from) || !nodesById.has(edge.to)) continue;
    adjacency.get(edge.from)!.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }

  const compareNodes = (aId: string, bId: string): number => {
    const a = nodesById.get(aId)!;
    const b = nodesById.get(bId)!;
    if (a.kind === "trigger" && b.kind !== "trigger") return -1;
    if (b.kind === "trigger" && a.kind !== "trigger") return 1;
    if (a.x !== b.x) return a.x - b.x;
    return a.y - b.y;
  };

  const queue = graph.nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id)
    .sort(compareNodes);

  const order: string[] = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);
    order.push(current);

    for (const next of adjacency.get(current) ?? []) {
      const deg = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, deg);
      if (deg <= 0 && !visited.has(next)) {
        queue.push(next);
        queue.sort(compareNodes);
      }
    }
  }

  for (const node of graph.nodes) {
    if (!visited.has(node.id)) order.push(node.id);
  }
  return order;
}

/* ——— the module surface ——— */

export function AssemblersView() {
  const assemblies = useAssemblersStore((s) => s.assemblies);
  const activeAssemblyId = useAssemblersStore((s) => s.activeAssemblyId);
  const createAssembly = useAssemblersStore((s) => s.createAssembly);
  const addAssembly = useAssemblersStore((s) => s.addAssembly);
  const setActiveGraph = useAssemblersStore((s) => s.setActiveGraph);
  const importAssemblies = useAssemblersStore((s) => s.importAssemblies);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const runAbortRef = useRef<{ cancelled: boolean } | null>(null);
  const [isPreviewing, setIsPreviewing] = useState(false);
  const [executionState, setExecutionState] = useState<Record<string, NodeExecutionState>>({});

  const active = useMemo(
    () => selectActiveAssembly({ assemblies, activeAssemblyId }),
    [assemblies, activeAssemblyId],
  );

  useEffect(() => {
    if (runAbortRef.current) {
      runAbortRef.current.cancelled = true;
      runAbortRef.current = null;
    }
    setIsPreviewing(false);
    setExecutionState({});
  }, [active?.id]);

  useEffect(() => {
    return () => {
      if (runAbortRef.current) {
        runAbortRef.current.cancelled = true;
      }
    };
  }, []);

  /* Walks the assembly's real topological order on the canvas. This is a
     reading of the operator's own graph, not an execution: no node runs, so
     the walk never claims a completed step, a duration or a success. The
     honest run story stays with the session engine, which owns real work. */
  const handlePreviewOrder = useCallback(async () => {
    if (isPreviewing) {
      if (runAbortRef.current) runAbortRef.current.cancelled = true;
      setIsPreviewing(false);
      return;
    }
    if (!active || active.nodes.length === 0) return;

    const token = { cancelled: false };
    runAbortRef.current = token;
    setIsPreviewing(true);
    const order = topologicalOrder(active);

    for (const nodeId of order) {
      if (token.cancelled) break;
      /* one node at a time: the order is the whole message */
      setExecutionState({ [nodeId]: { status: "preview" } });
      await new Promise((resolve) => window.setTimeout(resolve, 260));
    }

    setExecutionState({});
    if (token.cancelled) return;
    setIsPreviewing(false);
    runAbortRef.current = null;
    toast.message(`The order: ${order.length} step${order.length === 1 ? "" : "s"}`, {
      description: "Nothing was run. This is a drawing of the order.",
    });
  }, [active, isPreviewing]);

  const handleAutoBuildStack = useCallback(
    (wanted: string) => {
      const goal = wanted.trim();
      if (!goal) return;
      const graph = buildTeamStackGraph(goal);
      addAssembly(graph);
      toast.success(`Drew “${graph.name}”`, {
        description: `${graph.nodes.length} steps. Move or change any of them.`,
      });
    },
    [addAssembly],
  );

  const onImportFile = useCallback(
    async (file: File) => {
      try {
        const payload: unknown = JSON.parse(await file.text());
        const added = importAssemblies(payload);
        if (added === 0) {
          toast.error("Nothing to import", {
            description: "There are no drawings in that file.",
          });
        } else {
          toast.success(added === 1 ? "Drawing added" : `${added} drawings added`);
        }
      } catch {
        toast.error("Import failed", {
          description: "That file was not saved from Assemblers.",
        });
      }
    },
    [importAssemblies],
  );

  const onExport = useCallback(() => {
    if (assemblies.length === 0) return;
    const blob = new Blob([serializeAssemblers(assemblies)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `assemblers-${new Date().toISOString().slice(0, 10)}.json`;
    anchor.click();
    /* the click starts the download synchronously; release the blob after */
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [assemblies]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="sr-only"
        aria-label="Open drawings from a file"
        onChange={(event) => {
          const file = event.target.files?.[0];
          /* reset so importing the same file twice fires again */
          event.target.value = "";
          if (file) void onImportFile(file);
        }}
      />
      {active && (
      <header className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-2.5 sm:px-5">
        <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
          <PageTitle className="shrink-0 text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
            Assemblers
          </PageTitle>
          <p className="min-w-0 truncate text-[length:var(--t-11)] text-muted-foreground">
            A drawing of who does what. Nothing runs from here.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label="More"
                className={cn(
                  "flex size-7 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground",
                  "transition-colors duration-150 hover:bg-secondary hover:text-foreground",
                  "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                )}
              >
                <MoreHorizontal className="size-4" strokeWidth={1.8} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={() => fileInputRef.current?.click()}>
                <Upload className="size-3.5" strokeWidth={1.8} aria-hidden />
                Import…
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={assemblies.length === 0}
                onSelect={onExport}
              >
                <Download className="size-3.5" strokeWidth={1.8} aria-hidden />
                Export
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <button
            type="button"
            onClick={() => createAssembly()}
            aria-label="New drawing"
            className={GHOST_ACTION}
          >
            <Plus className="size-3.5" strokeWidth={1.8} aria-hidden />
            New
          </button>
          <button
            type="button"
            disabled={!active || active.nodes.length === 0}
            onClick={() => void handlePreviewOrder()}
            aria-label={isPreviewing ? "Stop showing the order" : "Show the order"}
            title="Lights up each step in the order the job would pass. Nothing is run."
            className={cn(
              PRIMARY_ACTION,
              "disabled:pointer-events-none disabled:opacity-50",
              isPreviewing && "bg-destructive text-destructive-foreground",
            )}
          >
            {isPreviewing ? (
              <Square className="size-3 fill-current" aria-hidden />
            ) : (
              <Play className="size-3 fill-current" aria-hidden />
            )}
            {isPreviewing ? "Stop" : "Show the order"}
          </button>
        </div>
      </header>
      )}

      {assemblies.length > 0 && <AssemblyStrip />}

      <div className="min-h-0 flex-1">
        {active ? (
          <AssemblerCanvas
            /* a fresh canvas per assembly: the viewport fits the new graph
               instead of inheriting the last assembly's camera */
            key={active.id}
            graph={active}
            onChange={setActiveGraph}
            executionState={executionState}
          />
        ) : (
          <FirstPage
            onBlank={() => createAssembly()}
            onBuild={handleAutoBuildStack}
            onImport={() => fileInputRef.current?.click()}
          />
        )}
      </div>
    </div>
  );
}
