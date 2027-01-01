"use client";

/* ============================================================================
   BROWSER import surface — "Bring your sign-ins and history"
   ----------------------------------------------------------------------------
   The start page lists the other browsers found on this computer; picking one
   opens a dialog that chooses what to copy (sign-ins, history), from where,
   and for which sites. Sign-ins are decrypted and written to this browser's
   logins profile entirely in the main process; this surface only ever shows
   counts and site hosts, never a cookie name or value. Nothing is imported
   until the person presses Import.
   ========================================================================= */

import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { InlineActivity } from "@/components/loaders";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Globe, History, KeyRound } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import type { BrowserSignInImportResult } from "@shared/ipc";
import {
  chosenSites,
  historySummaryLine,
  importableProfiles,
  signInSummaryLines,
  signInUnavailableLine,
  type DetectedBrowserInfo,
  type ImportableProfile,
} from "./import-model";

/* The slice of the preload bridge this surface needs, declared locally so the
   pane compiles on its own (same pattern as the dock's tab bridge). */
interface ImportBridge {
  importDetect?: () => Promise<DetectedBrowserInfo[]>;
  importHistory?: (input: {
    browserId: "edge" | "chrome";
    profileDir: string;
    limit?: number;
    sites?: string[];
  }) => Promise<number>;
  importSignIns?: (input: {
    browserId: "edge" | "chrome";
    profileDir: string;
    scope: string;
    sites?: string[];
  }) => Promise<BrowserSignInImportResult>;
  importSites?: (input: {
    browserId: "edge" | "chrome";
    profileDir: string;
  }) => Promise<string[]>;
}

function importBridge(): ImportBridge | undefined {
  const root = window.selfimpulse as unknown as { browserView?: ImportBridge } | undefined;
  return root?.browserView;
}

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return (
    raw
      .replace(/^Error invoking remote method '[^']*':\s*/i, "")
      .replace(/^Error:\s*/i, "")
      .trim() || "Something went wrong."
  );
}

const primaryButtonClass =
  "inline-flex h-8 items-center rounded-[var(--shape-control)] si-key-primary bg-primary px-4 text-[length:var(--t-13)] font-medium text-primary-foreground transition-transform active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50";
const ghostButtonClass =
  "inline-flex h-8 items-center rounded-[var(--shape-control)] px-3 text-[length:var(--t-13)] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50";

interface BrowserImportSectionProps {
  /** The built-in browser scope whose logins profile receives sign-ins. */
  scope: string;
  /** Called after a run that reached the main process, so history can re-read. */
  onImported?: () => void;
}

