"use client";

/* ============================================================================
   SPACES & DOCUMENTS — Module root
   ----------------------------------------------------------------------------
   Spaces are the library's collections; inside them pages nest without a
   depth limit. The rail lists the spaces and the selected space's page tree;
   the reader/editor opens one page at a time. Every byte shown comes from the
   desktop bridge (librarySnapshot), and every write is one explicit call
   (libraryPageCreate / libraryPageUpdate / libraryPageDelete) after a human
   gesture. No seeded pages, no optimistic writes: a draft is local until it
   is saved, and a failed save keeps it.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LibraryPage, LibrarySnapshot } from "@shared/library";
import { AlertTriangle, FileText, Layers, Plus, RefreshCw } from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import { EmptyState, PageHeader } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import { CreatePageDialog } from "./create-page-dialog";
import { PageEditor } from "./page-editor";
import { PageTree } from "./page-tree";
import { errorMessage } from "./lib";
import { PageSkeleton } from "@/components/skeletons/PageSkeleton";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; snapshot: LibrarySnapshot }
  | { kind: "error"; message: string };

/* ————————————————————————————————————————————————————————
   Load state
   ———————————————————————————————————————————————————————— */

function bridge(): NonNullable<typeof window.selfimpulse> | undefined {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

export function SpacesModule() {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [pageId, setPageId] = useState<string | null>(null);
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(null);
  const [pendingLeave, setPendingLeave] = useState<{ label: string; run: () => void } | null>(null);
  const [externalChange, setExternalChange] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const dirtyRef = useRef(false);
  const externalChangeRef = useRef(false);

  const load = useCallback(async (mode: "initial" | "quiet"): Promise<void> => {
    const api = bridge();
    if (!api?.librarySnapshot) {
      setState({
        kind: "error",
        message: "The desktop bridge is unavailable in this build, so the library can't be read.",
      });
      return;
    }
    if (mode === "initial") setState({ kind: "loading" });
    try {
      const snapshot = await api.librarySnapshot();
      setState({ kind: "ready", snapshot });
      setCollectionId((current) =>
        current && snapshot.collections.some((collection) => collection.id === current)
          ? current
          : (snapshot.collections[0]?.id ?? null),
      );
      setPageId((current) =>
        current && snapshot.pages.some((page) => page.id === current) ? current : null,
      );
    } catch (caught) {
      setState({
        kind: "error",
        message: errorMessage(caught, "The local library could not be read."),
      });
    }
  }, []);

  useEffect(() => {
    void load("initial");
  }, [load]);

  /* The library can change from other sessions or agents; refresh the tree
     while no draft is open, and announce it (never clobber) while one is. */
  useEffect(() => {
    const api = bridge();
    if (!api || typeof api.onLibraryChanged !== "function") return;
    return api.onLibraryChanged(() => {
      if (dirtyRef.current) {
        externalChangeRef.current = true;
        setExternalChange(true);
        return;
      }
      void load("quiet");
    });
  }, [load]);

  const handleDirtyChange = useCallback(
    (dirty: boolean): void => {
      dirtyRef.current = dirty;
      setDraftDirty(dirty);
      if (!dirty && externalChangeRef.current) {
        externalChangeRef.current = false;
        setExternalChange(false);
        void load("quiet");
      }
    },
    [load],
  );

  const handlePageUpdated = useCallback((page: LibraryPage): void => {
    setState((previous) => {
      if (previous.kind !== "ready") return previous;
      return {
        kind: "ready",
        snapshot: {
          ...previous.snapshot,
          pages: previous.snapshot.pages.map((item) => (item.id === page.id ? page : item)),
        },
      };
    });
  }, []);

  const handleDeleted = useCallback(
    (id: string): void => {
      setPageId((current) => (current === id ? null : current));
      void load("quiet");
    },
    [load],
  );

  const handleCreated = useCallback(
    (page: LibraryPage): void => {
      setCreating(null);
      setCollectionId(page.collectionId);
      /* Never swap the reader out from under an unsaved draft: when one is
         open the page is created in the tree and announced, but the draft
         stays on screen until the operator saves or discards it. */
      if (!dirtyRef.current) setPageId(page.id);
      toast.success("Page created", { description: page.title });
      void load("quiet");
    },
    [load],
  );

  const guardDraft = useCallback((run: () => void, label: string): void => {
    if (dirtyRef.current) {
      setPendingLeave({ run, label });
      return;
    }
    run();
  }, []);

  const snapshot = state.kind === "ready" ? state.snapshot : null;
  /* Memoized: `?? []` mints a new array identity every render, which made
   * every memo/callback below depend on a constantly-changing value. */
  const collections = useMemo(() => snapshot?.collections ?? [], [snapshot]);
  const pages = useMemo(() => snapshot?.pages ?? [], [snapshot]);
  const selectedPage = pageId ? pages.find((page) => page.id === pageId) : undefined;
  const activeCollection = collections.find((collection) => collection.id === collectionId);
  const collectionPages = useMemo(
    () => pages.filter((page) => page.collectionId === collectionId),
    [pages, collectionId],
  );

  const selectPage = useCallback(
    (id: string): void => guardDraft(() => setPageId(id), "this page"),
    [guardDraft],
  );
  const closePage = useCallback(
    (): void => guardDraft(() => setPageId(null), "this page"),
    [guardDraft],
  );
  const selectCollection = useCallback(
    (id: string): void => {
      guardDraft(() => {
        setCollectionId(id);
        setPageId((current) => {
          if (!current) return current;
          const page = pages.find((item) => item.id === current);
          return page && page.collectionId === id ? current : null;
        });
      }, "this page");
    },
    [guardDraft, pages],
  );

  const header = (
    <PageHeader
      title="Spaces"
      subtitle="Pages you and your agents write together."
      meta={
        snapshot ? (
          <>
            <span>
              <span className="text-foreground/80 tabular-nums">{collections.length}</span> space
              {collections.length === 1 ? "" : "s"}
            </span>
            <span>
              <span className="text-foreground/80 tabular-nums">{pages.length}</span> page
              {pages.length === 1 ? "" : "s"}
            </span>
          </>
        ) : undefined
      }
      actions={
        <>
          <Button
            size="sm"
            onClick={() => setCreating({ parentId: null })}
            disabled={!activeCollection}
          >
            <Plus aria-hidden />
            New page
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void load("quiet")}
            disabled={draftDirty}
            title={draftDirty ? "Save or discard your draft before refreshing" : undefined}
          >
            <RefreshCw aria-hidden />
            Refresh
          </Button>
        </>
      }
    />
  );

  if (state.kind === "loading") {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="shrink-0 px-4 pt-6 sm:px-6">
          <PageHeader title="Spaces" subtitle="Pages you and your agents write together." />
        </div>
        {/* a genuine first load: the shape of what is coming. Quiet refreshes keep the library on screen. */}
        <div className="px-6">
<PageSkeleton kind="cards" label="Loading Spaces" />
</div>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background">
        <div className="shrink-0 px-4 pt-6 sm:px-6">{header}</div>
        <div className="flex min-h-0 flex-1 items-center justify-center px-4">
          <EmptyState
            icon={AlertTriangle}
            title="The library didn't load"
            description={state.message}
            action={
              <Button size="sm" variant="outline" onClick={() => void load("initial")}>
                Try again
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    /* @container: rail+reader dock by PANE width (@3xl = 768px), not the
       viewport — a 320px rail beside a squeezed reader in a narrow window
       pane was the same viewport-lies bug as the session's crushed thread. */
    <div className="@container flex h-full min-h-0 flex-col bg-background">
      <div className="shrink-0 px-4 pt-6 sm:px-6">{header}</div>

      <div className="mt-4 flex min-h-0 flex-1 overflow-hidden border-t border-border">
        {/* ——— the rail: spaces over the nested page tree ——— */}
        <aside
          aria-label="Spaces and pages"
          className={cn(
            "min-h-0 w-full flex-col border-r border-border @3xl:flex @3xl:w-80 @3xl:shrink-0",
            selectedPage ? "hidden" : "flex",
          )}
        >
          <nav aria-label="Spaces" className="shrink-0 border-b border-border p-2">
            {collections.length === 0 ? (
              <p className="px-2 py-1.5 text-[length:var(--t-12)] text-muted-foreground">
                No spaces in this library.
              </p>
            ) : (
              <ul className="space-y-0.5">
                {collections.map((collection) => {
                  const count = pages.filter((page) => page.collectionId === collection.id).length;
                  const active = collection.id === collectionId;
                  return (
                    <li key={collection.id}>
                      <button
                        type="button"
                        aria-current={active ? "true" : undefined}
                        onClick={() => selectCollection(collection.id)}
                        className={cn(
                          "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[length:var(--t-13)] transition-colors duration-150",
                          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                          active
                            ? "bg-accent text-foreground"
                            : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                        )}
                      >
                        <Layers className="size-3.5 shrink-0 opacity-70" strokeWidth={1.7} aria-hidden />
                        <span className="min-w-0 flex-1 truncate">{collection.name}</span>
                        <span className="shrink-0 text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                          {count}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </nav>

          {/* One "New page" affordance only: the header primary. The tree
              pane previously carried its own + and empty-state buttons for
              the same action — removed as duplicates in the UI audit. */}
          <div className="flex shrink-0 items-center justify-between px-3 py-2">
            <h2 className="text-[length:var(--t-11)] font-medium text-muted-foreground">
              Pages
            </h2>
          </div>

          {externalChange && (
            <p
              role="status"
              className="mx-2 mb-1.5 rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-[length:var(--t-11)] text-muted-foreground"
            >
              The library changed elsewhere. Your draft was kept — save or discard it to refresh.
            </p>
          )}

          <div className="scrollbar-minimal min-h-0 flex-1 overflow-y-auto p-2">
            {collectionPages.length === 0 ? (
              <div className="px-2 py-6 text-center">
                <p className="text-[length:var(--t-12)] text-muted-foreground">
                  {activeCollection ? `No pages in ${activeCollection.name} yet.` : "No pages yet."}
                </p>
                {/* No third "New page" button here: the header primary and
                    the tree-pane + above already carry the one action. */}
              </div>
            ) : (
              <PageTree pages={collectionPages} selectedId={pageId} onSelect={selectPage} />
            )}
          </div>
        </aside>

        {/* ——— the reader / editor ——— */}
        <section
          aria-label="Page"
          className={cn("min-h-0 min-w-0 flex-1", selectedPage ? "flex" : "hidden @3xl:flex")}
        >
          {selectedPage ? (
            <PageEditor
              key={selectedPage.id}
              page={selectedPage}
              pages={pages}
              onPageUpdated={handlePageUpdated}
              onDeleted={handleDeleted}
              onSelectPage={selectPage}
              onClosePage={closePage}
              onCreateChild={(parentId) => setCreating({ parentId })}
              onDirtyChange={handleDirtyChange}
            />
          ) : pageId ? (
            <div className="flex h-full w-full items-center justify-center px-4">
              <EmptyState
                icon={FileText}
                title="That page is no longer in the library"
                description="It may have been deleted in another window. Pick another page from the tree."
                action={
                  <Button size="sm" variant="outline" onClick={closePage}>
                    Back to pages
                  </Button>
                }
              />
            </div>
          ) : (
            <div className="flex h-full w-full items-center justify-center px-4">
              <EmptyState
                icon={FileText}
                title="No page open"
                description="Pick a page from the tree, or start a new one in this space."
              />
            </div>
          )}
        </section>
      </div>

      {creating && activeCollection && (
        <CreatePageDialog
          open
          onOpenChange={(open) => {
            if (!open) setCreating(null);
          }}
          collectionId={activeCollection.id}
          collectionName={activeCollection.name}
          pages={collectionPages}
          defaultParentId={creating.parentId}
          onCreated={handleCreated}
        />
      )}

      <ConfirmDialog
        open={pendingLeave !== null}
        onOpenChange={(open) => {
          if (!open) setPendingLeave(null);
        }}
        title="Discard unsaved changes?"
        description={`Your draft for “${pendingLeave?.label ?? "this page"}” hasn't been saved. Leaving discards it.`}
        confirmLabel="Discard and leave"
        destructive
        onConfirm={() => {
          const run = pendingLeave?.run;
          setPendingLeave(null);
          run?.();
        }}
      />
    </div>
  );
}

export default SpacesModule;
