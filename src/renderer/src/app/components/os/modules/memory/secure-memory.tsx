"use client";

/* ============================================================================
   MEMORY · Secured memory — the encrypted credential vault
   ----------------------------------------------------------------------------
   Passwords and secrets the agent may need later, kept encrypted on this
   device behind a vault password (backend-enforced policy: 8+ characters,
   letters and numbers). The bridge contract:
     secureMemory.status()        → { initialized, locked }
     secureMemory.init({ password })  → status   unlock({ password }) → status
     secureMemory.lock()          → status
     secureMemory.list()          → entries WITHOUT secrets
     secureMemory.add(input)  update(input)  delete({ id })
   The list API returns no secret material by design, so nothing here can
   render a stored secret — rows show label/username and when they changed.
   Every call is defensive: while the backend bridge is absent the card
   says so plainly instead of pretending a vault exists.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { Check, Lock, LockKeyhole, Pencil, Plus, Trash2, X } from "@/components/ui/icons";
import { timeAgo } from "@/components/os/primitives";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/* The bridge surface, declared locally (the memory-engine panel's fact
 * bridge does the same) so this card compiles and degrades honestly
 * whether or not the shared bridge type has landed yet. */
interface SecureMemoryStatus {
  initialized: boolean;
  locked: boolean;
}

interface SecureMemoryEntry {
  id: string;
  label: string;
  username?: string;
  notes?: string;
  hasSecret: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SecureMemoryBridge {
  secureMemory?: {
    status: () => Promise<SecureMemoryStatus>;
    init: (input: { password: string }) => Promise<SecureMemoryStatus>;
    unlock: (input: { password: string }) => Promise<SecureMemoryStatus>;
    lock: () => Promise<SecureMemoryStatus>;
    list: () => Promise<SecureMemoryEntry[]>;
    add: (input: {
      label: string;
      username?: string;
      secret: string;
      notes?: string;
    }) => Promise<unknown>;
    update: (input: {
      id: string;
      label?: string;
      username?: string;
      secret?: string;
      notes?: string;
    }) => Promise<unknown>;
    delete: (input: { id: string }) => Promise<unknown>;
  };
}

function secureBridge(): SecureMemoryBridge["secureMemory"] {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse as unknown as SecureMemoryBridge | undefined;
  return api?.secureMemory;
}

function isStatus(value: unknown): value is SecureMemoryStatus {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as SecureMemoryStatus).initialized === "boolean" &&
    typeof (value as SecureMemoryStatus).locked === "boolean"
  );
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : "the vault did not answer";
}

const POLICY_HINT = "8+ characters, letters and numbers";

function meetsPolicy(password: string): boolean {
  return password.length >= 8 && /[A-Za-z]/.test(password) && /\d/.test(password);
}

const FIELD_LABEL = "mb-1 block text-[length:var(--t-11)] font-medium text-foreground/80";

