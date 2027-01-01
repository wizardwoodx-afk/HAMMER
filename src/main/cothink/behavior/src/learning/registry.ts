import { acceptReinforceApply, acceptReinforceDecay, acceptReinforceModeId, acceptReinforceFeedbackKind, acceptReinforceNote } from './accept-reinforce';
import { dismissDampenApply, dismissDampenDecay, dismissDampenModeId, dismissDampenFeedbackKind, dismissDampenNote } from './dismiss-dampen';
import { ignoreDecayApply, ignoreDecayDecay, ignoreDecayModeId, ignoreDecayFeedbackKind, ignoreDecayNote } from './ignore-decay';
import { editAdjustApply, editAdjustDecay, editAdjustModeId, editAdjustFeedbackKind, editAdjustNote } from './edit-adjust';
import { annoyedSuppressApply, annoyedSuppressDecay, annoyedSuppressModeId, annoyedSuppressFeedbackKind, annoyedSuppressNote } from './annoyed-suppress';
import { rewardedBoostApply, rewardedBoostDecay, rewardedBoostModeId, rewardedBoostFeedbackKind, rewardedBoostNote } from './rewarded-boost';
import { explicitStatementApply, explicitStatementDecay, explicitStatementModeId, explicitStatementFeedbackKind, explicitStatementNote } from './explicit-statement';
import { implicitConsistencyApply, implicitConsistencyDecay, implicitConsistencyModeId, implicitConsistencyFeedbackKind, implicitConsistencyNote } from './implicit-consistency';
import { correctionApplyApply, correctionApplyDecay, correctionApplyModeId, correctionApplyFeedbackKind, correctionApplyNote } from './correction-apply';
import { driftFollowApply, driftFollowDecay, driftFollowModeId, driftFollowFeedbackKind, driftFollowNote } from './drift-follow';
import { contradictResolveApply, contradictResolveDecay, contradictResolveModeId, contradictResolveFeedbackKind, contradictResolveNote } from './contradict-resolve';
import { coldStartApply, coldStartDecay, coldStartModeId, coldStartFeedbackKind, coldStartNote } from './cold-start';
import { streakBoostApply, streakBoostDecay, streakBoostModeId, streakBoostFeedbackKind, streakBoostNote } from './streak-boost';
import { streakBreakApply, streakBreakDecay, streakBreakModeId, streakBreakFeedbackKind, streakBreakNote } from './streak-break';
import { contextBoostApply, contextBoostDecay, contextBoostModeId, contextBoostFeedbackKind, contextBoostNote } from './context-boost';
import { contextDampenApply, contextDampenDecay, contextDampenModeId, contextDampenFeedbackKind, contextDampenNote } from './context-dampen';
import { silentAcceptApply, silentAcceptDecay, silentAcceptModeId, silentAcceptFeedbackKind, silentAcceptNote } from './silent-accept';
import { silentDismissApply, silentDismissDecay, silentDismissModeId, silentDismissFeedbackKind, silentDismissNote } from './silent-dismiss';
import { threadReviveApply, threadReviveDecay, threadReviveModeId, threadReviveFeedbackKind, threadReviveNote } from './thread-revive';
import { threadAbandonApply, threadAbandonDecay, threadAbandonModeId, threadAbandonFeedbackKind, threadAbandonNote } from './thread-abandon';
import { snoozeHoldApply, snoozeHoldDecay, snoozeHoldModeId, snoozeHoldFeedbackKind, snoozeHoldNote } from './snooze-hold';
import { revoiceRefreshApply, revoiceRefreshDecay, revoiceRefreshModeId, revoiceRefreshFeedbackKind, revoiceRefreshNote } from './revoice-refresh';
import { bulkAcceptApply, bulkAcceptDecay, bulkAcceptModeId, bulkAcceptFeedbackKind, bulkAcceptNote } from './bulk-accept';
import { weekendEditApply, weekendEditDecay, weekendEditModeId, weekendEditFeedbackKind, weekendEditNote } from './weekend-edit';
import { forwardRewardApply, forwardRewardDecay, forwardRewardModeId, forwardRewardFeedbackKind, forwardRewardNote } from './forward-reward';
import { toneMatchRewardApply, toneMatchRewardDecay, toneMatchRewardModeId, toneMatchRewardFeedbackKind, toneMatchRewardNote } from './tone-match-reward';
import { styleMissCorrectApply, styleMissCorrectDecay, styleMissCorrectModeId, styleMissCorrectFeedbackKind, styleMissCorrectNote } from './style-miss-correct';
import { channelFidelityApply, channelFidelityDecay, channelFidelityModeId, channelFidelityFeedbackKind, channelFidelityNote } from './channel-fidelity';

import type { InteractionFeedbackKindValue } from '../types';

export const LEARNING_MODE_COUNT = 28;

