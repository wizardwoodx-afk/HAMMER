/**
 * ----------------------------------------------------------------------------
 *
 * Acceptance criterion kind that judges the lens session's last fetched page:
 * the right address, a good enough status, and a body large enough to be real.
 *
 */

import type { CriterionContext, CriterionKindValue, CriterionResult, DriveCriterionKind } from '../types';

// ---------------------------------------------------------------------------
// Prose.
// ---------------------------------------------------------------------------

/** Display name for this criterion kind. */
export const urlLoadsName: string = "Url Loads";

/** What this kind verifies, in one sentence. */
export const urlLoadsPurpose: string = "Passes when the lens session's last fetched page matches the requested address with at least the wanted status and body size.";

/** Operator note. */
export const urlLoadsNote: string = "Status and byte floor are the check. What the page says is the text-matches kind's business.";

/** Where verification looks first, in prose. */
export const urlLoadsVerifyOrder: string = "Session lens record first: match the page address, then compare status, then compare body length. Nothing else is consulted.";

/** How this kind usually mis-fires, in prose. */
export const urlLoadsFailureMode: string = "Redirects change the final address, so exact matching fails on pages that bounce. Use prefix mode, or aim the criterion at the address the lens actually lands on.";

/** How the loop should escalate against this kind, in prose. */
export const urlLoadsStallBehavior: string = "A 4xx after a retry is a wrong address, and a 5xx is a server refusing work. Change the address or the approach; do not hammer the same endpoint.";

/** Id note for criteria built from this kind. */
export const urlLoadsIdNote: string = "Criteria built from this kind get ids like c-url-loads-6, one sequence per session.";

/** The criterion string form the builder parses for this kind. */
export const urlLoadsCriterionForm: string = "url-loads :: <description> :: url=\"<address>\"; minStatus=\"<int>\"; minBytes=\"<int>\"; match=\"<exact|prefix>\"";

/** Scheme note: why the param should carry its scheme. */
export const urlLoadsSchemeNote: string = "The lens records absolute addresses with their scheme; a param without one still works under exact mode, but the match should say http or https explicitly.";

// ---------------------------------------------------------------------------
// Param catalog.
// ---------------------------------------------------------------------------

/** One param this kind reads, with its build-time meaning. */
export interface UrlLoadsParamEntry {
  readonly key: string;
  readonly required: boolean;
  readonly meaning: string;
  readonly defaultValue: string;
}

/** Params this kind reads. Params outside this catalog are rejected at build time. */
export const urlLoadsParamEntries: readonly UrlLoadsParamEntry[] = [
  {
    key: "url",
    required: true,
    meaning: "The address the lens must have loaded, compared after trailing-slash normalization.",
    defaultValue: "",
  },
  {
    key: "minStatus",
    required: false,
    meaning: "The lowest HTTP status that counts as loaded, as an integer between 100 and 599.",
    defaultValue: "200",
  },
  {
    key: "minBytes",
    required: false,
    meaning: "The smallest body length that counts as a real page, in characters of extracted text.",
    defaultValue: "200",
  },
  {
    key: "match",
    required: false,
    meaning: "How the loaded address is matched against the url param: exact or prefix.",
    defaultValue: "exact",
  },
];

// ---------------------------------------------------------------------------
// Match modes and status bands.
// ---------------------------------------------------------------------------

/** One way the loaded page address may match the expected address. */
export interface UrlLoadsMatchModeEntry {
  readonly mode: string;
  readonly meaning: string;
}

/** Match modes this kind understands, in the order they are documented. */
export const urlLoadsMatchModes: readonly UrlLoadsMatchModeEntry[] = [
  { mode: "exact", meaning: "Normalized addresses are equal, ignoring one trailing slash." },
  { mode: "prefix", meaning: "The loaded address starts with the expected address; query strings and paths may extend it." },
];

/** The match mode used when the param is absent. */
export const urlLoadsDefaultMatchMode: string = "exact";

