"use client";

/* ============================================================================
   SECURITY - Credential vault
   ----------------------------------------------------------------------------
   Saved logins and API keys through the vault bridge. The backend only ever
   returns summaries, and the add forms clear their secret fields right after
   a save, so no secret is displayed, held in a list, or echoed back.
   ========================================================================= */

import { useCallback, useEffect, useState, type FormEvent } from "react";
import type { SelfImpulseApi } from "@shared/types";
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
import { KeyRound } from "@/components/ui/icons";
import { ViewTabs } from "@/components/os/primitives/view-tabs";
import { cn } from "@/lib/utils";

type VaultApi = Pick<
  SelfImpulseApi,
  | "vaultListLogins"
  | "vaultSaveLogin"
  | "vaultDeleteLogin"
  | "vaultListApiKeys"
  | "vaultSaveApiKey"
  | "vaultDeleteApiKey"
>;

function vault(): VaultApi | undefined {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse as Partial<VaultApi> | undefined;
  if (
    !api ||
    typeof api.vaultListLogins !== "function" ||
    typeof api.vaultListApiKeys !== "function"
  ) {
    return undefined;
  }
  return api as VaultApi;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

type LoginSummary = Awaited<ReturnType<VaultApi["vaultListLogins"]>>[number];
type ApiKeySummary = Awaited<ReturnType<VaultApi["vaultListApiKeys"]>>[number];
type VaultView = "logins" | "apikeys";

const TABS = [
  { id: "logins", label: "Logins" },
  { id: "apikeys", label: "API keys" },
] as const;

export function VaultPanel() {
  const [view, setView] = useState<VaultView>("logins");

  if (!vault()) {
    return (
      <div className="rounded-xl border border-border bg-card p-4">
        <h3 className="inline-flex items-center gap-2 text-[length:var(--t-13)] font-semibold text-foreground">
          <KeyRound className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          No service keys here
        </h3>
        <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">
          The credential vault bridge is not available in this window.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <ViewTabs label="Credential vault views" tabs={TABS} value={view} onChange={setView} />
      {view === "logins" ? <LoginList /> : <ApiKeyList />}
    </div>
  );
}

/* ------- logins ------- */

function LoginList() {
  const [items, setItems] = useState<LoginSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [website, setWebsite] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [notes, setNotes] = useState("");
  const [pendingDelete, setPendingDelete] = useState<LoginSummary | null>(null);

  const load = useCallback(async () => {
    const api = vault();
    if (!api) return;
    try {
      setItems(await api.vaultListLogins());
      setError(null);
    } catch (err) {
      setError(errorText(err, "Could not read saved logins."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const api = vault();
    if (!api) return;
    if (!website.trim() || !password) {
      setError("Enter the website and password.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.vaultSaveLogin({
        website: website.trim(),
        username: username.trim(),
        password,
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setWebsite("");
      setUsername("");
      setPassword("");
      setNotes("");
      setAdding(false);
      await load();
    } catch (err) {
      setError(errorText(err, "Could not save the login."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const api = vault();
    const target = pendingDelete;
    if (!api || !target) return;
    setBusy(true);
    setError(null);
    try {
      await api.vaultDeleteLogin(target.id);
      setPendingDelete(null);
      await load();
    } catch (err) {
      setError(errorText(err, "Could not delete the login."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Saved logins" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">
          Saved logins
          {items && (
            <span className="ml-2 text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
              {items.length}
            </span>
          )}
        </h3>
        <Button variant="outline" size="sm" onClick={() => setAdding((v) => !v)} disabled={busy}>
          {adding ? "Close" : "Add login"}
        </Button>
      </div>

      {adding && (
        <form onSubmit={(event) => void save(event)} className="mb-3 space-y-2 rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field id="vault-login-website" label="Website" value={website} onChange={setWebsite} disabled={busy} placeholder="example.com" />
            <Field id="vault-login-username" label="Username" value={username} onChange={setUsername} disabled={busy} autoComplete="off" />
            <Field id="vault-login-password" label="Password" type="password" value={password} onChange={setPassword} disabled={busy} autoComplete="new-password" />
            <Field id="vault-login-notes" label="Notes (optional)" value={notes} onChange={setNotes} disabled={busy} />
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Saving…" : "Save login"}
          </Button>
        </form>
      )}

      {error && (
        <p role="alert" className="mb-2 text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}

      {items === null ? (
        !error && (
          <p className="text-[length:var(--t-12)] text-muted-foreground" role="status">
            Loading saved logins…
          </p>
        )
      ) : items.length === 0 ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          No logins saved in the vault yet.
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2">
              <div className="min-w-0">
                <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                  {item.website}
                </p>
                <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
                  {item.username || "No username"} · password saved · updated{" "}
                  {new Date(item.updatedAt).toLocaleDateString()}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPendingDelete(item)}
                aria-label={`Delete login for ${item.website}`}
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
            <AlertDialogTitle>Delete this login?</AlertDialogTitle>
            <AlertDialogDescription>
              The saved login for {pendingDelete?.website ?? "this site"} is removed for good. This
              cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void remove()}
            >
              Delete login
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/* ------- API keys ------- */

function ApiKeyList() {
  const [items, setItems] = useState<ApiKeySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [provider, setProvider] = useState("");
  const [label, setLabel] = useState("");
  const [secret, setSecret] = useState("");
  const [pendingDelete, setPendingDelete] = useState<ApiKeySummary | null>(null);

  const load = useCallback(async () => {
    const api = vault();
    if (!api) return;
    try {
      setItems(await api.vaultListApiKeys());
      setError(null);
    } catch (err) {
      setError(errorText(err, "Could not read saved API keys."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    const api = vault();
    if (!api) return;
    if (!provider.trim() || !secret) {
      setError("Enter the provider and the key value.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.vaultSaveApiKey({
        provider: provider.trim(),
        key: secret,
        ...(label.trim() ? { label: label.trim() } : {}),
      });
      setProvider("");
      setLabel("");
      setSecret("");
      setAdding(false);
      await load();
    } catch (err) {
      setError(errorText(err, "Could not save the API key."));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const api = vault();
    const target = pendingDelete;
    if (!api || !target) return;
    setBusy(true);
    setError(null);
    try {
      await api.vaultDeleteApiKey(target.id);
      setPendingDelete(null);
      await load();
    } catch (err) {
      setError(errorText(err, "Could not delete the API key."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section aria-label="Saved API keys" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[length:var(--t-13)] font-semibold text-foreground">
          Saved API keys
          {items && (
            <span className="ml-2 text-[length:var(--t-11)] font-normal tabular-nums text-muted-foreground">
              {items.length}
            </span>
          )}
        </h3>
        <Button variant="outline" size="sm" onClick={() => setAdding((v) => !v)} disabled={busy}>
          {adding ? "Close" : "Add API key"}
        </Button>
      </div>

      {adding && (
        <form onSubmit={(event) => void save(event)} className="mb-3 space-y-2 rounded-[var(--shape-control)] border border-border/70 bg-secondary/30 p-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <Field id="vault-key-provider" label="Provider" value={provider} onChange={setProvider} disabled={busy} placeholder="openai" />
            <Field id="vault-key-label" label="Label (optional)" value={label} onChange={setLabel} disabled={busy} />
            <div className="sm:col-span-2">
              <Field id="vault-key-secret" label="Key" type="password" value={secret} onChange={setSecret} disabled={busy} autoComplete="off" />
            </div>
          </div>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? "Saving…" : "Save API key"}
          </Button>
        </form>
      )}

      {error && (
        <p role="alert" className="mb-2 text-[length:var(--t-12)] text-destructive">
          {error}
        </p>
      )}

      {items === null ? (
        !error && (
          <p className="text-[length:var(--t-12)] text-muted-foreground" role="status">
            Loading saved API keys…
          </p>
        )
      ) : items.length === 0 ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          No API keys saved in the vault yet.
        </p>
      ) : (
        <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2">
              <div className="min-w-0">
                <p className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                  {item.provider}
                  {item.label ? <span className="font-normal text-muted-foreground"> · {item.label}</span> : null}
                </p>
                <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                  {item.keyPreview || "no preview"} · updated{" "}
                  {new Date(item.updatedAt).toLocaleDateString()}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setPendingDelete(item)}
                aria-label={`Delete API key for ${item.provider}`}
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
            <AlertDialogTitle>Delete this API key?</AlertDialogTitle>
            <AlertDialogDescription>
              The saved key for {pendingDelete?.provider ?? "this provider"} is removed for good.
              This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => void remove()}
            >
              Delete API key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

/* ------- one labelled input ------- */

function Field({
  id,
  label,
  value,
  onChange,
  disabled,
  type = "text",
  placeholder,
  autoComplete = "off",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  type?: string;
  placeholder?: string;
  autoComplete?: string;
}) {
  return (
    <div className={cn("space-y-1")}>
      <label
        htmlFor={id}
        className="block text-[length:var(--t-11)] font-medium text-muted-foreground"
      >
        {label}
      </label>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        placeholder={placeholder}
        autoComplete={autoComplete}
      />
    </div>
  );
}
