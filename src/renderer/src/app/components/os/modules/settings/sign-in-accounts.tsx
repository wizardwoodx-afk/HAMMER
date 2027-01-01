"use client";

/* ============================================================================
   SETTINGS - SIGN-IN ACCOUNTS - the personal sign-ins the desktop app keeps
   ----------------------------------------------------------------------------
   Reads and writes the main process's secure auth manager through the
   desktop bridge. A connected account stores its token sealed on this
   machine; the raw token never comes back to this window. When the bridge
   lacks the auth calls, or the OS keychain is unavailable, the panel says so
   instead of offering a control that cannot save.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type { AuthConnectInput, AuthProviderInfo, AuthState } from "@shared/types";
import { EmptyState, timeAgo } from "@/components/os/primitives";
import { KeyRound, ShieldCheck } from "@/components/ui/icons";
import {
  ConfirmDialog,
  FieldLabel,
  GhostButton,
  InfoChip,
  PanelCard,
  PrimaryButton,
  TextInput,
} from "./shared";

const said = (error: unknown, fallback: string): string =>
  (error instanceof Error ? error.message : fallback).replace(
    /^Error invoking remote method '[^']*':\s*(Error:\s*)?/i,
    "",
  );

type AuthApi = {
  authStatus: () => Promise<AuthState>;
  authConnect: (input: AuthConnectInput) => Promise<AuthState>;
  authDisconnect: (providerId: string) => Promise<AuthState>;
};

function authApi(): AuthApi | undefined {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse as Partial<AuthApi> | undefined;
  if (
    typeof api?.authStatus !== "function" ||
    typeof api?.authConnect !== "function" ||
    typeof api?.authDisconnect !== "function"
  ) {
    return undefined;
  }
  return api as AuthApi;
}

export function SignInAccountsPanel() {
  const [state, setState] = useState<AuthState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    const api = authApi();
    if (!api) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const next = await api.authStatus();
      if (!alive.current) return;
      setState(next);
      setFailed(null);
      setUnavailable(false);
    } catch (error) {
      if (alive.current) setFailed(said(error, "The sign-in accounts could not be read."));
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);

  const disconnect = async (provider: AuthProviderInfo) => {
    const api = authApi();
    if (!api) return;
    setBusy(`disconnect:${provider.id}`);
    try {
      const next = await api.authDisconnect(provider.id);
      if (!alive.current) return;
      setState(next);
      toast(`${provider.name} disconnected`);
    } catch (error) {
      toast.error(`${provider.name} is still connected`, {
        description: said(error, "Try again in a moment."),
      });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const connect = async (provider: AuthProviderInfo, input: Omit<AuthConnectInput, "providerId">) => {
    const api = authApi();
    if (!api) throw new Error("This window cannot reach the sign-in accounts.");
    const next = await api.authConnect({ providerId: provider.id, ...input });
    if (alive.current) {
      setState(next);
      setOpenId(null);
      toast.success(`${provider.name} connected`);
    }
    return next;
  };

  const providers = state?.providers ?? [];
  const ready = Boolean(state?.enabled && state.encryptionAvailable);
  const busyNow = busy !== null;

  return (
    <PanelCard
      title="Sign-in accounts"
      description="Personal accounts the app can verify through a provider. Tokens stay sealed on this computer and are never shown again after they are saved."
    >
      {loading && !state ? (
        <EmptyState
          icon={KeyRound}
          title="Reading sign-in accounts..."
          className="py-8"
        />
      ) : unavailable ? (
        <EmptyState
          icon={KeyRound}
          title="Sign-in accounts unavailable"
          description="This window cannot reach the sign-in accounts."
          className="py-8"
        />
      ) : failed && !state ? (
        <div role="alert" className="rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-3">
          <p className="text-[length:var(--t-12)] leading-relaxed text-destructive">{failed}</p>
          <GhostButton className="mt-2.5" onClick={() => void load()}>
            Try again
          </GhostButton>
        </div>
      ) : state && !state.enabled ? (
        <EmptyState
          icon={KeyRound}
          title="Sign-in is not available in this build"
          description="The desktop app did not enable the sign-in providers."
          className="py-8"
        />
      ) : (
        <>
          {failed && (
            <p role="alert" className="mb-3 text-[length:var(--t-12)] leading-relaxed text-destructive">
              {failed}
            </p>
          )}
          {state && !state.encryptionAvailable && (
            <p
              role="alert"
              className="mb-3 rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2 text-[length:var(--t-12)] leading-relaxed text-destructive"
            >
              Secure storage is unavailable, so sign-ins cannot be saved. Unlock the system keychain and
              open this page again.
            </p>
          )}
          <ul className="divide-y divide-border">
            {providers.map((provider) => {
              const open = openId === provider.id;
              return (
                <li key={provider.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="text-[length:var(--t-13)] font-medium text-foreground">
                          {provider.name}
                        </p>
                        {provider.connected && (
                          <InfoChip>
                            <ShieldCheck className="size-3" strokeWidth={1.8} aria-hidden />
                            connected
                          </InfoChip>
                        )}
                        {provider.clientIdConfigured && !provider.connected && (
                          <InfoChip>client id saved</InfoChip>
                        )}
                      </div>
                      <p className="mt-0.5 max-w-xl text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                        {provider.description}
                      </p>
                      {provider.connected && (
                        <p className="mt-1 text-[length:var(--t-11)] text-muted-foreground">
                          {[provider.username, provider.email].filter(Boolean).join(" - ")}
                          {provider.lastAuthenticated
                            ? ` - signed in ${timeAgo(provider.lastAuthenticated)}`
                            : ""}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {provider.connected ? (
                        <ConfirmDialog
                          trigger={
                            <GhostButton
                              tone="danger"
                              className="h-8 px-3 text-[length:var(--t-12)]"
                              disabled={busyNow}
                            >
                              Disconnect
                            </GhostButton>
                          }
                          title={`Disconnect ${provider.name}?`}
                          description="Its sealed token is deleted from this computer. You can connect it again later."
                          confirmLabel="Disconnect account"
                          onConfirm={() => void disconnect(provider)}
                        />
                      ) : (
                        <GhostButton
                          disabled={!ready || busyNow}
                          aria-expanded={open}
                          className="h-8 px-3 text-[length:var(--t-12)]"
                          onClick={() => setOpenId(open ? null : provider.id)}
                        >
                          {open ? "Cancel" : "Connect"}
                        </GhostButton>
                      )}
                    </div>
                  </div>
                  {open && !provider.connected && (
                    <ConnectForm
                      provider={provider}
                      onCancel={() => setOpenId(null)}
                      onConnect={(input) => connect(provider, input)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
          {providers.length === 0 && (
            <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
              No sign-in providers are available in this build.
            </p>
          )}
        </>
      )}
    </PanelCard>
  );
}

function ConnectForm({
  provider,
  onConnect,
  onCancel,
}: {
  provider: AuthProviderInfo;
  onConnect: (input: Omit<AuthConnectInput, "providerId">) => Promise<AuthState>;
  onCancel: () => void;
}) {
  const [token, setToken] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const fieldId = (name: string) => `auth-${provider.id}-${name}`;
  const canSubmit = Boolean(token.trim() || clientId.trim() || provider.clientIdConfigured);

  const submit = async () => {
    if (!canSubmit || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await onConnect({
        ...(token.trim() ? { manualToken: token.trim() } : {}),
        ...(clientId.trim() ? { clientId: clientId.trim() } : {}),
        ...(clientSecret.trim() ? { clientSecret: clientSecret.trim() } : {}),
      });
    } catch (error) {
      setProblem(said(error, "The account could not be connected."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="mt-3 rounded-xl border border-border bg-secondary/30 px-3.5 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
        Paste a personal access token to check it with {provider.name}. Or add an OAuth client ID and
        finish signing in through your browser.
      </p>
      <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FieldLabel htmlFor={fieldId("token")}>Access token</FieldLabel>
          <TextInput
            id={fieldId("token")}
            type="password"
            mono
            value={token}
            onChange={(event) => setToken(event.target.value)}
            placeholder="Paste a personal access token"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div>
          <FieldLabel htmlFor={fieldId("client-id")} hint="optional">
            OAuth client ID
          </FieldLabel>
          <TextInput
            id={fieldId("client-id")}
            mono
            value={clientId}
            onChange={(event) => setClientId(event.target.value)}
            placeholder={provider.clientIdConfigured ? "Using the saved client ID" : "Client ID"}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <div>
          <FieldLabel htmlFor={fieldId("client-secret")} hint="optional">
            OAuth client secret
          </FieldLabel>
          <TextInput
            id={fieldId("client-secret")}
            type="password"
            mono
            value={clientSecret}
            onChange={(event) => setClientSecret(event.target.value)}
            placeholder="Client secret"
            autoComplete="off"
            spellCheck={false}
          />
        </div>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-[length:var(--t-12)] leading-relaxed text-destructive">
          {problem}
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        <GhostButton type="button" className="h-8 px-3 text-[length:var(--t-12)]" onClick={onCancel}>
          Cancel
        </GhostButton>
        <PrimaryButton
          spinning={busy}
          disabled={busy || !canSubmit}
          className="h-8"
          onClick={() => void submit()}
        >
          {token.trim() ? "Connect with token" : "Sign in in browser"}
        </PrimaryButton>
      </div>
    </form>
  );
}
