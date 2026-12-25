"use client";

/* ============================================================================
   AUTOMATIONS · Trigger runtime
   ----------------------------------------------------------------------------
   The company manifest's trigger engine: whether it is initialized and
   configured, where the manifest lives, its loaded revision, and the last
   init error. Reloading re-reads the manifest through the real bridge, and
   the test event goes through the same admission path as a live delivery.
   Nothing here invents a trigger or a result.
   ========================================================================= */

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "@/lib/orbit-toast";
import { InlineActivity } from "@/components/loaders";
import { RefreshCw, Send, Zap } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface TriggerRuntimeStatusView {
  initialized: boolean;
  configured: boolean;
  directory: string;
  manifestFile: string;
  revision: number | null;
  error: string | null;
}

type DispatchResult =
  | { admitted: true; triggerId: string; eventId: string; fingerprint: string; queuedAt: string }
  | { admitted: false; triggerId: string; reason: string; detail: string };

const FIELD_CLASS =
  "h-9 w-full rounded-[var(--shape-control)] border border-border bg-background/60 px-3 text-[length:var(--t-13)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring/40";

const LABEL_CLASS = "mb-1 block text-[length:var(--t-11)] font-medium text-foreground/80";

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function isStatus(value: unknown): value is TriggerRuntimeStatusView {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as TriggerRuntimeStatusView).initialized === "boolean" &&
    typeof (value as TriggerRuntimeStatusView).configured === "boolean"
  );
}

function isDispatchResult(value: unknown): value is DispatchResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.admitted === "boolean" && typeof record.triggerId === "string";
}

