import { messageSentSpec, messageSentReading, messageSentPrimary, messageSentNotes } from './message-sent';
import { messageEditSpec, messageEditReading, messageEditPrimary, messageEditNotes } from './message-edit';
import { replyLatencySpec, replyLatencyReading, replyLatencyPrimary, replyLatencyNotes } from './reply-latency';
import { sessionSpanSpec, sessionSpanReading, sessionSpanPrimary, sessionSpanNotes } from './session-span';
import { appFocusSpec, appFocusReading, appFocusPrimary, appFocusNotes } from './app-focus';
import { fileTouchSpec, fileTouchReading, fileTouchPrimary, fileTouchNotes } from './file-touch';
import { searchQueriesSpec, searchQueriesReading, searchQueriesPrimary, searchQueriesNotes } from './search-queries';
import { notificationResponseSpec, notificationResponseReading, notificationResponsePrimary, notificationResponseNotes } from './notification-response';
import { meetingLoadSpec, meetingLoadReading, meetingLoadPrimary, meetingLoadNotes } from './meeting-load';
import { quickCaptureSpec, quickCaptureReading, quickCapturePrimary, quickCaptureNotes } from './quick-capture';
import { taskSwitchSpec, taskSwitchReading, taskSwitchPrimary, taskSwitchNotes } from './task-switch';
import { draftReworkSpec, draftReworkReading, draftReworkPrimary, draftReworkNotes } from './draft-rework';
import { callLogSpec, callLogReading, callLogPrimary, callLogNotes } from './call-log';
import { calendarDriftSpec, calendarDriftReading, calendarDriftPrimary, calendarDriftNotes } from './calendar-drift';
import { windowSwitchSpec, windowSwitchReading, windowSwitchPrimary, windowSwitchNotes } from './window-switch';
import { voiceNoteSpec, voiceNoteReading, voiceNotePrimary, voiceNoteNotes } from './voice-note';
import { nightActivitySpec, nightActivityReading, nightActivityPrimary, nightActivityNotes } from './night-activity';
import { weekendActivitySpec, weekendActivityReading, weekendActivityPrimary, weekendActivityNotes } from './weekend-activity';
import { linkShareSpec, linkShareReading, linkSharePrimary, linkShareNotes } from './link-share';
import { correctionLoopSpec, correctionLoopReading, correctionLoopPrimary, correctionLoopNotes } from './correction-loop';
import { silenceWindowSpec, silenceWindowReading, silenceWindowPrimary, silenceWindowNotes } from './silence-window';
import { pingResponseSpec, pingResponseReading, pingResponsePrimary, pingResponseNotes } from './ping-response';
import { mediaConsumptionSpec, mediaConsumptionReading, mediaConsumptionPrimary, mediaConsumptionNotes } from './media-consumption';
import { commBurstSpec, commBurstReading, commBurstPrimary, commBurstNotes } from './comm-burst';
import { notificationVolumeSpec, notificationVolumeReading, notificationVolumePrimary, notificationVolumeNotes } from './notification-volume';
import { focusQualitySpec, focusQualityReading, focusQualityPrimary, focusQualityNotes } from './focus-quality';
import { deepWorkShareSpec, deepWorkShareReading, deepWorkSharePrimary, deepWorkShareNotes } from './deep-work-share';
import { shutdownRoutineSpec, shutdownRoutineReading, shutdownRoutinePrimary, shutdownRoutineNotes } from './shutdown-routine';
import { startupRoutineSpec, startupRoutineReading, startupRoutinePrimary, startupRoutineNotes } from './startup-routine';
import { meetingPrepWindowSpec, meetingPrepWindowReading, meetingPrepWindowPrimary, meetingPrepWindowNotes } from './meeting-prep-window';
import { inboxSweepSpec, inboxSweepReading, inboxSweepPrimary, inboxSweepNotes } from './inbox-sweep';
import { sendDelaySpec, sendDelayReading, sendDelayPrimary, sendDelayNotes } from './send-delay';
import { threadDepthSpec, threadDepthReading, threadDepthPrimary, threadDepthNotes } from './thread-depth';
import { interruptionCostSpec, interruptionCostReading, interruptionCostPrimary, interruptionCostNotes } from './interruption-cost';
import { keyboardRhythmSpec, keyboardRhythmReading, keyboardRhythmPrimary, keyboardRhythmNotes } from './keyboard-rhythm';
import { mouseTravelSpec, mouseTravelReading, mouseTravelPrimary, mouseTravelNotes } from './mouse-travel';
import { tabCountSpec, tabCountReading, tabCountPrimary, tabCountNotes } from './tab-count';
import { clipboardUseSpec, clipboardUseReading, clipboardUsePrimary, clipboardUseNotes } from './clipboard-use';
import { printVolumeSpec, printVolumeReading, printVolumePrimary, printVolumeNotes } from './print-volume';
import { screenshotActivitySpec, screenshotActivityReading, screenshotActivityPrimary, screenshotActivityNotes } from './screenshot-activity';
import { notificationSnoozeSpec, notificationSnoozeReading, notificationSnoozePrimary, notificationSnoozeNotes } from './notification-snooze';
import { calendarAcceptRateSpec, calendarAcceptRateReading, calendarAcceptRatePrimary, calendarAcceptRateNotes } from './calendar-accept-rate';
import { meetingSoloRatioSpec, meetingSoloRatioReading, meetingSoloRatioPrimary, meetingSoloRatioNotes } from './meeting-solo-ratio';
import { focusMusicSpec, focusMusicReading, focusMusicPrimary, focusMusicNotes } from './focus-music';
import { docCommentRateSpec, docCommentRateReading, docCommentRatePrimary, docCommentRateNotes } from './doc-comment-rate';
import { reviewTurnaroundSpec, reviewTurnaroundReading, reviewTurnaroundPrimary, reviewTurnaroundNotes } from './review-turnaround';
import { deployCadenceSpec, deployCadenceReading, deployCadencePrimary, deployCadenceNotes } from './deploy-cadence';
import { terminalSessionsSpec, terminalSessionsReading, terminalSessionsPrimary, terminalSessionsNotes } from './terminal-sessions';
import { fileWaitSpec, fileWaitReading, fileWaitPrimary, fileWaitNotes } from './file-wait';
import { copyPasteRateSpec, copyPasteRateReading, copyPasteRatePrimary, copyPasteRateNotes } from './copy-paste-rate';
import { undoRateSpec, undoRateReading, undoRatePrimary, undoRateNotes } from './undo-rate';
import { zoomCallsSpec, zoomCallsReading, zoomCallsPrimary, zoomCallsNotes } from './zoom-calls';
import { focusMusicGenreSpec, focusMusicGenreReading, focusMusicGenrePrimary, focusMusicGenreNotes } from './focus-music-genre';
import { docCursorDistanceSpec, docCursorDistanceReading, docCursorDistancePrimary, docCursorDistanceNotes } from './doc-cursor-distance';
import { notificationSourceMixSpec, notificationSourceMixReading, notificationSourceMixPrimary, notificationSourceMixNotes } from './notification-source-mix';
import { replyThreadPositionSpec, replyThreadPositionReading, replyThreadPositionPrimary, replyThreadPositionNotes } from './reply-thread-position';
import { attachmentShareSpec, attachmentShareReading, attachmentSharePrimary, attachmentShareNotes } from './attachment-share';
import { afterHoursSendSpec, afterHoursSendReading, afterHoursSendPrimary, afterHoursSendNotes } from './after-hours-send';
import { writingRunSpec, writingRunReading, writingRunPrimary, writingRunNotes } from './writing-run';
import { followUpRateSpec, followUpRateReading, followUpRatePrimary, followUpRateNotes } from './follow-up-rate';
import { copyPasteChurnSpec, copyPasteChurnReading, copyPasteChurnPrimary, copyPasteChurnNotes } from './copy-paste-churn';
import { videoCallMinutesSpec, videoCallMinutesReading, videoCallMinutesPrimary, videoCallMinutesNotes } from './video-call-minutes';
import { breakComplianceSpec, breakComplianceReading, breakCompliancePrimary, breakComplianceNotes } from './break-compliance';

