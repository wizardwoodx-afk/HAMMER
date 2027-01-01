"use client";

/* ============================================================================
   SESSION INSPECTOR — MCP catalog browser
   ----------------------------------------------------------------------------
   The community MCP marketplace the desktop bridge actually exposes
   (searchMcpMarket / readMcpMarket / installMcpMarket). A search runs the
   real market search, a row reads the published manifest, and "Add to
   workspace" installs the server through the same settings-backed path the
   main process owns (it appears under Settings → Connections afterwards).
   Nothing is listed before a search: no seeded shelf, no invented entries.
   ========================================================================= */

import { useCallback, useState } from "react";
import { ArrowLeft, Download, Plug, Search, TriangleAlert } from "@/components/ui/icons";
import type { McpMarketDetail, McpMarketSearchResult } from "@shared/types";
import { cn } from "@/lib/utils";

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message
    ? err.message
    : "The marketplace did not answer.";
}

function endpointOf(detail: McpMarketDetail): string {
  const deployment = detail.deployment;
  if (!deployment) return "";
  if (deployment.transport === "stdio") {
    return [deployment.command, ...(deployment.args ?? [])].filter(Boolean).join(" ");
  }
  return deployment.url ?? "";
}

const NOTE_CLASS =
  "rounded-lg border border-dashed border-border/70 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground";
const CHIP_CLASS =
  "rounded-[var(--shape-control)] border border-border bg-secondary/60 px-1.5 py-0.5 font-mono text-[length:var(--t-11)] text-muted-foreground";