function queuedWords(value: string): string {
  const at = new Date(value);
  if (Number.isNaN(at.getTime())) return value;
  return at.toLocaleString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export function TriggerRuntimePanel() {
  const [status, setStatus] = useState<TriggerRuntimeStatusView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [triggerId, setTriggerId] = useState("");
  const [dispatching, setDispatching] = useState(false);
  const [dispatchError, setDispatchError] = useState<string | null>(null);
  const [dispatchResult, setDispatchResult] = useState<DispatchResult | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    const bridge = window.selfimpulse?.triggers;
    if (!bridge || typeof bridge.status !== "function") {
      setUnavailable(true);
      setStatus(null);
      setLoadError(null);
      return;
    }
    setUnavailable(false);
    setLoadError(null);
    try {
      const next = await bridge.status();
      if (!mounted.current) return;
      if (isStatus(next)) {
        setStatus(next);
      } else {
        setStatus(null);
        setLoadError("The trigger runtime returned an unexpected status.");
      }
    } catch (err) {
      if (!mounted.current) return;
      setStatus(null);
      setLoadError(messageOf(err, "The trigger runtime did not answer."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reload = async () => {
    const bridge = window.selfimpulse?.triggers;
    if (!bridge || typeof bridge.reload !== "function") {
      setUnavailable(true);
      return;
    }
    setReloading(true);
    setLoadError(null);
    try {
      const next = await bridge.reload();
      if (!mounted.current) return;
      if (isStatus(next)) {
        setStatus(next);
        if (next.error) {
          toast.error("Manifest reload reported an error", { description: next.error });
        } else {
          toast.success("Trigger manifest reloaded", {
            description: next.revision !== null ? `Revision ${next.revision}.` : "No revision loaded.",
          });
        }
      } else {
        setLoadError("The trigger runtime returned an unexpected status.");
      }
    } catch (err) {
      const message = messageOf(err, "the trigger runtime did not answer");
      if (mounted.current) setLoadError(message);
      toast.error("Could not reload the trigger manifest", { description: message });
    } finally {
      if (mounted.current) setReloading(false);
    }
  };

  const dispatch = async () => {
    const cleanId = triggerId.trim();
    if (!cleanId) {
      setDispatchError("Enter the trigger id from the manifest.");
      setDispatchResult(null);
      return;
    }
    const bridge = window.selfimpulse?.triggers;
    if (!bridge || typeof bridge.dispatchEvent !== "function") {
      setUnavailable(true);
      return;
    }
    setDispatching(true);
    setDispatchError(null);
    setDispatchResult(null);
    try {
      const result = await bridge.dispatchEvent({ triggerId: cleanId });
      if (!mounted.current) return;
      if (isDispatchResult(result)) {
        setDispatchResult(result);
        if (result.admitted) {
          toast.success("Test event admitted");
        } else {
          toast.warning("Test event refused", { description: result.detail || result.reason });
        }
      } else {
        setDispatchError("The trigger runtime returned an unexpected admission result.");
      }
    } catch (err) {
      const message = messageOf(err, "the trigger runtime did not answer");
      if (mounted.current) setDispatchError(message);
    } finally {
      if (mounted.current) setDispatching(false);
    }
  };

  return (
    <section aria-labelledby="trigger-runtime" className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 id="trigger-runtime" className="font-serif text-[length:var(--t-18)] text-foreground">
            Trigger runtime
          </h2>
          <p className="mt-0.5 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
            Watches the company manifest for triggers and admits matching events into the queue.
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => void reload()}
          disabled={unavailable || reloading}
        >
          <RefreshCw className={cn("size-3.5", reloading && "animate-spin")} aria-hidden />
          {reloading ? "Reloading" : "Reload manifest"}
        </Button>
      </div>

      <div className="mt-4 rounded-xl border border-border bg-card">
        {unavailable ? (
          <p className="px-4 py-3 text-[length:var(--t-13)] text-muted-foreground">
            The trigger runtime is unavailable in this window.
          </p>
        ) : loadError ? (
          <div
            role="alert"
            className="m-3 flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
          >
            <span className="text-[length:var(--t-12)] font-medium text-destructive">unavailable</span>
            <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
              Could not read the trigger runtime: {loadError}
            </span>
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : status === null ? (
          <div className="px-4 py-3">
            <InlineActivity label="Reading trigger runtime" />
          </div>
        ) : (
          <>
            <dl className="grid gap-x-6 gap-y-3 px-4 py-4 sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-[length:var(--t-11)] font-medium text-foreground/80">State</dt>
                <dd className="mt-1 flex flex-wrap items-center gap-1.5">
                  <StatePill on={status.initialized} labels={["Initialized", "Not initialized"]} />
                  <StatePill
                    on={status.configured}
                    labels={["Configured", "Not configured"]}
                    tone={status.configured ? "success" : "warning"}
                  />
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-[length:var(--t-11)] font-medium text-foreground/80">Revision</dt>
                <dd className="mt-1 font-mono text-[length:var(--t-13)] tabular-nums text-foreground">
                  {status.revision !== null ? status.revision : "No manifest loaded"}
                </dd>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <dt className="text-[length:var(--t-11)] font-medium text-foreground/80">Manifest file</dt>
                <dd className="mt-1 break-all font-mono text-[length:var(--t-12)] text-foreground/90">
                  {status.manifestFile || "Not reported"}
                </dd>
                {status.directory && (
                  <dd className="mt-0.5 break-all font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {status.directory}
                  </dd>
                )}
              </div>
            </dl>

            {status.error && (
              <div
                role="alert"
                className="mx-4 mb-4 flex flex-wrap items-start gap-2 rounded-xl border border-warning/30 bg-warning/5 px-3.5 py-2.5"
              >
                <span className="text-[length:var(--t-12)] font-medium text-warning">manifest error</span>
                <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-foreground/90">
                  {status.error}
                </span>
              </div>
            )}

            <form
              aria-label="Send a test event"
              className="border-t border-border/60 px-4 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                void dispatch();
              }}
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-52 flex-1">
                  <label htmlFor="trigger-test-id" className={LABEL_CLASS}>
                    Trigger id
                  </label>
                  <input
                    id="trigger-test-id"
                    value={triggerId}
                    onChange={(event) => setTriggerId(event.target.value)}
                    placeholder="invoice.received"
                    spellCheck={false}
                    className={cn(FIELD_CLASS, "font-mono")}
                  />
                </div>
                <Button size="sm" type="submit" variant="outline" disabled={dispatching || !triggerId.trim()}>
                  <Send className="size-3.5" aria-hidden />
                  {dispatching ? "Sending" : "Send test event"}
                </Button>
              </div>
              <p className="mt-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                An app event runs through the same manifest, filter, dedupe and cooldown checks as a live delivery.
              </p>

              {dispatchError && (
                <p role="alert" className="mt-2 flex items-start gap-1.5 text-[length:var(--t-12)] text-destructive">
                  <Zap className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  {dispatchError}
                </p>
              )}
              {dispatchResult && (
                <div
                  role="status"
                  className={cn(
                    "mt-3 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-[length:var(--t-12)] leading-relaxed",
                    dispatchResult.admitted
                      ? "border-success/30 bg-success/5 text-foreground"
                      : "border-warning/30 bg-warning/5 text-foreground",
                  )}
                >
                  <Zap
                    className={cn(
                      "mt-0.5 size-3.5 shrink-0",
                      dispatchResult.admitted ? "text-success" : "text-warning",
                    )}
                    aria-hidden
                  />
                  {dispatchResult.admitted ? (
                    <span className="min-w-0">
                      <span className="font-medium text-success">Admitted</span> for{" "}
                      <span className="font-mono">{dispatchResult.triggerId}</span>, queued{" "}
                      {queuedWords(dispatchResult.queuedAt)}. Event id{" "}
                      <span className="font-mono">{dispatchResult.eventId}</span>
                    </span>
                  ) : (
                    <span className="min-w-0">
                      <span className="font-medium text-warning">Refused</span> for{" "}
                      <span className="font-mono">{dispatchResult.triggerId}</span>: {dispatchResult.reason}
                      {dispatchResult.detail ? `, ${dispatchResult.detail}` : ""}
                    </span>
                  )}
                </div>
              )}
            </form>
          </>
        )}
      </div>
    </section>
  );
}

function StatePill({
  on,
  labels,
  tone = "success",
}: {
  on: boolean;
  labels: [string, string];
  tone?: "success" | "warning";
}) {
  return (
    <span
      className={cn(
        "rounded-full px-2 py-0.5 text-[length:var(--t-11)] font-medium",
        on
          ? tone === "success"
            ? "bg-success/10 text-success"
            : "bg-warning/10 text-warning"
          : "bg-muted text-muted-foreground",
      )}
    >
      {on ? labels[0] : labels[1]}
    </span>
  );
}