import type { BehaviorEvent, TrackerReading, TrackerSpec } from '../types';

/** Every tracker, in registry order. */
export const BEHAVIOR_TRACKERS: readonly TrackerSpec[] = [
  messageSentSpec,
  messageEditSpec,
  replyLatencySpec,
  sessionSpanSpec,
  appFocusSpec,
  fileTouchSpec,
  searchQueriesSpec,
  notificationResponseSpec,
  meetingLoadSpec,
  quickCaptureSpec,
  taskSwitchSpec,
  draftReworkSpec,
  callLogSpec,
  calendarDriftSpec,
  windowSwitchSpec,
  voiceNoteSpec,
  nightActivitySpec,
  weekendActivitySpec,
  linkShareSpec,
  correctionLoopSpec,
  silenceWindowSpec,
  pingResponseSpec,
  mediaConsumptionSpec,
  commBurstSpec,
  notificationVolumeSpec,
  focusQualitySpec,
  deepWorkShareSpec,
  shutdownRoutineSpec,
  startupRoutineSpec,
  meetingPrepWindowSpec,
  inboxSweepSpec,
  sendDelaySpec,
  threadDepthSpec,
  interruptionCostSpec,
  keyboardRhythmSpec,
  mouseTravelSpec,
  tabCountSpec,
  clipboardUseSpec,
  printVolumeSpec,
  screenshotActivitySpec,
  notificationSnoozeSpec,
  calendarAcceptRateSpec,
  meetingSoloRatioSpec,
  focusMusicSpec,
  docCommentRateSpec,
  reviewTurnaroundSpec,
  deployCadenceSpec,
  terminalSessionsSpec,
  fileWaitSpec,
  copyPasteRateSpec,
  undoRateSpec,
  zoomCallsSpec,
  focusMusicGenreSpec,
  docCursorDistanceSpec,
  notificationSourceMixSpec,
  replyThreadPositionSpec,
  attachmentShareSpec,
  afterHoursSendSpec,
  writingRunSpec,
  followUpRateSpec,
  copyPasteChurnSpec,
  videoCallMinutesSpec,
  breakComplianceSpec,
];