export function McpCatalogBrowser({ onInstalled }: { onInstalled?: () => void }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<McpMarketSearchResult[] | null>(null);
  const [detail, setDetail] = useState<McpMarketDetail | null>(null);
  const [busy, setBusy] = useState<"search" | "read" | "install" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const bridge = typeof window === "undefined" ? undefined : window.selfimpulse;

  const search = useCallback(async () => {
    if (!bridge?.searchMcpMarket) {
      setError("This desktop build does not expose the MCP marketplace.");
      return;
    }
    setBusy("search");
    setError(null);
    setNote(null);
    setDetail(null);
    try {
      setResults(await bridge.searchMcpMarket(query.trim()));
    } catch (err) {
      setResults(null);
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [bridge, query]);

  const open = useCallback(
    async (item: McpMarketSearchResult) => {
      if (!bridge?.readMcpMarket) {
        setError("This desktop build does not expose the MCP marketplace.");
        return;
      }
      setBusy("read");
      setError(null);
      setNote(null);
      try {
        const next = await bridge.readMcpMarket(item.id);
        if (!next) {
          setError(`The marketplace has no readable manifest for “${item.name}”.`);
          return;
        }
        setDetail(next);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(null);
      }
    },
    [bridge],
  );

  const install = useCallback(async () => {
    if (!detail || !bridge?.installMcpMarket) return;
    setBusy("install");
    setError(null);
    setNote(null);
    try {
      const result = await bridge.installMcpMarket(detail.id);
      const status = result.statuses.find((row) => row.id === result.config.id);
      const tools = status?.tools.length ?? 0;
      if (status?.status === "error") {
        setNote(
          `Saved ${result.config.name}, but it did not connect: ${status.error ?? "the server reported an error"}.`,
        );
      } else {
        setNote(
          `${result.installed ? "Added" : "Updated"} ${result.config.name}${tools > 0 ? ` · ${tools} tool${tools === 1 ? "" : "s"} connected` : ""}. Manage it in Settings → Connections.`,
        );
      }
      onInstalled?.();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }, [bridge, detail, onInstalled]);

  const busyNow = busy !== null;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-1.5">
        <label htmlFor="mcp-market-query" className="sr-only">
          Search the MCP marketplace
        </label>
        <input
          id="mcp-market-query"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void search();
          }}
          placeholder="Search the community MCP marketplace"
          className="h-8 min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-background/60 px-2.5 text-[length:var(--t-12)] text-foreground placeholder:text-muted-foreground focus-visible:border-ring/50 focus-visible:outline-none"
        />
        <button
          type="button"
          onClick={() => void search()}
          disabled={busyNow}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/60 px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/70 disabled:opacity-60"
        >
          <Search className="size-3.5" strokeWidth={1.8} aria-hidden />
          {busy === "search" ? "Searching…" : "Search"}
        </button>
      </div>

      {error && (
        <p
          role="alert"
          className="flex items-start gap-1.5 rounded-lg border border-destructive/25 bg-destructive/5 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-destructive"
        >
          <TriangleAlert className="mt-px size-3.5 shrink-0" strokeWidth={1.7} aria-hidden />
          {error}
        </p>
      )}
      {note && (
        <p className="rounded-lg border border-border/70 bg-secondary/40 px-2.5 py-2 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          {note}
        </p>
      )}

      {detail ? (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-2.5">
          <div className="flex items-start gap-2">
            <button
              type="button"
              onClick={() => setDetail(null)}
              aria-label="Back to the search results"
              className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-[var(--shape-control)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" strokeWidth={1.8} aria-hidden />
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[length:var(--t-13)] font-medium text-foreground">
                {detail.name}
              </p>
              <p className="truncate text-[length:var(--t-11)] text-muted-foreground">
                {detail.author || "unknown publisher"}
                {detail.version ? ` · v${detail.version}` : ""}
              </p>
            </div>
          </div>
          {detail.description && (
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              {detail.description}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-1">
            <span className={CHIP_CLASS}>{detail.connectionType}</span>
            {detail.category && <span className={CHIP_CLASS}>{detail.category}</span>}
            {detail.tools.length > 0 && (
              <span className={CHIP_CLASS}>{detail.tools.length} tools</span>
            )}
          </div>
          {detail.deployment ? (
            <>
              <p className="truncate font-mono text-[length:var(--t-11)] text-muted-foreground" title={endpointOf(detail)}>
                {endpointOf(detail)}
              </p>
              {detail.deploymentDescription && (
                <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                  {detail.deploymentDescription}
                </p>
              )}
              {detail.systemDependencies.length > 0 && (
                <p className="text-[length:var(--t-11)] leading-relaxed text-warning">
                  Needs on this machine: {detail.systemDependencies.join(", ")}
                </p>
              )}
              <button
                type="button"
                onClick={() => void install()}
                disabled={busyNow}
                className="inline-flex h-7 items-center justify-center gap-1.5 self-end rounded-[var(--shape-control)] si-key-primary bg-primary px-3 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:opacity-60"
              >
                <Download className="size-3.5" strokeWidth={1.8} aria-hidden />
                {busy === "install" ? "Adding…" : "Add to workspace"}
              </button>
            </>
          ) : (
            <p className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              This entry publishes no deployment SelfImpulse can install. Open its marketplace page
              for manual setup.
            </p>
          )}
        </div>
      ) : results === null ? (
        <p className={NOTE_CLASS}>
          Search the community marketplace to add MCP servers. Installs are saved to Settings →
          Connections and connect immediately.
        </p>
      ) : results.length === 0 ? (
        <p className={NOTE_CLASS}>
          No servers match{query.trim() ? ` “${query.trim()}”` : " that search"}. Try a shorter
          query.
        </p>
      ) : (
        <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto scrollbar-minimal" aria-label="MCP marketplace results">
          {results.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => void open(item)}
                disabled={busyNow}
                className={cn(
                  "flex w-full items-start gap-2 rounded-lg border border-border/70 bg-card/40 px-2.5 py-2 text-left transition-colors hover:bg-accent/40 disabled:opacity-60",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                )}
              >
                <Plug className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-[length:var(--t-12)] font-medium text-foreground">
                      {item.name}
                    </span>
                    <span className="shrink-0 font-mono text-[length:var(--t-11)] text-muted-foreground">
                      {item.connectionType}
                    </span>
                  </span>
                  {item.description && (
                    <span className="mt-0.5 line-clamp-2 block text-[length:var(--t-11)] leading-snug text-muted-foreground">
                      {item.description}
                    </span>
                  )}
                  <span className="mt-1 flex flex-wrap items-center gap-1">
                    {item.author && <span className={CHIP_CLASS}>{item.author}</span>}
                    {item.installs > 0 && (
                      <span className={CHIP_CLASS}>{item.installs.toLocaleString()} installs</span>
                    )}
                    {item.validated && <span className={CHIP_CLASS}>validated</span>}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
