"use client";

import { create } from "zustand";
import {
  FileCode2,
  FolderOpen,
  Globe,
  PanelRightClose,
  Plus,
  Terminal,
  X,
} from "@/components/ui/icons";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useWorkRuns } from "@/lib/work-record";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";

/* ============================================================================
   SHELL · Right Inspector Panel (3-pane desktop layout, Image 5 structure)
   ----------------------------------------------------------------------------
   Hairline-separated right pane with tabs, +, and collapse toggle. Displays
   real workspace data only (active workspace folder, open reviews, live runs,
   browser shortcut) — zero mock file trees or fake previews.
   ========================================================================= */

export type InspectorTabKind = "files" | "review" | "terminal" | "browser";

interface InspectorTab {
  id: string;
  kind: InspectorTabKind;
  title: string;
}

interface InspectorState {
  open: boolean;
  tabs: InspectorTab[];
  activeId: string | null;
  openTab: (kind: InspectorTabKind) => void;
  closeTab: (id: string) => void;
  setActive: (id: string) => void;
  toggle: () => void;
  close: () => void;
}

const TAB_META: Record<InspectorTabKind, { label: string; icon: typeof FolderOpen }> = {
  files: { label: "Files", icon: FolderOpen },
  review: { label: "Review", icon: FileCode2 },
  terminal: { label: "Terminal", icon: Terminal },
  browser: { label: "Browser", icon: Globe },
};

export const useInspectorPanel = create<InspectorState>((set, get) => ({
  open: false,
  tabs: [{ id: "tab-files", kind: "files", title: "Files" }],
  activeId: "tab-files",
  openTab: (kind) => {
    const existing = get().tabs.find((t) => t.kind === kind);
    if (existing) {
      set({ open: true, activeId: existing.id });
      return;
    }
    const id = `tab-${kind}-${Date.now()}`;
    set((s) => ({
      open: true,
      tabs: [...s.tabs, { id, kind, title: TAB_META[kind].label }],
      activeId: id,
    }));
  },
  closeTab: (id) => {
    set((s) => {
      const next = s.tabs.filter((t) => t.id !== id);
      if (next.length === 0) {
        return { open: false, tabs: [{ id: "tab-files", kind: "files", title: "Files" }], activeId: "tab-files" };
      }
      return {
        tabs: next,
        activeId: s.activeId === id ? next[next.length - 1]!.id : s.activeId,
      };
    });
  },
  setActive: (id) => set({ activeId: id }),
  toggle: () => set((s) => ({ open: !s.open })),
  close: () => set({ open: false }),
}));