export const TRACKER_COUNT = BEHAVIOR_TRACKERS.length;

/** Key to spec lookup. */
export const TRACKER_REGISTRY: Readonly<Record<string, TrackerSpec>> = {
  'message-sent': messageSentSpec,
  'message-edit': messageEditSpec,
  'reply-latency': replyLatencySpec,
  'session-span': sessionSpanSpec,
  'app-focus': appFocusSpec,
  'file-touch': fileTouchSpec,
  'search-queries': searchQueriesSpec,
  'notification-response': notificationResponseSpec,
  'meeting-load': meetingLoadSpec,
  'quick-capture': quickCaptureSpec,
  'task-switch': taskSwitchSpec,
  'draft-rework': draftReworkSpec,
  'call-log': callLogSpec,
  'calendar-drift': calendarDriftSpec,
  'window-switch': windowSwitchSpec,
  'voice-note': voiceNoteSpec,
  'night-activity': nightActivitySpec,
  'weekend-activity': weekendActivitySpec,
  'link-share': linkShareSpec,
  'correction-loop': correctionLoopSpec,
  'silence-window': silenceWindowSpec,
  'ping-response': pingResponseSpec,
  'media-consumption': mediaConsumptionSpec,
  'comm-burst': commBurstSpec,
  'notification-volume': notificationVolumeSpec,
  'focus-quality': focusQualitySpec,
  'deep-work-share': deepWorkShareSpec,
  'shutdown-routine': shutdownRoutineSpec,
  'startup-routine': startupRoutineSpec,
  'meeting-prep-window': meetingPrepWindowSpec,
  'inbox-sweep': inboxSweepSpec,
  'send-delay': sendDelaySpec,
  'thread-depth': threadDepthSpec,
  'interruption-cost': interruptionCostSpec,
  'keyboard-rhythm': keyboardRhythmSpec,
  'mouse-travel': mouseTravelSpec,
  'tab-count': tabCountSpec,
  'clipboard-use': clipboardUseSpec,
  'print-volume': printVolumeSpec,
  'screenshot-activity': screenshotActivitySpec,
  'notification-snooze': notificationSnoozeSpec,
  'calendar-accept-rate': calendarAcceptRateSpec,
  'meeting-solo-ratio': meetingSoloRatioSpec,
  'focus-music': focusMusicSpec,
  'doc-comment-rate': docCommentRateSpec,
  'review-turnaround': reviewTurnaroundSpec,
  'deploy-cadence': deployCadenceSpec,
  'terminal-sessions': terminalSessionsSpec,
  'file-wait': fileWaitSpec,
  'copy-paste-rate': copyPasteRateSpec,
  'undo-rate': undoRateSpec,
  'zoom-calls': zoomCallsSpec,
  'focus-music-genre': focusMusicGenreSpec,
  'doc-cursor-distance': docCursorDistanceSpec,
  'notification-source-mix': notificationSourceMixSpec,
  'reply-thread-position': replyThreadPositionSpec,
  'attachment-share': attachmentShareSpec,
  'after-hours-send': afterHoursSendSpec,
  'writing-run': writingRunSpec,
  'follow-up-rate': followUpRateSpec,
  'copy-paste-churn': copyPasteChurnSpec,
  'video-call-minutes': videoCallMinutesSpec,
  'break-compliance': breakComplianceSpec,
};

