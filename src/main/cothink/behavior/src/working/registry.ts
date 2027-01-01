import { makerTimeClassify, makerTimeLensId, makerTimeSettled } from './maker-time';
import { managerTimeClassify, managerTimeLensId, managerTimeSettled } from './manager-time';
import { deepWorkNeedClassify, deepWorkNeedLensId, deepWorkNeedSettled } from './deep-work-need';
import { meetingToleranceClassify, meetingToleranceLensId, meetingToleranceSettled } from './meeting-tolerance';
import { batchingPreferenceClassify, batchingPreferenceLensId, batchingPreferenceSettled } from './batching-preference';
import { switchSensitivityClassify, switchSensitivityLensId, switchSensitivitySettled } from './switch-sensitivity';
import { planningHorizonClassify, planningHorizonLensId, planningHorizonSettled } from './planning-horizon';
import { deadlinePostureClassify, deadlinePostureLensId, deadlinePostureSettled } from './deadline-posture';
import { delegationPostureClassify, delegationPostureLensId, delegationPostureSettled } from './delegation-posture';
import { toolLoyaltyClassify, toolLoyaltyLensId, toolLoyaltySettled } from './tool-loyalty';
import { notificationPostureClassify, notificationPostureLensId, notificationPostureSettled } from './notification-posture';
import { recoveryStyleClassify, recoveryStyleLensId, recoveryStyleSettled } from './recovery-style';
import { focusRecoveryClassify, focusRecoveryLensId, focusRecoverySettled } from './focus-recovery';
import { commsCadenceClassify, commsCadenceLensId, commsCadenceSettled } from './comms-cadence';
import { docDisciplineClassify, docDisciplineLensId, docDisciplineSettled } from './doc-discipline';
import { checkpointStyleClassify, checkpointStyleLensId, checkpointStyleSettled } from './checkpoint-style';
import { asyncPostureClassify, asyncPostureLensId, asyncPostureSettled } from './async-posture';
import { syncPostureClassify, syncPostureLensId, syncPostureSettled } from './sync-posture';
import { documentationPostureClassify, documentationPostureLensId, documentationPostureSettled } from './documentation-posture';
import { automationPostureClassify, automationPostureLensId, automationPostureSettled } from './automation-posture';
import { escalationPostureClassify, escalationPostureLensId, escalationPostureSettled } from './escalation-posture';
import { interruptionAppetiteClassify, interruptionAppetiteLensId, interruptionAppetiteSettled } from './interruption-appetite';
import { singleThreadingClassify, singleThreadingLensId, singleThreadingSettled } from './single-threading';
import { bufferAppetiteClassify, bufferAppetiteLensId, bufferAppetiteSettled } from './buffer-appetite';
import { closureNeedClassify, closureNeedLensId, closureNeedSettled } from './closure-need';
import { commitmentLoadClassify, commitmentLoadLensId, commitmentLoadSettled } from './commitment-load';
import { writingTempoClassify, writingTempoLensId, writingTempoSettled } from './writing-tempo';

import type { BehaviorEvent, WorkingStyleLens } from '../types';

/** Run every working-style lens over the evidence. */
export function classifyWorkingStyle(events: readonly BehaviorEvent[], now: number): readonly WorkingStyleLens[] {
  return [
    makerTimeClassify(events, now),
    managerTimeClassify(events, now),
    deepWorkNeedClassify(events, now),
    meetingToleranceClassify(events, now),
    batchingPreferenceClassify(events, now),
    switchSensitivityClassify(events, now),
    planningHorizonClassify(events, now),
    deadlinePostureClassify(events, now),
    delegationPostureClassify(events, now),
    toolLoyaltyClassify(events, now),
    notificationPostureClassify(events, now),
    recoveryStyleClassify(events, now),
    focusRecoveryClassify(events, now),
    commsCadenceClassify(events, now),
    docDisciplineClassify(events, now),
    checkpointStyleClassify(events, now),
    asyncPostureClassify(events, now),
    syncPostureClassify(events, now),
    documentationPostureClassify(events, now),
    automationPostureClassify(events, now),
    escalationPostureClassify(events, now),
    interruptionAppetiteClassify(events, now),
    singleThreadingClassify(events, now),
    bufferAppetiteClassify(events, now),
    closureNeedClassify(events, now),
    commitmentLoadClassify(events, now),
    writingTempoClassify(events, now),
  ];
}

export const WORKING_STYLE_LENS_COUNT = 27;

/** Settled lens ids — verdicts stable enough to plan against. */
export function settledLensIds(events: readonly BehaviorEvent[], now: number): readonly string[] {
  return [
    makerTimeLensId,
    managerTimeLensId,
    deepWorkNeedLensId,
    meetingToleranceLensId,
    batchingPreferenceLensId,
    switchSensitivityLensId,
    planningHorizonLensId,
    deadlinePostureLensId,
    delegationPostureLensId,
    toolLoyaltyLensId,
    notificationPostureLensId,
    recoveryStyleLensId,
    focusRecoveryLensId,
    commsCadenceLensId,
    docDisciplineLensId,
    checkpointStyleLensId,
    asyncPostureLensId,
    syncPostureLensId,
    documentationPostureLensId,
    automationPostureLensId,
    escalationPostureLensId,
    interruptionAppetiteLensId,
    singleThreadingLensId,
    bufferAppetiteLensId,
    closureNeedLensId,
    commitmentLoadLensId,
    writingTempoLensId,
  ].filter((id) => SETTLED_DISPATCH[id]?.(events, now) === true);
}

const SETTLED_DISPATCH: Readonly<Record<string, (events: readonly BehaviorEvent[], now: number) => boolean>> = {
  'maker-time': makerTimeSettled,
  'manager-time': managerTimeSettled,
  'deep-work-need': deepWorkNeedSettled,
  'meeting-tolerance': meetingToleranceSettled,
  'batching-preference': batchingPreferenceSettled,
  'switch-sensitivity': switchSensitivitySettled,
  'planning-horizon': planningHorizonSettled,
  'deadline-posture': deadlinePostureSettled,
  'delegation-posture': delegationPostureSettled,
  'tool-loyalty': toolLoyaltySettled,
  'notification-posture': notificationPostureSettled,
  'recovery-style': recoveryStyleSettled,
  'focus-recovery': focusRecoverySettled,
  'comms-cadence': commsCadenceSettled,
  'doc-discipline': docDisciplineSettled,
  'checkpoint-style': checkpointStyleSettled,
  'async-posture': asyncPostureSettled,
  'sync-posture': syncPostureSettled,
  'documentation-posture': documentationPostureSettled,
  'automation-posture': automationPostureSettled,
  'escalation-posture': escalationPostureSettled,
  'interruption-appetite': interruptionAppetiteSettled,
  'single-threading': singleThreadingSettled,
  'buffer-appetite': bufferAppetiteSettled,
  'closure-need': closureNeedSettled,
  'commitment-load': commitmentLoadSettled,
  'writing-tempo': writingTempoSettled,
};
