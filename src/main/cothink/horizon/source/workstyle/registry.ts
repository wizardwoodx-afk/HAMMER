import { rhythmPlacementStrategy, rhythmPlacementSlotFor, rhythmPlacementScore, rhythmPlacementNote } from './rhythm-placement';
import { peakAlignmentStrategy, peakAlignmentSlotFor, peakAlignmentScore, peakAlignmentNote } from './peak-alignment';
import { valleyAdminStrategy, valleyAdminSlotFor, valleyAdminScore, valleyAdminNote } from './valley-admin';
import { deepFirstStrategy, deepFirstSlotFor, deepFirstScore, deepFirstNote } from './deep-first';
import { commBatchingStrategy, commBatchingSlotFor, commBatchingScore, commBatchingNote } from './comm-batching';
import { meetingClusteringStrategy, meetingClusteringSlotFor, meetingClusteringScore, meetingClusteringNote } from './meeting-clustering';
import { fragmentationGuardStrategy, fragmentationGuardSlotFor, fragmentationGuardScore, fragmentationGuardNote } from './fragmentation-guard';
import { recoverySlotStrategy, recoverySlotSlotFor, recoverySlotScore, recoverySlotNote } from './recovery-slot';
import { energySlopeStrategy, energySlopeSlotFor, energySlopeScore, energySlopeNote } from './energy-slope';
import { weekdayShapeStrategy, weekdayShapeSlotFor, weekdayShapeScore, weekdayShapeNote } from './weekday-shape';
import { morningPrepStrategy, morningPrepSlotFor, morningPrepScore, morningPrepNote } from './morning-prep';
import { shutdownRitualStrategy, shutdownRitualSlotFor, shutdownRitualScore, shutdownRitualNote } from './shutdown-ritual';
import { interruptionBufferStrategy, interruptionBufferSlotFor, interruptionBufferScore, interruptionBufferNote } from './interruption-buffer';
import { weekShapeStrategy, weekShapeSlotFor, weekShapeScore, weekShapeNote } from './week-shape';
import { postMeetingCooldownStrategy, postMeetingCooldownSlotFor, postMeetingCooldownScore, postMeetingCooldownNote } from './post-meeting-cooldown';
import { morningProtectStrategy, morningProtectSlotFor, morningProtectScore, morningProtectNote } from './morning-protect';
import { eveningProtectStrategy, eveningProtectSlotFor, eveningProtectScore, eveningProtectNote } from './evening-protect';
import { lunchProtectStrategy, lunchProtectSlotFor, lunchProtectScore, lunchProtectNote } from './lunch-protect';
import { bufferPairingStrategy, bufferPairingSlotFor, bufferPairingScore, bufferPairingNote } from './buffer-pairing';
import { slotStackingStrategy, slotStackingSlotFor, slotStackingScore, slotStackingNote } from './slot-stacking';
import { standupAnchorStrategy, standupAnchorSlotFor, standupAnchorScore, standupAnchorNote } from './standup-anchor';
import { focusMarathonStrategy, focusMarathonSlotFor, focusMarathonScore, focusMarathonNote } from './focus-marathon';
import { contextDaySplitStrategy, contextDaySplitSlotFor, contextDaySplitScore, contextDaySplitNote } from './context-day-split';
import { travelDayLightStrategy, travelDayLightSlotFor, travelDayLightScore, travelDayLightNote } from './travel-day-light';
import { interviewDayStrategy, interviewDaySlotFor, interviewDayScore, interviewDayNote } from './interview-day';
import { fridayCloseoutStrategy, fridayCloseoutSlotFor, fridayCloseoutScore, fridayCloseoutNote } from './friday-closeout';
import { sprintBoundaryStrategy, sprintBoundarySlotFor, sprintBoundaryScore, sprintBoundaryNote } from './sprint-boundary';
import { deepAfterLunchStrategy, deepAfterLunchSlotFor, deepAfterLunchScore, deepAfterLunchNote } from './deep-after-lunch';
import { callWindowStrategy, callWindowSlotFor, callWindowScore, callWindowNote } from './call-window';
import { emailZeroMorningStrategy, emailZeroMorningSlotFor, emailZeroMorningScore, emailZeroMorningNote } from './email-zero-morning';
import { handoffWindowStrategy, handoffWindowSlotFor, handoffWindowScore, handoffWindowNote } from './handoff-window';
import { readingWindowStrategy, readingWindowSlotFor, readingWindowScore, readingWindowNote } from './reading-window';
import { adminSweepHourStrategy, adminSweepHourSlotFor, adminSweepHourScore, adminSweepHourNote } from './admin-sweep-hour';
import { splitFocusDayStrategy, splitFocusDaySlotFor, splitFocusDayScore, splitFocusDayNote } from './split-focus-day';
import { quietCloseStrategy, quietCloseSlotFor, quietCloseScore, quietCloseNote } from './quiet-close';
import { meetingAftermathStrategy, meetingAftermathSlotFor, meetingAftermathScore, meetingAftermathNote } from './meeting-aftermath';
import { gymSlotStrategy, gymSlotSlotFor, gymSlotScore, gymSlotNote } from './gym-slot';
import { conferenceSlotStrategy, conferenceSlotSlotFor, conferenceSlotScore, conferenceSlotNote } from './conference-slot';
import { parentCallWindowStrategy, parentCallWindowSlotFor, parentCallWindowScore, parentCallWindowNote } from './parent-call-window';

