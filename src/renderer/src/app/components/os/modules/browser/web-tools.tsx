"use client";

/* ============================================================================
   BROWSER module - web tools
   ----------------------------------------------------------------------------
   Two text-only helpers that live beside the tabbed browser:
     · Reader  - search and read pages through the anonymous search browser.
                 Results and page text are plain strings; no remote page DOM
                 ever enters this surface.
     · Docs    - scrape, map and crawl documentation through AnyDocs, with an
                 optional vault-backed API key for the hosted engine.
   Every action reports the backend's honest answer: a missing engine says so,
   a missing bridge says so, and nothing here invents results.
   ========================================================================= */

import { useCallback, useEffect, useState, type JSX } from "react";
import { InlineActivity } from "@/components/loaders";
import {
  BookOpen,
  ExternalLink,
  FileText,
  Link2,
  RefreshCw,
} from "@/components/ui/icons";
import { cn } from "@/lib/utils";

interface SearchEngineStatus {
  label: string;
  installed: boolean;
  detail: string;
  install: string;
  location: string | null;
  manualStep?: string;
}

interface SearchHit {
  title: string;
  url: string;
  snippet: string;
  engine: string;
}

interface ReadResult {
  url: string;
  title: string;
  text: string;
}

interface AnyDocsStatus {
  hasApiKey: boolean;
  apiUrl: string;
  activeEngine: string;
}

interface AnyDocsPage {
  url: string;
  title: string;
  description?: string;
  markdown: string;
  source: string;
}

interface AnyDocsCrawlResult {
  baseUrl: string;
  totalCrawled: number;
  pages: Array<{ url: string; title: string; markdown: string }>;
  durationMs: number;
}

interface AnyDocsMapResult {
  url: string;
  links: string[];
  total: number;
}

interface WebToolsBridge {
  showBrowser?: (taskId: string, scope?: string) => Promise<void>;
  searchBrowserStatus?: () => Promise<SearchEngineStatus>;
  searchBrowserSearch?: (query: string, limit?: number) => Promise<SearchHit[]>;
  searchBrowserRead?: (url: string) => Promise<ReadResult>;
  anydocsStatus?: () => Promise<AnyDocsStatus>;
  anydocsScrape?: (options: { url: string; onlyMainContent?: boolean }) => Promise<AnyDocsPage>;
  anydocsCrawl?: (options: { url: string; limit?: number }) => Promise<AnyDocsCrawlResult>;
  anydocsMap?: (url: string) => Promise<AnyDocsMapResult>;
  anydocsSetApiKey?: (key?: string) => Promise<{ hasApiKey: boolean }>;
}

const BRIDGE_MISSING = "The desktop bridge did not answer.";

