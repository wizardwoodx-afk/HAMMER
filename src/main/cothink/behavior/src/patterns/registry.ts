import { hourCurveMine, hourCurveDeviation, hourCurveCovers } from './hour-curve';
import { weekdayCurveMine, weekdayCurveDeviation, weekdayCurveCovers } from './weekday-curve';
import { sessionRhythmMine, sessionRhythmDeviation, sessionRhythmCovers } from './session-rhythm';
import { focusWindowMine, focusWindowDeviation, focusWindowCovers } from './focus-window';
import { batchWindowMine, batchWindowDeviation, batchWindowCovers } from './batch-window';
import { deepWorkBandMine, deepWorkBandDeviation, deepWorkBandCovers } from './deep-work-band';
import { fragmentTendencyMine, fragmentTendencyDeviation, fragmentTendencyCovers } from './fragment-tendency';
import { procrastinationSignatureMine, procrastinationSignatureDeviation, procrastinationSignatureCovers } from './procrastination-signature';
import { contextSwitchLoopMine, contextSwitchLoopDeviation, contextSwitchLoopCovers } from './context-switch-loop';
import { communicationWindowMine, communicationWindowDeviation, communicationWindowCovers } from './communication-window';
import { errandRhythmMine, errandRhythmDeviation, errandRhythmCovers } from './errand-rhythm';
import { weeklyWaveMine, weeklyWaveDeviation, weeklyWaveCovers } from './weekly-wave';
import { monthWaveMine, monthWaveDeviation, monthWaveCovers } from './month-wave';
import { recoveryCycleMine, recoveryCycleDeviation, recoveryCycleCovers } from './recovery-cycle';
import { morningRampMine, morningRampDeviation, morningRampCovers } from './morning-ramp';
import { eveningWindDownMine, eveningWindDownDeviation, eveningWindDownCovers } from './evening-wind-down';
import { midweekPeakMine, midweekPeakDeviation, midweekPeakCovers } from './midweek-peak';
import { fridayFadeMine, fridayFadeDeviation, fridayFadeCovers } from './friday-fade';
import { postMeetingBurstMine, postMeetingBurstDeviation, postMeetingBurstCovers } from './post-meeting-burst';
import { lunchDipMine, lunchDipDeviation, lunchDipCovers } from './lunch-dip';
import { earlyBirdBandMine, earlyBirdBandDeviation, earlyBirdBandCovers } from './early-bird-band';
import { nightOwlBandMine, nightOwlBandDeviation, nightOwlBandCovers } from './night-owl-band';
import { twoPeakDayMine, twoPeakDayDeviation, twoPeakDayCovers } from './two-peak-day';
import { singlePeakDayMine, singlePeakDayDeviation, singlePeakDayCovers } from './single-peak-day';
import { steadyAllDayMine, steadyAllDayDeviation, steadyAllDayCovers } from './steady-all-day';
import { weekendProjectorMine, weekendProjectorDeviation, weekendProjectorCovers } from './weekend-projector';
import { mondayScatterMine, mondayScatterDeviation, mondayScatterCovers } from './monday-scatter';
import { preHolidaySprintMine, preHolidaySprintDeviation, preHolidaySprintCovers } from './pre-holiday-sprint';
import { standupBurstMine, standupBurstDeviation, standupBurstCovers } from './standup-burst';
import { sundayPlanningMine, sundayPlanningDeviation, sundayPlanningCovers } from './sunday-planning';
import { lateNightTailMine, lateNightTailDeviation, lateNightTailCovers } from './late-night-tail';
import { multiGapMorningMine, multiGapMorningDeviation, multiGapMorningCovers } from './multi-gap-morning';
import { weekendErrandBandMine, weekendErrandBandDeviation, weekendErrandBandCovers } from './weekend-errand-band';
import { meetingAnchorMine, meetingAnchorDeviation, meetingAnchorCovers } from './meeting-anchor';
import { fridayShipWindowMine, fridayShipWindowDeviation, fridayShipWindowCovers } from './friday-ship-window';
import { monthEndCloseMine, monthEndCloseDeviation, monthEndCloseCovers } from './month-end-close';
import { emailMorningSweepMine, emailMorningSweepDeviation, emailMorningSweepCovers } from './email-morning-sweep';
import { contextReturnSpeedMine, contextReturnSpeedDeviation, contextReturnSpeedCovers } from './context-return-speed';
import { postVacationSurgeMine, postVacationSurgeDeviation, postVacationSurgeCovers } from './post-vacation-surge';
import { deadlineWeekCompressionMine, deadlineWeekCompressionDeviation, deadlineWeekCompressionCovers } from './deadline-week-compression';
import { quietFridayAfternoonMine, quietFridayAfternoonDeviation, quietFridayAfternoonCovers } from './quiet-friday-afternoon';