/** Mode strings this kind accepts. */
export const urlLoadsKnownMatchModes: readonly string[] =
  urlLoadsMatchModes.map((entry) => entry.mode);

/** One HTTP status band and how this kind reads it. */
export interface UrlLoadsStatusBandEntry {
  readonly band: string;
  readonly low: number;
  readonly high: number;
  readonly reading: string;
  readonly note: string;
}

/** Status bands, so stall reports can name the class of trouble. */
export const urlLoadsStatusBands: readonly UrlLoadsStatusBandEntry[] = [
  { band: "informational", low: 100, high: 199, reading: "provisional", note: "Rare in a final page record; treat the fetch as unfinished." },
  { band: "success", low: 200, high: 299, reading: "loaded", note: "The address served content. The band this kind accepts by default." },
  { band: "redirect", low: 300, high: 399, reading: "redirected", note: "The address moved. Check whether the lens record is the landing page or the bounce." },
  { band: "client-error", low: 400, high: 499, reading: "refused", note: "The address rejected the request. Fix the address, the auth, or the approach." },
  { band: "server-error", low: 500, high: 599, reading: "server trouble", note: "The other side failed. Back off, retry once, then change the approach." },
];

/** The band one status falls in, with its reading. */
export function urlLoadsStatusBand(status: number): string {
  const band = urlLoadsStatusBands.find((entry) => status >= entry.low && status <= entry.high);
  return band ? band.reading : "unclassified status";
}

// ---------------------------------------------------------------------------
// Byte bands.
// ---------------------------------------------------------------------------

/** One body-size band, for receipts that say what kind of page came back. */
export interface UrlLoadsByteBandEntry {
  readonly band: string;
  /** Highest byte count that falls in this band. */
  readonly maxBytes: number;
  readonly reading: string;
  readonly note: string;
}

/** Byte bands, judged from the lens record's extracted text length. */
export const urlLoadsByteBands: readonly UrlLoadsByteBandEntry[] = [
  { band: "empty", maxBytes: 0, reading: "no readable text", note: "The address answered with a shell or an error page." },
  { band: "stub", maxBytes: 199, reading: "a stub of text", note: "Enough for a health endpoint; thin for a page someone must read." },
  { band: "thin", maxBytes: 999, reading: "a thin page", note: "A short answer or a login wall; check what the lens extracted." },
  { band: "solid", maxBytes: Number.MAX_SAFE_INTEGER, reading: "a substantial page", note: "Real content by length; only reading judges whether it answers the goal." },
];

/** The band one body length falls in. Deterministic. */
export function urlLoadsByteBand(bytes: number): string {
  const band = urlLoadsByteBands.find((entry) => bytes <= entry.maxBytes);
  return band ? band.band : "solid";
}

/** Render one lens page record for a stall report or receipt. */
export interface UrlLoadsPageRecord {
  readonly url: string;
  readonly status: number;
  readonly textLength: number;
}

/** One-line rendering of a lens record: address, status, band, bytes. */
export function urlLoadsDescribePage(page: UrlLoadsPageRecord): string {
  return quote(urlLoadsNormalizeUrl(page.url)) + " returned status " + String(page.status) +
    " (" + urlLoadsStatusBand(page.status) + ") with " + String(page.textLength) +
    " characters (" + urlLoadsByteBand(page.textLength) + ")";
}

/** Defaults applied when a param is absent. */
export const urlLoadsDefaults = {
  minStatus: "200",
  minBytes: "200",
  match: urlLoadsDefaultMatchMode,
} as const;

/** Detail lines are clipped to this many characters. */
export const urlLoadsMaxDetailLength: number = 280;

// ---------------------------------------------------------------------------
// Pure helpers.
// ---------------------------------------------------------------------------

/** Quote a value for a detail line. */
function quote(value: string): string {
  return '"' + value + '"';
}