function bridge(): WebToolsBridge | undefined {
  return (window as unknown as { selfimpulse?: WebToolsBridge }).selfimpulse;
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return BRIDGE_MISSING;
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function engineLabel(source: string): string {
  return source === "firecrawl_api" ? "Hosted API" : "Built-in engine";
}

type ToolSurface = "reader" | "docs";

export interface BrowserWebToolsProps {
  taskId: string;
  activeUrl?: string;
  onOpenUrl: (url: string) => void | Promise<void>;
}

export function BrowserWebTools({ taskId, activeUrl, onOpenUrl }: BrowserWebToolsProps) {
  const [surface, setSurface] = useState<ToolSurface>("reader");
  const [statusBusy, setStatusBusy] = useState(true);
  const [readerStatus, setReaderStatus] = useState<SearchEngineStatus | null>(null);
  const [readerStatusError, setReaderStatusError] = useState<string | null>(null);
  const [docsStatus, setDocsStatus] = useState<AnyDocsStatus | null>(null);
  const [docsStatusError, setDocsStatusError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[] | null>(null);

  const [readUrl, setReadUrl] = useState(activeUrl ?? "");
  const [readBusy, setReadBusy] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [readResult, setReadResult] = useState<ReadResult | null>(null);

  const [docsUrl, setDocsUrl] = useState(activeUrl ?? "");
  const [crawlLimit, setCrawlLimit] = useState("5");
  const [docsBusy, setDocsBusy] = useState<"scrape" | "map" | "crawl" | "key" | null>(null);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [scrapeResult, setScrapeResult] = useState<AnyDocsPage | null>(null);
  const [mapResult, setMapResult] = useState<AnyDocsMapResult | null>(null);
  const [crawlResult, setCrawlResult] = useState<AnyDocsCrawlResult | null>(null);
  const [apiKeyDraft, setApiKeyDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (activeUrl) {
      setReadUrl(activeUrl);
      setDocsUrl(activeUrl);
    }
  }, [activeUrl]);

  const loadStatus = useCallback(async () => {
    setStatusBusy(true);
    const b = bridge();

    if (!b?.searchBrowserStatus) {
      setReaderStatus(null);
      setReaderStatusError("This build does not expose the reader engine.");
    } else {
      try {
        setReaderStatus(await b.searchBrowserStatus());
        setReaderStatusError(null);
      } catch (err) {
        setReaderStatus(null);
        setReaderStatusError(errorText(err));
      }
    }

    if (!b?.anydocsStatus) {
      setDocsStatus(null);
      setDocsStatusError("This build does not expose the docs engine.");
    } else {
      try {
        setDocsStatus(await b.anydocsStatus());
        setDocsStatusError(null);
      } catch (err) {
        setDocsStatus(null);
        setDocsStatusError(errorText(err));
      }
    }
    setStatusBusy(false);
  }, []);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const openInBrowser = async (url: string): Promise<void> => {
    setNotice(null);
    const b = bridge();
    if (b?.showBrowser) {
      try {
        await b.showBrowser(taskId, taskId);
      } catch (err) {
        setNotice(`Opened locally. The browser window did not answer: ${errorText(err)}`);
      }
    } else if (!b) {
      setNotice("Opened locally. The desktop bridge did not answer.");
    }
    await onOpenUrl(url);
  };

  const runSearch = async (): Promise<void> => {
    const q = query.trim();
    setSearchError(null);
    setHits(null);
    if (!q) {
      setSearchError("Type something to search for.");
      return;
    }
    const b = bridge();
    if (!b?.searchBrowserSearch) {
      setSearchError("This build does not expose the search browser.");
      return;
    }
    setSearchBusy(true);
    try {
      const results = await b.searchBrowserSearch(q, 8);
      setHits(Array.isArray(results) ? results : []);
    } catch (err) {
      setSearchError(errorText(err));
    } finally {
      setSearchBusy(false);
    }
  };

  const runRead = async (targetOverride?: string): Promise<void> => {
    const target = (targetOverride ?? readUrl).trim();
    setReadError(null);
    if (!target) {
      setReadError("Enter a web address to read.");
      return;
    }
    const b = bridge();
    if (!b?.searchBrowserRead) {
      setReadError("This build does not expose the text reader.");
      return;
    }
    setReadBusy(true);
    setReadResult(null);
    try {
      setReadResult(await b.searchBrowserRead(target));
    } catch (err) {
      setReadError(errorText(err));
    } finally {
      setReadBusy(false);
    }
  };

  const runDocs = async (kind: "scrape" | "map" | "crawl"): Promise<void> => {
    const target = docsUrl.trim();
    setDocsError(null);
    setNotice(null);
    if (!target) {
      setDocsError("Enter a documentation address first.");
      return;
    }
    const b = bridge();
    const fn = kind === "scrape" ? b?.anydocsScrape : kind === "map" ? b?.anydocsMap : b?.anydocsCrawl;
    if (!fn) {
      setDocsError("This build does not expose the docs engine.");
      return;
    }
    setDocsBusy(kind);
    try {
      if (kind === "scrape" && b?.anydocsScrape) {
        setScrapeResult(await b.anydocsScrape({ url: target, onlyMainContent: true }));
        setMapResult(null);
        setCrawlResult(null);
      } else if (kind === "map" && b?.anydocsMap) {
        setMapResult(await b.anydocsMap(target));
        setScrapeResult(null);
        setCrawlResult(null);
      } else if (kind === "crawl" && b?.anydocsCrawl) {
        const parsed = Number.parseInt(crawlLimit, 10);
        const limit = Number.isFinite(parsed) ? Math.min(50, Math.max(1, parsed)) : 5;
        setCrawlResult(await b.anydocsCrawl({ url: target, limit }));
        setScrapeResult(null);
        setMapResult(null);
      }
    } catch (err) {
      setDocsError(errorText(err));
    } finally {
      setDocsBusy(null);
    }
  };

  const saveApiKey = async (clear: boolean): Promise<void> => {
    const b = bridge();
    setDocsError(null);
    setNotice(null);
    if (!b?.anydocsSetApiKey) {
      setDocsError("This build does not expose the docs key vault.");
      return;
    }
    const key = apiKeyDraft.trim();
    if (!clear && !key) {
      setDocsError("Paste an API key first.");
      return;
    }
    setDocsBusy("key");
    try {
      const result = await b.anydocsSetApiKey(clear ? undefined : key);
      setDocsStatus((current) => {
        const base = current ?? { hasApiKey: result.hasApiKey, apiUrl: "", activeEngine: "builtin_offline_engine" };
        return {
          ...base,
          hasApiKey: result.hasApiKey,
          activeEngine: result.hasApiKey
            ? "firecrawl_api"
            : base.activeEngine === "firecrawl_api"
              ? "builtin_offline_engine"
              : base.activeEngine,
        };
      });
      setApiKeyDraft("");
      setNotice(
        clear
          ? "Key removed from the running docs engine. The saved copy stays in the OS vault."
          : "Key saved to the OS vault and active for this session.",
      );
      if (b.anydocsStatus) {
        try {
          setDocsStatus(await b.anydocsStatus());
        } catch {
          /* the write result above is already shown honestly */
        }
      }
    } catch (err) {
      setDocsError(errorText(err));
    } finally {
      setDocsBusy(null);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-6 pt-1">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="font-serif text-[1.25rem] leading-tight text-foreground">Web tools</h2>
            <p className="mt-1 text-[length:var(--t-12)] text-muted-foreground">
              Read pages as plain text and collect documentation without loading remote pages into the dock.
            </p>
          </div>
          <button
            type="button"
            aria-label="Refresh engine status"
            title="Refresh engine status"
            onClick={() => void loadStatus()}
            disabled={statusBusy}
            className={dockIconButton}
          >
            <RefreshCw
              className={cn("size-4", statusBusy && "animate-spin motion-reduce:animate-none")}
              strokeWidth={1.8}
              aria-hidden
            />
          </button>
        </header>

        <div role="tablist" aria-label="Web tool surfaces" className="flex items-center gap-1">
          <SurfaceChoice
            icon={BookOpen}
            label="Reader"
            active={surface === "reader"}
            onSelect={() => setSurface("reader")}
          />
          <SurfaceChoice
            icon={FileText}
            label="Docs"
            active={surface === "docs"}
            onSelect={() => setSurface("docs")}
          />
        </div>

        {surface === "reader" ? (
          <div className="flex flex-col gap-3">
            <section
              aria-label="Reader engine"
              className="rounded-[var(--shape-control)] border border-border bg-card px-3 py-2.5"
            >
              <EngineLine
                title="Reader engine"
                busy={statusBusy}
                error={readerStatusError}
                summary={
                  readerStatus
                    ? readerStatus.installed
                      ? `${readerStatus.label} is installed and ready.`
                      : `${readerStatus.label} is not installed.`
                    : null
                }
                detail={readerStatus?.detail ?? null}
                install={readerStatus && !readerStatus.installed ? readerStatus.install : null}
              />
            </section>

            <section
              aria-label="Search the web"
              className="rounded-[var(--shape-control)] border border-border bg-card p-3"
            >
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runSearch();
                }}
              >
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search the web"
                  spellCheck={false}
                  aria-label="Search the web with the anonymous browser"
                  className={toolInput}
                />
                <button type="submit" disabled={searchBusy} className={primaryButton}>
                  {searchBusy ? "Searching…" : "Search"}
                </button>
              </form>
              {searchError && (
                <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
                  {searchError}
                </p>
              )}
              {searchBusy && (
                <div className="mt-2">
                  <InlineActivity label="Searching" />
                </div>
              )}
              {hits && !searchBusy && (
                <div className="mt-2 flex flex-col gap-1">
                  {hits.length === 0 ? (
                    <p className="px-1 py-2 text-[length:var(--t-12)] text-muted-foreground">
                      Nothing came back for that search.
                    </p>
                  ) : (
                    hits.map((hit, index) => (
                      <div
                        key={`${hit.url}-${index}`}
                        className="flex flex-col gap-1 rounded-lg border border-transparent px-2 py-2 transition-colors hover:border-border hover:bg-accent/40"
                      >
                        <p className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
                          {hit.title || hostOf(hit.url)}
                        </p>
                        <p className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                          {hostOf(hit.url)}
                          {hit.engine ? ` · ${hit.engine}` : ""}
                        </p>
                        {hit.snippet && (
                          <p className="line-clamp-2 text-[length:var(--t-12)] leading-relaxed text-muted-foreground">
                            {hit.snippet}
                          </p>
                        )}
                        <div className="flex items-center gap-1.5 pt-0.5">
                          <button
                            type="button"
                            onClick={() => {
                              setReadUrl(hit.url);
                              void runRead(hit.url);
                            }}
                            disabled={readBusy}
                            className={secondaryButton}
                          >
                            <BookOpen className="size-3.5" strokeWidth={1.8} aria-hidden />
                            Read as text
                          </button>
                          <button
                            type="button"
                            onClick={() => void openInBrowser(hit.url)}
                            className={secondaryButton}
                          >
                            <ExternalLink className="size-3.5" strokeWidth={1.8} aria-hidden />
                            Open in browser
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </section>

            <section
              aria-label="Read a page as text"
              className="rounded-[var(--shape-control)] border border-border bg-card p-3"
            >
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runRead();
                }}
              >
                <input
                  value={readUrl}
                  onChange={(e) => setReadUrl(e.target.value)}
                  placeholder="https://example.com/page"
                  spellCheck={false}
                  aria-label="Address to read as text"
                  className={cn(toolInput, "font-mono")}
                />
                <button type="submit" disabled={readBusy} className={primaryButton}>
                  {readBusy ? "Reading…" : "Read page"}
                </button>
              </form>
              {readError && (
                <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
                  {readError}
                </p>
              )}
              {readBusy && (
                <div className="mt-2">
                  <InlineActivity label="Reading the page" />
                </div>
              )}
              {readResult && !readBusy && (
                <div className="mt-3 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
                      {readResult.title || hostOf(readResult.url)}
                    </p>
                    <button
                      type="button"
                      onClick={() => void openInBrowser(readResult.url)}
                      className={secondaryButton}
                    >
                      <ExternalLink className="size-3.5" strokeWidth={1.8} aria-hidden />
                      Open in browser
                    </button>
                  </div>
                  <p className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                    {readResult.url}
                  </p>
                  {readResult.text.trim() ? (
                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-secondary/40 p-3 font-sans text-[length:var(--t-12)] leading-relaxed text-foreground">
                      {readResult.text}
                    </pre>
                  ) : (
                    <p className="text-[length:var(--t-12)] text-muted-foreground">
                      The page returned no readable text.
                    </p>
                  )}
                </div>
              )}
            </section>
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <section
              aria-label="Docs engine"
              className="rounded-[var(--shape-control)] border border-border bg-card px-3 py-2.5"
            >
              <EngineLine
                title="Docs engine"
                busy={statusBusy}
                error={docsStatusError}
                summary={
                  docsStatus
                    ? docsStatus.activeEngine === "firecrawl_api"
                      ? "Hosted API key is active."
                      : "Using the built-in offline engine."
                    : null
                }
                detail={docsStatus ? `Endpoint: ${docsStatus.apiUrl}` : null}
              />
              <form
                className="mt-2 flex flex-wrap items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void saveApiKey(false);
                }}
              >
                <input
                  type="password"
                  value={apiKeyDraft}
                  onChange={(e) => setApiKeyDraft(e.target.value)}
                  placeholder="API key (optional, for the hosted engine)"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Docs engine API key"
                  className={cn(toolInput, "min-w-48 flex-1")}
                />
                <button type="submit" disabled={docsBusy === "key"} className={secondaryButton}>
                  {docsBusy === "key" ? "Saving…" : "Save key"}
                </button>
                {docsStatus?.hasApiKey && (
                  confirmClearKey ? (
                    <span
                      className="inline-flex items-center gap-1"
                      role="group"
                      aria-label="Confirm removing the saved API key"
                    >
                      <button
                        type="button"
                        disabled={docsBusy === "key"}
                        onClick={() => setConfirmClearKey(false)}
                        className={secondaryButton}
                      >
                        Keep
                      </button>
                      <button
                        type="button"
                        disabled={docsBusy === "key"}
                        onClick={() => {
                          setConfirmClearKey(false);
                          void saveApiKey(true);
                        }}
                        className="inline-flex h-8 items-center rounded-[var(--shape-control)] bg-destructive px-3 text-[length:var(--t-12)] font-medium text-destructive-foreground hover:bg-destructive/90 disabled:opacity-50"
                      >
                        Confirm remove
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      disabled={docsBusy === "key"}
                      onClick={() => setConfirmClearKey(true)}
                      className={secondaryButton}
                    >
                      Remove key
                    </button>
                  )
                )}
              </form>
              <p className="mt-1.5 text-[length:var(--t-11)] text-muted-foreground">
                The key is write-only: it goes to the OS vault and only whether a key exists comes back.
              </p>
            </section>

            <section
              aria-label="Collect documentation"
              className="rounded-[var(--shape-control)] border border-border bg-card p-3"
            >
              <form
                className="flex flex-wrap items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  void runDocs("scrape");
                }}
              >
                <input
                  value={docsUrl}
                  onChange={(e) => setDocsUrl(e.target.value)}
                  placeholder="https://docs.example.com"
                  spellCheck={false}
                  aria-label="Documentation address"
                  className={cn(toolInput, "min-w-48 flex-1 font-mono")}
                />
                <label className="flex items-center gap-1 text-[length:var(--t-11)] text-muted-foreground">
                  Pages
                  <input
                    value={crawlLimit}
                    onChange={(e) => setCrawlLimit(e.target.value)}
                    inputMode="numeric"
                    aria-label="Crawl page limit"
                    className="w-12 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-2 py-1 text-center font-mono text-[length:var(--t-12)] text-foreground outline-none focus-visible:border-ring/60"
                  />
                </label>
              </form>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={docsBusy !== null}
                  onClick={() => void runDocs("scrape")}
                  className={secondaryButton}
                >
                  {docsBusy === "scrape" ? "Saving page…" : "Save page as markdown"}
                </button>
                <button
                  type="button"
                  disabled={docsBusy !== null}
                  onClick={() => void runDocs("map")}
                  className={secondaryButton}
                >
                  {docsBusy === "map" ? "Mapping…" : "List links"}
                </button>
                <button
                  type="button"
                  disabled={docsBusy !== null}
                  onClick={() => void runDocs("crawl")}
                  className={secondaryButton}
                >
                  {docsBusy === "crawl" ? "Crawling…" : "Crawl pages"}
                </button>
              </div>
              {docsError && (
                <p role="alert" className="mt-2 text-[length:var(--t-12)] text-destructive">
                  {docsError}
                </p>
              )}
              {notice && (
                <p role="status" className="mt-2 text-[length:var(--t-12)] text-muted-foreground">
                  {notice}
                </p>
              )}
              {docsBusy && docsBusy !== "key" && (
                <div className="mt-2">
                  <InlineActivity label="Working on the docs" />
                </div>
              )}

              {scrapeResult && (
                <div className="mt-3 flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="min-w-0 truncate text-[length:var(--t-13)] font-medium text-foreground">
                      {scrapeResult.title || hostOf(scrapeResult.url)}
                    </p>
                    <span className="rounded-full border border-border/70 bg-secondary/40 px-2 py-0.5 text-[length:var(--t-11)] text-muted-foreground">
                      {engineLabel(scrapeResult.source)}
                    </span>
                  </div>
                  {scrapeResult.description && (
                    <p className="text-[length:var(--t-12)] text-muted-foreground">
                      {scrapeResult.description}
                    </p>
                  )}
                  {scrapeResult.markdown.trim() ? (
                    <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/70 bg-secondary/40 p-3 font-mono text-[length:var(--t-11)] leading-relaxed text-foreground">
                      {scrapeResult.markdown}
                    </pre>
                  ) : (
                    <p className="text-[length:var(--t-12)] text-muted-foreground">
                      No markdown came back for that page.
                    </p>
                  )}
                </div>
              )}

              {mapResult && (
                <div className="mt-3 flex flex-col gap-1">
                  <p className="text-[length:var(--t-12)] text-muted-foreground">
                    {mapResult.total} {mapResult.total === 1 ? "link" : "links"} found
                  </p>
                  {mapResult.links.length === 0 ? (
                    <p className="py-2 text-[length:var(--t-12)] text-muted-foreground">
                      No links were found under that address.
                    </p>
                  ) : (
                    <ul className="max-h-64 overflow-auto rounded-lg border border-border/70">
                      {mapResult.links.map((link) => (
                        <li key={link} className="border-b border-border/50 last:border-b-0">
                          <button
                            type="button"
                            onClick={() => void openInBrowser(link)}
                            title={link}
                            className="flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left font-mono text-[length:var(--t-11)] text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                          >
                            <Link2 className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                            <span className="min-w-0 truncate">{link}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {crawlResult && (
                <div className="mt-3 flex flex-col gap-1">
                  <p className="text-[length:var(--t-12)] text-muted-foreground">
                    Read {crawlResult.totalCrawled}{" "}
                    {crawlResult.totalCrawled === 1 ? "page" : "pages"} from {hostOf(crawlResult.baseUrl)} in{" "}
                    {(crawlResult.durationMs / 1000).toFixed(1)}s.
                  </p>
                  {crawlResult.pages.length === 0 ? (
                    <p className="py-2 text-[length:var(--t-12)] text-muted-foreground">
                      No pages were read from that address.
                    </p>
                  ) : (
                    <ul className="max-h-64 divide-y divide-border/60 overflow-auto rounded-lg border border-border/70">
                      {crawlResult.pages.map((page, index) => (
                        <li key={`${page.url}-${index}`} className="px-2.5 py-1.5">
                          <p className="min-w-0 truncate text-[length:var(--t-12)] text-foreground">
                            {page.title || hostOf(page.url)}
                          </p>
                          <p className="min-w-0 truncate font-mono text-[length:var(--t-11)] text-muted-foreground">
                            {page.url}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {notice && surface === "reader" && (
          <p role="status" className="text-[length:var(--t-11)] text-muted-foreground">
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}

function EngineLine({
  title,
  busy,
  error,
  summary,
  detail,
  install,
}: {
  title: string;
  busy: boolean;
  error: string | null;
  summary: string | null;
  detail: string | null;
  install?: string | null;
}) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[length:var(--t-12)] font-medium text-foreground">{title}</p>
      {busy ? (
        <p className="text-[length:var(--t-12)] text-muted-foreground">Checking the engine…</p>
      ) : error ? (
        <p role="status" className="text-[length:var(--t-12)] text-muted-foreground">
          {error}
        </p>
      ) : (
        <>
          <p
            className={cn(
              "text-[length:var(--t-12)]",
              summary?.includes("not installed") ? "text-muted-foreground" : "text-foreground",
            )}
          >
            {summary ?? "No status reported."}
          </p>
          {detail && (
            <p className="break-words text-[length:var(--t-11)] text-muted-foreground">{detail}</p>
          )}
          {install && (
            <p className="text-[length:var(--t-11)] text-muted-foreground">
              Install with{" "}
              <code className="rounded bg-secondary/60 px-1 py-0.5 font-mono text-foreground">
                {install}
              </code>
            </p>
          )}
        </>
      )}
    </div>
  );
}

function SurfaceChoice({
  icon: Icon,
  label,
  active,
  onSelect,
}: {
  icon: (props: { className?: string; strokeWidth?: number; "aria-hidden"?: boolean }) => JSX.Element;
  label: string;
  active: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onSelect}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full border px-3 text-[length:var(--t-12)] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30",
        active
          ? "border-border bg-card text-foreground"
          : "border-transparent bg-secondary/40 text-muted-foreground hover:bg-secondary/70 hover:text-foreground",
      )}
    >
      <Icon className="size-3.5" strokeWidth={1.8} aria-hidden />
      {label}
    </button>
  );
}

const toolInput =
  "min-w-0 flex-1 rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3 py-1.5 text-[length:var(--t-12)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring/60";

const primaryButton =
  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] bg-primary px-3.5 text-[length:var(--t-12)] font-medium text-primary-foreground transition-transform active:scale-[0.97] focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

const secondaryButton =
  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

const dockIconButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-40";
