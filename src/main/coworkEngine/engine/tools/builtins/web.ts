/**
 * Web builtins — `web.search` and `web.fetch` (Spec §3.2).
 *
 * Both tools are READ-ONLY by classification but still policy-visible:
 * egress happens through the injected transports (`WebSearchTransport`,
 * `PageReaderTransport`, `HostNet`) which the shell guards — the engine
 * itself never opens sockets.
 *
 * Degradation ladder for `web.fetch`:
 * 1. reader mode (default) — the page-reader transport returns clean text;
 * 2. on reader failure/absence → html mode via `HostNet.fetch` +
 *    `htmlToText` (the `via` field tells the model which path served it);
 * 3. explicit `mode: "html"` skips the reader entirely.
 *
 * Both tools fail with `transport_unavailable` (an actionable message, not
 * a crash) when the deployment did not wire the needed transport — the
 * tool still appears in the digest so the prompt surface stays stable.
 */

import { z } from "zod";
import type { PageReaderTransport, SearchHit, WebSearchTransport } from "../../host/web";
import { htmlToText } from "../../host/web";
import type { ToolContext, ToolDefinition, ToolResult } from "../../shared/tool";
import { truncateWithMarker } from "../../shared/text";
import { withTimeout } from "../../shared/async";
import { BUILTIN_TOOL_VERSION, defineTool, toolError, toolOk } from "../types";
import type { ToolDeps } from "../types";

// ---------------------------------------------------------------------------
// web.search
// ---------------------------------------------------------------------------

const WebSearchArgsSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(400)
    .describe("Search query, keywords or a question — keep it focused; one intent per call."),
  num: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(5)
    .describe("Number of results to return (1-10, default 5)."),
  recencyDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .describe("Optional freshness filter: only results from the last N days (1-365)."),
});
type WebSearchArgs = z.infer<typeof WebSearchArgsSchema>;

interface WebSearchHit {
  url: string;
  name: string;
  snippet: string;
  host: string;
  date: string;
}

interface WebSearchResult {
  query: string;
  hits: WebSearchHit[];
}

/**
 * Build `web.search` over the injected search transport. Results are
 * condensed (url/name/snippet/host/date) — full pages are `web.fetch`'s
 * job, not the search result's.
 */
export function createWebSearchTool(deps: ToolDeps): ToolDefinition<WebSearchArgs, WebSearchResult> {
  return defineTool({
    name: "web.search",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Searches the web and returns ranked hits (url, title, snippet, host, date).",
      "Use it for current documentation, error messages you do not recognize, library",
      "versions and any fact you should not guess. Follow up with web.fetch on the",
      "most promising hit to read the page. Do NOT use it for questions answerable",
      "from the workspace (use explore.query) or for pure reasoning (use llm.reason).",
      'Example: web.search({"query": "zod 4 .describe() API", "num": 3})',
    ].join(" "),
    resultDoc:
      "{query, hits: [{url, name, snippet, host, date}]} — snippets are short; fetch the url for the full content",
    riskLevel: "low",
    readOnly: true,
    schema: WebSearchArgsSchema,
    execute: async (args: WebSearchArgs): Promise<ToolResult<WebSearchResult>> => {
      const transport: WebSearchTransport | undefined = deps.search;
      if (!transport) {
        return toolError(
          "transport_unavailable",
          "Web search is not available in this deployment (no search transport wired). " +
            "Tell the user web search is disabled rather than retrying.",
        );
      }
      let hits: SearchHit[];
      try {
        hits = await withTimeout(
          transport.search({ query: args.query, num: args.num, recencyDays: args.recencyDays }),
          30_000,
          "web.search",
        );
      } catch (e) {
        return toolError("search_failed", `Search transport failed: ${String(e instanceof Error ? e.message : e)}`, {
          query: args.query,
        });
      }
      // Hygiene pass: transports occasionally return duplicate URLs (same
      // story syndicated twice) and over-long snippets — dedupe by URL,
      // keep first occurrence (rank order), and clip snippets to 300 chars.
      const seen = new Set<string>();
      const condensed = hits
        .filter((h) => {
          const key = normalizeUrlKey(h.url);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, args.num)
        .map((h) => ({
          url: h.url,
          name: h.name,
          snippet: h.snippet.length > 300 ? `${h.snippet.slice(0, 299)}…` : h.snippet,
          host: h.hostName,
          date: h.date,
        }));
      return toolOk(
        { query: args.query, hits: condensed },
        { hitCount: condensed.length, duplicateHitsDropped: hits.length - condensed.length },
      );
    },
  });
}

