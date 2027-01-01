"use client";

/* ============================================================================
   SPACES & DOCUMENTS — page reader / editor
   ----------------------------------------------------------------------------
   A page is edited as a draft: title and Markdown live locally until an
   explicit Save, with Discard always available. Saves carry the base revision
   (expectedRevision), so a page changed elsewhere comes back as a conflict
   instead of a silent overwrite. On any failure the draft stays on screen and
   the backend's real error is shown. The human approves every write.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { LibraryPage } from "@shared/library";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  Eye,
  FilePlus2,
  Pencil,
  RotateCcw,
  Save,
  Trash2,
  ArrowLeft,
} from '@/components/ui/icons';
import { toast } from "@/lib/orbit-toast";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { timeAgo } from "@/components/os/primitives";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import { MarkdownPreview } from "./markdown-preview";
import { errorMessage, indexPages, pageAncestors } from "./lib";

type SaveState =
  | { kind: "clean" }
  | { kind: "saving" }
  | { kind: "error"; message: string }
  | { kind: "conflict"; message: string; baseRevision: number; currentRevision: number };

interface Draft {
  title: string;
  content: string;
}

const MAX_TITLE = 160;
const MAX_CONTENT = 100_000;

function bridge(): NonNullable<typeof window.selfimpulse> | undefined {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

export interface PageEditorProps {
  page: LibraryPage;
  pages: LibraryPage[];
  onPageUpdated: (page: LibraryPage) => void;
  onDeleted: (id: string) => void;
  onSelectPage: (id: string) => void;
  onClosePage: () => void;
  onCreateChild: (parentId: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}

export function PageEditor({
  page,
  pages,
  onPageUpdated,
  onDeleted,
  onSelectPage,
  onClosePage,
  onCreateChild,
  onDirtyChange,
}: PageEditorProps) {
  const [draft, setDraft] = useState<Draft>(() => ({ title: page.title, content: page.content }));
  const [baseline, setBaseline] = useState<Draft>(() => ({
    title: page.title,
    content: page.content,
  }));
  const [baseRevision, setBaseRevision] = useState(page.revision);
  const [saveState, setSaveState] = useState<SaveState>({ kind: "clean" });
  const [mode, setMode] = useState<"write" | "preview">("write");
  const [remote, setRemote] = useState<LibraryPage | null>(null);
  const [confirm, setConfirm] = useState<null | "discard" | "delete" | "latest">(null);
  const [deleting, setDeleting] = useState(false);

  const dirty = draft.title !== baseline.title || draft.content !== baseline.content;
  const blocked = saveState.kind === "error" || saveState.kind === "conflict";

  /* A newer revision arrived from the parent snapshot: adopt it when there
     is nothing to lose, otherwise keep the draft and say a conflict exists. */
  useEffect(() => {
    /* only a strictly newer revision is news; an older prop is a stale
       snapshot and must never overwrite a just-saved draft */
    if (page.revision <= baseRevision) return;
    if (!dirty && saveState.kind !== "saving") {
      const next = { title: page.title, content: page.content };
      setDraft(next);
      setBaseline(next);
      setBaseRevision(page.revision);
      setRemote(null);
      setSaveState({ kind: "clean" });
      return;
    }
    setRemote(page);
    if (saveState.kind !== "saving" && saveState.kind !== "conflict") {
      setSaveState({
        kind: "conflict",
        message: "This page changed elsewhere while you were editing.",
        baseRevision,
        currentRevision: page.revision,
      });
    }
  }, [page, baseRevision, dirty, saveState.kind]);

  /* Tell the shell when a draft would be lost, so navigation can ask first. */
  useEffect(() => {
    onDirtyChange(dirty || blocked);
  }, [dirty, blocked, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const adopt = useCallback((target: LibraryPage): void => {
    const next = { title: target.title, content: target.content };
    setDraft(next);
    setBaseline(next);
    setBaseRevision(target.revision);
    setRemote(null);
    setSaveState({ kind: "clean" });
  }, []);

  const save = useCallback(async (): Promise<void> => {
    if (saveState.kind === "saving" || saveState.kind === "conflict") return;
    const title = draft.title.trim();
    if (!title) {
      setSaveState({ kind: "error", message: "A page needs a title before it can be saved." });
      return;
    }
    if (title.length > MAX_TITLE) {
      setSaveState({
        kind: "error",
        message: `The title is ${title.length} characters; the limit is ${MAX_TITLE}.`,
      });
      return;
    }
    if (draft.content.length > MAX_CONTENT) {
      setSaveState({
        kind: "error",
        message: `The page is ${draft.content.length.toLocaleString()} characters; the limit is ${MAX_CONTENT.toLocaleString()}.`,
      });
      return;
    }
    const api = bridge();
    if (!api?.libraryUpdatePage) {
      setSaveState({
        kind: "error",
        message: "The desktop bridge is unavailable in this build.",
      });
      return;
    }

    setSaveState({ kind: "saving" });
    try {
      const saved = await api.libraryUpdatePage(page.id, {
        title,
        content: draft.content,
        expectedRevision: baseRevision,
      });
      const next = { title: saved.title, content: saved.content };
      setDraft(next);
      setBaseline(next);
      setBaseRevision(saved.revision);
      setRemote(null);
      setSaveState({ kind: "clean" });
      onPageUpdated(saved);
    } catch (caught) {
      const message = errorMessage(caught, "The page could not be saved.");
      /* expectedRevision is enforced in the main process, but the error
         crosses IPC as a plain message. Ask the library for the current
         revision before classifying, so a conflict is reported honestly
         rather than guessed from the text. */
      try {
        const snapshot = await api.librarySnapshot();
        const latest = snapshot.pages.find((item) => item.id === page.id);
        if (latest && latest.revision > baseRevision) {
          setRemote(latest);
          setSaveState({
            kind: "conflict",
            message,
            baseRevision,
            currentRevision: latest.revision,
          });
          return;
        }
      } catch {
        /* keep the original save error */
      }
      setSaveState({ kind: "error", message });
    }
  }, [draft, baseRevision, page.id, saveState.kind, onPageUpdated]);

  /* Ctrl/Cmd+S saves the draft; nothing autosaves behind the operator's back. */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s" && !event.isComposing) {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [save]);

  const leaveGuard = useRef(false);
  leaveGuard.current = dirty || blocked;
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!leaveGuard.current) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const discard = (): void => {
    const target = remote ?? page;
    adopt(target);
    if (target !== page) onPageUpdated(target);
    setConfirm(null);
  };

  const loadLatest = useCallback(async (): Promise<void> => {
    setConfirm(null);
    const api = bridge();
    if (!api?.librarySnapshot) {
      toast.error("The desktop bridge is unavailable", {
        description: "The latest revision can't be loaded in this build.",
      });
      return;
    }
    try {
      const snapshot = await api.librarySnapshot();
      const latest = snapshot.pages.find((item) => item.id === page.id);
      if (!latest) {
        toast.error("This page is no longer in the library");
        return;
      }
      adopt(latest);
      onPageUpdated(latest);
    } catch (caught) {
      toast.error("The latest revision could not be loaded", {
        description: errorMessage(caught, "The library call failed."),
      });
    }
  }, [page.id, adopt, onPageUpdated]);

  const copyDraft = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(`${draft.title}\n\n${draft.content}`);
      toast.success("Draft copied to the clipboard");
    } catch (caught) {
      toast.error("The draft could not be copied", {
        description: errorMessage(caught, "Clipboard access was refused."),
      });
    }
  };

  const remove = async (): Promise<void> => {
    const api = bridge();
    if (!api?.libraryDeletePage) {
      setSaveState({ kind: "error", message: "The desktop bridge is unavailable in this build." });
      setConfirm(null);
      return;
    }
    setDeleting(true);
    try {
      await api.libraryDeletePage(page.id);
      setConfirm(null);
      onDeleted(page.id);
    } catch (caught) {
      toast.error("The page could not be deleted", {
        description: errorMessage(caught, "The library call failed."),
      });
      setConfirm(null);
    } finally {
      setDeleting(false);
    }
  };

  const byId = useMemo(() => indexPages(pages), [pages]);
  const ancestors = useMemo(() => pageAncestors(page, byId), [page, byId]);

  const status =
    saveState.kind === "saving"
      ? { label: "Saving…", tone: "text-muted-foreground", icon: null }
      : saveState.kind === "conflict"
        ? { label: "Conflict", tone: "text-warning", icon: AlertTriangle }
        : saveState.kind === "error"
          ? { label: "Save failed", tone: "text-destructive", icon: AlertTriangle }
          : dirty
            ? { label: "Unsaved changes", tone: "text-muted-foreground", icon: Pencil }
            : { label: "Saved", tone: "text-success", icon: Check };
  const StatusIcon = status.icon;

  return (
    <section
      aria-label={`Page ${page.title}`}
      className="flex h-full min-h-0 w-full flex-col bg-background"
    >
      {/* ——— breadcrumbs + title + actions — the human's approval bar ——— */}
      <header className="shrink-0 border-b border-border px-4 pb-3 pt-3 sm:px-6">
        <div className="flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
          <button
            type="button"
            onClick={onClosePage}
            aria-label="Back to all pages"
            className="-ml-1 flex size-6 items-center justify-center rounded-md hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 @3xl:hidden"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
          </button>
          <nav aria-label="Breadcrumb" className="min-w-0">
            <ol className="flex flex-wrap items-center gap-1">
              <li>
                <button
                  type="button"
                  onClick={onClosePage}
                  className="rounded-sm px-1 py-0.5 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                >
                  All pages
                </button>
              </li>
              {ancestors.map((ancestor) => (
                <li key={ancestor.id} className="flex items-center gap-1">
                  <ChevronRight className="size-3 opacity-50" aria-hidden />
                  <button
                    type="button"
                    onClick={() => onSelectPage(ancestor.id)}
                    className="max-w-48 truncate rounded-sm px-1 py-0.5 hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
                  >
                    {ancestor.title}
                  </button>
                </li>
              ))}
              <li className="flex min-w-0 items-center gap-1">
                <ChevronRight className="size-3 opacity-50" aria-hidden />
                <span aria-current="page" className="truncate px-1 text-foreground">
                  {page.title}
                </span>
              </li>
            </ol>
          </nav>
        </div>

        <label htmlFor="page-title" className="sr-only">
          Page title
        </label>
        <Input
          id="page-title"
          value={draft.title}
          maxLength={MAX_TITLE}
          placeholder="Untitled page"
          onChange={(event) =>
            setDraft((current) => ({ ...current, title: event.target.value }))
          }
          className="mt-1 h-auto min-w-0 border-0 bg-transparent px-0 py-1 text-xl font-semibold tracking-tight shadow-none focus-visible:ring-0 md:text-xl"
        />

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span
            role="status"
            aria-live="polite"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border border-border px-2 py-0.5 text-[length:var(--t-11)]",
              status.tone,
            )}
          >
            {StatusIcon && <StatusIcon className="size-3" aria-hidden />}
            <span className={cn(saveState.kind === "saving" && "shine-text")}>
              {status.label}
            </span>
          </span>
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            rev {baseRevision}
          </span>
          <span className="hidden text-[length:var(--t-11)] text-muted-foreground sm:inline">
            · edited {timeAgo(page.updatedAt)}
          </span>

          <div className="flex-1" />

          <div
            role="group"
            aria-label="Editor mode"
            className="inline-flex rounded-[var(--shape-control)] border border-border p-0.5"
          >
            <button
              type="button"
              aria-pressed={mode === "write"}
              onClick={() => setMode("write")}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                mode === "write"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Pencil className="size-3" aria-hidden />
              Write
            </button>
            <button
              type="button"
              aria-pressed={mode === "preview"}
              onClick={() => setMode("preview")}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-[var(--shape-control)] px-2 text-[length:var(--t-11)] transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40",
                mode === "preview"
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Eye className="size-3" aria-hidden />
              Preview
            </button>
          </div>

          <Button
            size="sm"
            onClick={() => void save()}
            disabled={!dirty || saveState.kind === "saving" || saveState.kind === "conflict"}
          >
            <Save aria-hidden />
            Save
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => setConfirm("discard")}
            disabled={!dirty && !blocked}
          >
            <RotateCcw aria-hidden />
            Discard
          </Button>
          <Button size="sm" variant="outline" onClick={() => onCreateChild(page.id)}>
            <FilePlus2 aria-hidden />
            Subpage
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Delete ${page.title}`}
            className="text-muted-foreground hover:text-destructive"
            onClick={() => setConfirm("delete")}
          >
            <Trash2 aria-hidden />
          </Button>
        </div>
      </header>

      {/* ——— conflict: the backend moved, the draft stayed ——— */}
      {saveState.kind === "conflict" && (
        <div
          role="alert"
          className="shrink-0 border-b border-warning/30 bg-warning/10 px-4 py-2.5 text-[length:var(--t-12)] sm:px-6"
        >
          <p className="font-medium text-foreground">This page changed elsewhere.</p>
          <p className="mt-0.5 text-muted-foreground">
            Your draft is based on revision {saveState.baseRevision}; the library is at revision{" "}
            {saveState.currentRevision}. Nothing was overwritten. The backend said:{" "}
            <span className="text-foreground">{saveState.message}</span>
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" onClick={() => void copyDraft()}>
              Copy draft
            </Button>
            <Button size="sm" onClick={() => setConfirm("latest")}>
              Load latest revision
            </Button>
          </div>
        </div>
      )}

      {/* ——— save failure: the draft stays and the real error is shown ——— */}
      {saveState.kind === "error" && (
        <div
          role="alert"
          className="shrink-0 border-b border-destructive/30 bg-destructive/10 px-4 py-2.5 text-[length:var(--t-12)] sm:px-6"
        >
          <p className="font-medium text-destructive">The save did not go through.</p>
          <p className="mt-0.5 break-words text-muted-foreground">{saveState.message}</p>
          <p className="mt-0.5 text-muted-foreground">Your draft is still here.</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button size="sm" variant="outline" onClick={() => void save()}>
              Retry save
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirm("discard")}>
              Discard draft
            </Button>
          </div>
        </div>
      )}

      {/* ——— the document: source or rendered preview ——— */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {mode === "write" ? (
          <Textarea
            aria-label="Page content (Markdown)"
            value={draft.content}
            maxLength={MAX_CONTENT}
            spellCheck
            placeholder="Write the page in Markdown…"
            onChange={(event) =>
              setDraft((current) => ({ ...current, content: event.target.value }))
            }
            className="h-full min-h-0 w-full resize-none rounded-none border-0 bg-transparent px-4 py-4 font-mono text-[length:var(--t-13)] leading-relaxed shadow-none focus-visible:ring-0 sm:px-6"
          />
        ) : (
          <div className="scrollbar-minimal h-full overflow-y-auto px-4 py-4 sm:px-6">
            <div className="mx-auto max-w-3xl">
              <MarkdownPreview content={draft.content} />
            </div>
          </div>
        )}
      </div>

      <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-1.5 text-[length:var(--t-11)] text-muted-foreground sm:px-6">
        <span>Markdown · Ctrl/Cmd+S saves · nothing autosaves</span>
        <span className="tabular-nums">
          {draft.content.length.toLocaleString()} / {MAX_CONTENT.toLocaleString()} characters
        </span>
      </footer>

      <ConfirmDialog
        open={confirm === "discard"}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title="Discard this draft?"
        description={`“${draft.title || "Untitled"}” will return to its last known saved version${
          remote ? ` (revision ${remote.revision})` : ""
        }. This can't be undone.`}
        confirmLabel="Discard draft"
        destructive
        onConfirm={discard}
      />
      <ConfirmDialog
        open={confirm === "delete"}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title={`Delete “${page.title}”?`}
        description="The page is removed from the library. Its subpages move up to its parent, and any unsaved draft is discarded. This can't be undone."
        confirmLabel="Delete page"
        destructive
        busy={deleting}
        onConfirm={() => void remove()}
      />
      <ConfirmDialog
        open={confirm === "latest"}
        onOpenChange={(open) => {
          if (!open) setConfirm(null);
        }}
        title="Load the latest revision?"
        description="Your draft will be replaced by the newest saved version. Copy the draft first if you want to keep it."
        confirmLabel="Load latest"
        onConfirm={() => void loadLatest()}
      />
    </section>
  );
}
