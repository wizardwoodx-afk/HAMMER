/**
 * Web capability transports — search and page reading.
 *
 * Backed by the ZAI function invocations (`web_search`, `page_reader`) in
 * the deployment shell; the engine only sees these narrow ports.
 */

export interface SearchHit {
  url: string;
  name: string;
  snippet: string;
  hostName: string;
  rank: number;
  date: string;
}

export interface WebSearchTransport {
  search(args: { query: string; num?: number; recencyDays?: number }): Promise<SearchHit[]>;
}

export interface PageReaderTransport {
  read(url: string): Promise<{ ok: true; title: string; text: string; status: number } | { ok: false; code: string; message: string }>;
}

/** Strip a raw HTML page down to readable text (used by web.fetch fallback). */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
