/* ============================================================================
   BROWSER import model — pure decisions for "bring your browser data over"
   ----------------------------------------------------------------------------
   The start page lists the other browsers found on this computer and opens an
   import dialog for one profile. Everything here is data-in/data-out so the
   decisions (which profiles are importable, what the site filter means, what
   the honest result line says) are unit-testable without a bridge or a DOM.
   ========================================================================= */

import type { BrowserSignInImportResult } from "@shared/ipc";

/**
 * Stable reason codes the main process attaches when a profile has saved
 * sign-ins that cannot be read. Kept in sync with the main-process
 * `SignInFailureReason`; mapped to plain sentences here.
 */
export type SignInUnavailableReason =
  | "no-signins-file"
  | "locked"
  | "copy-failed"
  | "sqlite-unavailable"
  | "sqlite-open-failed"
  | "query-failed"
  | "key-unseal-failed"
  | "app-bound"
  | "zero-decryptable";

/** One profile of another browser, as detection reports it. */
export interface BrowserProfileInfo {
  dir: string;
  label: string;
  bookmarks: boolean;
  history: boolean;
  /** Present only when saved sign-ins can actually be imported. */
  signins?: boolean;
  /** Why sign-ins are not offered, when a Cookies file exists but is unreadable. */
  signinsReason?: SignInUnavailableReason | string;
}

export interface DetectedBrowserInfo {
  /** 'edge' | 'chrome' for the wired sources; kept open for future ones. */
  id: string;
  label: string;
  profiles: BrowserProfileInfo[];
}

/** One row of the dialog's From list. */
export interface ImportableProfile {
  key: string;
  browserId: "edge" | "chrome";
  profileDir: string;
  browserLabel: string;
  profileLabel: string;
  history: boolean;
  signins: boolean;
  /** Set when sign-ins exist but cannot be read; the dialog explains it. */
  signinsReason?: string;
}

/** Profiles that can bring at least something over, flattened for the dialog. */
export function importableProfiles(
  browsers: readonly DetectedBrowserInfo[],
): ImportableProfile[] {
  const out: ImportableProfile[] = [];
  for (const browser of browsers) {
    if (browser.id !== "edge" && browser.id !== "chrome") continue;
    for (const profile of browser.profiles) {
      const signins = profile.signins === true;
      if (!profile.history && !signins) continue;
      out.push({
        key: `${browser.id}:${profile.dir}`,
        browserId: browser.id,
        profileDir: profile.dir,
        browserLabel: browser.label,
        profileLabel: profile.label,
        history: profile.history,
        signins,
        ...(profile.signinsReason ? { signinsReason: profile.signinsReason } : {}),
      });
    }
  }
  return out;
}

/**
 * One plain sentence for why the Sign-ins option is unavailable. Says "can't
 * read" honestly -- it never promises a checkbox that would only error.
 */
export function signInUnavailableLine(
  reason: string | undefined,
  browserLabel?: string,
): string {
  switch (reason) {
    case "app-bound":
      return "Newer Chrome/Edge encrypt sign-ins in a way this build can't read yet.";
    case "locked":
      return `Close ${browserLabel ?? "the other browser"} and reopen this panel: it keeps its sign-ins file locked while running.`;
    case "key-unseal-failed":
      return "Windows could not unseal this browser's saved sign-ins for this app.";
    case "zero-decryptable":
      return "This browser's saved sign-ins could not be decrypted.";
    case "no-signins-file":
      return "This profile has no saved sign-ins.";
    default:
      return "This browser's saved sign-ins file could not be read.";
  }
}

/** What the person typed in the extra-sites field, split and deduped. */
export function splitSitesInput(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of text.split(/[\s,;]+/)) {
    const site = part.trim().toLowerCase();
    if (!site || seen.has(site)) continue;
    seen.add(site);
    out.push(site);
    if (out.length >= 100) break;
  }
  return out;
}

/** The chosen sites for one run: checkbox picks plus typed extras. */
export function chosenSites(
  picked: ReadonlySet<string>,
  extraText: string,
): string[] {
  const all = [...picked, ...splitSitesInput(extraText)];
  return [...new Set(all)];
}

/**
 * Honest result lines for a sign-in import. Counts and sites only; a run the
 * OS key blocked says so instead of claiming success.
 */
export function signInSummaryLines(result: BrowserSignInImportResult): string[] {
  const lines: string[] = [];
  if (!result.keyAvailable) {
    lines.push(
      "Sign-ins were not imported: this browser protects them with a key this app could not open.",
    );
    return lines;
  }
  if (result.imported > 0) {
    lines.push(
      `Imported ${result.imported} sign-in${result.imported === 1 ? "" : "s"} across ${
        result.hosts.length
      } site${result.hosts.length === 1 ? "" : "s"}.`,
    );
  } else {
    lines.push("No saved sign-ins were imported.");
  }
  if (result.skipped > 0) {
    lines.push(
      `${result.skipped} saved cookie${result.skipped === 1 ? "" : "s"} used an encryption this app cannot read and were left behind.`,
    );
  }
  if (result.failed > 0) {
    lines.push(
      `${result.failed} sign-in${result.failed === 1 ? "" : "s"} could not be saved to the browser profile.`,
    );
  }
  return lines;
}

export function historySummaryLine(added: number): string {
  if (added > 0) return `Imported ${added} history entr${added === 1 ? "y" : "ies"}.`;
  return "No new history entries: they are already in your browser.";
}
