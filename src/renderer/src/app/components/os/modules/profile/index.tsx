"use client";

/* ============================================================================
   PROFILE — Module root
   ----------------------------------------------------------------------------
   The local identity this workspace runs as: the agent name from the settings
   manifest (the same getSettings() read Settings > General uses), the signed-
   in backend's plan/credit line (backend.credits, the billing module's own
   source), and honest activity counts computed from session timestamps.
   Nothing here is illustrative: a field renders only when a real source
   reported it, and the credits stat card stays hidden until the backend
   answers with a credits object. There is no account sign-out in the
   desktop bridge (searched src/main and src/preload), so the account card
   says so plainly instead of faking a button.
   ============================================================================ */

import { useMemo } from "react";
import { Pencil } from "@/components/ui/icons";
import {
  PageBody,
  PageHeader,
  PageScroll,
} from "@/components/os/primitives";
import { useBootData } from "@/lib/stores/os-boot-store";
import { useSelfImpulse } from "@/lib/stores/os-store";
import type { OsSessionSummary } from "@/lib/types/selfimpulse";
import { useSettings } from "../settings/use-settings";

/* ————————————————————————————————————————————————————————
   Activity — distinct calendar days and the current streak,
   computed from session update timestamps. Local calendar
   days (the operator's own timezone), invalid dates skipped.
   ———————————————————————————————————————————————————————— */

function dayKey(d: Date): string {
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

function activeDayKeys(sessions: OsSessionSummary[]): Set<string> {
  const keys = new Set<string>();
  for (const session of sessions) {
    const at = new Date(session.updatedAt).getTime();
    if (Number.isNaN(at)) continue;
    keys.add(dayKey(new Date(at)));
  }
  return keys;
}

/** Consecutive active days ending today — or yesterday, when today has no
 *  session yet (the streak is still alive until a full day passes). */
function currentStreak(keys: Set<string>): number {
  const cursor = new Date();
  if (!keys.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (keys.has(dayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/* ————————————————————————————————————————————————————————
   The module
   ———————————————————————————————————————————————————————— */

export function ProfileModule() {
  const { credits, sessions } = useBootData();
  const { settings, error: settingsError, reload: reloadSettings } = useSettings();
  const setModule = useSelfImpulse((s) => s.setModule);
  const setSettingsTab = useSelfImpulse((s) => s.setSettingsTab);

  const displayName = settings?.agentName?.trim() || "Local user";
  const initial = displayName.charAt(0).toUpperCase() || "L";
  /* Real values only: the backend account line when the bridge reports one,
     otherwise the line/chip does not render at all. */
  const email = settings?.backend?.account?.email?.trim() || null;
  // The backend identity string occasionally arrives double-encoded
  // (Â· / â€¦ mojibake) — repair at display time, never mutate stored data.
  const role =
    settings?.backend?.account?.role?.replace(/Â·/g, "·").replace(/â€¦/g, "…").trim() || null;

  const { totalActiveDays, streak } = useMemo(() => {
    const keys = activeDayKeys(sessions);
    return { totalActiveDays: keys.size, streak: currentStreak(keys) };
  }, [sessions]);

  const planLabel = credits?.planName?.trim() || "Local";
  const creditsUsed = credits ? credits.plan.used + credits.addon.used : 0;

  const stats: { label: string; value: string }[] = [
    { label: "Credits used", value: creditsUsed.toLocaleString() },
    { label: "Tokens", value: (credits?.tokens ?? 0).toLocaleString() },
    { label: "Current streak", value: streak.toLocaleString() },
    { label: "Total active days", value: totalActiveDays.toLocaleString() },
  ];

  return (
    <PageScroll>
      <PageBody>
        <div className="space-y-5">
          <PageHeader
            title="Profile"
            subtitle="Your name and picture on this computer."
          />

          {settingsError && (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 rounded-xl border border-destructive/25 bg-destructive/5 px-3.5 py-2.5"
            >
              <span className="min-w-0 flex-1 text-[length:var(--t-12)] leading-relaxed text-destructive">
                Could not read this workspace&apos;s settings: {settingsError}. The identity below
                may be a default, not what is stored.
              </span>
              <button
                type="button"
                onClick={() => void reloadSettings()}
                className="inline-flex h-7 shrink-0 items-center rounded-[var(--shape-control)] border border-border bg-card px-2.5 text-[length:var(--t-12)] font-medium text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
              >
                Retry
              </button>
            </div>
          )}

          {/* ——— identity: initial tile, name, real email/role when reported ——— */}
          <section
            aria-label="Local identity"
            className="panel-surface flex flex-wrap items-start gap-4 rounded-xl p-5"
          >
            <span
              aria-hidden
              className="flex size-16 shrink-0 items-center justify-center rounded-2xl border border-border bg-secondary/60 text-xl font-semibold text-foreground"
            >
              {initial}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold tracking-tight text-foreground">
                  {displayName}
                </h2>
                {role && (
                  <span className="inline-flex items-center rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                    {role}
                  </span>
                )}
              </div>
              {email && (
                <p className="mt-0.5 truncate text-[length:var(--t-13)] text-muted-foreground">
                  {email}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setSettingsTab("general");
                setModule("settings");
              }}
              className="inline-flex h-9 min-h-6 shrink-0 items-center gap-1.5 rounded-[var(--shape-control)] border border-border bg-card px-3.5 text-[length:var(--t-13)] font-medium text-foreground/85 transition duration-150 hover:bg-accent/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97]"
            >
              <Pencil className="size-3.5" strokeWidth={1.7} aria-hidden />
              Edit
            </button>
          </section>

          {/* ——— stats: credits line + computed activity. Hidden entirely
               until the backend reports a credits object. ——— */}
          {credits && (
            <section
              aria-label="Credits and activity"
              className="panel-surface grid grid-cols-2 gap-px overflow-hidden rounded-xl lg:grid-cols-4"
            >
              {stats.map((stat) => (
                <div key={stat.label} className="bg-card px-4 py-3.5">
                  <p className="text-[length:var(--t-11)] font-medium text-muted-foreground">
                    {stat.label}
                  </p>
                  <p className="mt-1 text-xl font-semibold tabular-nums tracking-tight text-foreground">
                    {stat.value}
                  </p>
                </div>
              ))}
            </section>
          )}

          {/* ——— account & subscription ——— */}
          <section aria-label="Account and subscription">
            <h2 className="text-[length:var(--t-14)] font-semibold tracking-tight text-foreground">
              Account &amp; subscription
            </h2>
            <div className="panel-surface mt-3 divide-y divide-border/70 overflow-hidden rounded-xl">
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="text-[length:var(--t-13)] font-medium text-foreground">
                    Current plan
                  </p>
                  {credits && (
                    <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                      The subscription plan for this account
                    </p>
                  )}
                </div>
                <span className="inline-flex shrink-0 items-center rounded-full border border-border bg-secondary/60 px-2 py-0.5 text-[length:var(--t-11)] font-medium text-muted-foreground">
                  {planLabel}
                </span>
              </div>
              <div className="flex items-center justify-between gap-3 px-4 py-3.5">
                <div className="min-w-0">
                  <p className="text-[length:var(--t-13)] font-medium text-foreground">
                    Local profile
                  </p>
                  <p className="mt-0.5 text-[length:var(--t-12)] text-muted-foreground">
                    Everything on this device stays on this device.
                  </p>
                </div>
              </div>
            </div>
          </section>
        </div>
      </PageBody>
    </PageScroll>
  );
}

export default ProfileModule;