/** Modes that consume a given feedback kind. */
export function modesForKind(kind: InteractionFeedbackKindValue): readonly string[] {
  const ids = [
    acceptReinforceModeId,
    dismissDampenModeId,
    ignoreDecayModeId,
    editAdjustModeId,
    annoyedSuppressModeId,
    rewardedBoostModeId,
    explicitStatementModeId,
    implicitConsistencyModeId,
    correctionApplyModeId,
    driftFollowModeId,
    contradictResolveModeId,
    coldStartModeId,
    streakBoostModeId,
    streakBreakModeId,
    contextBoostModeId,
    contextDampenModeId,
    silentAcceptModeId,
    silentDismissModeId,
    threadReviveModeId,
    threadAbandonModeId,
    snoozeHoldModeId,
    revoiceRefreshModeId,
    bulkAcceptModeId,
    weekendEditModeId,
    forwardRewardModeId,
    toneMatchRewardModeId,
    styleMissCorrectModeId,
    channelFidelityModeId,
  ];
  const kinds: readonly InteractionFeedbackKindValue[] = [
    acceptReinforceFeedbackKind,
    dismissDampenFeedbackKind,
    ignoreDecayFeedbackKind,
    editAdjustFeedbackKind,
    annoyedSuppressFeedbackKind,
    rewardedBoostFeedbackKind,
    explicitStatementFeedbackKind,
    implicitConsistencyFeedbackKind,
    correctionApplyFeedbackKind,
    driftFollowFeedbackKind,
    contradictResolveFeedbackKind,
    coldStartFeedbackKind,
    streakBoostFeedbackKind,
    streakBreakFeedbackKind,
    contextBoostFeedbackKind,
    contextDampenFeedbackKind,
    silentAcceptFeedbackKind,
    silentDismissFeedbackKind,
    threadReviveFeedbackKind,
    threadAbandonFeedbackKind,
    snoozeHoldFeedbackKind,
    revoiceRefreshFeedbackKind,
    bulkAcceptFeedbackKind,
    weekendEditFeedbackKind,
    forwardRewardFeedbackKind,
    toneMatchRewardFeedbackKind,
    styleMissCorrectFeedbackKind,
    channelFidelityFeedbackKind,
  ];
  return ids.filter((_, i) => kinds[i] === kind);
}

/** Apply-and-decay dispatch by mode id. */
export const MODE_APPLY: Readonly<Record<string, (weight: number, magnitude: number) => number>> = {
  'accept-reinforce': acceptReinforceApply,
  'dismiss-dampen': dismissDampenApply,
  'ignore-decay': ignoreDecayApply,
  'edit-adjust': editAdjustApply,
  'annoyed-suppress': annoyedSuppressApply,
  'rewarded-boost': rewardedBoostApply,
  'explicit-statement': explicitStatementApply,
  'implicit-consistency': implicitConsistencyApply,
  'correction-apply': correctionApplyApply,
  'drift-follow': driftFollowApply,
  'contradict-resolve': contradictResolveApply,
  'cold-start': coldStartApply,
  'streak-boost': streakBoostApply,
  'streak-break': streakBreakApply,
  'context-boost': contextBoostApply,
  'context-dampen': contextDampenApply,
  'silent-accept': silentAcceptApply,
  'silent-dismiss': silentDismissApply,
  'thread-revive': threadReviveApply,
  'thread-abandon': threadAbandonApply,
  'snooze-hold': snoozeHoldApply,
  'revoice-refresh': revoiceRefreshApply,
  'bulk-accept': bulkAcceptApply,
  'weekend-edit': weekendEditApply,
  'forward-reward': forwardRewardApply,
  'tone-match-reward': toneMatchRewardApply,
  'style-miss-correct': styleMissCorrectApply,
  'channel-fidelity': channelFidelityApply,
};

export const MODE_DECAY: Readonly<Record<string, (weight: number, days: number) => number>> = {
  'accept-reinforce': acceptReinforceDecay,
  'dismiss-dampen': dismissDampenDecay,
  'ignore-decay': ignoreDecayDecay,
  'edit-adjust': editAdjustDecay,
  'annoyed-suppress': annoyedSuppressDecay,
  'rewarded-boost': rewardedBoostDecay,
  'explicit-statement': explicitStatementDecay,
  'implicit-consistency': implicitConsistencyDecay,
  'correction-apply': correctionApplyDecay,
  'drift-follow': driftFollowDecay,
  'contradict-resolve': contradictResolveDecay,
  'cold-start': coldStartDecay,
  'streak-boost': streakBoostDecay,
  'streak-break': streakBreakDecay,
  'context-boost': contextBoostDecay,
  'context-dampen': contextDampenDecay,
  'silent-accept': silentAcceptDecay,
  'silent-dismiss': silentDismissDecay,
  'thread-revive': threadReviveDecay,
  'thread-abandon': threadAbandonDecay,
  'snooze-hold': snoozeHoldDecay,
  'revoice-refresh': revoiceRefreshDecay,
  'bulk-accept': bulkAcceptDecay,
  'weekend-edit': weekendEditDecay,
  'forward-reward': forwardRewardDecay,
  'tone-match-reward': toneMatchRewardDecay,
  'style-miss-correct': styleMissCorrectDecay,
  'channel-fidelity': channelFidelityDecay,
};

/** Notes keyed by mode id. */
export const MODE_NOTES: Readonly<Record<string, string>> = {
  'accept-reinforce': acceptReinforceNote,
  'dismiss-dampen': dismissDampenNote,
  'ignore-decay': ignoreDecayNote,
  'edit-adjust': editAdjustNote,
  'annoyed-suppress': annoyedSuppressNote,
  'rewarded-boost': rewardedBoostNote,
  'explicit-statement': explicitStatementNote,
  'implicit-consistency': implicitConsistencyNote,
  'correction-apply': correctionApplyNote,
  'drift-follow': driftFollowNote,
  'contradict-resolve': contradictResolveNote,
  'cold-start': coldStartNote,
  'streak-boost': streakBoostNote,
  'streak-break': streakBreakNote,
  'context-boost': contextBoostNote,
  'context-dampen': contextDampenNote,
  'silent-accept': silentAcceptNote,
  'silent-dismiss': silentDismissNote,
  'thread-revive': threadReviveNote,
  'thread-abandon': threadAbandonNote,
  'snooze-hold': snoozeHoldNote,
  'revoice-refresh': revoiceRefreshNote,
  'bulk-accept': bulkAcceptNote,
  'weekend-edit': weekendEditNote,
  'forward-reward': forwardRewardNote,
  'tone-match-reward': toneMatchRewardNote,
  'style-miss-correct': styleMissCorrectNote,
  'channel-fidelity': channelFidelityNote,
};