import type { BehaviorEvent, RhythmPattern } from '../types';

/** Mine every rhythm pattern from the event stream. */
export function mineAllRhythms(events: readonly BehaviorEvent[]): readonly RhythmPattern[] {
  return [
    hourCurveMine(events),
    weekdayCurveMine(events),
    sessionRhythmMine(events),
    focusWindowMine(events),
    batchWindowMine(events),
    deepWorkBandMine(events),
    fragmentTendencyMine(events),
    procrastinationSignatureMine(events),
    contextSwitchLoopMine(events),
    communicationWindowMine(events),
    errandRhythmMine(events),
    weeklyWaveMine(events),
    monthWaveMine(events),
    recoveryCycleMine(events),
    morningRampMine(events),
    eveningWindDownMine(events),
    midweekPeakMine(events),
    fridayFadeMine(events),
    postMeetingBurstMine(events),
    lunchDipMine(events),
    earlyBirdBandMine(events),
    nightOwlBandMine(events),
    twoPeakDayMine(events),
    singlePeakDayMine(events),
    steadyAllDayMine(events),
    weekendProjectorMine(events),
    mondayScatterMine(events),
    preHolidaySprintMine(events),
    standupBurstMine(events),
    sundayPlanningMine(events),
    lateNightTailMine(events),
    multiGapMorningMine(events),
    weekendErrandBandMine(events),
    meetingAnchorMine(events),
    fridayShipWindowMine(events),
    monthEndCloseMine(events),
    emailMorningSweepMine(events),
    contextReturnSpeedMine(events),
    postVacationSurgeMine(events),
    deadlineWeekCompressionMine(events),
    quietFridayAfternoonMine(events),
  ];
}

export const RHYTHM_MINER_COUNT = 41;

/** Strongest patterns first, weak ones dropped. */
export function strongRhythms(events: readonly BehaviorEvent[], floor: number): readonly RhythmPattern[] {
  return mineAllRhythms(events).filter((p) => p.strength >= floor).sort((a, b) => b.strength - a.strength);
}

/** Deviation dispatch by pattern id. */
export function rhythmDeviation(pattern: RhythmPattern, events: readonly BehaviorEvent[]): number {
  switch (pattern.id) {
    case 'hour-curve': return hourCurveDeviation(pattern, events);
    case 'weekday-curve': return weekdayCurveDeviation(pattern, events);
    case 'session-rhythm': return sessionRhythmDeviation(pattern, events);
    case 'focus-window': return focusWindowDeviation(pattern, events);
    case 'batch-window': return batchWindowDeviation(pattern, events);
    case 'deep-work-band': return deepWorkBandDeviation(pattern, events);
    case 'fragment-tendency': return fragmentTendencyDeviation(pattern, events);
    case 'procrastination-signature': return procrastinationSignatureDeviation(pattern, events);
    case 'context-switch-loop': return contextSwitchLoopDeviation(pattern, events);
    case 'communication-window': return communicationWindowDeviation(pattern, events);
    case 'errand-rhythm': return errandRhythmDeviation(pattern, events);
    case 'weekly-wave': return weeklyWaveDeviation(pattern, events);
    case 'month-wave': return monthWaveDeviation(pattern, events);
    case 'recovery-cycle': return recoveryCycleDeviation(pattern, events);
    case 'morning-ramp': return morningRampDeviation(pattern, events);
    case 'evening-wind-down': return eveningWindDownDeviation(pattern, events);
    case 'midweek-peak': return midweekPeakDeviation(pattern, events);
    case 'friday-fade': return fridayFadeDeviation(pattern, events);
    case 'post-meeting-burst': return postMeetingBurstDeviation(pattern, events);
    case 'lunch-dip': return lunchDipDeviation(pattern, events);
    case 'early-bird-band': return earlyBirdBandDeviation(pattern, events);
    case 'night-owl-band': return nightOwlBandDeviation(pattern, events);
    case 'two-peak-day': return twoPeakDayDeviation(pattern, events);
    case 'single-peak-day': return singlePeakDayDeviation(pattern, events);
    case 'steady-all-day': return steadyAllDayDeviation(pattern, events);
    case 'weekend-projector': return weekendProjectorDeviation(pattern, events);
    case 'monday-scatter': return mondayScatterDeviation(pattern, events);
    case 'pre-holiday-sprint': return preHolidaySprintDeviation(pattern, events);
    case 'standup-burst': return standupBurstDeviation(pattern, events);
    case 'sunday-planning': return sundayPlanningDeviation(pattern, events);
    case 'late-night-tail': return lateNightTailDeviation(pattern, events);
    case 'multi-gap-morning': return multiGapMorningDeviation(pattern, events);
    case 'weekend-errand-band': return weekendErrandBandDeviation(pattern, events);
    case 'meeting-anchor': return meetingAnchorDeviation(pattern, events);
    case 'friday-ship-window': return fridayShipWindowDeviation(pattern, events);
    case 'month-end-close': return monthEndCloseDeviation(pattern, events);
    case 'email-morning-sweep': return emailMorningSweepDeviation(pattern, events);
    case 'context-return-speed': return contextReturnSpeedDeviation(pattern, events);
    case 'post-vacation-surge': return postVacationSurgeDeviation(pattern, events);
    case 'deadline-week-compression': return deadlineWeekCompressionDeviation(pattern, events);
    case 'quiet-friday-afternoon': return quietFridayAfternoonDeviation(pattern, events);
    default: return 0;
  }
}