/** Compute every tracker reading over one window. */
export function allTrackerReadings(events: readonly BehaviorEvent[], start: number, end: number): readonly TrackerReading[] {
  return [
    messageSentReading(events, start, end),
    messageEditReading(events, start, end),
    replyLatencyReading(events, start, end),
    sessionSpanReading(events, start, end),
    appFocusReading(events, start, end),
    fileTouchReading(events, start, end),
    searchQueriesReading(events, start, end),
    notificationResponseReading(events, start, end),
    meetingLoadReading(events, start, end),
    quickCaptureReading(events, start, end),
    taskSwitchReading(events, start, end),
    draftReworkReading(events, start, end),
    callLogReading(events, start, end),
    calendarDriftReading(events, start, end),
    windowSwitchReading(events, start, end),
    voiceNoteReading(events, start, end),
    nightActivityReading(events, start, end),
    weekendActivityReading(events, start, end),
    linkShareReading(events, start, end),
    correctionLoopReading(events, start, end),
    silenceWindowReading(events, start, end),
    pingResponseReading(events, start, end),
    mediaConsumptionReading(events, start, end),
    commBurstReading(events, start, end),
    notificationVolumeReading(events, start, end),
    focusQualityReading(events, start, end),
    deepWorkShareReading(events, start, end),
    shutdownRoutineReading(events, start, end),
    startupRoutineReading(events, start, end),
    meetingPrepWindowReading(events, start, end),
    inboxSweepReading(events, start, end),
    sendDelayReading(events, start, end),
    threadDepthReading(events, start, end),
    interruptionCostReading(events, start, end),
    keyboardRhythmReading(events, start, end),
    mouseTravelReading(events, start, end),
    tabCountReading(events, start, end),
    clipboardUseReading(events, start, end),
    printVolumeReading(events, start, end),
    screenshotActivityReading(events, start, end),
    notificationSnoozeReading(events, start, end),
    calendarAcceptRateReading(events, start, end),
    meetingSoloRatioReading(events, start, end),
    focusMusicReading(events, start, end),
    docCommentRateReading(events, start, end),
    reviewTurnaroundReading(events, start, end),
    deployCadenceReading(events, start, end),
    terminalSessionsReading(events, start, end),
    fileWaitReading(events, start, end),
    copyPasteRateReading(events, start, end),
    undoRateReading(events, start, end),
    zoomCallsReading(events, start, end),
    focusMusicGenreReading(events, start, end),
    docCursorDistanceReading(events, start, end),
    notificationSourceMixReading(events, start, end),
    replyThreadPositionReading(events, start, end),
    attachmentShareReading(events, start, end),
    afterHoursSendReading(events, start, end),
    writingRunReading(events, start, end),
    followUpRateReading(events, start, end),
    copyPasteChurnReading(events, start, end),
    videoCallMinutesReading(events, start, end),
    breakComplianceReading(events, start, end),
  ];
}

