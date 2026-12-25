"use client";

/* ============================================================================
   SETTINGS → BROWSER — import from another browser.
   ----------------------------------------------------------------------------
   Detects the Edge and Chrome profiles on this computer and imports their
   bookmarks and history into the built-in browser. Reading happens in the
   main process over the standard per-user profile locations; bookmarks
   land in the same local store the browser bar reads, history merges
   into the same capped, deduped history the pane records. Nothing is
   uploaded anywhere, and a profile with neither file type is skipped.
   ========================================================================= */

import { useCallback, useEffect, useState } from "react";
import { OsLoader } from "@/components/loaders";
import { toast } from "@/lib/orbit-toast";
import { BookOpen, History, RefreshCw } from '@/components/ui/icons';
import type { DetectedBrowser } from "@shared/types";
import { GhostButton, SettingsSection, SettingRow, StatusPill, ToggleRow } from "./shared";

/* the browser module's own key (modules/browser) — shared local store */
const BOOKMARKS_KEY = "selfimpulse.browser.bookmarks.v1";

function messageOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "");
  return (
    raw
      .replace(/^Error invoking remote method '[^']*':\s*/i, "")
      .replace(/^Error:\s*/i, "")
      .trim() || "Something went wrong."
  );
}

type Space = "personal" | "work";

/** One sign-in per site for every chat of a space, with a way back out. */
function StaySignedIn() {
  const [keep, setKeep] = useState<boolean | null>(null);
  const [asking, setAsking] = useState<Space | null>(null);
  const signIns = window.selfimpulse?.browserView?.signIns;

  useEffect(() => {
    void signIns?.({}).then((state) => setKeep(state.keep)).catch(() => setKeep(null));
  }, [signIns]);

  if (!signIns || keep === null) return null;

  const change = async (next: boolean) => {
    try {
      setKeep((await signIns({ keep: next })).keep);
    } catch (err) {
      toast.error("That did not save", { description: messageOf(err) });
    }
  };
  const forget = async (space: Space) => {
    if (asking !== space) {
      setAsking(space);
      return;
    }
    setAsking(null);
    try {
      await signIns({ forget: space });
      toast.success(space === "personal" ? "Signed out everywhere in Personal" : "Signed out everywhere in Work");
    } catch (err) {
      toast.error("Could not sign out", { description: messageOf(err) });
    }
  };

  return (
    <SettingsSection label="Signing in">
      <ToggleRow
        title="Stay signed in"
        description="Sign in to a site once and every chat in that space can use it. Personal and Work never share. Pages already open keep what they have until they are reopened."
        checked={keep}
        onCheckedChange={(next: boolean) => void change(next)}
      />
      {(["personal", "work"] as const).map((space) => (
        <SettingRow
          key={space}
          title={space === "personal" ? "Personal sign-ins" : "Work sign-ins"}
          description="The agent can open these sites as you. It stops and asks before it pays, sends, posts or deletes."
          control={
            <GhostButton onClick={() => void forget(space)} className="h-7 px-2 text-[length:var(--t-12)]">
              {asking === space ? "Press again to sign out" : "Sign out everywhere"}
            </GhostButton>
          }
        />
      ))}
    </SettingsSection>
  );
}