/** Clip a detail line to the house detail budget. */
export function urlLoadsClipDetail(detail: string): string {
  return detail.length <= urlLoadsMaxDetailLength
    ? detail
    : detail.slice(0, urlLoadsMaxDetailLength - 1) + "…";
}

/** Normalize an address param: trim, collapse whitespace, drop one trailing slash. */
export function urlLoadsNormalizeUrl(raw: string): string {
  const candidate = raw.trim().replace(/\s+/g, "");
  return candidate.length > 1 && candidate.endsWith("/") ? candidate.slice(0, -1) : candidate;
}

/** Parse the minStatus param. Returns null outside the documented range. */
export function urlLoadsParseMinStatus(raw: string | undefined): number | null {
  const trimmed = (raw ?? urlLoadsDefaults.minStatus).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (Number.isNaN(parsed) || parsed < 100 || parsed > 599) return null;
  return parsed;
}

/** Parse the minBytes param. Returns null for anything but a non-negative integer. */
export function urlLoadsParseMinBytes(raw: string | undefined): number | null {
  const trimmed = (raw ?? urlLoadsDefaults.minBytes).trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isNaN(parsed) ? null : parsed;
}

/** Parse the match mode param. Returns null when the value is not a known mode. */
export function urlLoadsParseMatchMode(raw: string | undefined): string | null {
  const candidate = (raw ?? urlLoadsDefaults.match).trim().toLowerCase();
  return urlLoadsKnownMatchModes.includes(candidate) ? candidate : null;
}

/** Test the loaded address against the expected address under a match mode. */
export function urlLoadsMatches(expected: string, loaded: string, mode: string): boolean {
  if (mode === "prefix") return loaded.startsWith(expected);
  return loaded === expected;
}

// ---------------------------------------------------------------------------
// Verifier.
// ---------------------------------------------------------------------------

/** Unsatisfied result with the detail budget applied. */
function urlLoadsUnsatisfied(detail: string): CriterionResult {
  return { satisfied: false, detail: urlLoadsClipDetail(detail) };
}

/** Compile params into a verifier. Pure: same params, same verdicts, forever. */
export function urlLoadsVerifier(params: Readonly<Record<string, string>>): (ctx: CriterionContext) => CriterionResult {
  const expectedUrl = urlLoadsNormalizeUrl(params.url ?? "");
  const minStatus = urlLoadsParseMinStatus(params.minStatus);
  const minBytes = urlLoadsParseMinBytes(params.minBytes);
  const mode = urlLoadsParseMatchMode(params.match);

  return (ctx: CriterionContext): CriterionResult => {
    if (expectedUrl.length === 0) {
      return urlLoadsUnsatisfied("param \"url\" is missing or empty; there is no address to check against.");
    }
    if (minStatus === null) {
      return urlLoadsUnsatisfied("param \"minStatus\" is " + quote(params.minStatus ?? "") + "; use an integer between 100 and 599.");
    }
    if (minBytes === null) {
      return urlLoadsUnsatisfied("param \"minBytes\" is " + quote(params.minBytes ?? "") + "; use a non-negative integer.");
    }
    if (mode === null) {
      return urlLoadsUnsatisfied("param \"match\" is " + quote(params.match ?? "") + "; known modes are " + urlLoadsKnownMatchModes.join(", ") + ".");
    }
    const page = ctx.lensPage;
    if (!page) {
      return urlLoadsUnsatisfied("no page has been fetched in this session yet; fetch " + quote(expectedUrl) + ", then re-verify.");
    }
    const loadedUrl = urlLoadsNormalizeUrl(page.url);
    if (!urlLoadsMatches(expectedUrl, loadedUrl, mode)) {
      return urlLoadsUnsatisfied("the lens last loaded " + quote(loadedUrl) + ", which does not " + (mode === "prefix" ? "start with" : "equal") + " " + quote(expectedUrl) + ".");
    }
    if (page.status < minStatus) {
      return urlLoadsUnsatisfied(
        quote(loadedUrl) + " returned status " + String(page.status) + " (" + urlLoadsStatusBand(page.status) + "); the criterion wants at least " + String(minStatus) + "."
      );
    }
    if (page.textLength < minBytes) {
      return urlLoadsUnsatisfied(
        quote(loadedUrl) + " returned status " + String(page.status) + " but only " + String(page.textLength) +
        " characters of text (" + urlLoadsByteBand(page.textLength) + "); the criterion wants at least " + String(minBytes) + "."
      );
    }
    return {
      satisfied: true,
      detail: quote(loadedUrl) + " returned status " + String(page.status) + " with " + String(page.textLength) +
        " characters — satisfied.",
    };
  };
}

