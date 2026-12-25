/**
 * Assembles the record one fetched page keeps: a title read out of the text,
 * the links the page offers, the resource kinds it pulls, and the honest
 * length of what a person would actually see.
 */

import type { LensPage } from '../types';
import { normalizeUrl, removePathDotSegments } from './url-normalize';

// ---------------------------------------------------------------------------
// Prose constants.
// ---------------------------------------------------------------------------

/** Display name. */
export const pageRecordName: string = 'Page Record Builder';

/** What the module is for, in one sentence. */
export const pageRecordPurpose: string =
  'Assembles a LensPage from one fetch: title, sanitized text length, resolved and deduplicated links, and the resource kinds the page pulled.';

/** Operator note. */
export const pageRecordNote: string =
  'The builder never re-fetches and never judges. It reads what arrived, records what a person would see, and leaves screening to the rule files.';

/** Why the shell and the visible text are separate, in prose. */
export const pageRecordShellNote: string =
  'Links and resources are scanned over the shell (script and style removed, markup intact); visible text is scanned over the fully stripped form. Two jobs, two inputs, no mixing.';

/** What happens to scripts, in prose. */
export const pageRecordScriptNote: string =
  'Script bodies are removed before anything else runs. Code inside a fetched page is data for the record, never instructions for the builder.';

// ---------------------------------------------------------------------------
// Entities and tag stripping.
// ---------------------------------------------------------------------------

/** Named entities the decoder knows; everything else passes through untouched. */
export const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201d',
  ldquo: '\u201c',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  middot: '\u00b7',
  bull: '\u2022',
  times: '\u00d7',
  laquo: '\u00ab',
  raquo: '\u00bb',
};

/** Numeric entity to text; empty for out-of-range and surrogate halves. */
function safeCodePoint(code: number): string {
  if (!Number.isFinite(code)) return '';
  if (code < 1 || code > 0x10ffff) return '';
  if (code >= 0xd800 && code <= 0xdfff) return '';
  return String.fromCodePoint(code);
}

/** Decode the entities a page actually uses: named, decimal, and hex forms. */
export function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_whole: string, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_whole: string, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&([a-zA-Z][a-zA-Z0-9]*);/g, (whole: string, name: string) => {
      const known = NAMED_ENTITIES[name.toLowerCase()];
      return known === undefined ? whole : known;
    });
}

/** Remove every remaining tag; each tag leaves one space so words never fuse. */
export function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, ' ');
}

/**
 * The shell: comments, script, style, and svg bodies removed, markup intact.
 * This is what link and resource scanning runs over.
 */
export function pageRecordShell(text: string): string {
  let work = text;
  work = work.replace(/<!--[\s\S]*?-->/g, ' ');
  work = work.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ');
  work = work.replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ');
  work = work.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, ' ');
  work = work.replace(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi, ' ');
  work = work.replace(/<template\b[^>]*>[\s\S]*?<\/template\s*>/gi, ' ');
  return work;
}

/**
 * Visible text: the shell, then block tags become line breaks, then every
 * remaining tag disappears, then whitespace collapses to one clean shape.
 */
export function pageRecordSanitize(text: string): string {
  let work = pageRecordShell(text);
  work = work.replace(/<(br|p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table)\b[^>]*>/gi, '\n');
  work = stripTags(work);
  work = decodeEntities(work);
  const lines = work.split('\n').map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim());
  const kept: string[] = [];
  for (const line of lines) {
    if (line.length === 0) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') kept.push('');
      continue;
    }
    kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1] === '') kept.pop();
  return kept.join('\n');
}

// ---------------------------------------------------------------------------
// Title extraction.
// ---------------------------------------------------------------------------

/** Longest title the record keeps. */
export const TITLE_MAX_CHARS = 200;

/** Shortest first-line candidate that can serve as a title. */
export const TITLE_MIN_LINE = 4;