export function BrowserTab() {
  const [browsers, setBrowsers] = useState<DetectedBrowser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [done, setDone] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    setError(null);
    try {
      const found = await window.selfimpulse?.browserView?.importDetect?.();
      setBrowsers(found ?? []);
    } catch (err) {
      setBrowsers([]);
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const importBookmarks = async (browserId: "edge" | "chrome", profileDir: string, label: string) => {
    const key = `bm:${browserId}:${profileDir}`;
    setBusy(key);
    try {
      const imported = await window.selfimpulse?.browserView?.importBookmarks?.({
        browserId,
        profileDir
      });
      const rows = imported ?? [];
      let existing: { url: string; title: string }[] = [];
      try {
        const parsed = JSON.parse(window.localStorage.getItem(BOOKMARKS_KEY) ?? "[]") as unknown;
        if (Array.isArray(parsed)) {
          existing = parsed.filter(
            (raw): raw is { url: string; title: string } =>
              Boolean(raw) && typeof (raw as { url?: unknown }).url === "string"
          );
        }
      } catch {
        existing = [];
      }
      const seen = new Set(existing.map((b) => b.url));
      let added = 0;
      for (const bookmark of rows) {
        if (seen.has(bookmark.url)) continue;
        seen.add(bookmark.url);
        existing.push({ url: bookmark.url, title: bookmark.name });
        added += 1;
      }
      window.localStorage.setItem(BOOKMARKS_KEY, JSON.stringify(existing.slice(0, 100)));
      const msg = `Imported ${added} bookmark${added === 1 ? "" : "s"} from ${label}`;
      setDone((d) => ({ ...d, [key]: msg }));
      toast.success(msg);
    } catch (err) {
      toast.error("Bookmark import failed", { description: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  const importHistory = async (browserId: "edge" | "chrome", profileDir: string, label: string) => {
    const key = `hi:${browserId}:${profileDir}`;
    setBusy(key);
    try {
      const added = await window.selfimpulse?.browserView?.importHistory?.({
        browserId,
        profileDir,
        limit: 200
      });
      const msg = `Imported ${added ?? 0} history entr${added === 1 ? "y" : "ies"} from ${label}`;
      setDone((d) => ({ ...d, [key]: msg }));
      toast.success(msg);
    } catch (err) {
      toast.error("History import failed", { description: messageOf(err) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <StaySignedIn />
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-3"
        >
          <p className="min-w-0 flex-1 text-[length:var(--t-12)] text-destructive">{error}</p>
          <GhostButton onClick={() => void load()} className="h-7 px-2 text-[length:var(--t-12)]">
            <RefreshCw className="size-3.5" strokeWidth={1.8} aria-hidden /> Retry
          </GhostButton>
        </div>
      )}

      {browsers === null ? (
        <OsLoader label="Looking for browser profiles" />
      ) : browsers.length === 0 && !error ? (
        <SettingsSection label="Detected browsers">
          <SettingRow
            title="No Edge or Chrome profiles found"
            description="Profiles with a Bookmarks or History file appear here once those browsers have been used."
            control={<StatusPill tone="neutral">Nothing to import</StatusPill>}
          />
        </SettingsSection>
      ) : (
        browsers.map((browser) => (
          <SettingsSection
            key={browser.id}
            label={browser.label}
            hint={`${browser.profiles.length} profile${browser.profiles.length === 1 ? "" : "s"}`}
          >
            {browser.profiles.map((profile) => {
              const label = `${browser.label} · ${profile.label}`;
              const bookmarkMessage = done[`bm:${browser.id}:${profile.dir}`];
              const historyMessage = done[`hi:${browser.id}:${profile.dir}`];
              return (
                <SettingRow
                  key={profile.dir}
                  title={profile.label}
                  description={
                    <>
                      <span className="block">
                        {[
                          profile.bookmarks ? "Bookmarks available" : null,
                          profile.history ? "History available" : null
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      {bookmarkMessage && <span className="block text-success">{bookmarkMessage}</span>}
                      {historyMessage && <span className="block text-success">{historyMessage}</span>}
                    </>
                  }
                  control={
                    <>
                      {profile.bookmarks && (
                        <GhostButton
                          onClick={() => void importBookmarks(browser.id, profile.dir, label)}
                          disabled={busy !== null}
                          className="h-7 px-2 text-[length:var(--t-12)]"
                        >
                          <BookOpen className="size-3.5" strokeWidth={1.8} aria-hidden />
                          {busy === `bm:${browser.id}:${profile.dir}` ? "Importing…" : "Import bookmarks"}
                        </GhostButton>
                      )}
                      {profile.history && (
                        <GhostButton
                          onClick={() => void importHistory(browser.id, profile.dir, label)}
                          disabled={busy !== null}
                          className="h-7 px-2 text-[length:var(--t-12)]"
                        >
                          <History className="size-3.5" strokeWidth={1.8} aria-hidden />
                          {busy === `hi:${browser.id}:${profile.dir}` ? "Importing…" : "Import history"}
                        </GhostButton>
                      )}
                    </>
                  }
                />
              );
            })}
          </SettingsSection>
        ))
      )}
    </div>
  );
}