import type { RunwayItem, WorkstyleSlot, WorkstyleStrategySpec } from '../types';

/** Calendar blocks and profiles are structural: any host shape with these fields works. */
export interface WorkstyleCalendarBlock {
  readonly startAt: number;
  readonly endAt: number;
  readonly title: string;
}

export interface WorkstyleWorkProfile {
  readonly dayStartHour: number;
  readonly dayEndHour: number;
  readonly peakHour: number;
  readonly deepBlockHours: readonly number[];
  readonly meetingHeavyDays: readonly number[];
}

/** A placer turns one item plus a day into a slot (or a quality-0 refusal). */
export type WorkstylePlacer = (item: RunwayItem, calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number) => WorkstyleSlot;

/** Every workstyle strategy, in registry order. */
export const HORIZON_WORKSTYLE_STRATEGIES: readonly WorkstyleStrategySpec[] = [
  rhythmPlacementStrategy,
  peakAlignmentStrategy,
  valleyAdminStrategy,
  deepFirstStrategy,
  commBatchingStrategy,
  meetingClusteringStrategy,
  fragmentationGuardStrategy,
  recoverySlotStrategy,
  energySlopeStrategy,
  weekdayShapeStrategy,
  morningPrepStrategy,
  shutdownRitualStrategy,
  interruptionBufferStrategy,
  weekShapeStrategy,
  postMeetingCooldownStrategy,
  morningProtectStrategy,
  eveningProtectStrategy,
  lunchProtectStrategy,
  bufferPairingStrategy,
  slotStackingStrategy,
  standupAnchorStrategy,
  focusMarathonStrategy,
  contextDaySplitStrategy,
  travelDayLightStrategy,
  interviewDayStrategy,
  fridayCloseoutStrategy,
  sprintBoundaryStrategy,
  deepAfterLunchStrategy,
  callWindowStrategy,
  emailZeroMorningStrategy,
  handoffWindowStrategy,
  readingWindowStrategy,
  adminSweepHourStrategy,
  splitFocusDayStrategy,
  quietCloseStrategy,
  meetingAftermathStrategy,
  gymSlotStrategy,
  conferenceSlotStrategy,
  parentCallWindowStrategy,
];

export const WORKSTYLE_STRATEGY_COUNT = HORIZON_WORKSTYLE_STRATEGIES.length;