export function SecureMemoryCard() {
  const [status, setStatus] = useState<SecureMemoryStatus | null>(null);
  const [entries, setEntries] = useState<SecureMemoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  /* setup / unlock drafts */
  const [setupPassword, setSetupPassword] = useState("");
  const [setupConfirm, setSetupConfirm] = useState("");
  const [unlockPassword, setUnlockPassword] = useState("");

  /* add-entry draft */
  const [addLabel, setAddLabel] = useState("");
  const [addUsername, setAddUsername] = useState("");
  const [addSecret, setAddSecret] = useState("");
  const [addNotes, setAddNotes] = useState("");

  /* per-entry edit + delete */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const [editUsername, setEditUsername] = useState("");
  const [editSecret, setEditSecret] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const available = typeof secureBridge()?.status === "function";

  const loadEntries = useCallback(async () => {
    const secure = secureBridge();
    if (!secure || typeof secure.list !== "function") {
      setEntries([]);
      return;
    }
    setEntries(await secure.list());
  }, []);

  const refresh = useCallback(async () => {
    const secure = secureBridge();
    if (!secure || typeof secure.status !== "function") {
      setStatus(null);
      setEntries([]);
      setLoading(false);
      return;
    }
    try {
      const next = await secure.status();
      setStatus(next);
      setLoadError(null);
      if (next.initialized && !next.locked) {
        await loadEntries();
      } else {
        setEntries([]);
      }
    } catch (err) {
      setStatus(null);
      setLoadError(errText(err));
    } finally {
      setLoading(false);
    }
  }, [loadEntries]);

  /* mutations return the fresh status per contract; adopt it when shaped
     like one, otherwise re-read — either way the card never guesses */
  const adoptStatus = useCallback(
    async (maybe: unknown) => {
      if (isStatus(maybe)) {
        setStatus(maybe);
        if (maybe.initialized && !maybe.locked) await loadEntries();
        else setEntries([]);
      } else {
        await refresh();
      }
    },
    [loadEntries, refresh],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (key: string, failTitle: string, fn: () => Promise<void>) => {
    setBusyKey(key);
    setFormError(null);
    try {
      await fn();
    } catch (err) {
      toast.error(failTitle, { description: errText(err) });
    } finally {
      setBusyKey(null);
    }
  };

  const initVault = async () => {
    const secure = secureBridge();
    if (!secure?.init) return;
    if (!meetsPolicy(setupPassword)) {
      setFormError(`Password needs ${POLICY_HINT}.`);
      return;
    }
    if (setupPassword !== setupConfirm) {
      setFormError("The two passwords don't match.");
      return;
    }
    await run("init", "Could not create the vault", async () => {
      const next = await secure.init({ password: setupPassword });
      setSetupPassword("");
      setSetupConfirm("");
      toast.success("Secured memory created", {
        description: "The vault is unlocked on this device.",
      });
      await adoptStatus(next);
    });
  };

  const unlockVault = async () => {
    const secure = secureBridge();
    if (!secure?.unlock || !unlockPassword) return;
    await run("unlock", "Could not unlock", async () => {
      const next = await secure.unlock({ password: unlockPassword });
      setUnlockPassword("");
      await adoptStatus(next);
    });
  };

  const lockVault = async () => {
    const secure = secureBridge();
    if (!secure?.lock) return;
    await run("lock", "Could not lock the vault", async () => {
      const next = await secure.lock();
      setEditingId(null);
      setDeleteConfirmId(null);
      await adoptStatus(next);
    });
  };

  const addEntry = async () => {
    const secure = secureBridge();
    if (!secure?.add) return;
    const label = addLabel.trim();
    if (!label) {
      setFormError("Give the entry a label — e.g. the site or service.");
      return;
    }
    if (!addSecret) {
      setFormError("Paste the secret to store — it is saved encrypted and never shown again.");
      return;
    }
    await run("add", "Could not add the entry", async () => {
      await secure.add({
        label,
        ...(addUsername.trim() ? { username: addUsername.trim() } : {}),
        secret: addSecret,
        ...(addNotes.trim() ? { notes: addNotes.trim() } : {}),
      });
      setAddLabel("");
      setAddUsername("");
      setAddSecret("");
      setAddNotes("");
      toast.success("Entry saved");
      await refresh();
    });
  };

  const startEdit = (entry: SecureMemoryEntry) => {
    setEditingId(entry.id);
    setEditLabel(entry.label);
    setEditUsername(entry.username ?? "");
    setEditSecret("");
    setEditNotes(entry.notes ?? "");
    setDeleteConfirmId(null);
    setFormError(null);
  };

  const saveEdit = async (id: string) => {
    const secure = secureBridge();
    if (!secure?.update) return;
    const label = editLabel.trim();
    if (!label) {
      setFormError("Give the entry a label — e.g. the site or service.");
      return;
    }
    await run(`edit:${id}`, "Could not save the entry", async () => {
      await secure.update({
        id,
        label,
        username: editUsername.trim() || undefined,
        /* blank secret = keep the current one: only a typed value rotates it */
        ...(editSecret ? { secret: editSecret } : {}),
        notes: editNotes.trim() || undefined,
      });
      setEditingId(null);
      setEditSecret("");
      toast.success("Entry updated");
      await refresh();
    });
  };

  const deleteEntry = async (id: string) => {
    const secure = secureBridge();
    if (!secure?.delete) return;
    await run(`delete:${id}`, "Could not delete the entry", async () => {
      await secure.delete({ id });
      setDeleteConfirmId(null);
      if (editingId === id) setEditingId(null);
      toast.success("Entry deleted");
      await refresh();
    });
  };

  const unlocked = !!status?.initialized && !status.locked;
  const stateChip = !status
    ? null
    : !status.initialized
      ? "Not set up"
      : status.locked
        ? "Locked"
        : "Unlocked";

  return (
    <section aria-label="Secured memory" className="rounded-xl border border-border bg-card/45 p-4">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary/60 text-muted-foreground">
          <LockKeyhole className="size-[18px]" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
            Secured memory
          </h3>
          <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
            Passwords and credentials, encrypted on this device behind your vault password.
            Secrets are never shown here.
          </p>
        </div>
        {stateChip && (
          <span className="shrink-0 rounded-full border border-border/70 bg-secondary/50 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
            {stateChip}
          </span>
        )}
      </div>

      {formError && (
        <p className="mt-3 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] text-destructive">
          {formError}
        </p>
      )}

      {loading ? (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
          Checking secured memory…
        </p>
      ) : !available ? (
        <p className="mt-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Secured memory isn&apos;t available in this build yet — the encrypted vault arrives
          with the next desktop build.
        </p>
      ) : loadError ? (
        <p className="mt-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
          Could not read the vault: {loadError}
        </p>
      ) : status && !status.initialized ? (
        /* ——— first setup ——— */
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void initVault();
          }}
        >
          <div>
            <label htmlFor="secure-memory-create" className={FIELD_LABEL}>
              Vault password
            </label>
            <Input
              id="secure-memory-create"
              type="password"
              autoComplete="new-password"
              value={setupPassword}
              onChange={(e) => setSetupPassword(e.target.value)}
              placeholder={`Password — ${POLICY_HINT}`}
              className="bg-background/60"
            />
          </div>
          <div>
            <label htmlFor="secure-memory-confirm" className={FIELD_LABEL}>
              Confirm password
            </label>
            <Input
              id="secure-memory-confirm"
              type="password"
              autoComplete="new-password"
              value={setupConfirm}
              onChange={(e) => setSetupConfirm(e.target.value)}
              className="bg-background/60"
            />
          </div>
          <p className="text-[length:var(--t-11)] text-muted-foreground">
            {POLICY_HINT}. You&apos;ll need this password to unlock the vault — it is never
            stored or sent anywhere.
          </p>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busyKey !== null || !setupPassword}>
              {busyKey === "init" ? "Creating…" : "Create"}
            </Button>
          </div>
        </form>
      ) : status?.locked ? (
        /* ——— locked ——— */
        <form
          className="mt-4 space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void unlockVault();
          }}
        >
          <p className="flex items-center gap-1.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            <Lock className="size-3.5 shrink-0" aria-hidden />
            Credentials stay encrypted on this device until you unlock.
          </p>
          <div>
            <label htmlFor="secure-memory-unlock" className={FIELD_LABEL}>
              Vault password
            </label>
            <Input
              id="secure-memory-unlock"
              type="password"
              autoComplete="current-password"
              value={unlockPassword}
              onChange={(e) => setUnlockPassword(e.target.value)}
              className="bg-background/60"
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={busyKey !== null || !unlockPassword}>
              <LockKeyhole className="size-3.5" aria-hidden />
              {busyKey === "unlock" ? "Unlocking…" : "Unlock"}
            </Button>
          </div>
        </form>
      ) : unlocked ? (
        /* ——— unlocked: lock, entries, add ——— */
        <div className="mt-4">
          <div className="flex justify-end">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyKey !== null}
              onClick={() => void lockVault()}
            >
              <Lock className="size-3.5" aria-hidden />
              {busyKey === "lock" ? "Locking…" : "Lock"}
            </Button>
          </div>

          {entries.length === 0 ? (
            <p className="mt-3 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              No entries yet — add your first credential below. Secrets are stored encrypted
              and never displayed.
            </p>
          ) : (
            <ul className="mt-3 space-y-1.5">
              {entries.map((entry) =>
                editingId === entry.id ? (
                  <li
                    key={entry.id}
                    className="rounded-lg border border-border/70 bg-background/60 px-3 py-2"
                  >
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`secure-edit-label-${entry.id}`} className={FIELD_LABEL}>
                          Label
                        </label>
                        <Input
                          id={`secure-edit-label-${entry.id}`}
                          value={editLabel}
                          onChange={(e) => setEditLabel(e.target.value)}
                          className="h-8 bg-background/60 text-[length:var(--t-12)]"
                        />
                      </div>
                      <div>
                        <label htmlFor={`secure-edit-user-${entry.id}`} className={FIELD_LABEL}>
                          Username (optional)
                        </label>
                        <Input
                          id={`secure-edit-user-${entry.id}`}
                          value={editUsername}
                          onChange={(e) => setEditUsername(e.target.value)}
                          className="h-8 bg-background/60 text-[length:var(--t-12)]"
                        />
                      </div>
                      <div>
                        <label htmlFor={`secure-edit-secret-${entry.id}`} className={FIELD_LABEL}>
                          Secret — blank keeps the current one
                        </label>
                        <Input
                          id={`secure-edit-secret-${entry.id}`}
                          type="password"
                          autoComplete="new-password"
                          value={editSecret}
                          onChange={(e) => setEditSecret(e.target.value)}
                          placeholder="Leave blank to keep"
                          className="h-8 bg-background/60 text-[length:var(--t-12)]"
                        />
                      </div>
                      <div>
                        <label htmlFor={`secure-edit-notes-${entry.id}`} className={FIELD_LABEL}>
                          Notes (optional)
                        </label>
                        <Input
                          id={`secure-edit-notes-${entry.id}`}
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                          className="h-8 bg-background/60 text-[length:var(--t-12)]"
                        />
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-end gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-7 text-[length:var(--t-11)]"
                        disabled={busyKey !== null}
                        onClick={() => {
                          setEditingId(null);
                          setEditSecret("");
                        }}
                      >
                        <X className="size-3.5" aria-hidden />
                        Cancel
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-7 text-[length:var(--t-11)]"
                        disabled={busyKey !== null || !editLabel.trim()}
                        onClick={() => void saveEdit(entry.id)}
                      >
                        <Check className="size-3.5" aria-hidden />
                        {busyKey === `edit:${entry.id}` ? "Saving…" : "Save"}
                      </Button>
                    </div>
                  </li>
                ) : deleteConfirmId === entry.id ? (
                  <li
                    key={entry.id}
                    className="flex items-center gap-2.5 rounded-lg border border-destructive/30 bg-background/60 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed">
                      Delete this entry?
                      <span className="block truncate text-muted-foreground">{entry.label}</span>
                    </span>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="h-7 shrink-0 text-[length:var(--t-11)]"
                      disabled={busyKey !== null}
                      onClick={() => void deleteEntry(entry.id)}
                    >
                      {busyKey === `delete:${entry.id}` ? "Deleting…" : "Delete"}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 shrink-0 text-[length:var(--t-11)]"
                      disabled={busyKey !== null}
                      onClick={() => setDeleteConfirmId(null)}
                    >
                      Cancel
                    </Button>
                  </li>
                ) : (
                  <li
                    key={entry.id}
                    className="flex items-start gap-2.5 rounded-lg border border-border/70 bg-background/60 px-3 py-2"
                  >
                    <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed">
                      <span className="font-medium text-foreground">{entry.label}</span>
                      {entry.username && (
                        <span className="block truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                          {entry.username}
                        </span>
                      )}
                      {entry.notes && (
                        <span className="block truncate text-[length:var(--t-11)] text-muted-foreground">
                          {entry.notes}
                        </span>
                      )}
                      <span className="block font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                        Updated {timeAgo(entry.updatedAt)}
                        {entry.hasSecret ? " · secret saved" : ""}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Edit ${entry.label}`}
                      title="Edit this entry"
                      disabled={busyKey !== null}
                      onClick={() => startEdit(entry)}
                      className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                    >
                      <Pencil className="size-3.5" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Delete ${entry.label}`}
                      disabled={busyKey !== null}
                      onClick={() => {
                        setDeleteConfirmId(entry.id);
                        setEditingId(null);
                      }}
                      className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-destructive disabled:opacity-40"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}

          {/* ——— add an entry ——— */}
          <form
            className="mt-4 rounded-lg border border-border/60 bg-background/40 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              void addEntry();
            }}
          >
            <p className="text-[length:var(--t-12)] font-medium text-foreground">Add entry</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="secure-add-label" className={FIELD_LABEL}>
                  Label
                </label>
                <Input
                  id="secure-add-label"
                  value={addLabel}
                  onChange={(e) => setAddLabel(e.target.value)}
                  placeholder="e.g. GitHub, bank, router"
                  className="h-8 bg-background/60 text-[length:var(--t-12)]"
                />
              </div>
              <div>
                <label htmlFor="secure-add-user" className={FIELD_LABEL}>
                  Username (optional)
                </label>
                <Input
                  id="secure-add-user"
                  value={addUsername}
                  onChange={(e) => setAddUsername(e.target.value)}
                  className="h-8 bg-background/60 text-[length:var(--t-12)]"
                />
              </div>
              <div>
                <label htmlFor="secure-add-secret" className={FIELD_LABEL}>
                  Secret
                </label>
                <Input
                  id="secure-add-secret"
                  type="password"
                  autoComplete="new-password"
                  value={addSecret}
                  onChange={(e) => setAddSecret(e.target.value)}
                  className="h-8 bg-background/60 text-[length:var(--t-12)]"
                />
              </div>
              <div>
                <label htmlFor="secure-add-notes" className={FIELD_LABEL}>
                  Notes (optional)
                </label>
                <Input
                  id="secure-add-notes"
                  value={addNotes}
                  onChange={(e) => setAddNotes(e.target.value)}
                  className="h-8 bg-background/60 text-[length:var(--t-12)]"
                />
              </div>
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              <p className="mr-auto text-[length:var(--t-11)] text-muted-foreground">
                Stored encrypted — you won&apos;t see it again here.
              </p>
              <Button
                type="submit"
                size="sm"
                className="h-8 gap-1.5 text-[length:var(--t-12)]"
                disabled={busyKey !== null || !addLabel.trim() || !addSecret}
              >
                <Plus className="size-3.5" aria-hidden />
                {busyKey === "add" ? "Adding…" : "Add entry"}
              </Button>
            </div>
          </form>
        </div>
      ) : (
        <p className="mt-3 text-[length:var(--t-12)] text-muted-foreground">
          Secured memory is unavailable right now.
        </p>
      )}
    </section>
  );
}