/** Coverage dispatch: does the moment sit inside a mined band? */
export function rhythmCovers(pattern: RhythmPattern, at: number): boolean {
  switch (pattern.id) {
    case 'hour-curve': return hourCurveCovers(at, pattern);
    case 'weekday-curve': return weekdayCurveCovers(at, pattern);
    case 'session-rhythm': return sessionRhythmCovers(at, pattern);
    case 'focus-window': return focusWindowCovers(at, pattern);
    case 'batch-window': return batchWindowCovers(at, pattern);
    case 'deep-work-band': return deepWorkBandCovers(at, pattern);
    case 'fragment-tendency': return fragmentTendencyCovers(at, pattern);
    case 'procrastination-signature': return procrastinationSignatureCovers(at, pattern);
    case 'context-switch-loop': return contextSwitchLoopCovers(at, pattern);
    case 'communication-window': return communicationWindowCovers(at, pattern);
    case 'errand-rhythm': return errandRhythmCovers(at, pattern);
    case 'weekly-wave': return weeklyWaveCovers(at, pattern);
    case 'month-wave': return monthWaveCovers(at, pattern);
    case 'recovery-cycle': return recoveryCycleCovers(at, pattern);
    case 'morning-ramp': return morningRampCovers(at, pattern);
    case 'evening-wind-down': return eveningWindDownCovers(at, pattern);
    case 'midweek-peak': return midweekPeakCovers(at, pattern);
    case 'friday-fade': return fridayFadeCovers(at, pattern);
    case 'post-meeting-burst': return postMeetingBurstCovers(at, pattern);
    case 'lunch-dip': return lunchDipCovers(at, pattern);
    case 'early-bird-band': return earlyBirdBandCovers(at, pattern);
    case 'night-owl-band': return nightOwlBandCovers(at, pattern);
    case 'two-peak-day': return twoPeakDayCovers(at, pattern);
    case 'single-peak-day': return singlePeakDayCovers(at, pattern);
    case 'steady-all-day': return steadyAllDayCovers(at, pattern);
    case 'weekend-projector': return weekendProjectorCovers(at, pattern);
    case 'monday-scatter': return mondayScatterCovers(at, pattern);
    case 'pre-holiday-sprint': return preHolidaySprintCovers(at, pattern);
    case 'standup-burst': return standupBurstCovers(at, pattern);
    case 'sunday-planning': return sundayPlanningCovers(at, pattern);
    case 'late-night-tail': return lateNightTailCovers(at, pattern);
    case 'multi-gap-morning': return multiGapMorningCovers(at, pattern);
    case 'weekend-errand-band': return weekendErrandBandCovers(at, pattern);
    case 'meeting-anchor': return meetingAnchorCovers(at, pattern);
    case 'friday-ship-window': return fridayShipWindowCovers(at, pattern);
    case 'month-end-close': return monthEndCloseCovers(at, pattern);
    case 'email-morning-sweep': return emailMorningSweepCovers(at, pattern);
    case 'context-return-speed': return contextReturnSpeedCovers(at, pattern);
    case 'post-vacation-surge': return postVacationSurgeCovers(at, pattern);
    case 'deadline-week-compression': return deadlineWeekCompressionCovers(at, pattern);
    case 'quiet-friday-afternoon': return quietFridayAfternoonCovers(at, pattern);
    default: return false;
  }
}
