"use client";

/* ============================================================================
   SESSION — folders dialog
   ----------------------------------------------------------------------------
   A task's granted folders and their just-in-time expiries are a real backend
   record (`Task.folders`, `Task.folderExpiries`). The header menu opens this
   dialog: it reads the task, lets the person change or clear a folder's
   expiry through `setFolderExpiry`, and removes a grant through `removeFolder`
   behind a confirmation. Adding a folder stays where it already lives, the
   Files pane's native picker (`addFolder`).
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Clock, Folder, Trash2 } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/* ————————————————————————————————————————————————————————
   Expiry vocabulary
   ———————————————————————————————————————————————————————— */

export const FOLDER_EXPIRY_OPTIONS: ReadonlyArray<{
  value: string;
  label: string;
  hours: number | null;
}> = [
  { value: "none", label: "No expiry", hours: null },
  { value: "1", label: "1 hour", hours: 1 },
  { value: "8", label: "8 hours", hours: 8 },
  { value: "24", label: "24 hours", hours: 24 },
  { value: "168", label: "7 days", hours: 168 },
];

/** The expiry instant in local terms, or null when the folder never lapses. */
export function expiryLabel(iso: string | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return iso;
  return `Access ends ${at.toLocaleString()}`;
}

function bridge() {
  return typeof window === "undefined" ? undefined : window.selfimpulse;
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export interface SessionFoldersDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** backend task whose folders are managed; absent on a live draft */
  taskId?: string;
}

