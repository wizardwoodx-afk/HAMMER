"use client";

/* Connected apps. What is connected comes first, then everything that could
   be. One key from Composio opens all of them; signing in to each app happens
   in the person's own browser, and this page waits for it to be done. */

import { AppLogo } from "@/components/ui/app-logos";
import { useSelfImpulse } from "@/lib/stores/os-store";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import type { ConnectorsState, ConnectorsToolkitInfo } from "@shared/types";
import { Search } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { PageBody, PageHeader, PageScroll } from "@/components/os/primitives";
import "./apps.css";

const KEY_PAGE = "https://app.composio.dev";
const WAIT_MS = 3 * 60_000;
const SHOWN = 60;

const said = (error: unknown, fallback: string): string =>
  (error instanceof Error ? error.message : fallback).replace(/^Error invoking remote method '[^']*':\s*(Error:\s*)?/i, "");

export function ConnectorsModule() {
  const api = window.selfimpulse;
  const [state, setState] = useState<ConnectorsState | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<{ slug: string; since: number } | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const alive = useRef(true);

  /* sent here for one app (from search or a plug-in): show that one */
  const wanted = useSelfImpulse((s) => s.activeConnectorId);
  const setWanted = useSelfImpulse((s) => s.setActiveConnectorId);
  useEffect(() => {
    if (!wanted || !state) return;
    const app = state.toolkits.find((item) => wanted === item.slug || wanted.endsWith(`-${item.slug}`) || wanted.endsWith(`:${item.slug}`));
    if (app) setQuery(app.name);
    setWanted(null);
  }, [wanted, state, setWanted]);

  const load = useCallback(
    async (fresh: boolean): Promise<ConnectorsState | null> => {
      if (!api?.connectorsState) {
        setFailed("This window cannot reach the app's connections.");
        return null;
      }
      try {
        const next = await api.connectorsState(fresh);
        if (!alive.current) return null;
        setState(next);
        setFailed(null);
        return next;
      } catch (error) {
        if (alive.current) setFailed(said(error, "The list of apps could not be read."));
        return null;
      }
    },
    [api],
  );

  useEffect(() => {
    alive.current = true;
    void load(false);
    return () => {
      alive.current = false;
    };
  }, [load]);

  /* the sign-in happens in another window: look every few seconds until it is
     done, and stop asking after a while */
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setInterval(() => {
      void load(true).then((next) => {
        const app = next?.toolkits.find((item) => item.slug === waiting.slug);
        if (app?.connected) {
          setWaiting(null);
          toast.success(`${app.name} is connected`);
        } else if (Date.now() - waiting.since > WAIT_MS) {
          setWaiting(null);
        }
      });
    }, 4_000);
    return () => window.clearInterval(timer);
  }, [waiting, load]);

  const act = async (id: string, work: () => Promise<ConnectorsState | void>, fallback: string) => {
    setBusy(id);
    try {
      const next = await work();
      if (next && alive.current) setState(next);
    } catch (error) {
      toast.error(fallback, { description: said(error, "Try again in a moment.") });
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const connect = (app: ConnectorsToolkitInfo) =>
    act(
      app.slug,
      async () => {
        await api?.connectConnectors(app.slug);
        setWaiting({ slug: app.slug, since: Date.now() });
      },
      `${app.name} could not be connected`,
    );

  const allow = (app: ConnectorsToolkitInfo, on: boolean) => {
    const others = (state?.toolkits ?? []).filter((item) => item.enabled && item.slug !== app.slug).map((item) => item.slug);
    return act(app.slug, async () => api?.saveConnectors({ toolkits: on ? [...others, app.slug] : others }), "That did not save");
  };

  const disconnect = (app: ConnectorsToolkitInfo) => {
    if (leaving !== app.slug) {
      setLeaving(app.slug);
      return;
    }
    setLeaving(null);
    void act(app.slug, async () => api?.disconnectConnectors(app.slug), `${app.name} is still connected`);
  };

  const all = useMemo(() => state?.toolkits ?? [], [state]);
  const connected = all.filter((app) => app.connected || app.connectionStatus === "error");
  const found = useMemo(() => {
    const words = query.trim().toLowerCase();
    return all.filter(
      (app) =>
        !app.connected &&
        app.connectionStatus !== "error" &&
        app.connectable &&
        (!words || `${app.name} ${app.slug} ${app.description} ${app.categories.join(" ")}`.toLowerCase().includes(words)),
    );
  }, [all, query]);
  const ready = Boolean(state?.configured);

  return (
    <PageScroll>
      <PageBody>
        <PageHeader
          title="Connected apps"
          subtitle="Your agents can look in these for you. They ask before they send, change or delete anything."
          actions={
            ready ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => setEditingKey((on) => !on)} aria-expanded={editingKey}>
                Change key
              </Button>
            ) : undefined
          }
        />

        {failed && (
          <div role="alert" className="si-apps-note" data-tone="look">
            <p>{failed}</p>
            <Button type="button" variant="outline" size="sm" onClick={() => void load(true)}>
              Try again
            </Button>
          </div>
        )}
        {state?.error && (
          <p role="alert" className="si-apps-note" data-tone="look">
            Composio said: {state.error}
          </p>
        )}

        {state && (!ready || editingKey) && (
          <KeyForm
            replacing={ready}
            onSaved={(next) => {
              setState(next);
              setEditingKey(false);
            }}
          />
        )}

        {connected.length > 0 && (
          <section className="mt-8" aria-label="Connected">
            <h2 className="si-apps-title">Connected</h2>
            <ul className="si-apps-list">
              {connected.map((app) => (
                <li key={app.slug} className="si-app">
                  <Mark app={app} />
                  <div className="min-w-0 flex-1">
                    <p className="si-app-name">{app.name}</p>
                    <p className="si-app-about" data-tone={app.connected ? undefined : "look"}>
                      {app.connected ? (app.enabled ? "Agents can use it" : "Connected, but switched off for agents") : "The sign-in has run out. Connect it again."}
                    </p>
                  </div>
                  {app.connected ? (
                    <>
                      <button type="button" className="si-app-leave" disabled={busy === app.slug} onClick={() => disconnect(app)} onBlur={() => setLeaving(null)}>
                        {leaving === app.slug ? "Press again to disconnect" : "Disconnect"}
                      </button>
                      <Switch
                        checked={app.enabled}
                        disabled={busy === app.slug}
                        onCheckedChange={(on) => void allow(app, on)}
                        aria-label={`Let agents use ${app.name}`}
                      />
                    </>
                  ) : (
                    <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={() => void connect(app)}>
                      Connect again
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {state && (
          <section className="mt-8" aria-label="Apps to connect">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="si-apps-title">{connected.length > 0 ? "Connect another" : "Apps you can connect"}</h2>
              <label className="si-apps-search">
                <Search className="size-3.5" strokeWidth={1.8} aria-hidden />
                <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find an app" aria-label="Find an app" />
              </label>
            </div>
            <ul className="si-apps-list" data-columns>
              {found.slice(0, SHOWN).map((app) => {
                const mine = waiting?.slug === app.slug;
                return (
                  <li key={app.slug} className="si-app">
                    <Mark app={app} />
                    <div className="min-w-0 flex-1">
                      <p className="si-app-name">{app.name}</p>
                      <p className="si-app-about">{mine ? "Finish signing in in your browser" : app.description}</p>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={!ready || busy !== null || mine}
                      title={ready ? undefined : "Add your key first"}
                      onClick={() => void connect(app)}
                    >
                      {mine ? "Waiting" : "Connect"}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {found.length === 0 && <p className="si-apps-none">No app by that name.</p>}
            {found.length > SHOWN && <p className="si-apps-none">{found.length - SHOWN} more. Type a name to find one.</p>}
          </section>
        )}
      </PageBody>
    </PageScroll>
  );
}

function Mark({ app }: { app: ConnectorsToolkitInfo }) {
  return <AppLogo name={app.name} className="size-[34px]" />;
}

function KeyForm({ replacing, onSaved }: { replacing: boolean; onSaved: (state: ConnectorsState) => void }) {
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const api = window.selfimpulse;

  const save = async () => {
    if (!key.trim() || !api) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = await api.saveConnectors({ apiKey: key.trim(), enabled: true });
      if (next.error) {
        setProblem(next.error);
        return;
      }
      onSaved(next);
    } catch (error) {
      setProblem(said(error, "The key could not be saved."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="si-apps-key"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="si-app-name">{replacing ? "Use a different key" : "Add your Composio key once"}</p>
      <p className="si-app-about">
        Composio is the service that signs in to these apps. The key stays on this computer. What an agent reads or sends in an app passes through
        Composio's servers.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Input
          type="password"
          value={key}
          onChange={(event) => setKey(event.target.value)}
          placeholder="Paste the key"
          aria-label="Composio key"
          autoComplete="off"
          spellCheck={false}
          className="h-9 min-w-[220px] flex-1"
        />
        <Button type="submit" size="sm" className="h-9" disabled={busy || !key.trim()}>
          {busy ? "Checking" : "Save key"}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => void api?.openExternal?.(KEY_PAGE)}>
          Get a key
        </Button>
      </div>
      {problem && (
        <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
          {problem}
        </p>
      )}
    </form>
  );
}

export default ConnectorsModule;