/** Key to spec lookup. */
export const WORKSTYLE_REGISTRY: Readonly<Record<string, WorkstyleStrategySpec>> = {
  "rhythm-placement": rhythmPlacementStrategy,
  "peak-alignment": peakAlignmentStrategy,
  "valley-admin": valleyAdminStrategy,
  "deep-first": deepFirstStrategy,
  "comm-batching": commBatchingStrategy,
  "meeting-clustering": meetingClusteringStrategy,
  "fragmentation-guard": fragmentationGuardStrategy,
  "recovery-slot": recoverySlotStrategy,
  "energy-slope": energySlopeStrategy,
  "weekday-shape": weekdayShapeStrategy,
  "morning-prep": morningPrepStrategy,
  "shutdown-ritual": shutdownRitualStrategy,
  "interruption-buffer": interruptionBufferStrategy,
  "week-shape": weekShapeStrategy,
  "post-meeting-cooldown": postMeetingCooldownStrategy,
  "morning-protect": morningProtectStrategy,
  "evening-protect": eveningProtectStrategy,
  "lunch-protect": lunchProtectStrategy,
  "buffer-pairing": bufferPairingStrategy,
  "slot-stacking": slotStackingStrategy,
  "standup-anchor": standupAnchorStrategy,
  "focus-marathon": focusMarathonStrategy,
  "context-day-split": contextDaySplitStrategy,
  "travel-day-light": travelDayLightStrategy,
  "interview-day": interviewDayStrategy,
  "friday-closeout": fridayCloseoutStrategy,
  "sprint-boundary": sprintBoundaryStrategy,
  "deep-after-lunch": deepAfterLunchStrategy,
  "call-window": callWindowStrategy,
  "email-zero-morning": emailZeroMorningStrategy,
  "handoff-window": handoffWindowStrategy,
  "reading-window": readingWindowStrategy,
  "admin-sweep-hour": adminSweepHourStrategy,
  "split-focus-day": splitFocusDayStrategy,
  "quiet-close": quietCloseStrategy,
  "meeting-aftermath": meetingAftermathStrategy,
  "gym-slot": gymSlotStrategy,
  "conference-slot": conferenceSlotStrategy,
  "parent-call-window": parentCallWindowStrategy,
};

/** Placer dispatch: strategy id to slot function. */
export const WORKSTYLE_PLACERS: Readonly<Record<string, WorkstylePlacer>> = {
  "rhythm-placement": rhythmPlacementSlotFor,
  "peak-alignment": peakAlignmentSlotFor,
  "valley-admin": valleyAdminSlotFor,
  "deep-first": deepFirstSlotFor,
  "comm-batching": commBatchingSlotFor,
  "meeting-clustering": meetingClusteringSlotFor,
  "fragmentation-guard": fragmentationGuardSlotFor,
  "recovery-slot": recoverySlotSlotFor,
  "energy-slope": energySlopeSlotFor,
  "weekday-shape": weekdayShapeSlotFor,
  "morning-prep": morningPrepSlotFor,
  "shutdown-ritual": shutdownRitualSlotFor,
  "interruption-buffer": interruptionBufferSlotFor,
  "week-shape": weekShapeSlotFor,
  "post-meeting-cooldown": postMeetingCooldownSlotFor,
  "morning-protect": morningProtectSlotFor,
  "evening-protect": eveningProtectSlotFor,
  "lunch-protect": lunchProtectSlotFor,
  "buffer-pairing": bufferPairingSlotFor,
  "slot-stacking": slotStackingSlotFor,
  "standup-anchor": standupAnchorSlotFor,
  "focus-marathon": focusMarathonSlotFor,
  "context-day-split": contextDaySplitSlotFor,
  "travel-day-light": travelDayLightSlotFor,
  "interview-day": interviewDaySlotFor,
  "friday-closeout": fridayCloseoutSlotFor,
  "sprint-boundary": sprintBoundarySlotFor,
  "deep-after-lunch": deepAfterLunchSlotFor,
  "call-window": callWindowSlotFor,
  "email-zero-morning": emailZeroMorningSlotFor,
  "handoff-window": handoffWindowSlotFor,
  "reading-window": readingWindowSlotFor,
  "admin-sweep-hour": adminSweepHourSlotFor,
  "split-focus-day": splitFocusDaySlotFor,
  "quiet-close": quietCloseSlotFor,
  "meeting-aftermath": meetingAftermathSlotFor,
  "gym-slot": gymSlotSlotFor,
  "conference-slot": conferenceSlotSlotFor,
  "parent-call-window": parentCallWindowSlotFor,
};

