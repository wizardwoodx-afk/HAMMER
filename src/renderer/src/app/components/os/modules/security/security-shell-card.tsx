"use client";

/* ============================================================================
   SECURITY - Security shell controls
   ----------------------------------------------------------------------------
   The shell's unlock state, its small key/secret store, the boot audit
   checklist, the IPC manifest and the shell's own audit tail. Everything here
   reads the fixed securityShell bridge; secrets typed into the add form are
   sent once and never shown again.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type {
  SecurityShellAuditEventView,
  SecurityShellBootAuditView,
  SecurityShellIpcManifestEntryView,
  SecurityShellLockChangedEvent,
  SecurityShellStatusView,
} from "@shared/ipc";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Lock, RefreshCw, ShieldCheck } from "@/components/ui/icons";
import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { cn } from "@/lib/utils";

function shell() {
  if (typeof window === "undefined") return undefined;
  const candidate = window.selfimpulse?.securityShell;
  return candidate && typeof candidate.status === "function" ? candidate : undefined;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

const TABS = [
  { id: "lock", label: "Lock" },
  { id: "vault", label: "Shell vault" },
  { id: "boot", label: "Boot audit" },
  { id: "manifest", label: "IPC manifest" },
  { id: "tail", label: "Audit tail" },
] as const;

type ShellView = (typeof TABS)[number]["id"];

export function SecurityShellCard() {
  const [view, setView] = useState<ShellView>("lock");
  const [status, setStatus] = useState<SecurityShellStatusView | null>(null);
  const [loading, setLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastEvent, setLastEvent] = useState<SecurityShellLockChangedEvent | null>(null);

  const refresh = useCallback(async () => {
    const api = shell();
    if (!api) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    try {
      const next = await api.status();
      setStatus(next);
      setError(null);
    } catch (err) {
      setError(errorText(err, "The security shell did not answer."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const api = shell();
    if (!api) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    void refresh();
    if (typeof api.onLockChanged !== "function") return;
    const off = api.onLockChanged((event) => {
      setLastEvent(event);
      void refresh();
    });
    return () => {
      if (typeof off === "function") off();
    };
  }, [refresh]);

  const markActivity = async () => {
    const api = shell();
    if (!api || typeof api.activity !== "function") return;
    try {
      await api.activity();
    } catch {
      /* Activity is a keepalive hint; a failure does not change the lock state. */
    }
  };

  const refreshAll = async () => {
    setLoading(true);
    await markActivity();
    await refresh();
  };

  if (unavailable) {
    return (
      <Card title="Security shell" icon={ShieldCheck}>
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          The security shell bridge is not available in this window.
        </p>
      </Card>
    );
  }

  return (
    <Card
      title="Security shell"
      icon={ShieldCheck}
      action={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void refreshAll()}
          disabled={loading}
          aria-label="Refresh security shell status"
        >
          <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
          Refresh
        </Button>
      }
    >
      {loading && !status ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground" role="status">
          Checking the security shell…
        </p>
      ) : status ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex h-[22px] items-center gap-1.5 rounded-[var(--shape-control)] border px-2 text-[length:var(--t-11)] font-medium",
                status.locked
                  ? "border-warning/25 bg-warning/10 text-warning"
                  : "border-success/25 bg-success/10 text-success",
              )}
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  status.locked ? "bg-warning" : "bg-success",
                )}
                aria-hidden
              />
              {status.locked ? "Locked" : "Unlocked"}
            </span>
            {status.lockedReason && (
              <span className="text-[length:var(--t-12)] text-muted-foreground">
                Reason: {status.lockedReason}
              </span>
            )}
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              Audit head #{status.auditHead}
            </span>
          </div>

          {status.services.length > 0 && (
            <ul className="grid gap-1 sm:grid-cols-2">
              {status.services.map((service) => (
                <li
                  key={service.name}
                  className="flex items-center justify-between gap-2 rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 px-2.5 py-1.5 text-[length:var(--t-12)]"
                >
                  <span className="truncate font-medium text-foreground">{service.name}</span>
                  <span className="shrink-0 text-[length:var(--t-11)] text-muted-foreground">
                    {service.unlocked ? "unlocked" : "locked"} · {service.lockCapability}
                  </span>
                </li>
              ))}
            </ul>
          )}

          {lastEvent && (
            <p className="text-[length:var(--t-11)] text-muted-foreground" role="status">
              Last lock change: {lastEvent.locked ? "locked" : "unlocked"}
              {lastEvent.reason ? ` (${lastEvent.reason})` : ""} at{" "}
              {new Date(lastEvent.at).toLocaleTimeString()}
            </p>
          )}

          {error && (
            <p role="alert" className="text-[length:var(--t-12)] text-destructive">
              {error}
            </p>
          )}

          <ViewTabs label="Security shell views" tabs={TABS} value={view} onChange={setView} />

          {view === "lock" && <LockControls status={status} onChange={refresh} />}
          {view === "vault" && <ShellVault />}
          {view === "boot" && <BootAudit />}
          {view === "manifest" && <IpcManifest />}
          {view === "tail" && <AuditTail />}
        </div>
      ) : (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error ?? "The security shell status is not available."}
        </p>
      )}
    </Card>
  );
}

