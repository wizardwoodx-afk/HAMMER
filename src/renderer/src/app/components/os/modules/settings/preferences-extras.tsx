"use client";

/* ============================================================================
   SETTINGS · GENERAL — timeline & activity preferences
   ----------------------------------------------------------------------------
   How the session timeline presents itself: how much tool detail a turn
   opens with, whether long message bodies fold to their first lines, and
   whether the floating pills for running background work show at all.
   Every control writes straight to the workspace store (and persists on
   this device); there is no separate save step.
   ========================================================================= */

import { useSelfImpulse, type TimelineDetail } from "@/lib/stores/os-store";
import { cn } from "@/lib/utils";
import { SettingsSection, SettingRow, ToggleRow } from "./shared";

const TIMELINE_OPTIONS: {
  value: TimelineDetail;
  label: string;
  description: string;
}[] = [
  {
    value: "detailed",
    label: "Detailed",
    description: "Expands shell output and edits, and shows subagents separately.",
  },
  {
    value: "compact",
    label: "Compact",
    description: "Collapses tool cards by default.",
  },
];

export function PreferencesExtras() {
  const timelineDetail = useSelfImpulse((s) => s.timelineDetail);
  const setTimelineDetail = useSelfImpulse((s) => s.setTimelineDetail);
  const collapseLongMessages = useSelfImpulse((s) => s.collapseLongMessages);
  const setCollapseLongMessages = useSelfImpulse((s) => s.setCollapseLongMessages);
  const showBackgroundActivity = useSelfImpulse((s) => s.showBackgroundActivity);
  const setShowBackgroundActivity = useSelfImpulse((s) => s.setShowBackgroundActivity);

  const activeTimeline = TIMELINE_OPTIONS.find((o) => o.value === timelineDetail);

  return (
    <SettingsSection label="Timeline & activity">
      <SettingRow
        title="Timeline detail"
        description={activeTimeline?.description ?? "How much tool detail a turn opens with."}
        control={
          <div
            role="radiogroup"
            aria-label="Timeline detail"
            className="flex shrink-0 items-center gap-1 rounded-[var(--shape-control)] border border-border bg-secondary/50 p-1"
          >
            {TIMELINE_OPTIONS.map((option) => {
              const active = timelineDetail === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  onClick={() => setTimelineDetail(option.value)}
                  className={cn(
                    "h-7 rounded-[var(--shape-control)] px-3 text-[length:var(--t-12)] font-medium transition-[background-color,color,transform] duration-200 ease-out",
                    "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30 active:scale-[0.97] active:duration-100",
                    active
                      ? "bg-background text-foreground shadow-[0_1px_2px_color-mix(in_oklch,var(--foreground)_12%,transparent)]"
                      : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        }
      >
        <ul className="space-y-1">
          {TIMELINE_OPTIONS.map((option) => (
            <li
              key={option.value}
              className="text-[length:var(--t-11)] leading-relaxed text-muted-foreground"
            >
              <span className="font-medium text-foreground/80">{option.label}</span> —{" "}
              {option.description}
            </li>
          ))}
        </ul>
      </SettingRow>

      <ToggleRow
        title="Collapse long messages"
        description="Fold long messages to their first lines; expand one when you need the rest."
        checked={collapseLongMessages}
        onCheckedChange={setCollapseLongMessages}
      />

      <ToggleRow
        title="Background activity"
        description="Show the floating pills for running subagents and shells."
        checked={showBackgroundActivity}
        onCheckedChange={setShowBackgroundActivity}
      />
    </SettingsSection>
  );
}
