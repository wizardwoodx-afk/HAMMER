"use client";

/* ============================================================================
   MEMORY — Attendant (what the app has learned about the person)
   ----------------------------------------------------------------------------
   Evidence-backed observations grouped by category. The person can state a
   claim, correct one, delete any single row, dismiss stale rows, or switch
   automatic recording off. Every mutation goes through the preload attendant
   door and re-renders from the profile it returns.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import {
  ATTENDANT_CATEGORIES,
  attendantMarkedStale,
  type AttendantCategory,
  type AttendantObservation,
  type AttendantProfile,
} from "@shared/attendant";
import { Pencil, Plus, RefreshCw, Trash2, UserRound, X } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const EMPTY_LINE = "text-[length:var(--t-12)] leading-relaxed text-muted-foreground";

function parseEvidence(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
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

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; profile: AttendantProfile };

export function AttendantPanel() {
  const [load, setLoad] = useState<LoadState>({ status: "loading" });
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [recordingBusy, setRecordingBusy] = useState(false);

  const [composing, setComposing] = useState(false);
  const [newCategory, setNewCategory] = useState<AttendantCategory>("preference");
  const [newClaim, setNewClaim] = useState("");
  const [newEvidence, setNewEvidence] = useState("");
  const [formError, setFormError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editClaim, setEditClaim] = useState("");
  const [editEvidence, setEditEvidence] = useState("");

  const applyProfile = useCallback((profile: AttendantProfile) => {
    setLoad({ status: "ready", profile });
  }, []);

  const reload = useCallback(async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantList !== "function") {
      setLoad({
        status: "error",
        message: "The attendant bridge is not exposed in this window.",
      });
      return;
    }
    setLoad((previous) => (previous.status === "ready" ? previous : { status: "loading" }));
    try {
      applyProfile(await api.attendantList());
    } catch (err) {
      setLoad({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }, [applyProfile]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const nowMs = Date.now();

  const toggleRecording = async (enabled: boolean) => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantSetRecording !== "function") {
      setActionError("The attendant bridge is not exposed in this window.");
      return;
    }
    setRecordingBusy(true);
    setActionError(null);
    try {
      applyProfile(await api.attendantSetRecording(enabled));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setRecordingBusy(false);
    }
  };

  const submitClaim = async () => {
    const claim = newClaim.trim();
    const evidence = parseEvidence(newEvidence);
    if (!claim) {
      setFormError("Write the claim in one sentence.");
      return;
    }
    if (evidence.length === 0) {
      setFormError("Add at least one evidence id.");
      return;
    }
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantStated !== "function") {
      setFormError("The attendant bridge is not exposed in this window.");
      return;
    }
    setBusy(true);
    setFormError(null);
    setActionError(null);
    try {
      const outcome = await api.attendantStated({ category: newCategory, claim, evidence });
      if (outcome.action === "rejected") {
        setFormError(outcome.reason ?? "The profile refused that claim.");
        return;
      }
      setNewClaim("");
      setNewEvidence("");
      setComposing(false);
      await reload();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (observation: AttendantObservation) => {
    setEditingId(observation.id);
    setEditClaim(observation.claim);
    setEditEvidence(observation.evidence.join(", "));
    setFormError(null);
    setActionError(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditClaim("");
    setEditEvidence("");
  };

  const saveEdit = async (id: string) => {
    const claim = editClaim.trim();
    const evidence = parseEvidence(editEvidence);
    if (!claim) {
      setActionError("Write what is actually true instead.");
      return;
    }
    if (evidence.length === 0) {
      setActionError("A correction needs at least one evidence id.");
      return;
    }
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantCorrect !== "function") {
      setActionError("The attendant bridge is not exposed in this window.");
      return;
    }
    setBusyId(id);
    setActionError(null);
    try {
      const outcome = await api.attendantCorrect({ id, claim, evidence });
      if (outcome.action === "rejected") {
        setActionError(outcome.reason);
        return;
      }
      cancelEdit();
      await reload();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const removeClaim = async (id: string) => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantRemove !== "function") {
      setActionError("The attendant bridge is not exposed in this window.");
      return;
    }
    setBusyId(id);
    setActionError(null);
    try {
      applyProfile(await api.attendantRemove(id));
      if (editingId === id) cancelEdit();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const clearStale = async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.attendantClearStale !== "function") {
      setActionError("The attendant bridge is not exposed in this window.");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      applyProfile(await api.attendantClearStale());
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <section className="rounded-xl border border-border bg-card/45 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
              <UserRound className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
              Attendant
            </h2>
            <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              What the app has come to understand about you. Every claim carries its evidence and
              can be corrected or removed.
            </p>
          </div>
          {load.status === "ready" && (
            <label className="flex shrink-0 items-center gap-2 text-[length:var(--t-12)] text-foreground">
              <span>Record automatically</span>
              <Switch
                aria-label="Record observations automatically"
                checked={load.profile.recordingEnabled !== false}
                disabled={recordingBusy || busy}
                onCheckedChange={(next) => void toggleRecording(next)}
              />
            </label>
          )}
        </div>

        {actionError && (
          <div className="mt-3">
            <ErrorLine message={actionError} />
          </div>
        )}

        <div className="mt-3">
          {load.status === "loading" ? (
            <p className={EMPTY_LINE}>Reading what the app has learned…</p>
          ) : load.status === "error" ? (
            <div className="flex flex-wrap items-center gap-2">
              <div className="min-w-0 flex-1">
                <ErrorLine message={load.message} />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void reload()}
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
              >
                <RefreshCw className="size-3.5" aria-hidden />
                Retry
              </Button>
            </div>
          ) : (
            <AttendantBody
              profile={load.profile}
              nowMs={nowMs}
              busy={busy}
              busyId={busyId}
              editingId={editingId}
              editClaim={editClaim}
              editEvidence={editEvidence}
              onEditClaim={setEditClaim}
              onEditEvidence={setEditEvidence}
              onStartEdit={startEdit}
              onCancelEdit={cancelEdit}
              onSaveEdit={(id) => void saveEdit(id)}
              onRemove={(id) => void removeClaim(id)}
              onClearStale={() => void clearStale()}
              composing={composing}
              onToggleCompose={() => setComposing((open) => !open)}
              newCategory={newCategory}
              onNewCategory={setNewCategory}
              newClaim={newClaim}
              onNewClaim={setNewClaim}
              newEvidence={newEvidence}
              onNewEvidence={setNewEvidence}
              formError={formError}
              onSubmitClaim={() => void submitClaim()}
            />
          )}
        </div>
      </section>
    </div>
  );
}

function AttendantBody({
  profile,
  nowMs,
  busy,
  busyId,
  editingId,
  editClaim,
  editEvidence,
  onEditClaim,
  onEditEvidence,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRemove,
  onClearStale,
  composing,
  onToggleCompose,
  newCategory,
  onNewCategory,
  newClaim,
  onNewClaim,
  newEvidence,
  onNewEvidence,
  formError,
  onSubmitClaim,
}: {
  profile: AttendantProfile;
  nowMs: number;
  busy: boolean;
  busyId: string | null;
  editingId: string | null;
  editClaim: string;
  editEvidence: string;
  onEditClaim: (value: string) => void;
  onEditEvidence: (value: string) => void;
  onStartEdit: (observation: AttendantObservation) => void;
  onCancelEdit: () => void;
  onSaveEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onClearStale: () => void;
  composing: boolean;
  onToggleCompose: () => void;
  newCategory: AttendantCategory;
  onNewCategory: (value: AttendantCategory) => void;
  newClaim: string;
  onNewClaim: (value: string) => void;
  newEvidence: string;
  onNewEvidence: (value: string) => void;
  formError: string | null;
  onSubmitClaim: () => void;
}) {
  const observations = profile.observations;
  const staleCount = observations.filter((observation) =>
    attendantMarkedStale(observation, profile.rules, nowMs),
  ).length;

  return (
    <div className="space-y-3">
      {profile.purpose && (
        <p className="rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-foreground/85">
          {profile.purpose}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={composing ? "outline" : "default"}
          onClick={onToggleCompose}
          aria-expanded={composing}
          className="h-8 gap-1.5 text-[length:var(--t-12)]"
        >
          {composing ? <X className="size-3.5" aria-hidden /> : <Plus className="size-3.5" aria-hidden />}
          {composing ? "Cancel" : "Add claim"}
        </Button>
        {staleCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={onClearStale}
            aria-label="Dismiss stale claims"
            className="h-8 gap-1.5 text-[length:var(--t-12)]"
          >
            <Trash2 className="size-3.5" aria-hidden />
            {busy ? "Dismissing…" : `Dismiss stale (${staleCount})`}
          </Button>
        )}
      </div>

      {composing && (
        <form
          aria-label="Add attendant claim"
          className="space-y-2 rounded-[var(--shape-control)] border border-border bg-background/60 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            onSubmitClaim();
          }}
        >
          <div className="flex flex-wrap gap-2">
            <Select value={newCategory} onValueChange={(value) => onNewCategory(value as AttendantCategory)}>
              <SelectTrigger
                aria-label="Claim category"
                className="h-9 w-[9.5rem] rounded-[var(--shape-control)] text-[length:var(--t-13)]"
              >
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent className="rounded-xl">
                {ATTENDANT_CATEGORIES.map((category) => (
                  <SelectItem key={category} value={category} className="text-[length:var(--t-13)]">
                    {category}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="min-w-0 flex-1 basis-48">
              <label htmlFor="attendant-new-claim" className="sr-only">
                Claim
              </label>
              <Input
                id="attendant-new-claim"
                value={newClaim}
                onChange={(event) => onNewClaim(event.target.value)}
                placeholder="One sentence, e.g. Prefers short status updates"
                className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
              />
            </div>
          </div>
          <div>
            <label htmlFor="attendant-new-evidence" className="sr-only">
              Evidence ids
            </label>
            <Input
              id="attendant-new-evidence"
              value={newEvidence}
              onChange={(event) => onNewEvidence(event.target.value)}
              placeholder="Evidence ids, comma separated"
              className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
            />
          </div>
          {formError && <ErrorLine message={formError} />}
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={busy || !newClaim.trim() || !newEvidence.trim()}
              className="h-8 text-[length:var(--t-12)]"
            >
              {busy ? "Saving…" : "Save claim"}
            </Button>
          </div>
        </form>
      )}

      {observations.length === 0 ? (
        <p className={EMPTY_LINE}>
          Nothing recorded about you yet. Claims appear only with evidence, and you can add one
          yourself with the Add claim button.
        </p>
      ) : (
        <ul className="flex flex-col divide-y divide-border/70">
          {observations.map((observation) => {
            const superseded = Boolean(observation.supersededById);
            const stale = attendantMarkedStale(observation, profile.rules, nowMs);
            const editing = editingId === observation.id;
            const rowBusy = busyId === observation.id;
            return (
              <li key={observation.id} className="py-2.5">
                {editing ? (
                  <div className="space-y-2">
                    <label htmlFor={`attendant-edit-${observation.id}`} className="sr-only">
                      Corrected claim
                    </label>
                    <Input
                      id={`attendant-edit-${observation.id}`}
                      value={editClaim}
                      onChange={(event) => onEditClaim(event.target.value)}
                      className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
                    />
                    <label htmlFor={`attendant-edit-evidence-${observation.id}`} className="sr-only">
                      Evidence ids for the correction
                    </label>
                    <Input
                      id={`attendant-edit-evidence-${observation.id}`}
                      value={editEvidence}
                      onChange={(event) => onEditEvidence(event.target.value)}
                      placeholder="Evidence ids, comma separated"
                      className="h-9 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={rowBusy}
                        onClick={onCancelEdit}
                        className="h-8 text-[length:var(--t-12)]"
                      >
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={rowBusy}
                        onClick={() => onSaveEdit(observation.id)}
                        className="h-8 text-[length:var(--t-12)]"
                      >
                        {rowBusy ? "Saving…" : "Save correction"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="shrink-0 rounded-full border border-border bg-secondary/60 px-1.5 py-px font-mono text-[length:var(--t-11)] text-muted-foreground">
                        {observation.category}
                      </span>
                      <span className="min-w-0 flex-1 text-[length:var(--t-13)] leading-snug text-foreground">
                        {observation.claim}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--t-11)] text-muted-foreground">
                      <span>
                        {observation.evidence.length} evidence
                        {observation.evidence.length === 1 ? "" : " items"}
                      </span>
                      <span>{observation.source}</span>
                      {superseded && (
                        <span className="rounded-full border border-border bg-secondary/60 px-1.5 py-px">
                          replaced
                        </span>
                      )}
                      {stale && (
                        <span className="rounded-full border border-warning/30 bg-warning/10 px-1.5 py-px text-warning">
                          stale
                        </span>
                      )}
                      <span className="ml-auto inline-flex items-center gap-1">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={rowBusy || busy}
                          onClick={() => onStartEdit(observation)}
                          aria-label={`Correct claim: ${observation.claim}`}
                          className="h-7 gap-1 px-2 text-[length:var(--t-11)]"
                        >
                          <Pencil className="size-3" aria-hidden />
                          Correct
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={rowBusy || busy}
                          onClick={() => onRemove(observation.id)}
                          aria-label={`Delete claim: ${observation.claim}`}
                          className={cn(
                            "h-7 gap-1 px-2 text-[length:var(--t-11)] text-destructive hover:bg-destructive/10 hover:text-destructive",
                          )}
                        >
                          <Trash2 className="size-3" aria-hidden />
                          {rowBusy ? "Deleting…" : "Delete"}
                        </Button>
                      </span>
                    </div>
                    {observation.evidence.length > 0 && (
                      <p className="mt-1 truncate font-mono text-[length:var(--t-11)] text-muted-foreground" title={observation.evidence.join(", ")}>
                        {observation.evidence.join(", ")}
                      </p>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
