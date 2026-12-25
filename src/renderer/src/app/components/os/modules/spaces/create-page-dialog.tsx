"use client";

/* ============================================================================
   SPACES & DOCUMENTS — create page dialog
   ----------------------------------------------------------------------------
   Creating a page is a real bridge write: the dialog owns the title, the
   optional parent (so pages nest from birth), its own busy state, and the
   backend's actual error text when the write is refused. Nothing is created
   optimistically; the tree updates only after the main process confirms.
   ========================================================================= */

import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { LibraryPage } from "@shared/library";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { errorMessage, indexPages, pagePathLabel } from "./lib";

const ROOT_PARENT = "__root__";

export interface CreatePageDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionId: string | null;
  collectionName: string;
  pages: LibraryPage[];
  defaultParentId: string | null;
  onCreated: (page: LibraryPage) => void;
}

export function CreatePageDialog({
  open,
  onOpenChange,
  collectionId,
  collectionName,
  pages,
  defaultParentId,
  onCreated,
}: CreatePageDialogProps) {
  const [title, setTitle] = useState("");
  const [parentId, setParentId] = useState<string>(defaultParentId ?? ROOT_PARENT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setParentId(defaultParentId ?? ROOT_PARENT);
    setBusy(false);
    setError(null);
  }, [open, defaultParentId]);

  const parentOptions = useMemo(() => {
    const byId = indexPages(pages);
    return pages
      .map((page) => ({ page, label: pagePathLabel(page, byId) }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [pages]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy) return;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (!api?.libraryCreatePage) {
      setError("The desktop bridge is unavailable in this build.");
      return;
    }
    const trimmed = title.trim();
    if (!trimmed) {
      setError("Give the page a title.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const page = await api.libraryCreatePage({
        collectionId: collectionId ?? undefined,
        parentId: parentId === ROOT_PARENT ? null : parentId,
        title: trimmed,
      });
      onCreated(page);
    } catch (caught) {
      setError(errorMessage(caught, "The page could not be created."));
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New page</DialogTitle>
            <DialogDescription>
              A page in <span className="font-medium text-foreground">{collectionName}</span>.
              It opens as a draft you can edit before the first save.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <label
              htmlFor="new-page-title"
              className="text-[length:var(--t-11)] font-medium text-muted-foreground"
            >
              Title
            </label>
            <Input
              id="new-page-title"
              autoFocus
              value={title}
              maxLength={160}
              placeholder="Untitled page"
              onChange={(event) => setTitle(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="new-page-parent"
              className="text-[length:var(--t-11)] font-medium text-muted-foreground"
            >
              Parent
            </label>
            <Select value={parentId} onValueChange={setParentId}>
              <SelectTrigger id="new-page-parent" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ROOT_PARENT}>Top level of {collectionName}</SelectItem>
                {parentOptions.map(({ page, label }) => (
                  <SelectItem key={page.id} value={page.id}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {error && (
            <p role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-[length:var(--t-12)] text-destructive">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !collectionId}>
              {busy ? "Creating…" : "Create page"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
