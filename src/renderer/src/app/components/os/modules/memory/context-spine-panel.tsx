"use client";

/* ============================================================================
   MEMORY — Context spine
   ----------------------------------------------------------------------------
   The local evidence index the agent cites from: status of the indexed corpus,
   workspace search returning source/path/snippet hits, answer verification
   against citation ids, and a manual re-index of the local sources. Everything
   is read from the desktop bridge directly; failures are shown as plain lines.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { Database, RefreshCw, Search, ShieldCheck } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const SOURCES = ["files", "git", "powershell", "browser", "notes"] as const;
type CorpusSource = (typeof SOURCES)[number];

interface ContextSpineStatusView {
  enabled: boolean;
  totalIndexed: number;
  sources: Record<CorpusSource, number>;
  lastIndexedAt: string | null;
  dbPath: string;
}

interface CitationView {
  citationId: string;
  uri: string;
  title: string;
  source: string;
  snippet: string;
  verified: boolean;
}

interface SpineSearchView {
  citations: CitationView[];
  totalMatches: number;
}

interface VerifyView {
  ok: boolean;
  verdict: "verified" | "unverified" | "refused";
  citations: CitationView[];
  missingCitations: string[];
  invalidCitations: string[];
  reason: string | null;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function selectCitation(raw: unknown): CitationView {
  const entry = record(raw);
  return {
    citationId: text(entry.citationId),
    uri: text(entry.uri),
    title: text(entry.title, "Untitled source"),
    source: text(entry.source, "unknown"),
    snippet: text(entry.snippet),
    verified: entry.verified === true,
  };
}

function selectStatus(raw: unknown): ContextSpineStatusView {
  const entry = record(raw);
  const rawSources = record(entry.sources);
  const sources = {} as Record<CorpusSource, number>;
  for (const source of SOURCES) {
    const count = rawSources[source];
    sources[source] = typeof count === "number" && Number.isFinite(count) ? count : 0;
  }
  return {
    enabled: entry.enabled === true,
    totalIndexed:
      typeof entry.totalIndexed === "number" && Number.isFinite(entry.totalIndexed)
        ? entry.totalIndexed
        : 0,
    sources,
    lastIndexedAt: typeof entry.lastIndexedAt === "string" && entry.lastIndexedAt ? entry.lastIndexedAt : null,
    dbPath: text(entry.dbPath),
  };
}

function selectSearch(raw: unknown): SpineSearchView {
  const entry = record(raw);
  const citations = Array.isArray(entry.citations) ? entry.citations.map(selectCitation) : [];
  return {
    citations,
    totalMatches:
      typeof entry.totalMatches === "number" && Number.isFinite(entry.totalMatches)
        ? entry.totalMatches
        : citations.length,
  };
}

function selectVerify(raw: unknown): VerifyView {
  const entry = record(raw);
  const verdict = text(entry.verdict);
  return {
    ok: entry.ok === true,
    verdict: verdict === "verified" || verdict === "refused" ? verdict : "unverified",
    citations: Array.isArray(entry.citations) ? entry.citations.map(selectCitation) : [],
    missingCitations: stringList(entry.missingCitations),
    invalidCitations: stringList(entry.invalidCitations),
    reason: typeof entry.reason === "string" && entry.reason ? entry.reason : null,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function formatWhen(iso: string | null): string {
  if (!iso) return "never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: ContextSpineStatusView };

const EMPTY_LINE = "text-[length:var(--t-12)] leading-relaxed text-muted-foreground";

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

function CitationRow({ citation }: { citation: CitationView }) {
  return (
    <li className="rounded-[var(--shape-control)] border border-border bg-secondary/30 px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] font-medium text-foreground">
          {citation.title}
        </span>
        <span className="shrink-0 rounded-full border border-border bg-card px-1.5 py-px font-mono text-[length:var(--t-11)] text-muted-foreground">
          {citation.source}
        </span>
      </div>
      {citation.uri && (
        <p className="mt-0.5 truncate font-mono text-[length:var(--t-11)] text-muted-foreground" title={citation.uri}>
          {citation.uri}
        </p>
      )}
      {citation.snippet && (
        <p className="mt-1 text-[length:var(--t-12)] leading-relaxed text-foreground/85">
          {citation.snippet}
        </p>
      )}
      {citation.citationId && (
        <p className="mt-1 font-mono text-[length:var(--t-11)] text-ring">
          [cite:{citation.citationId}]
        </p>
      )}
    </li>
  );
}

export function ContextSpinePanel() {
  const [status, setStatus] = useState<LoadState>({ status: "loading" });
  const [indexing, setIndexing] = useState(false);
  const [indexError, setIndexError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | CorpusSource>("all");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchResult, setSearchResult] = useState<SpineSearchView | null>(null);

  const [answer, setAnswer] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [verifyError, setVerifyError] = useState<string | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyView | null>(null);

  const loadStatus = useCallback(async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.contextSpineStatus !== "function") {
      setStatus({
        status: "error",
        message: "The context spine bridge is not exposed in this window.",
      });
      return;
    }
    setStatus({ status: "loading" });
    try {
      const raw = await api.contextSpineStatus();
      setStatus({ status: "ready", data: selectStatus(raw) });
    } catch (err) {
      setStatus({ status: "error", message: errorText(err) });
    }
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const indexAll = async () => {
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.contextSpineIndexAll !== "function") {
      setIndexError("The context spine bridge is not exposed in this window.");
      return;
    }
    setIndexing(true);
    setIndexError(null);
    try {
      const raw = await api.contextSpineIndexAll();
      setStatus({ status: "ready", data: selectStatus(raw) });
    } catch (err) {
      setIndexError(errorText(err));
    } finally {
      setIndexing(false);
    }
  };

  const runSearch = async () => {
    const q = query.trim();
    if (!q) return;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.contextSpineSearch !== "function") {
      setSearchError("The context spine bridge is not exposed in this window.");
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const raw =
        sourceFilter === "all"
          ? await api.contextSpineSearch(q)
          : await api.contextSpineSearch(q, sourceFilter);
      setSearchResult(selectSearch(raw));
    } catch (err) {
      setSearchResult(null);
      setSearchError(errorText(err));
    } finally {
      setSearching(false);
    }
  };

  const runVerify = async () => {
    const textToVerify = answer.trim();
    if (!textToVerify) return;
    const api = typeof window === "undefined" ? undefined : window.selfimpulse;
    if (typeof api?.contextSpineVerify !== "function") {
      setVerifyError("The context spine bridge is not exposed in this window.");
      return;
    }
    setVerifying(true);
    setVerifyError(null);
    try {
      const raw = await api.contextSpineVerify(textToVerify);
      setVerifyResult(selectVerify(raw));
    } catch (err) {
      setVerifyResult(null);
      setVerifyError(errorText(err));
    } finally {
      setVerifying(false);
    }
  };

  const verdictTone =
    verifyResult?.verdict === "verified"
      ? "border-success/30 bg-success/10 text-success"
      : verifyResult?.verdict === "refused"
        ? "border-destructive/30 bg-destructive/10 text-destructive"
        : "border-warning/30 bg-warning/10 text-warning";

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4">
      <section className="rounded-xl border border-border bg-card/45 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
              <Database className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
              Context spine
            </h2>
            <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
              The local evidence index the agent cites from. Search it, verify an answer, or
              rebuild it from the sources this machine is allowed to read.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={indexing}
            onClick={() => void indexAll()}
            className="h-8 gap-1.5 text-[length:var(--t-12)]"
          >
            <RefreshCw className={cn("size-3.5", indexing && "animate-spin")} aria-hidden />
            {indexing ? "Indexing…" : "Index all"}
          </Button>
        </div>

        <div className="mt-3">
          {status.status === "loading" ? (
            <p className={EMPTY_LINE}>Reading context spine…</p>
          ) : status.status === "error" ? (
            <ErrorLine message={status.message} />
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[length:var(--t-12)] text-muted-foreground">
                <span
                  className={cn(
                    "rounded-full border px-2 py-px text-[length:var(--t-11)] font-medium",
                    status.data.enabled
                      ? "border-success/30 bg-success/10 text-success"
                      : "border-warning/30 bg-warning/10 text-warning",
                  )}
                >
                  {status.data.enabled ? "Indexing on" : "Indexing off"}
                </span>
                <span className="tabular-nums">
                  {status.data.totalIndexed.toLocaleString()} indexed
                </span>
                <span>Last indexed {formatWhen(status.data.lastIndexedAt)}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {SOURCES.map((source) => (
                  <span
                    key={source}
                    className="inline-flex items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-2 py-0.5 text-[length:var(--t-11)] text-muted-foreground"
                  >
                    {source}
                    <span className="font-mono tabular-nums text-foreground/80">
                      {status.data.sources[source]}
                    </span>
                  </span>
                ))}
              </div>
            </div>
          )}
          {indexError && (
            <div className="mt-2">
              <ErrorLine message={indexError} />
            </div>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card/45 p-4">
        <h3 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          <Search className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
          Search workspace evidence
        </h3>
        <form
          className="mt-2.5 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <label htmlFor="context-spine-query" className="sr-only">
            Search context spine
          </label>
          <Input
            id="context-spine-query"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search indexed files, notes and history…"
            className="h-9 min-w-0 flex-1 basis-48 rounded-[var(--shape-control)] border-border bg-background text-[length:var(--t-13)]"
          />
          <Select
            value={sourceFilter}
            onValueChange={(value) => setSourceFilter(value as "all" | CorpusSource)}
          >
            <SelectTrigger
              aria-label="Filter by source"
              className="h-9 w-[8.5rem] rounded-[var(--shape-control)] text-[length:var(--t-13)]"
            >
              <SelectValue placeholder="Source" />
            </SelectTrigger>
            <SelectContent className="rounded-xl">
              <SelectItem value="all" className="text-[length:var(--t-13)]">
                All sources
              </SelectItem>
              {SOURCES.map((source) => (
                <SelectItem key={source} value={source} className="text-[length:var(--t-13)]">
                  {source}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="submit"
            size="sm"
            disabled={searching || !query.trim()}
            className="h-9 text-[length:var(--t-12)]"
          >
            {searching ? "Searching…" : "Search"}
          </Button>
        </form>

        <div className="mt-3">
          {searchError ? (
            <ErrorLine message={searchError} />
          ) : searchResult === null ? (
            <p className={EMPTY_LINE}>Enter a query to search the indexed evidence.</p>
          ) : searchResult.citations.length === 0 ? (
            <p className={EMPTY_LINE}>
              No indexed evidence matched. Try a different query or rebuild the index.
            </p>
          ) : (
            <>
              <p className="text-[length:var(--t-11)] text-muted-foreground">
                {searchResult.totalMatches} match{searchResult.totalMatches === 1 ? "" : "es"}
              </p>
              <ul className="mt-1.5 flex flex-col gap-1.5">
                {searchResult.citations.map((citation, index) => (
                  <CitationRow
                    key={`${citation.citationId || citation.uri || "hit"}-${index}`}
                    citation={citation}
                  />
                ))}
              </ul>
            </>
          )}
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card/45 p-4">
        <h3 className="flex items-center gap-2 text-[length:var(--t-13)] font-semibold tracking-tight text-foreground">
          <ShieldCheck className="size-3.5 text-ring" strokeWidth={1.8} aria-hidden />
          Verify an answer
        </h3>
        <p className="mt-0.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          Paste an answer carrying [cite:…] references to check whether every citation is backed by the
          local index.
        </p>
        <form
          className="mt-2.5 space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void runVerify();
          }}
        >
          <label htmlFor="context-spine-answer" className="sr-only">
            Answer to verify
          </label>
          <Textarea
            id="context-spine-answer"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            rows={3}
            placeholder="The release shipped on Friday [cite:cite-abc123]."
            className="bg-background/60 text-[length:var(--t-13)]"
          />
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={verifying || !answer.trim()}
              className="h-8 text-[length:var(--t-12)]"
            >
              {verifying ? "Verifying…" : "Verify answer"}
            </Button>
          </div>
        </form>

        <div className="mt-3">
          {verifyError ? (
            <ErrorLine message={verifyError} />
          ) : verifyResult === null ? (
            <p className={EMPTY_LINE}>No answer verified yet.</p>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "rounded-full border px-2 py-px text-[length:var(--t-11)] font-medium capitalize",
                    verdictTone,
                  )}
                >
                  {verifyResult.verdict}
                </span>
                <span className="text-[length:var(--t-11)] text-muted-foreground">
                  {verifyResult.citations.length} supported citation
                  {verifyResult.citations.length === 1 ? "" : "s"}
                </span>
              </div>
              {verifyResult.reason && (
                <p className="text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                  {verifyResult.reason}
                </p>
              )}
              {verifyResult.citations.length > 0 && (
                <div>
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Supported
                  </p>
                  <ul className="mt-1.5 flex flex-col gap-1.5">
                    {verifyResult.citations.map((citation, index) => (
                      <CitationRow
                        key={`${citation.citationId || citation.uri || "verified"}-${index}`}
                        citation={citation}
                      />
                    ))}
                  </ul>
                </div>
              )}
              {verifyResult.missingCitations.length > 0 && (
                <div>
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Missing from the index
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {verifyResult.missingCitations.map((id) => (
                      <li
                        key={id}
                        className="rounded-[var(--shape-control)] border border-warning/30 bg-warning/10 px-2 py-px font-mono text-[length:var(--t-11)] text-warning"
                      >
                        {id}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {verifyResult.invalidCitations.length > 0 && (
                <div>
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    Invalid citations
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-1.5">
                    {verifyResult.invalidCitations.map((id) => (
                      <li
                        key={id}
                        className="rounded-[var(--shape-control)] border border-destructive/30 bg-destructive/10 px-2 py-px font-mono text-[length:var(--t-11)] text-destructive"
                      >
                        {id}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {verifyResult.citations.length === 0 &&
                verifyResult.missingCitations.length === 0 &&
                verifyResult.invalidCitations.length === 0 && (
                  <p className={EMPTY_LINE}>
                    No citation in this answer is backed by an indexed source.
                  </p>
                )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