/* ------- lock / unlock ------- */

function LockControls({
  status,
  onChange,
}: {
  status: SecurityShellStatusView;
  onChange: () => Promise<void>;
}) {
  const [passphrase, setPassphrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const unlock = async (event: FormEvent) => {
    event.preventDefault();
    const api = shell();
    if (!api) return;
    if (!passphrase) {
      setError("Enter the passphrase to unlock.");
      inputRef.current?.focus();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.unlock(passphrase);
      setPassphrase("");
      await onChange();
    } catch (err) {
      setError(errorText(err, "The shell stayed locked."));
    } finally {
      setBusy(false);
    }
  };

  const lock = async () => {
    const api = shell();
    if (!api) return;
    setBusy(true);
    setError(null);
    try {
      await api.lock("user");
      await onChange();
    } catch (err) {
      setError(errorText(err, "The shell did not lock."));
    } finally {
      setBusy(false);
    }
  };

  if (!status.locked) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 px-3 py-2.5">
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          The shell is unlocked. Lock it when you step away.
        </p>
        <Button variant="outline" size="sm" onClick={() => void lock()} disabled={busy}>
          <Lock className="size-3.5" strokeWidth={1.7} aria-hidden />
          {busy ? "Locking…" : "Lock now"}
        </Button>
        {error && (
          <p role="alert" className="w-full text-[length:var(--t-12)] text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={(event) => void unlock(event)} className="space-y-2">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[12rem] flex-1 space-y-1">
          <label
            htmlFor="security-shell-passphrase"
            className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
          >
            Passphrase
          </label>
          <Input
            ref={inputRef}
            id="security-shell-passphrase"
            type="password"
            autoComplete="off"
            value={passphrase}
            onChange={(event) => setPassphrase(event.target.value)}
            disabled={busy}
          />
        </div>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Unlocking…" : "Unlock"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}

/* ------- shell key/secret store ------- */

function ShellVault() {
  const [entries, setEntries] = useState<Array<{ key: string; updatedAt: string }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = shell();
    if (!api || typeof api.vaultList !== "function") {
      setError("The shell vault bridge is not available.");
      return;
    }
    try {
      const result = await api.vaultList();
      setEntries(result.entries);
      setError(null);
    } catch (err) {
      setError(errorText(err, "Could not read the shell vault."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const api = shell();
    if (!api) return;
    const key = keyName.trim();
    if (!key || !secret) {
      setError("Enter a name and a secret value.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const exists = await api.vaultHas(key);
      if (exists.has) {
        setError("That name is already saved. Delete it first to replace the value.");
        return;
      }
      await api.vaultSet(key, secret);
      setKeyName("");
      setSecret("");
      await load();
    } catch (err) {
      setError(errorText(err, "Could not save the secret."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const api = shell();
    const key = pendingDelete;
    if (!api || !key) return;
    setBusy(true);
    setError(null);
    try {
      await api.vaultDelete(key);
      setPendingDelete(null);
      await load();
    } catch (err) {
      setError(errorText(err, "Could not delete the secret."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <form onSubmit={(event) => void save(event)} className="flex flex-wrap items-end gap-2">
        <div className="min-w-[9rem] flex-1 space-y-1">
          <label
            htmlFor="shell-vault-key"
            className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
          >
            Name
          </label>
          <Input
            id="shell-vault-key"
            value={keyName}
            onChange={(event) => setKeyName(event.target.value)}
            disabled={busy}
          />
        </div>
        <div className="min-w-[9rem] flex-1 space-y-1">
          <label
            htmlFor="shell-vault-secret"
            className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
          >
            Secret value
          </label>
          <Input
            id="shell-vault-secret"
            type="password"
            autoComplete="off"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
            disabled={busy}
          />
        </div>
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? "Saving…" : "Save secret"}
        </Button>
      </form>

      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}

      {entries === null ? (
        !error && (
          <p className="text-[length:var(--t-12)] text-muted-foreground" role="status">
            Loading shell vault…
          </p>
        )
      ) : entries.length === 0 ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          No shell secrets saved yet.
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
          {entries.map((entry) => (
            <li key={entry.key} className="flex items-center justify-between gap-2 px-2.5 py-1.5">
              <span className="min-w-0">
                <span className="block truncate font-mono text-[length:var(--t-12)] text-foreground">
                  {entry.key}
                </span>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  Updated {new Date(entry.updatedAt).toLocaleString()}
                </span>
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPendingDelete(entry.key)}
                disabled={busy}
                aria-label={`Delete shell secret ${entry.key}`}
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog open={pendingDelete !== null} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this secret?</AlertDialogTitle>
            <AlertDialogDescription>
              The value stored under {pendingDelete ?? "this name"} is removed for good. This cannot
              be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void remove()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/* ------- boot audit ------- */

function BootAudit() {
  const [result, setResult] = useState<SecurityShellBootAuditView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    const api = shell();
    if (!api || typeof api.bootAudit !== "function") return;
    setBusy(true);
    setError(null);
    try {
      setResult(await api.bootAudit({}));
    } catch (err) {
      setError(errorText(err, "The boot audit did not run."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <p className="text-[length:var(--t-12)] text-muted-foreground">
        Checks the window and CSP defaults the main process reports.
      </p>
      <Button variant="outline" size="sm" onClick={() => void run()} disabled={busy}>
        {busy ? "Running…" : "Run boot audit"}
      </Button>
      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
      {result && (
        <div className="space-y-1.5">
          <p className="text-[length:var(--t-12)] font-medium text-foreground">
            {result.ok ? "Boot checks passed" : "Boot checks need attention"}
          </p>
          {result.findings.length === 0 ? (
            <p className="text-[length:var(--t-12)] text-muted-foreground">No findings.</p>
          ) : (
            <ul className="space-y-1">
              {result.findings.map((finding, index) => (
                <li
                  key={`${finding.code}-${index}`}
                  className="rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 px-2.5 py-1.5 text-[length:var(--t-12)]"
                >
                  <span
                    className={cn(
                      "mr-1.5 font-medium uppercase",
                      finding.severity === "error"
                        ? "text-destructive"
                        : finding.severity === "warn"
                          ? "text-warning"
                          : "text-muted-foreground",
                    )}
                  >
                    {finding.severity}
                  </span>
                  <span className="font-mono text-[length:var(--t-11)] text-foreground">
                    {finding.code}
                  </span>
                  <span className="block text-muted-foreground">{finding.detail}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/* ------- IPC manifest ------- */

function IpcManifest() {
  const [channels, setChannels] = useState<SecurityShellIpcManifestEntryView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const api = shell();
    if (!api || typeof api.ipcManifest !== "function") return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.ipcManifest();
      setChannels(result.channels);
    } catch (err) {
      setError(errorText(err, "Could not load the IPC manifest."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
        {busy ? "Loading…" : "Load IPC manifest"}
      </Button>
      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
      {channels !== null &&
        (channels.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            The shell reported no channels.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
            {channels.map((channel) => (
              <li key={channel.channel} className="space-y-0.5 px-2.5 py-1.5 text-[length:var(--t-12)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[length:var(--t-11)] text-foreground">
                    {channel.channel}
                  </span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {channel.direction}
                  </span>
                  {channel.requiresUnlock && (
                    <span className="rounded-[var(--shape-control)] border border-warning/25 bg-warning/10 px-1.5 text-[length:var(--t-11)] text-warning">
                      needs unlock
                    </span>
                  )}
                  {channel.ratePerMinute !== null && (
                    <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                      {channel.ratePerMinute}/min
                    </span>
                  )}
                </div>
                <p className="text-[length:var(--t-11)] text-muted-foreground">{channel.description}</p>
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

/* ------- audit tail ------- */

function AuditTail() {
  const [events, setEvents] = useState<SecurityShellAuditEventView[] | null>(null);
  const [head, setHead] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    const api = shell();
    if (!api || typeof api.auditTail !== "function") return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.auditTail({ limit: 20 });
      setEvents(result.events);
      setHead(result.head);
    } catch (err) {
      setError(errorText(err, "Could not load the audit tail."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={busy}>
          {busy ? "Loading…" : "Load audit tail"}
        </Button>
        {head !== null && (
          <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
            Head #{head}
          </span>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}
      {events !== null &&
        (events.length === 0 ? (
          <p className="text-[length:var(--t-12)] text-muted-foreground">
            The shell audit log has no events yet.
          </p>
        ) : (
          <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
            {events.map((event) => (
              <li key={event.seq} className="px-2.5 py-1.5 text-[length:var(--t-12)]">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-[length:var(--t-11)] tabular-nums text-muted-foreground">
                    #{event.seq}
                  </span>
                  <span className="font-medium text-foreground">{event.type}</span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {new Date(event.at).toLocaleString()}
                  </span>
                </div>
                {(event.detail || event.reason) && (
                  <p className="text-[length:var(--t-11)] text-muted-foreground">
                    {[event.detail, event.reason].filter(Boolean).join(" · ")}
                  </p>
                )}
              </li>
            ))}
          </ul>
        ))}
    </div>
  );
}

/* ------- shared card shell ------- */

function Card({
  title,
  icon: Icon,
  action,
  children,
}: {
  title: string;
  icon: typeof ShieldCheck;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      aria-label={title}
      className="rounded-xl border border-border bg-card p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-[length:var(--t-13)] font-semibold text-foreground">
          <Icon className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}