/** Hour-quality scorers, exposed for dashboards that draw the day curve. */
export const WORKSTYLE_SCORERS: Readonly<Record<string, (startHour: number, workProfile: WorkstyleWorkProfile) => number>> = {
  "rhythm-placement": rhythmPlacementScore,
  "peak-alignment": peakAlignmentScore,
  "valley-admin": valleyAdminScore,
  "deep-first": deepFirstScore,
  "comm-batching": commBatchingScore,
  "meeting-clustering": meetingClusteringScore,
  "fragmentation-guard": fragmentationGuardScore,
  "recovery-slot": recoverySlotScore,
  "energy-slope": energySlopeScore,
  "weekday-shape": weekdayShapeScore,
  "morning-prep": morningPrepScore,
  "shutdown-ritual": shutdownRitualScore,
  "interruption-buffer": interruptionBufferScore,
  "week-shape": weekShapeScore,
  "post-meeting-cooldown": postMeetingCooldownScore,
  "morning-protect": morningProtectScore,
  "evening-protect": eveningProtectScore,
  "lunch-protect": lunchProtectScore,
  "buffer-pairing": bufferPairingScore,
  "slot-stacking": slotStackingScore,
  "standup-anchor": standupAnchorScore,
  "focus-marathon": focusMarathonScore,
  "context-day-split": contextDaySplitScore,
  "travel-day-light": travelDayLightScore,
  "interview-day": interviewDayScore,
  "friday-closeout": fridayCloseoutScore,
  "sprint-boundary": sprintBoundaryScore,
  "deep-after-lunch": deepAfterLunchScore,
  "call-window": callWindowScore,
  "email-zero-morning": emailZeroMorningScore,
  "handoff-window": handoffWindowScore,
  "reading-window": readingWindowScore,
  "admin-sweep-hour": adminSweepHourScore,
  "split-focus-day": splitFocusDayScore,
  "quiet-close": quietCloseScore,
  "meeting-aftermath": meetingAftermathScore,
  "gym-slot": gymSlotScore,
  "conference-slot": conferenceSlotScore,
  "parent-call-window": parentCallWindowScore,
};

/** Usage notes keyed by strategy id. */
export const WORKSTYLE_NOTES: Readonly<Record<string, string>> = {
  "rhythm-placement": rhythmPlacementNote,
  "peak-alignment": peakAlignmentNote,
  "valley-admin": valleyAdminNote,
  "deep-first": deepFirstNote,
  "comm-batching": commBatchingNote,
  "meeting-clustering": meetingClusteringNote,
  "fragmentation-guard": fragmentationGuardNote,
  "recovery-slot": recoverySlotNote,
  "energy-slope": energySlopeNote,
  "weekday-shape": weekdayShapeNote,
  "morning-prep": morningPrepNote,
  "shutdown-ritual": shutdownRitualNote,
  "interruption-buffer": interruptionBufferNote,
  "week-shape": weekShapeNote,
  "post-meeting-cooldown": postMeetingCooldownNote,
  "morning-protect": morningProtectNote,
  "evening-protect": eveningProtectNote,
  "lunch-protect": lunchProtectNote,
  "buffer-pairing": bufferPairingNote,
  "slot-stacking": slotStackingNote,
  "standup-anchor": standupAnchorNote,
  "focus-marathon": focusMarathonNote,
  "context-day-split": contextDaySplitNote,
  "travel-day-light": travelDayLightNote,
  "interview-day": interviewDayNote,
  "friday-closeout": fridayCloseoutNote,
  "sprint-boundary": sprintBoundaryNote,
  "deep-after-lunch": deepAfterLunchNote,
  "call-window": callWindowNote,
  "email-zero-morning": emailZeroMorningNote,
  "handoff-window": handoffWindowNote,
  "reading-window": readingWindowNote,
  "admin-sweep-hour": adminSweepHourNote,
  "split-focus-day": splitFocusDayNote,
  "quiet-close": quietCloseNote,
  "meeting-aftermath": meetingAftermathNote,
  "gym-slot": gymSlotNote,
  "conference-slot": conferenceSlotNote,
  "parent-call-window": parentCallWindowNote,
};

/** Best slot across all strategies: highest quality wins, refusals lose. */
export function bestSlotFor(item: RunwayItem, calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number): WorkstyleSlot | null {
  let best: WorkstyleSlot | null = null;
  for (const strategy of HORIZON_WORKSTYLE_STRATEGIES) {
    const place = WORKSTYLE_PLACERS[strategy.id];
    if (!place) continue;
    const slot = place(item, calendar, workProfile, dayStart);
    if (slot.quality === 0) continue;
    if (best === null || slot.quality > best.quality) best = slot;
  }
  return best;
}

/** All non-refused slots for one item, for calendars that show alternatives. */
export function slotOptionsFor(item: RunwayItem, calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number): readonly WorkstyleSlot[] {
  const options: WorkstyleSlot[] = [];
  for (const strategy of HORIZON_WORKSTYLE_STRATEGIES) {
    const place = WORKSTYLE_PLACERS[strategy.id];
    if (!place) continue;
    const slot = place(item, calendar, workProfile, dayStart);
    if (slot.quality > 0) options.push(slot);
  }
  return options.sort((a, b) => b.quality - a.quality);
}