export function BrowserImportSection({
  scope,
  onImported,
}: BrowserImportSectionProps): JSX.Element | null {
  const [browsers, setBrowsers] = useState<DetectedBrowserInfo[] | null>(null);
  const [open, setOpen] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [includeSignIns, setIncludeSignIns] = useState(true);
  const [includeHistory, setIncludeHistory] = useState(true);
  const [sitesChoice, setSitesChoice] = useState<"all" | "choose">("all");
  const [siteOptions, setSiteOptions] = useState<string[] | null>(null);
  const [pickedSites, setPickedSites] = useState<ReadonlySet<string>>(new Set());
  const [extraSites, setExtraSites] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<string[] | null>(null);
  /* a slow site listing for the previous profile must not land on the next */
  const siteSeq = useRef(0);

  useEffect(() => {
    const api = importBridge();
    if (!api?.importDetect) return;
    let cancelled = false;
    void api
      .importDetect()
      .then((found) => {
        if (!cancelled) setBrowsers(Array.isArray(found) ? found : []);
      })
      .catch(() => {
        if (!cancelled) setBrowsers([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const profiles = useMemo(() => importableProfiles(browsers ?? []), [browsers]);
  const selected = profiles.find((profile) => profile.key === selectedKey) ?? null;
  const groups = useMemo(() => {
    const map = new Map<string, ImportableProfile[]>();
    for (const profile of profiles) {
      const list = map.get(profile.browserLabel) ?? [];
      list.push(profile);
      map.set(profile.browserLabel, list);
    }
    return [...map.entries()];
  }, [profiles]);

  const openFor = useCallback((profile: ImportableProfile) => {
    const api = importBridge();
    setSelectedKey(profile.key);
    setIncludeSignIns(profile.signins);
    setIncludeHistory(profile.history);
    setSitesChoice("all");
    setPickedSites(new Set());
    setExtraSites("");
    setError(null);
    setSummary(null);
    setOpen(true);
    setSiteOptions(null);
    const seq = ++siteSeq.current;
    if (!api?.importSites) {
      setSiteOptions([]);
      return;
    }
    void api
      .importSites({ browserId: profile.browserId, profileDir: profile.profileDir })
      .then((list) => {
        if (seq === siteSeq.current) setSiteOptions(Array.isArray(list) ? list.slice(0, 100) : []);
      })
      .catch(() => {
        if (seq === siteSeq.current) setSiteOptions([]);
      });
  }, []);

  const close = (): void => {
    if (busy) return;
    setOpen(false);
  };

  const runImport = async (): Promise<void> => {
    const api = importBridge();
    if (!api || !selected) return;
    const sites =
      sitesChoice === "all" ? undefined : chosenSites(pickedSites, extraSites);
    if (sitesChoice === "choose" && (!sites || sites.length === 0)) {
      setError("Choose at least one site, or switch to All sites.");
      return;
    }
    if (!includeSignIns && !includeHistory) {
      setError("Choose at least one thing to include.");
      return;
    }
    setBusy(true);
    setError(null);
    const lines: string[] = [];
    try {
      if (includeSignIns && selected.signins) {
        if (!api.importSignIns) throw new Error("The desktop bridge did not answer.");
        lines.push(
          ...signInSummaryLines(
            await api.importSignIns({
              browserId: selected.browserId,
              profileDir: selected.profileDir,
              scope,
              sites,
            }),
          ),
        );
      }
      if (includeHistory && selected.history) {
        if (!api.importHistory) throw new Error("The desktop bridge did not answer.");
        lines.push(
          historySummaryLine(
            await api.importHistory({
              browserId: selected.browserId,
              profileDir: selected.profileDir,
              limit: 200,
              sites,
            }),
          ),
        );
      }
      setSummary(lines);
      onImported?.();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  };

  if (profiles.length === 0) return null;

  const toggleSite = (site: string, checked: boolean): void => {
    setPickedSites((current) => {
      const next = new Set(current);
      if (checked) next.add(site);
      else next.delete(site);
      return next;
    });
  };

  return (
    <>
      <section
        aria-labelledby="browser-import-title"
        className="w-full rounded-[var(--shape-surface)] border border-border bg-card/60 p-3 text-left"
      >
        <div className="flex items-center gap-2 pb-1.5">
          <History className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} aria-hidden />
          <h2
            id="browser-import-title"
            className="min-w-0 flex-1 text-[length:var(--t-12)] font-medium text-foreground"
          >
            Bring your sign-ins and history
          </h2>
        </div>
        <div className="flex flex-col">
          {groups.map(([browserLabel, rows]) => (
            <div key={browserLabel} className="py-1">
              <p className="pb-0.5 text-[length:var(--t-11)] text-muted-foreground">{browserLabel}</p>
              {rows.map((profile) => (
                <div key={profile.key} className="flex items-center gap-2 py-0.5">
                  <Globe
                    className="size-3.5 shrink-0 text-muted-foreground"
                    strokeWidth={1.6}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-[length:var(--t-12)] text-foreground">
                    {profile.profileLabel}
                  </span>
                  <button
                    type="button"
                    onClick={() => openFor(profile)}
                    className="inline-flex h-6 shrink-0 items-center rounded-full border border-border bg-secondary/50 px-3 text-[length:var(--t-11)] font-medium text-foreground transition-colors hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    aria-label={`Import from ${browserLabel} ${profile.profileLabel}`}
                  >
                    Import
                  </button>
                </div>
              ))}
            </div>
          ))}
        </div>
        <p className="pt-1.5 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
          Read only on this computer. You choose what is copied, and nothing is uploaded.
        </p>
      </section>

      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
          else setOpen(true);
        }}
      >
        <DialogContent className="sm:max-w-md" showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle className="text-[length:var(--t-16)]">Import browser data</DialogTitle>
            <DialogDescription className="text-[length:var(--t-12)]">
              Copy saved sign-ins (into this browser&apos;s logins profile) and browsing history from another browser on this computer.
            </DialogDescription>
          </DialogHeader>

          {summary ? (
            <div className="space-y-1.5 rounded-[var(--shape-control)] border border-border bg-secondary/40 px-3 py-2.5">
              {summary.map((line) => (
                <p key={line} className="text-[length:var(--t-12)] leading-relaxed text-foreground">
                  {line}
                </p>
              ))}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <p className="text-[length:var(--t-12)] font-medium text-foreground">From</p>
                <Select
                  value={selectedKey ?? undefined}
                  onValueChange={(key) => {
                    const profile = profiles.find((candidate) => candidate.key === key);
                    if (profile) openFor(profile);
                  }}
                  disabled={busy}
                >
                  <SelectTrigger className="w-full text-[length:var(--t-12)]" aria-label="Source browser profile">
                    <SelectValue placeholder="Choose a browser" />
                  </SelectTrigger>
                  <SelectContent>
                    {profiles.map((profile) => (
                      <SelectItem
                        key={profile.key}
                        value={profile.key}
                        className="text-[length:var(--t-12)]"
                      >
                        {profile.browserLabel} · {profile.profileLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <p className="text-[length:var(--t-12)] font-medium text-foreground">Include</p>
                <label className="flex items-center gap-2 text-[length:var(--t-12)] text-foreground">
                  <Checkbox
                    checked={includeSignIns}
                    disabled={busy || !selected?.signins}
                    onCheckedChange={(value) => setIncludeSignIns(value === true)}
                    aria-label="Include sign-ins"
                  />
                  <KeyRound className="size-3.5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                  <span className="min-w-0 flex-1">Sign-ins</span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {selected?.signins
                      ? "saved cookies"
                      : selected?.signinsReason
                        ? "not available"
                        : "none found"}
                  </span>
                </label>
                {selected && !selected.signins && selected.signinsReason && (
                  <p className="pl-6 text-[length:var(--t-11)] leading-relaxed text-muted-foreground">
                    {signInUnavailableLine(selected.signinsReason, selected.browserLabel)}
                  </p>
                )}
                <label className="flex items-center gap-2 text-[length:var(--t-12)] text-foreground">
                  <Checkbox
                    checked={includeHistory}
                    disabled={busy || !selected?.history}
                    onCheckedChange={(value) => setIncludeHistory(value === true)}
                    aria-label="Include browsing history"
                  />
                  <History className="size-3.5 text-muted-foreground" strokeWidth={1.8} aria-hidden />
                  <span className="min-w-0 flex-1">Browsing history</span>
                  <span className="text-[length:var(--t-11)] text-muted-foreground">
                    {selected?.history ? "recent pages" : "none found"}
                  </span>
                </label>
              </div>

              <div className="space-y-1.5">
                <p className="text-[length:var(--t-12)] font-medium text-foreground">Sites</p>
                <div className="flex items-center gap-4">
                  <label className="flex items-center gap-1.5 text-[length:var(--t-12)] text-foreground">
                    <input
                      type="radio"
                      name="browser-import-sites"
                      checked={sitesChoice === "all"}
                      onChange={() => setSitesChoice("all")}
                      disabled={busy}
                      className="accent-[var(--ring)]"
                    />
                    All sites
                  </label>
                  <label className="flex items-center gap-1.5 text-[length:var(--t-12)] text-foreground">
                    <input
                      type="radio"
                      name="browser-import-sites"
                      checked={sitesChoice === "choose"}
                      onChange={() => setSitesChoice("choose")}
                      disabled={busy}
                      className="accent-[var(--ring)]"
                    />
                    Only sites I choose
                  </label>
                </div>
                {sitesChoice === "choose" && (
                  <div className="space-y-1.5">
                    <div className="max-h-36 overflow-y-auto rounded-[var(--shape-control)] border border-border bg-secondary/30 p-1.5">
                      {siteOptions === null ? (
                        <div className="px-2 py-2">
                          <InlineActivity label="Listing sites" />
                        </div>
                      ) : siteOptions.length === 0 ? (
                        <p className="px-2 py-2 text-[length:var(--t-11)] text-muted-foreground">
                          No sites were listed for this profile. Type one below.
                        </p>
                      ) : (
                        siteOptions.map((site) => (
                          <label
                            key={site}
                            className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[length:var(--t-11)] text-foreground hover:bg-accent/50"
                          >
                            <Checkbox
                              checked={pickedSites.has(site)}
                              disabled={busy}
                              onCheckedChange={(value) => toggleSite(site, value === true)}
                              aria-label={`Only import ${site}`}
                            />
                            <span className="min-w-0 truncate font-mono">{site}</span>
                          </label>
                        ))
                      )}
                    </div>
                    <input
                      value={extraSites}
                      onChange={(e) => setExtraSites(e.target.value)}
                      placeholder="More sites, comma separated"
                      spellCheck={false}
                      aria-label="More sites to import"
                      disabled={busy}
                      className="w-full rounded-[var(--shape-control)] border border-border bg-secondary/50 px-3 py-1.5 font-mono text-[length:var(--t-11)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-ring/60"
                    />
                  </div>
                )}
              </div>

              {error && (
                <p role="alert" className="text-[length:var(--t-11)] text-destructive">
                  {error}
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            {summary ? (
              <button type="button" onClick={close} className={primaryButtonClass}>
                Done
              </button>
            ) : (
              <>
                <button type="button" onClick={close} disabled={busy} className={ghostButtonClass}>
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void runImport()}
                  disabled={busy || !selected || (!includeSignIns && !includeHistory)}
                  className={cn(primaryButtonClass, "gap-2")}
                >
                  {busy ? "Importing…" : "Import"}
                </button>
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