// ---------------------------------------------------------------------------
// Describe.
// ---------------------------------------------------------------------------

/** Render the params as one human line, for receipts and the console. */
export function urlLoadsDescribe(params: Readonly<Record<string, string>>): string {
  const expectedUrl = urlLoadsNormalizeUrl(params.url ?? "");
  const minStatus = urlLoadsParseMinStatus(params.minStatus);
  const minBytes = urlLoadsParseMinBytes(params.minBytes);
  const mode = urlLoadsParseMatchMode(params.match) ?? urlLoadsDefaultMatchMode;
  if (expectedUrl.length === 0) {
    return "url-loads criterion with no url param; it can never pass.";
  }
  if (minStatus === null || minBytes === null) {
    return "url-loads criterion with an unreadable threshold param; it can never pass.";
  }
  return "succeeds when " + quote(expectedUrl) + " loads with status " + String(minStatus) +
    " or better and " + String(minBytes) + " characters or more (" + mode + " match)";
}

// ---------------------------------------------------------------------------
// Param warnings.
// ---------------------------------------------------------------------------

/** Build-time advisories for suspicious but legal params. Deterministic. */
export function urlLoadsParamWarnings(params: Readonly<Record<string, string>>): readonly string[] {
  const warnings: string[] = [];
  const expectedUrl = urlLoadsNormalizeUrl(params.url ?? "");
  const minStatus = urlLoadsParseMinStatus(params.minStatus);
  const minBytes = urlLoadsParseMinBytes(params.minBytes);
  if (expectedUrl.length > 0 && !/^https?:\/\//.test(expectedUrl)) {
    warnings.push("the address carries no scheme; the lens records absolute addresses, so the match may never land.");
  }
  if (minStatus !== null && minStatus >= 300) {
    warnings.push("minStatus " + String(minStatus) + " accepts redirects and errors as loaded; usually that is a placeholder, not an intent.");
  }
  if (minBytes !== null && minBytes > 100000) {
    warnings.push("minBytes " + String(minBytes) + " is a large floor; sparse pages will fail it even when they answer the goal.");
  }
  return warnings;
}

// ---------------------------------------------------------------------------
// Worked examples.
// ---------------------------------------------------------------------------

/** One worked example: the goal, the criterion string, and why it verifies. */
export interface UrlLoadsExample {
  readonly goal: string;
  readonly criterion: string;
  readonly why: string;
}

/** Worked examples used by the console, the goal packs, and the drill harness. */
export const urlLoadsExamples: readonly UrlLoadsExample[] = [
  {
    goal: "Read the vendor's own support article before following its steps locally.",
    criterion: "url-loads :: the vendor article loads for reading :: url=\"https://example.com/support/backup-agent\"; minBytes=\"600\"",
    why: "A stub or paywall page would pass a status-only check; the byte floor asks for real content.",
  },
  {
    goal: "Confirm the local service is answering on its health endpoint.",
    criterion: "url-loads :: the local service answers health checks :: url=\"http://127.0.0.1:8787/healthz\"; minStatus=\"200\"; minBytes=\"20\"",
    why: "Health endpoints answer with a few characters; a small byte floor still proves the body arrived.",
  },
  {
    goal: "Land on the release index even when the site redirects between mirrors.",
    criterion: "url-loads :: the release index is reachable :: url=\"https://example.com/releases\"; match=\"prefix\"",
    why: "Prefix mode accepts mirror paths the site appends after redirecting the base address.",
  },
  {
    goal: "Check the archive index served real content before scraping dates from it.",
    criterion: "url-loads :: the archive index carries a real body :: url=\"https://example.com/archive\"; minBytes=\"1000\"",
    why: "The byte floor turns a login wall or an empty shell into a visible miss instead of a quiet pass.",
  },
];