export function SessionFoldersDialog({
  open,
  onOpenChange,
  taskId,
}: SessionFoldersDialogProps) {
  const api = bridge();
  const supported =
    Boolean(taskId) &&
    typeof api?.getTask === "function" &&
    typeof api.removeFolder === "function" &&
    typeof api.setFolderExpiry === "function";
  const unavailableReason = !taskId
    ? "This session is not saved to the backend yet."
    : !supported
      ? "Folder controls are unavailable in this build."
      : null;

  const [folders, setFolders] = useState<string[]>([]);
  const [expiries, setExpiries] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busyFolder, setBusyFolder] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActionError(null);
    setRemoveTarget(null);
    setRemoving(false);
    if (!taskId || typeof api?.getTask !== "function") {
      setFolders([]);
      setExpiries({});
      setLoading(false);
      setLoadError(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    void api
      .getTask(taskId)
      .then((task) => {
        if (cancelled) return;
        if (!task) {
          setFolders([]);
          setExpiries({});
          setLoadError("The task record was not found.");
          return;
        }
        setFolders(task.folders ?? []);
        setExpiries(task.folderExpiries ?? {});
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setFolders([]);
        setExpiries({});
        setLoadError(errorMessage(err, "The folders could not be read."));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `api` is the window bridge; the task id and open state drive the read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, taskId, attempt]);

  const setExpiry = (folder: string, hours: number | null) => {
    if (!taskId || typeof api?.setFolderExpiry !== "function" || busyFolder) return;
    setBusyFolder(folder);
    setActionError(null);
    void api
      .setFolderExpiry(taskId, folder, hours)
      .then((task) => {
        setExpiries(task.folderExpiries ?? {});
        toast.success(
          hours === null ? "Folder expiry cleared" : "Folder expiry set",
          { description: folder },
        );
      })
      .catch((err: unknown) => {
        setActionError(errorMessage(err, "The folder expiry could not be saved."));
      })
      .finally(() => setBusyFolder(null));
  };

  const confirmRemove = useCallback(() => {
    if (!taskId || !removeTarget || typeof api?.removeFolder !== "function") return;
    const folder = removeTarget;
    setRemoving(true);
    setActionError(null);
    void api
      .removeFolder(taskId, folder)
      .then((task) => {
        setFolders(task.folders ?? []);
        setExpiries(task.folderExpiries ?? {});
        setRemoveTarget(null);
        toast.success("Folder removed", { description: folder });
      })
      .catch((err: unknown) => {
        setActionError(errorMessage(err, "The folder could not be removed."));
        setRemoveTarget(null);
      })
      .finally(() => setRemoving(false));
  }, [api, removeTarget, taskId]);

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Folders</DialogTitle>
            <DialogDescription>
              Folders this session can work in. An expiry lapses the grant after
              the chosen time.
            </DialogDescription>
          </DialogHeader>

          {unavailableReason ? (
            <p
              role="status"
              className="rounded-[var(--shape-control)] border border-border/70 bg-secondary/40 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground"
            >
              {unavailableReason}
            </p>
          ) : loading ? (
            <p
              role="status"
              aria-live="polite"
              className="py-4 text-center text-[length:var(--t-12)] text-muted-foreground"
            >
              Reading granted folders…
            </p>
          ) : loadError ? (
            <div
              role="alert"
              className="flex flex-col items-start gap-2 rounded-[var(--shape-control)] border border-destructive/25 bg-destructive/5 px-3 py-2"
            >
              <p className="text-[length:var(--t-12)] leading-relaxed text-destructive">
                Could not read the folders: {loadError}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAttempt((value) => value + 1)}
                className="h-7 text-[length:var(--t-11)]"
              >
                Retry
              </Button>
            </div>
          ) : folders.length === 0 ? (
            <div className="flex flex-col items-center gap-1.5 rounded-[var(--shape-control)] border border-dashed border-border/70 px-4 py-6 text-center">
              <Folder className="size-4 text-muted-foreground" strokeWidth={1.6} aria-hidden />
              <p className="text-[length:var(--t-13)] font-medium text-foreground">
                No folders granted
              </p>
              <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                Add one from the Files pane, then set or change its expiry here.
              </p>
            </div>
          ) : (
            <ul aria-label="Granted folders" className="flex flex-col gap-2">
              {folders.map((folder) => {
                const expiry = expiryLabel(expiries[folder]);
                const busy = busyFolder === folder;
                return (
                  <li
                    key={folder}
                    className="rounded-[var(--shape-control)] border border-border/70 bg-card px-3 py-2.5"
                  >
                    <div className="flex items-start gap-2">
                      <Folder
                        className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                        strokeWidth={1.7}
                        aria-hidden
                      />
                      <div className="min-w-0 flex-1">
                        <p
                          className="font-mono text-[length:var(--t-12)] text-foreground [overflow-wrap:anywhere]"
                          title={folder}
                        >
                          {folder}
                        </p>
                        <p className="mt-1 inline-flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
                          <Clock className="size-3" strokeWidth={1.7} aria-hidden />
                          {expiry ?? "No expiry"}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setRemoveTarget(folder)}
                        disabled={busy || removing}
                        aria-label={`Remove folder ${folder}`}
                        className="flex size-7 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-40"
                      >
                        <Trash2 className="size-3.5" strokeWidth={1.7} aria-hidden />
                      </button>
                    </div>
                    <div className="mt-2 flex items-center gap-2">
                      <label
                        htmlFor={`folder-expiry-${folder}`}
                        className="text-[length:var(--t-11)] text-muted-foreground"
                      >
                        Expiry
                      </label>
                      <select
                        id={`folder-expiry-${folder}`}
                        aria-label={`Set expiry for ${folder}`}
                        value=""
                        disabled={busy}
                        onChange={(event) => {
                          const choice = FOLDER_EXPIRY_OPTIONS.find(
                            (option) => option.value === event.target.value,
                          );
                          if (choice) setExpiry(folder, choice.hours);
                        }}
                        className="h-7 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2 text-[length:var(--t-11)] text-foreground outline-none transition-colors hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50"
                      >
                        <option value="" disabled>
                          {busy ? "Saving…" : "Change expiry…"}
                        </option>
                        {FOLDER_EXPIRY_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {actionError && (
            <p role="alert" className="text-[length:var(--t-12)] text-destructive">
              {actionError}
            </p>
          )}

          <DialogFooter>
            <Button
              type="button"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="h-8 text-[length:var(--t-12)]"
            >
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={removeTarget !== null}
        onOpenChange={(next) => {
          if (!next && !removing) setRemoveTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this folder?</AlertDialogTitle>
            <AlertDialogDescription>
              The session loses access to{" "}
              <span className="font-mono [overflow-wrap:anywhere]">{removeTarget}</span>.
              Files already written stay on disk.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={removing}>Keep folder</AlertDialogCancel>
            <AlertDialogAction
              disabled={removing}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault();
                confirmRemove();
              }}
            >
              {removing ? "Removing…" : "Remove folder"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