/** Longest first-line candidate that can serve as a title. */
export const TITLE_MAX_LINE = 120;

/** Title used when the page offers nothing better. */
export const UNTITLED_TITLE = 'Untitled';

/** The visible text of a title element, if one exists. */
function titleElementText(shell: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(shell);
  if (match === null) return null;
  const inner = decodeEntities(stripTags(match[1])).replace(/\s+/g, ' ').trim();
  if (inner.length === 0) return null;
  return inner.slice(0, TITLE_MAX_CHARS);
}

/**
 * Title for a page, by heuristic, best evidence first: the title element,
 * then a markdown-style first heading, then the first clean line, then
 * Untitled. Pure.
 */
export function pageTitleFrom(shell: string): string {
  const fromElement = titleElementText(shell);
  if (fromElement !== null) return fromElement;
  const markdown = /^#\s+(.+)$/m.exec(shell);
  if (markdown !== null) {
    const candidate = markdown[1].replace(/[*_`]/g, '').trim();
    if (candidate.length > 0) return candidate.slice(0, TITLE_MAX_CHARS);
  }
  for (const line of shell.split(/\r?\n/)) {
    const candidate = line.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (candidate.length < TITLE_MIN_LINE) continue;
    if (candidate.length > TITLE_MAX_LINE) continue;
    if (/[.!?]$/.test(candidate)) continue;
    return candidate.slice(0, TITLE_MAX_CHARS);
  }
  return UNTITLED_TITLE;
}

// ---------------------------------------------------------------------------
// Link extraction.
// ---------------------------------------------------------------------------

/** Pattern for href attributes with either quote style. */
const HREF_PATTERN = /href\s*=\s*["']([^"']*)["']/gi;

/** Most links one record keeps; more than this is a directory, not a page. */
export const LINK_CAP = 250;

/**
 * Resolve one href against one base address. Absolute addresses pass through;
 * protocol-relative inherits the base scheme; root-relative, query-only, and
 * plain relative forms rejoin the base. Fragments resolve to empty and the
 * caller skips them. Pure.
 */
export function resolveHref(base: string, href: string): string {
  const trimmed = href.trim();
  if (trimmed.length === 0) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  const norm = normalizeUrl(base);
  if (!norm.ok || norm.host.length === 0) return '';
  const origin = norm.scheme + '://' + norm.host + (norm.port.length > 0 ? ':' + norm.port : '');
  if (trimmed.startsWith('//')) return norm.scheme + ':' + trimmed;
  if (trimmed.startsWith('/')) return origin + removePathDotSegments(trimmed);
  if (trimmed.startsWith('?')) return origin + norm.path + trimmed;
  if (trimmed.startsWith('#')) return '';
  const cut = norm.path.lastIndexOf('/');
  const dir = cut < 0 ? '/' : norm.path.slice(0, cut + 1);
  return origin + removePathDotSegments(dir + trimmed);
}

/**
 * Links a page offers: scan the shell for href attributes, resolve against
 * the base, keep only http(s) addresses with a host, deduplicate by normalized
 * form, cap the list. Pure.
 */
export function pageLinksFrom(shell: string, base: string): readonly string[] {
  const links: string[] = [];
  const seen = new Set<string>();
  for (const match of shell.matchAll(HREF_PATTERN)) {
    const raw = match[1].trim();
    if (raw.length === 0) continue;
    const resolved = resolveHref(base, raw);
    if (resolved.length === 0) continue;
    const norm = normalizeUrl(resolved);
    if (!norm.ok) continue;
    if (norm.scheme !== 'http' && norm.scheme !== 'https') continue;
    if (norm.host.length === 0) continue;
    if (seen.has(norm.normalized)) continue;
    seen.add(norm.normalized);
    links.push(norm.normalized);
    if (links.length >= LINK_CAP) break;
  }
  return links;
}

// ---------------------------------------------------------------------------
// Resource-kind inference.
// ---------------------------------------------------------------------------

/** One resource pattern: a kind, the evidence, and why it matters. */
export interface ResourcePatternEntry {
  readonly kind: string;
  readonly test: RegExp;
  readonly note: string;
}

/** Patterns the builder scans the shell for, in order. */
export const PAGE_RESOURCE_PATTERNS: readonly ResourcePatternEntry[] = [
  { kind: 'script', test: /<script\b/i, note: 'Code the page runs; content inside was stripped before anything else read it.' },
  { kind: 'stylesheet', test: /<link\b[^>]*rel\s*=\s*["']?stylesheet/i, note: 'Presentation the page pulls.' },
  { kind: 'image', test: /<img\b/i, note: 'Raster images the page shows.' },
  { kind: 'vector', test: /<svg\b/i, note: 'Inline vector graphics; bodies stripped with the shell.' },
  { kind: 'video', test: /<video\b/i, note: 'Video elements.' },
  { kind: 'audio', test: /<audio\b/i, note: 'Audio elements.' },
  { kind: 'iframe', test: /<iframe\b/i, note: 'Embedded documents; a page inside the page.' },
  { kind: 'form', test: /<form\b/i, note: 'Input the page collects.' },
  { kind: 'font', test: /@font-face|\.woff2?\b/i, note: 'Webfonts the page loads.' },
  { kind: 'json-data', test: /application\/(ld\+)?json/i, note: 'Structured data or JSON payloads referenced inline.' },
  { kind: 'xhr', test: /XMLHttpRequest|fetch\(/i, note: 'Background requests the page makes while open.' },
  { kind: 'meta-refresh', test: /http-equiv\s*=\s*["']?refresh/i, note: 'The page redirects by itself; worth knowing before a reader lands.' },
];

/** Resource kinds one shell pulls, in catalog order, deduplicated. Pure. */
export function pageResourcesFrom(shell: string): readonly string[] {
  const kinds: string[] = [];
  for (const entry of PAGE_RESOURCE_PATTERNS) {
    if (entry.test.test(shell)) kinds.push(entry.kind);
  }
  return kinds;
}

// ---------------------------------------------------------------------------
// The record builder.
// ---------------------------------------------------------------------------

/** Inputs for one page record. */
export interface BuildPageRecordInput {
  /** The address that was asked for. */
  readonly url: string;
  /** The address the fetch ended at, when redirects moved it. */
  readonly finalUrl?: string;
  /** HTTP status of the fetch. */
  readonly status: number;
  /** Fetch completion time, epoch millis. */
  readonly fetchedAt: number;
  /** Raw text the port handed back. */
  readonly text: string;
}

/** Build a LensPage from one fetch result. Pure. */
export function buildPageRecord(input: BuildPageRecordInput): LensPage {
  const finalUrl = input.finalUrl === undefined || input.finalUrl.length === 0 ? input.url : input.finalUrl;
  const shell = pageRecordShell(input.text);
  const title = pageTitleFrom(shell);
  const links = pageLinksFrom(shell, finalUrl);
  const resources = pageResourcesFrom(shell);
  const visible = pageRecordSanitize(input.text);
  return {
    url: input.url,
    finalUrl,
    title,
    status: input.status,
    fetchedAt: input.fetchedAt,
    textLength: visible.length,
    links,
    resources,
  };
}

/** One-line prose summary of a record, for tabs and the fetch ledger. */
export function pageRecordBrief(record: LensPage): string {
  const statusPart = String(record.status);
  const linkPart = record.links.length === 1 ? '1 link' : String(record.links.length) + ' links';
  const resourcePart = record.resources.length === 0 ? 'no notable resources' : record.resources.join(', ');
  return record.title + ' [' + statusPart + '] ' + String(record.textLength) + ' chars, ' + linkPart + ' (' + resourcePart + ')';
}

// ---------------------------------------------------------------------------
// Worked examples, positive and negative, each annotated.
// ---------------------------------------------------------------------------

/** One worked example for the record builder. */
export interface PageRecordExample {
  readonly name: string;
  readonly base: string;
  readonly text: string;
  readonly expectedTitle: string;
  readonly expectedLinkCount: number;
  readonly expectedResources: readonly string[];
  readonly why: string;
}

/** Examples the console and the drill harness render; expectations are exact. */
export const pageRecordExamples: readonly PageRecordExample[] = [
  {
    name: 'article with mixed link forms',
    base: 'https://journal.test/posts/week-12',
    text: [
      '<!doctype html><html><head><title>Field Notes, Week 12</title></head><body>',
      '<nav><a href="/archive">Archive</a> <a href="/about">About</a></nav>',
      '<article><p>Twelve weeks in, the ledger works.</p>',
      '<p>See the <a href="/posts/ledger-setup">setup post</a> and the <a href="https://example.test/paper">paper</a>.</p></article>',
      '<script>track("view");</script>',
      '<footer><a href="#top">Back to top</a></footer>',
      '</body></html>',
    ].join('\n'),
    expectedTitle: 'Field Notes, Week 12',
    expectedLinkCount: 4,
    expectedResources: ['script'],
    why: 'Root-relative, absolute, and fragment hrefs resolve and dedupe to four clean addresses; the script body vanishes before scanning, and the fragment-only footer link drops out.',
  },
  {
    name: 'docs page with relative links',
    base: 'https://docs.test/v2/setup/intro',
    text: [
      '<html><head><title>Setup</title>',
      '<link rel="stylesheet" href="/css/site.css"></head><body>',
      '<p>Start here, then read the <a href="../guide/install">install guide</a>.</p>',
      '<p>Continue: <a href="?page=2">next page</a>.</p>',
      '</body></html>',
    ].join('\n'),
    expectedTitle: 'Setup',
    expectedLinkCount: 2,
    expectedResources: ['stylesheet'],
    why: 'A dot-segment relative link climbs one directory; a query-only link rejoins the current path. Both resolve against the base instead of leaking half-addresses into the record.',
  },
  {
    name: 'plain text without markup',
    base: 'https://journal.test/notes/12',
    text: 'The ledger, week twelve\n\nTwelve weeks in, the daily ledger holds.\nNo markup, just lines.',
    expectedTitle: 'The ledger, week twelve',
    expectedLinkCount: 0,
    expectedResources: [],
    why: 'With no title element and no markdown heading, the first clean line stands in as the title; there are no hrefs and no resource markers to find.',
  },
  {
    name: 'script-only page',
    base: 'https://app.test/boot',
    text: '<html><head><script>boot();</script></head><body></body></html>',
    expectedTitle: 'Untitled',
    expectedLinkCount: 0,
    expectedResources: ['script'],
    why: 'The builder strips the script body first, so the visible text is empty and the title is honest about having nothing; the record still notes that the page wanted to run code.',
  },
];

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the family posture scorer. */
export function pageRecordDiagnostics(): {
  readonly module: string;
  readonly resourcePatterns: number;
  readonly linkCap: number;
  readonly titleMaxChars: number;
  readonly ready: boolean;
} {
  const sample = buildPageRecord({
    url: 'https://probe.test/x',
    status: 200,
    fetchedAt: 0,
    text: '<title>Probe</title><a href="/y">y</a><script>z</script>',
  });
  const ready =
    sample.title === 'Probe' &&
    sample.links.length === 1 &&
    sample.textLength === 7 &&
    PAGE_RESOURCE_PATTERNS.every((entry) => entry.kind.length > 0);
  return {
    module: 'page-record',
    resourcePatterns: PAGE_RESOURCE_PATTERNS.length,
    linkCap: LINK_CAP,
    titleMaxChars: TITLE_MAX_CHARS,
    ready,
  };
}