/** Strategies that place a given slot kind. */
export function strategiesForSlotKind(kind: 'deep' | 'admin' | 'comms' | 'rest'): readonly WorkstyleStrategySpec[] {
  const kinds: Readonly<Record<string, 'deep' | 'admin' | 'comms' | 'rest'>> = {
    "rhythm-placement": "deep",
    "peak-alignment": "deep",
    "valley-admin": "admin",
    "deep-first": "deep",
    "comm-batching": "comms",
    "meeting-clustering": "admin",
    "fragmentation-guard": "deep",
    "recovery-slot": "rest",
    "energy-slope": "deep",
    "weekday-shape": "admin",
    "morning-prep": "admin",
    "shutdown-ritual": "admin",
    "interruption-buffer": "comms",
    "week-shape": "admin",
    "post-meeting-cooldown": "deep",
    "morning-protect": "deep",
    "evening-protect": "rest",
    "lunch-protect": "rest",
    "buffer-pairing": "admin",
    "slot-stacking": "admin",
    "standup-anchor": "admin",
    "focus-marathon": "deep",
    "context-day-split": "deep",
    "travel-day-light": "rest",
    "interview-day": "comms",
    "friday-closeout": "admin",
    "sprint-boundary": "admin",
    "deep-after-lunch": "deep",
    "call-window": "comms",
    "email-zero-morning": "comms",
    "handoff-window": "admin",
    "reading-window": "admin",
    "admin-sweep-hour": "admin",
    "split-focus-day": "deep",
    "quiet-close": "rest",
    "meeting-aftermath": "comms",
    "gym-slot": "rest",
    "conference-slot": "comms",
    "parent-call-window": "comms",
  };
  return HORIZON_WORKSTYLE_STRATEGIES.filter((strategy) => kinds[strategy.id] === kind);
}

/** Prose note for one strategy id, or a stable fallback line. */
export function workstyleNoteFor(strategyId: string): string {
  return WORKSTYLE_NOTES[strategyId] ?? 'No note recorded for this strategy.';
}

/** Full-day plan across strategies: each item placed by its best slot, no overlap. */
export function planDayFor(items: readonly RunwayItem[], calendar: readonly WorkstyleCalendarBlock[], workProfile: WorkstyleWorkProfile, dayStart: number): readonly WorkstyleSlot[] {
  const slots: WorkstyleSlot[] = [];
  const blocked: WorkstyleCalendarBlock[] = [...calendar];
  for (const item of items) {
    const slot = bestSlotFor(item, blocked, workProfile, dayStart);
    if (slot === null) continue;
    slots.push(slot);
    blocked.push({ startAt: slot.startAt, endAt: slot.endAt, title: item.title });
  }
  return slots;
}

/** Load balance across a day’s placed slots, with the dominant kind named. */
export function dayLoadBalance(slots: readonly WorkstyleSlot[]): { deep: number; admin: number; comms: number; rest: number; dominant: 'deep' | 'admin' | 'comms' | 'rest' | 'none' } {
  const counts = { deep: 0, admin: 0, comms: 0, rest: 0 };
  for (const slot of slots) {
    switch (slot.kind) {
      case 'deep':
        counts.deep++;
        break;
      case 'admin':
        counts.admin++;
        break;
      case 'comms':
        counts.comms++;
        break;
      case 'rest':
        counts.rest++;
        break;
    }
  }
  let dominant: 'deep' | 'admin' | 'comms' | 'rest' | 'none' = 'none';
  let bestCount = 0;
  const entries: readonly { kind: 'deep' | 'admin' | 'comms' | 'rest'; count: number }[] = [
    { kind: 'deep', count: counts.deep },
    { kind: 'admin', count: counts.admin },
    { kind: 'comms', count: counts.comms },
    { kind: 'rest', count: counts.rest },
  ];
  for (const entry of entries) {
    if (entry.count > bestCount) { bestCount = entry.count; dominant = entry.kind; }
  }
  return { deep: counts.deep, admin: counts.admin, comms: counts.comms, rest: counts.rest, dominant };
}

/** Band label for a placed slot. */
export function slotQualityBand(slot: WorkstyleSlot): 'refused' | 'acceptable' | 'good' | 'prime' {
  if (slot.quality === 0) return 'refused';
  if (slot.quality >= 0.75) return 'prime';
  if (slot.quality >= 0.5) return 'good';
  return 'acceptable';
}
