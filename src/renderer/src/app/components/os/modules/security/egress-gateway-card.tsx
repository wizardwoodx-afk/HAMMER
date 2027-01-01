"use client";

/* ============================================================================
   SECURITY - Egress gateway
   ----------------------------------------------------------------------------
   The redaction gateway in front of model provider traffic: on/off state, the
   running total, and the metadata-only receipts it keeps. Nothing here reads
   prompt content; a receipt carries hashes, counts and the endpoint only.
   ========================================================================= */

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Globe, RefreshCw } from "@/components/ui/icons";
import { cn } from "@/lib/utils";

export interface GatewayReceipt {
  id: string;
  timestamp: string;
  promptHashBefore: string;
  promptHashAfter: string;
  tokensMasked: number;
  endpoint: string;
  disclaimer: string;
}

export interface GatewayStatus {
  enabled: boolean;
  running: boolean;
  port: number;
  baseUrl: string;
  totalRedactionsCount: number;
  lastReceipt?: GatewayReceipt;
  disclaimer: string;
}

function gatewayBridge() {
  if (typeof window === "undefined") return undefined;
  const api = window.selfimpulse;
  if (
    !api ||
    typeof api.egressGatewayStatus !== "function" ||
    typeof api.egressGatewayToggle !== "function"
  ) {
    return undefined;
  }
  return api;
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function EgressGatewayCard() {
  const [status, setStatus] = useState<GatewayStatus | null>(null);
  const [receipts, setReceipts] = useState<GatewayReceipt[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const api = gatewayBridge();
    if (!api) {
      setUnavailable(true);
      setLoading(false);
      return;
    }
    try {
      const [nextStatus, nextReceipts] = await Promise.all([
        api.egressGatewayStatus() as Promise<GatewayStatus>,
        typeof api.egressGatewayReceipts === "function"
          ? (api.egressGatewayReceipts() as Promise<GatewayReceipt[]>)
          : Promise.resolve([] as GatewayReceipt[]),
      ]);
      setStatus(nextStatus);
      setReceipts(Array.isArray(nextReceipts) ? nextReceipts : []);
      setError(null);
    } catch (err) {
      setError(errorText(err, "The egress gateway did not answer."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async () => {
    const api = gatewayBridge();
    if (!api || !status) return;
    setBusy(true);
    setError(null);
    try {
      const next = (await api.egressGatewayToggle(!status.enabled)) as GatewayStatus;
      setStatus(next);
      if (typeof api.egressGatewayReceipts === "function") {
        const nextReceipts = (await api.egressGatewayReceipts()) as GatewayReceipt[];
        setReceipts(Array.isArray(nextReceipts) ? nextReceipts : []);
      }
    } catch (err) {
      setError(errorText(err, "The gateway state did not change."));
    } finally {
      setBusy(false);
    }
  };

  if (unavailable) {
    return (
      <Card>
        <p className="text-[length:var(--t-12)] text-muted-foreground">
          The egress gateway bridge is not available in this window.
        </p>
      </Card>
    );
  }

  return (
    <Card
      action={
        <Button
          variant="ghost"
          size="sm"
          onClick={() => void load()}
          disabled={loading}
          aria-label="Refresh egress gateway"
        >
          <RefreshCw className="size-3.5" strokeWidth={1.7} aria-hidden />
          Refresh
        </Button>
      }
    >
      {loading && !status ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground" role="status">
          Checking the egress gateway…
        </p>
      ) : status ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={cn(
                "inline-flex h-[22px] items-center gap-1.5 rounded-[var(--shape-control)] border px-2 text-[length:var(--t-11)] font-medium",
                status.enabled
                  ? "border-success/25 bg-success/10 text-success"
                  : "border-warning/25 bg-warning/10 text-warning",
              )}
            >
              <span
                className={cn("size-1.5 rounded-full", status.enabled ? "bg-success" : "bg-warning")}
                aria-hidden
              />
              {status.enabled ? "Redaction on" : "Redaction off"}
            </span>
            <span className="text-[length:var(--t-11)] tabular-nums text-muted-foreground">
              {status.totalRedactionsCount}{" "}
              {status.totalRedactionsCount === 1 ? "redaction" : "redactions"} so far
            </span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void toggle()}
              disabled={busy}
              aria-pressed={status.enabled}
              aria-label={status.enabled ? "Turn off egress redaction" : "Turn on egress redaction"}
            >
              {busy ? "Applying…" : status.enabled ? "Turn off" : "Turn on"}
            </Button>
          </div>

          <p className="text-[length:var(--t-12)] text-muted-foreground">{status.disclaimer}</p>

          {error && (
            <p role="alert" className="text-[length:var(--t-12)] text-destructive">
              {error}
            </p>
          )}

          <div>
            <h4 className="mb-1.5 text-[length:var(--t-12)] font-medium text-foreground">
              Recent receipts
            </h4>
            {receipts === null || receipts.length === 0 ? (
              <p className="text-[length:var(--t-12)] text-muted-foreground">
                No redactions have been recorded yet.
              </p>
            ) : (
              <ul className="divide-y divide-border/60 rounded-[var(--shape-control)] border border-border/70">
                {receipts.slice(0, 8).map((receipt) => (
                  <li
                    key={receipt.id}
                    className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-2.5 py-1.5 text-[length:var(--t-11)]"
                  >
                    <span className="font-mono text-muted-foreground">{receipt.id}</span>
                    <span className="text-foreground">
                      {receipt.tokensMasked} masked · {receipt.endpoint}
                    </span>
                    <span className="tabular-nums text-muted-foreground">
                      {new Date(receipt.timestamp).toLocaleString()}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : (
        <p role="alert" className="text-[length:var(--t-12)] text-destructive">
          {error ?? "The egress gateway status is not available."}
        </p>
      )}
    </Card>
  );
}

function Card({
  action,
  children,
}: {
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label="Egress gateway" className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 text-[length:var(--t-13)] font-semibold text-foreground">
          <Globe className="size-4 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          Egress gateway
        </h3>
        {action}
      </div>
      {children}
    </section>
  );
}
