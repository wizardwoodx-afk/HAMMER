/**
 * Composes return briefings from campaign threads: what advanced, what
 * stalled, the open loops that matter, and the thread that carries the story
 * forward. The absence tier selects a style with its own word budget.
 */

import { stableHash, awayTierFor } from "./types.js";
import type {
  AwayTierValue,
  BriefingSection,
  CampaignThread,
  EpochMs,
  NarrativeDiagnostics,
  ReturnBriefing,
} from "./types.js";
import { BRIEFING_STYLES, STYLE_ORDERS, STYLE_TRIMS } from "./briefings/registry.js";
import { PATTERN_BEATS, PATTERN_RESUMES } from "./threads/registry.js";

export interface ComposerOptions {
  wordBudget?: number;
}

/** The beat and the resume line for one thread pattern. */
export interface ThreadContinuity {
  readonly beat: string;
  readonly resume: string;
}

/** One composer per process. */
export class BriefingComposer {
  private readonly history: ReturnBriefing[] = [];
  private readonly wordBudget: number;

  constructor(options: ComposerOptions = {}) {
    this.wordBudget = options.wordBudget ?? 120;
  }

  /** Compose one briefing from campaign threads. */
  compose(since: EpochMs, now: EpochMs, threads: readonly CampaignThread[], styleKey?: string): ReturnBriefing {
    const tier: AwayTierValue = awayTierFor(now - since);
    const style = styleKey
      ? BRIEFING_STYLES.find((entry) => entry.key === styleKey)
      : BRIEFING_STYLES.find((entry) => entry.awayTier === tier);
    const key = style?.key ?? "plain";
    const budget = style?.wordBudget ?? this.wordBudget;

    const moved = threads.filter((thread) => thread.moved.startsWith("climbed") || thread.moved.startsWith("held"));
    const stalled = threads.filter((thread) => thread.stalled.startsWith("stall"));
    const openLoops = threads.filter(
      (thread) => thread.openLoop.includes("waits") || thread.openLoop.includes("decision"),
    );
    const onThread = threads.filter((thread) => typeof thread.beat === "string" && thread.beat.length > 0);

    const headline =
      threads.length === 0
        ? "quiet while you were away: nothing moved, nothing broke"
        : `${moved.length} of ${threads.length} climbed${
            stalled.length > 0
              ? `, ${stalled.length} stalled${openLoops.length > 0 ? `, ${openLoops.length} loop(s) open` : ""}`
              : ""
          }`;

    const sections: BriefingSection[] = [];
    if (moved.length > 0) {
      sections.push({ heading: "What advanced", lines: moved.map((thread) => `${thread.title}: ${thread.moved}`) });
    }
    if (stalled.length > 0) {
      sections.push({
        heading: "What stalled, honestly",
        lines: stalled.map((thread) => `${thread.title}: ${thread.stalled} — ${thread.openLoop}`),
      });
    }
    if (openLoops.length > 0) {
      sections.push({
        heading: "Open loops that matter",
        lines: openLoops.map((thread) => `${thread.title}: ${thread.openLoop}`),
      });
    }
    if (onThread.length > 0) {
      sections.push({
        heading: "The thread",
        lines: onThread.map((thread) => `${thread.title}: ${thread.beat}`),
      });
    }
    sections.push({
      heading: "The one decision",
      lines: threads.length === 0 ? ["nothing needs you yet"] : [pickTheDecision(threads)],
    });

    const trim = STYLE_TRIMS[key];
    const ordered = STYLE_ORDERS[key] ? STYLE_ORDERS[key](sections) : sections;
    const finalSections = ordered.map((section) => ({
      heading: section.heading,
      lines: trim ? trim(section.lines) : section.lines,
    }));

    const briefing: ReturnBriefing = {
      id: `brief_${stableHash(since + "|" + now + "|" + threads.length)}`,
      awayTier: tier,
      since,
      now,
      headline,
      sections: finalSections,
      openLoopCount: openLoops.length,
      wordBudget: budget,
      styleKey: key,
    };
    this.history.push(briefing);
    return briefing;
  }

  /** The current beat and resume line for a thread pattern. */
  continuityNarrative(patternKey: string, progress: number): ThreadContinuity | null {
    const beatAt = PATTERN_BEATS[patternKey];
    const resume = PATTERN_RESUMES[patternKey];
    if (!beatAt || !resume) return null;
    return { beat: beatAt(progress), resume: resume() };
  }

  /** The briefings composed so far. */
  allBriefings(): readonly ReturnBriefing[] {
    return [...this.history];
  }

  /** Diagnostics over the composer. */
  diagnostics(): NarrativeDiagnostics {
    const byTier: Record<string, number> = {};
    for (const briefing of this.history) {
      byTier[briefing.awayTier] = (byTier[briefing.awayTier] ?? 0) + 1;
    }
    return {
      briefings: this.history.length,
      byTier,
      threads: this.history.reduce(
        (sum, briefing) => sum + briefing.sections.reduce((count, section) => count + section.lines.length, 0),
        0,
      ),
    };
  }
}

function pickTheDecision(threads: readonly CampaignThread[]): string {
  const decision = threads.find((thread) => thread.openLoop.includes("decision"));
  if (decision) return `${decision.title} wants a decision: ${decision.openLoop}`;
  const waiting = threads.find((thread) => thread.openLoop.includes("waits"));
  if (waiting) return `${waiting.title} waits on you: ${waiting.openLoop}`;
  return "nothing waits on you; the climbs continue as planned";
}