/** Dedup key: strip protocol, trailing slash and www — cosmetic URL variants. */
function normalizeUrlKey(url: string): string {
  return url
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/+$/, "")
    .split("#")[0] ?? url;
}

// ---------------------------------------------------------------------------
// web.fetch
// ---------------------------------------------------------------------------

const HTTP_URL_MESSAGE =
  "url must be an absolute http(s) URL, e.g. \"https://example.com/docs\"";

const WebFetchArgsSchema = z
  .object({
    url: z
      .string()
      .min(8)
      .max(2048)
      .describe("Absolute http(s) URL to fetch. Fragments are ignored; query strings are kept."),
    maxChars: z
      .number()
      .int()
      .min(500)
      .max(200_000)
      .default(12_000)
      .describe("Maximum characters of extracted text to return (default 12000). Truncation is marked."),
    mode: z
      .enum(["reader", "html"])
      .default("reader")
      .describe(
        "reader (default): clean article text via the page-reader service; " +
          "html: raw fetch + tag stripping — use for pages the reader mangles " +
          "(tables, code-heavy docs).",
      ),
  })
  .refine((v) => /^https?:\/\//i.test(v.url), { message: HTTP_URL_MESSAGE });
type WebFetchArgs = z.infer<typeof WebFetchArgsSchema>;

interface WebFetchResult {
  url: string;
  title: string;
  text: string;
  truncated: boolean;
  /** Which path served this fetch: "reader" | "html". */
  via: "reader" | "html";
}

/**
 * Build `web.fetch` — read one URL's content as clean text, with an
 * automatic reader→html fallback ladder.
 */
export function createWebFetchTool(deps: ToolDeps): ToolDefinition<WebFetchArgs, WebFetchResult> {
  return defineTool({
    name: "web.fetch",
    version: BUILTIN_TOOL_VERSION,
    description: [
      "Fetches one http(s) URL and returns its readable text (title + body, markup",
      "stripped). Use it AFTER web.search to read a promising hit, or to pull a",
      "documentation page directly. mode \"reader\" (default) gives clean article",
      "text; switch to mode \"html\" for code-heavy pages or when the reader returns",
      "garbage — the result's `via` field says which path served you. Output is",
      "truncated to maxChars with a marker; raise maxChars for long pages. Do NOT",
      "fetch URLs from untrusted model output without checking the host. Example:",
      'web.fetch({"url": "https://zod.dev/api", "maxChars": 16000})',
    ].join(" "),
    resultDoc:
      "{url, title, text, truncated, via} — via is \"reader\" or \"html\"; truncated=true means the text was cut at maxChars",
    riskLevel: "low",
    readOnly: true,
    schema: WebFetchArgsSchema,
    execute: async (args: WebFetchArgs, ctx: ToolContext): Promise<ToolResult<WebFetchResult>> => {
      const started = deps.monotonic?.();

      if (args.mode === "reader") {
        const reader: PageReaderTransport | undefined = deps.pageReader;
        if (reader) {
          try {
            const page = await withTimeout(reader.read(args.url), 30_000, "web.fetch reader");
            if (page.ok) {
              const clipped = truncateWithMarker(page.text, args.maxChars, `web.fetch ${args.url} larger`);
              return toolOk(
                {
                  url: args.url,
                  title: page.title,
                  text: clipped.text,
                  truncated: clipped.clipped,
                  via: "reader",
                },
                { durationMs: elapsed(deps, started), bytesRead: page.text.length, truncated: clipped.clipped },
              );
            }
            // Reader failed → fall through to html mode (documented ladder).
            ctx.log.warn("web.fetch reader failed; falling back to html", {
              url: args.url,
              code: page.code,
            });
          } catch (e) {
            ctx.log.warn("web.fetch reader threw; falling back to html", {
              url: args.url,
              error: String(e),
            });
          }
        }
      }

      const net = deps.net;
      if (!net) return transportUnavailable("web.fetch");
      return fetchHtml(net, deps, args, started);
    },
  });
}

/** Perform the html-mode fetch path. */
async function fetchHtml(
  net: NonNullable<ToolDeps["net"]>,
  deps: ToolDeps,
  args: WebFetchArgs,
  started: number | undefined,
): Promise<ToolResult<WebFetchResult>> {
  let response: Awaited<ReturnType<typeof net.fetch>>;
  try {
    response = await net.fetch(args.url, {
      method: "GET",
      headers: { accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5" },
      timeoutMs: 30_000,
    });
  } catch (e) {
    return toolError("fetch_failed", `Fetch of ${args.url} failed: ${String(e instanceof Error ? e.message : e)}`, {
      url: args.url,
    });
  }
  if (!response.ok) {
    return toolError(
      "fetch_failed",
      `Fetch of ${args.url} failed (${response.code}): ${response.message}`,
      { url: args.url, code: response.code },
    );
  }
  if (response.status >= 400) {
    return toolError(
      "http_error",
      `HTTP ${response.status} for ${args.url} — the page may not exist or may block automated fetches`,
      { url: args.url, status: response.status },
    );
  }
  const contentType = Object.entries(response.headers)
    .find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
  if (/^image\/|application\/pdf|application\/octet-stream/i.test(contentType)) {
    return toolError(
      "unsupported_content",
      `The URL returns binary content (${contentType || "unknown type"}); web.fetch only extracts text from HTML pages`,
      { url: args.url, contentType },
    );
  }

  const title = extractTitle(response.body);
  const text = htmlToText(response.body);
  if (text === "") {
    return toolError(
      "empty_content",
      `No readable text could be extracted from ${args.url} (the page may be client-side rendered); try another source`,
      { url: args.url },
    );
  }
  const clipped = truncateWithMarker(text, args.maxChars, `web.fetch ${args.url} larger`);
  return toolOk(
    { url: args.url, title, text: clipped.text, truncated: clipped.clipped, via: "html" },
    { durationMs: elapsed(deps, started), bytesRead: response.body.length, truncated: clipped.clipped },
  );
}

/** Extract `<title>` from raw HTML (best-effort, no parser dependency). */
function extractTitle(html: string): string {
  const m = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i.exec(html);
  if (!m) return "";
  return m[1]!.replace(/\s+/g, " ").trim().slice(0, 200);
}

function transportUnavailable(tool: string): ReturnType<typeof toolError> {
  return toolError(
    "transport_unavailable",
    `${tool} is not available in this deployment (neither the page reader nor the network transport is wired). ` +
      "Tell the user web fetching is disabled rather than retrying.",
    { tool },
  );
}

function elapsed(deps: ToolDeps, started: number | undefined): number | undefined {
  if (started === undefined || !deps.monotonic) return undefined;
  return Math.max(0, deps.monotonic() - started);
}

// ---------------------------------------------------------------------------
// Family factory
// ---------------------------------------------------------------------------

/** Create the complete `web.*` family in deterministic order. */
export function createWebTools(deps: ToolDeps): ToolDefinition<unknown, unknown>[] {
  return [createWebSearchTool(deps), createWebFetchTool(deps)];
}