/** Anomalous trackers only, with explanations attached by the caller. */
export function anomalousTrackers(events: readonly BehaviorEvent[], start: number, end: number): readonly TrackerReading[] {
  return allTrackerReadings(events, start, end).filter((r) => r.anomaly > 0.25);
}

/** Usage notes keyed by tracker id. */
export const TRACKER_NOTES: Readonly<Record<string, string>> = {
  'message-sent': messageSentNotes,
  'message-edit': messageEditNotes,
  'reply-latency': replyLatencyNotes,
  'session-span': sessionSpanNotes,
  'app-focus': appFocusNotes,
  'file-touch': fileTouchNotes,
  'search-queries': searchQueriesNotes,
  'notification-response': notificationResponseNotes,
  'meeting-load': meetingLoadNotes,
  'quick-capture': quickCaptureNotes,
  'task-switch': taskSwitchNotes,
  'draft-rework': draftReworkNotes,
  'call-log': callLogNotes,
  'calendar-drift': calendarDriftNotes,
  'window-switch': windowSwitchNotes,
  'voice-note': voiceNoteNotes,
  'night-activity': nightActivityNotes,
  'weekend-activity': weekendActivityNotes,
  'link-share': linkShareNotes,
  'correction-loop': correctionLoopNotes,
  'silence-window': silenceWindowNotes,
  'ping-response': pingResponseNotes,
  'media-consumption': mediaConsumptionNotes,
  'comm-burst': commBurstNotes,
  'notification-volume': notificationVolumeNotes,
  'focus-quality': focusQualityNotes,
  'deep-work-share': deepWorkShareNotes,
  'shutdown-routine': shutdownRoutineNotes,
  'startup-routine': startupRoutineNotes,
  'meeting-prep-window': meetingPrepWindowNotes,
  'inbox-sweep': inboxSweepNotes,
  'send-delay': sendDelayNotes,
  'thread-depth': threadDepthNotes,
  'interruption-cost': interruptionCostNotes,
  'keyboard-rhythm': keyboardRhythmNotes,
  'mouse-travel': mouseTravelNotes,
  'tab-count': tabCountNotes,
  'clipboard-use': clipboardUseNotes,
  'print-volume': printVolumeNotes,
  'screenshot-activity': screenshotActivityNotes,
  'notification-snooze': notificationSnoozeNotes,
  'calendar-accept-rate': calendarAcceptRateNotes,
  'meeting-solo-ratio': meetingSoloRatioNotes,
  'focus-music': focusMusicNotes,
  'doc-comment-rate': docCommentRateNotes,
  'review-turnaround': reviewTurnaroundNotes,
  'deploy-cadence': deployCadenceNotes,
  'terminal-sessions': terminalSessionsNotes,
  'file-wait': fileWaitNotes,
  'copy-paste-rate': copyPasteRateNotes,
  'undo-rate': undoRateNotes,
  'zoom-calls': zoomCallsNotes,
  'focus-music-genre': focusMusicGenreNotes,
  'doc-cursor-distance': docCursorDistanceNotes,
  'notification-source-mix': notificationSourceMixNotes,
  'reply-thread-position': replyThreadPositionNotes,
  'attachment-share': attachmentShareNotes,
  'after-hours-send': afterHoursSendNotes,
  'writing-run': writingRunNotes,
  'follow-up-rate': followUpRateNotes,
  'copy-paste-churn': copyPasteChurnNotes,
  'video-call-minutes': videoCallMinutesNotes,
  'break-compliance': breakComplianceNotes,
};

/** Trackers that accept a given event kind. */
export function trackersForKind(kind: string): readonly TrackerSpec[] {
  return BEHAVIOR_TRACKERS.filter((t) => t.kinds.includes(kind as never));
}