// ---------------------------------------------------------------------------
// Stall hints.
// ---------------------------------------------------------------------------

/** What to try when this kind keeps failing, in escalation order. */
export const urlLoadsStallHints: readonly string[] = [
  "Read the lens record once: the loaded address usually differs from the criterion by a redirect, a trailing slash, or a scheme.",
  "A 404 after one retry means the address is wrong; search the site for the moved page instead of re-fetching.",
  "A 5xx means the other side is struggling; wait one tick, retry once, then pick a different source.",
  "If the status passes but the byte floor fails, the page may be a shell that renders elsewhere; check what the lens extracted.",
  "After three fetches with no pass, ask the user for a mirror or a different address.",
];

/** Kinds that pair well with this one on the same step. */
export const urlLoadsCompanions: readonly string[] = [
  "text-matches",
  "file-exists",
];

// ---------------------------------------------------------------------------
// Verify notes.
// ---------------------------------------------------------------------------

/** Invariants this verifier keeps. Each one is checked by the drill harness. */
export const urlLoadsVerifyNotes: readonly string[] = [
  "Pure and deterministic: the verdict depends only on the compiled params and the ctx lens record.",
  "No network at verify time: the page record comes from the lens session, never from a live fetch.",
  "Address normalization is applied identically at build and verify time, so params and records agree.",
  "Empty or invalid params verify unsatisfied with a named issue; nothing throws.",
  "Detail lines carry the status band and byte count, clipped to the house detail budget.",
  "The page record is rendered by one function everywhere, so receipts cannot disagree with verdicts.",
];

// ---------------------------------------------------------------------------
// Kind spec.
// ---------------------------------------------------------------------------

/** The drive criterion kind for fetched pages. */
export const urlLoadsKind: DriveCriterionKind = {
  id: "url-loads" as CriterionKindValue,
  name: urlLoadsName,
  purpose: urlLoadsPurpose,
  note: urlLoadsNote,
  paramSpec: urlLoadsParamEntries.map((entry) => ({
    key: entry.key,
    required: entry.required,
    meaning: entry.meaning,
  })),
  compile: urlLoadsVerifier,
  example: {
    goal: urlLoadsExamples[0].goal,
    criterion: urlLoadsExamples[0].criterion,
  },
};

// ---------------------------------------------------------------------------
// Diagnostics.
// ---------------------------------------------------------------------------

/** Deterministic diagnostics snapshot for the registry and the console. */
export function urlLoadsDiagnostics(): {
  kind: string;
  name: string;
  params: number;
  requiredParams: number;
  matchModes: number;
  statusBands: number;
  examples: number;
  ready: boolean;
} {
  return {
    kind: "url-loads",
    name: urlLoadsName,
    params: urlLoadsParamEntries.length,
    requiredParams: urlLoadsParamEntries.filter((entry) => entry.required).length,
    matchModes: urlLoadsMatchModes.length,
    statusBands: urlLoadsStatusBands.length,
    examples: urlLoadsExamples.length,
    ready: urlLoadsParamEntries.some((entry) => entry.key === "url" && entry.required)
      && urlLoadsKnownMatchModes.includes(urlLoadsDefaults.match)
      && urlLoadsParseMinStatus(urlLoadsDefaults.minStatus) === 200
      && urlLoadsExamples.length > 0,
  };
}