export function InspectorPanel() {
  const { open, tabs, activeId, openTab, closeTab, setActive, close } = useInspectorPanel();
  const data = useBootData();
  const { runs } = useWorkRuns();
  const setModule = useSelfImpulse((s) => s.setModule);

  if (!open) return null;

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;
  const workspaceFolder =
    data.settings?.backend?.workspace ||
    (typeof window !== "undefined" ? localStorage.getItem("selfimpulse:workspace-folder") : null);

  return (
    <aside
      aria-label="Workspace inspector"
      className="ml-[var(--floor-gap)] hidden h-full w-[min(360px,34vw)] shrink-0 flex-col overflow-hidden rounded-[14px] border border-border bg-card lg:flex"
    >
      {/* Tab strip */}
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2">
        <div role="tablist" aria-label="Inspector tabs" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const Icon = TAB_META[tab.kind].icon;
            const selected = tab.id === active.id;
            return (
              <div
                key={tab.id}
                role="tab"
                aria-selected={selected}
                tabIndex={0}
                onClick={() => setActive(tab.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setActive(tab.id);
                  }
                }}
                className={cn(
                  "group inline-flex h-7 max-w-[140px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-[length:var(--t-12)] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  selected
                    ? "bg-secondary text-foreground"
                    : "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{tab.title}</span>
                <button
                  type="button"
                  aria-label={`Close ${tab.title} tab`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  className="ml-0.5 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          aria-label="Open Review tab"
          title="Open Review tab"
          onClick={() =>
            openTab(active.kind === "files" ? "review" : active.kind === "review" ? "terminal" : "browser")
          }
          className="grid size-7 shrink-0 place-items-center rounded-[7px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Collapse inspector panel"
          title="Collapse inspector"
          onClick={close}
          className="grid size-7 shrink-0 place-items-center rounded-[7px] text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PanelRightClose className="size-3.5" aria-hidden />
        </button>
      </div>

      {/* Sub-header */}
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-3 text-[length:var(--t-12)] text-muted-foreground">
        <span className="truncate font-mono">
          {active.kind === "files" ? workspaceFolder || "No workspace folder" : TAB_META[active.kind].label}
        </span>
        <button
          type="button"
          onClick={() =>
            setModule(
              active.kind === "files"
                ? "drive"
                : active.kind === "review"
                  ? "review"
                  : active.kind === "terminal"
                    ? "computer"
                    : "browser",
            )
          }
          className="shrink-0 text-[length:var(--t-11)] font-medium text-foreground hover:underline"
        >
          Open full view
        </button>
      </div>

      {/* Real body content */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {active.kind === "files" && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[length:var(--t-13)] text-muted-foreground">
            <FolderOpen className="size-7 opacity-40" aria-hidden />
            <p className="font-medium text-foreground">
              {workspaceFolder ? "Workspace connected" : "No folder selected"}
            </p>
            <p className="max-w-[24ch] text-[length:var(--t-12)]">
              {workspaceFolder
                ? workspaceFolder
                : "Grant a folder in Drive or the composer to inspect files here."}
            </p>
            <button
              type="button"
              onClick={() => setModule("drive")}
              className="mt-2 h-8 rounded-[8px] border border-border bg-secondary px-3 text-[length:var(--t-12)] font-medium text-foreground hover:bg-secondary/80"
            >
              Open Drive
            </button>
          </div>
        )}
        {active.kind === "review" && (
          <div className="space-y-2">
            {(data.changeRequests ?? []).length === 0 ? (
              <p className="py-12 text-center text-[length:var(--t-12)] text-muted-foreground">
                No pending change reviews.
              </p>
            ) : (
              (data.changeRequests ?? []).map((cr) => (
                <button
                  key={cr.id}
                  type="button"
                  onClick={() => setModule("review")}
                  className="flex w-full flex-col gap-0.5 border-b border-border py-2.5 text-left hover:bg-foreground/[0.03]"
                >
                  <span className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                    {cr.title}
                  </span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {cr.status}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
        {active.kind === "terminal" && (
          <div className="space-y-2">
            {runs.filter((r) => r.status === "running").length === 0 ? (
              <p className="py-12 text-center text-[length:var(--t-12)] text-muted-foreground">
                No active runs right now.
              </p>
            ) : (
              runs
                .filter((r) => r.status === "running")
                .map((run) => (
                  <div key={run.id} className="border-b border-border py-2 font-mono text-[11.5px]">
                    <div className="truncate text-foreground">{run.title || run.id}</div>
                    <div className="text-muted-foreground">{run.status}</div>
                  </div>
                ))
            )}
          </div>
        )}
        {active.kind === "browser" && (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[length:var(--t-13)] text-muted-foreground">
            <Globe className="size-7 opacity-40" aria-hidden />
            <p className="text-[length:var(--t-12)]">
              Open the built-in browser workspace for live web sessions.
            </p>
            <button
              type="button"
              onClick={() => setModule("browser")}
              className="mt-2 h-8 rounded-[8px] border border-border bg-secondary px-3 text-[length:var(--t-12)] font-medium text-foreground hover:bg-secondary/80"
            >
              Open Browser
            </button>
          </div>
        )}
      </div>
    </aside>
  );
}
