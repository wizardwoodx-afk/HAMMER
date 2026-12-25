import { followUpGentleRecipe, followUpGentleDraft, followUpGentleFallbackDraft, followUpGentleSubject } from './follow-up-gentle';
import { followUpFirmRecipe, followUpFirmDraft, followUpFirmFallbackDraft, followUpFirmSubject } from './follow-up-firm';
import { requestPoliteRecipe, requestPoliteDraft, requestPoliteFallbackDraft, requestPoliteSubject } from './request-polite';
import { requestDirectRecipe, requestDirectDraft, requestDirectFallbackDraft, requestDirectSubject } from './request-direct';
import { declineSoftRecipe, declineSoftDraft, declineSoftFallbackDraft, declineSoftSubject } from './decline-soft';
import { declineClearRecipe, declineClearDraft, declineClearFallbackDraft, declineClearSubject } from './decline-clear';
import { apologySincereRecipe, apologySincereDraft, apologySincereFallbackDraft, apologySincereSubject } from './apology-sincere';
import { updateTerseRecipe, updateTerseDraft, updateTerseFallbackDraft, updateTerseSubject } from './update-terse';
import { updateRichRecipe, updateRichDraft, updateRichFallbackDraft, updateRichSubject } from './update-rich';
import { thanksWarmRecipe, thanksWarmDraft, thanksWarmFallbackDraft, thanksWarmSubject } from './thanks-warm';
import { introFormalRecipe, introFormalDraft, introFormalFallbackDraft, introFormalSubject } from './intro-formal';
import { introCasualRecipe, introCasualDraft, introCasualFallbackDraft, introCasualSubject } from './intro-casual';
import { escalationTactfulRecipe, escalationTactfulDraft, escalationTactfulFallbackDraft, escalationTactfulSubject } from './escalation-tactful';
import { negotiationFirmRecipe, negotiationFirmDraft, negotiationFirmFallbackDraft, negotiationFirmSubject } from './negotiation-firm';
import { feedbackKindRecipe, feedbackKindDraft, feedbackKindFallbackDraft, feedbackKindSubject } from './feedback-kind';
import { feedbackBluntRecipe, feedbackBluntDraft, feedbackBluntFallbackDraft, feedbackBluntSubject } from './feedback-blunt';
import { schedulingCrispRecipe, schedulingCrispDraft, schedulingCrispFallbackDraft, schedulingCrispSubject } from './scheduling-crisp';
import { reminderLightRecipe, reminderLightDraft, reminderLightFallbackDraft, reminderLightSubject } from './reminder-light';
import { congratulationRecipe, congratulationDraft, congratulationFallbackDraft, congratulationSubject } from './congratulation';
import { condolenceGentleRecipe, condolenceGentleDraft, condolenceGentleFallbackDraft, condolenceGentleSubject } from './condolence-gentle';
import { clarificationShortRecipe, clarificationShortDraft, clarificationShortFallbackDraft, clarificationShortSubject } from './clarification-short';
import { handoffCompleteRecipe, handoffCompleteDraft, handoffCompleteFallbackDraft, handoffCompleteSubject } from './handoff-complete';
import { announcementBriskRecipe, announcementBriskDraft, announcementBriskFallbackDraft, announcementBriskSubject } from './announcement-brisk';
import { invitationWarmRecipe, invitationWarmDraft, invitationWarmFallbackDraft, invitationWarmSubject } from './invitation-warm';
import { nudgeUpwardRecipe, nudgeUpwardDraft, nudgeUpwardFallbackDraft, nudgeUpwardSubject } from './nudge-upward';
import { statusDailyRecipe, statusDailyDraft, statusDailyFallbackDraft, statusDailySubject } from './status-daily';
import { statusBlockedRecipe, statusBlockedDraft, statusBlockedFallbackDraft, statusBlockedSubject } from './status-blocked';
import { questionScopeRecipe, questionScopeDraft, questionScopeFallbackDraft, questionScopeSubject } from './question-scope';
import { answerDirectRecipe, answerDirectDraft, answerDirectFallbackDraft, answerDirectSubject } from './answer-direct';
import { meetingCancelRecipe, meetingCancelDraft, meetingCancelFallbackDraft, meetingCancelSubject } from './meeting-cancel';
import { meetingRescheduleRecipe, meetingRescheduleDraft, meetingRescheduleFallbackDraft, meetingRescheduleSubject } from './meeting-reschedule';
import { opinionAskRecipe, opinionAskDraft, opinionAskFallbackDraft, opinionAskSubject } from './opinion-ask';
import { wrapUpRecipe, wrapUpDraft, wrapUpFallbackDraft, wrapUpSubject } from './wrap-up';
import { riskFlagRecipe, riskFlagDraft, riskFlagFallbackDraft, riskFlagSubject } from './risk-flag';
import { referralAskRecipe, referralAskDraft, referralAskFallbackDraft, referralAskSubject } from './referral-ask';
import { referenceRequestRecipe, referenceRequestDraft, referenceRequestFallbackDraft, referenceRequestSubject } from './reference-request';
import { feedbackFollowupRecipe, feedbackFollowupDraft, feedbackFollowupFallbackDraft, feedbackFollowupSubject } from './feedback-followup';
import { deadlineExtensionRecipe, deadlineExtensionDraft, deadlineExtensionFallbackDraft, deadlineExtensionSubject } from './deadline-extension';
import { scopeChangeRecipe, scopeChangeDraft, scopeChangeFallbackDraft, scopeChangeSubject } from './scope-change';
import { headcountRequestRecipe, headcountRequestDraft, headcountRequestFallbackDraft, headcountRequestSubject } from './headcount-request';
import { toolRecommendationRecipe, toolRecommendationDraft, toolRecommendationFallbackDraft, toolRecommendationSubject } from './tool-recommendation';
import { vendorRenewalRecipe, vendorRenewalDraft, vendorRenewalFallbackDraft, vendorRenewalSubject } from './vendor-renewal';
import { outOfOfficeRecipe, outOfOfficeDraft, outOfOfficeFallbackDraft, outOfOfficeSubject } from './out-of-office';
import { availabilityUpdateRecipe, availabilityUpdateDraft, availabilityUpdateFallbackDraft, availabilityUpdateSubject } from './availability-update';
import { praisePublicRecipe, praisePublicDraft, praisePublicFallbackDraft, praisePublicSubject } from './praise-public';
import { donationAskRecipe, donationAskDraft, donationAskFallbackDraft, donationAskSubject } from './donation-ask';
import { volunteerAskRecipe, volunteerAskDraft, volunteerAskFallbackDraft, volunteerAskSubject } from './volunteer-ask';
import { conferenceBioRecipe, conferenceBioDraft, conferenceBioFallbackDraft, conferenceBioSubject } from './conference-bio';
import { paperSubmissionRecipe, paperSubmissionDraft, paperSubmissionFallbackDraft, paperSubmissionSubject } from './paper-submission';
import { blogCommentRecipe, blogCommentDraft, blogCommentFallbackDraft, blogCommentSubject } from './blog-comment';
import { newsletterIntroRecipe, newsletterIntroDraft, newsletterIntroFallbackDraft, newsletterIntroSubject } from './newsletter-intro';
import { podcastPitchRecipe, podcastPitchDraft, podcastPitchFallbackDraft, podcastPitchSubject } from './podcast-pitch';
import { releaseNotesRecipe, releaseNotesDraft, releaseNotesFallbackDraft, releaseNotesSubject } from './release-notes';
import { meetingAgendaRecipe, meetingAgendaDraft, meetingAgendaFallbackDraft, meetingAgendaSubject } from './meeting-agenda';
import { decisionLogRecipe, decisionLogDraft, decisionLogFallbackDraft, decisionLogSubject } from './decision-log';
import { postmortemNoteRecipe, postmortemNoteDraft, postmortemNoteFallbackDraft, postmortemNoteSubject } from './postmortem-note';
import { networkReconnectRecipe, networkReconnectDraft, networkReconnectFallbackDraft, networkReconnectSubject } from './network-reconnect';
import { expenseExplainerRecipe, expenseExplainerDraft, expenseExplainerFallbackDraft, expenseExplainerSubject } from './expense-explainer';
import { summaryWeeklyRecipe, summaryWeeklyDraft, summaryWeeklyFallbackDraft, summaryWeeklySubject } from './summary-weekly';
import { correctionPublicRecipe, correctionPublicDraft, correctionPublicFallbackDraft, correctionPublicSubject } from './correction-public';
import { releaseNotesDraftRecipe, releaseNotesDraftDraft, releaseNotesDraftFallbackDraft, releaseNotesDraftSubject } from './release-notes-draft';
import { newsletterIntroRecipeRecipe, newsletterIntroRecipeDraft, newsletterIntroRecipeFallbackDraft, newsletterIntroRecipeSubject } from './newsletter-intro-recipe';

import type { StyleVector, VoiceDraftRequest, VoiceRecipe } from '../types';

/** Every voice recipe, in registry order. */
export const VOICE_RECIPES: readonly VoiceRecipe[] = [
  followUpGentleRecipe,
  followUpFirmRecipe,
  requestPoliteRecipe,
  requestDirectRecipe,
  declineSoftRecipe,
  declineClearRecipe,
  apologySincereRecipe,
  updateTerseRecipe,
  updateRichRecipe,
  thanksWarmRecipe,
  introFormalRecipe,
  introCasualRecipe,
  escalationTactfulRecipe,
  negotiationFirmRecipe,
  feedbackKindRecipe,
  feedbackBluntRecipe,
  schedulingCrispRecipe,
  reminderLightRecipe,
  congratulationRecipe,
  condolenceGentleRecipe,
  clarificationShortRecipe,
  handoffCompleteRecipe,
  announcementBriskRecipe,
  invitationWarmRecipe,
  nudgeUpwardRecipe,
  statusDailyRecipe,
  statusBlockedRecipe,
  questionScopeRecipe,
  answerDirectRecipe,
  meetingCancelRecipe,
  meetingRescheduleRecipe,
  opinionAskRecipe,
  wrapUpRecipe,
  riskFlagRecipe,
  referralAskRecipe,
  referenceRequestRecipe,
  feedbackFollowupRecipe,
  deadlineExtensionRecipe,
  scopeChangeRecipe,
  headcountRequestRecipe,
  toolRecommendationRecipe,
  vendorRenewalRecipe,
  outOfOfficeRecipe,
  availabilityUpdateRecipe,
  praisePublicRecipe,
  donationAskRecipe,
  volunteerAskRecipe,
  conferenceBioRecipe,
  paperSubmissionRecipe,
  blogCommentRecipe,
  newsletterIntroRecipe,
  podcastPitchRecipe,
  releaseNotesRecipe,
  meetingAgendaRecipe,
  decisionLogRecipe,
  postmortemNoteRecipe,
  networkReconnectRecipe,
  expenseExplainerRecipe,
  summaryWeeklyRecipe,
  correctionPublicRecipe,
  releaseNotesDraftRecipe,
  newsletterIntroRecipeRecipe,
];

export const VOICE_RECIPE_COUNT = VOICE_RECIPES.length;

/** Key to recipe lookup. */
export const RECIPE_REGISTRY: Readonly<Record<string, VoiceRecipe>> = {
  'follow-up-gentle': followUpGentleRecipe,
  'follow-up-firm': followUpFirmRecipe,
  'request-polite': requestPoliteRecipe,
  'request-direct': requestDirectRecipe,
  'decline-soft': declineSoftRecipe,
  'decline-clear': declineClearRecipe,
  'apology-sincere': apologySincereRecipe,
  'update-terse': updateTerseRecipe,
  'update-rich': updateRichRecipe,
  'thanks-warm': thanksWarmRecipe,
  'intro-formal': introFormalRecipe,
  'intro-casual': introCasualRecipe,
  'escalation-tactful': escalationTactfulRecipe,
  'negotiation-firm': negotiationFirmRecipe,
  'feedback-kind': feedbackKindRecipe,
  'feedback-blunt': feedbackBluntRecipe,
  'scheduling-crisp': schedulingCrispRecipe,
  'reminder-light': reminderLightRecipe,
  'congratulation': congratulationRecipe,
  'condolence-gentle': condolenceGentleRecipe,
  'clarification-short': clarificationShortRecipe,
  'handoff-complete': handoffCompleteRecipe,
  'announcement-brisk': announcementBriskRecipe,
  'invitation-warm': invitationWarmRecipe,
  'nudge-upward': nudgeUpwardRecipe,
  'status-daily': statusDailyRecipe,
  'status-blocked': statusBlockedRecipe,
  'question-scope': questionScopeRecipe,
  'answer-direct': answerDirectRecipe,
  'meeting-cancel': meetingCancelRecipe,
  'meeting-reschedule': meetingRescheduleRecipe,
  'opinion-ask': opinionAskRecipe,
  'wrap-up': wrapUpRecipe,
  'risk-flag': riskFlagRecipe,
  'referral-ask': referralAskRecipe,
  'reference-request': referenceRequestRecipe,
  'feedback-followup': feedbackFollowupRecipe,
  'deadline-extension': deadlineExtensionRecipe,
  'scope-change': scopeChangeRecipe,
  'headcount-request': headcountRequestRecipe,
  'tool-recommendation': toolRecommendationRecipe,
  'vendor-renewal': vendorRenewalRecipe,
  'out-of-office': outOfOfficeRecipe,
  'availability-update': availabilityUpdateRecipe,
  'praise-public': praisePublicRecipe,
  'donation-ask': donationAskRecipe,
  'volunteer-ask': volunteerAskRecipe,
  'conference-bio': conferenceBioRecipe,
  'paper-submission': paperSubmissionRecipe,
  'blog-comment': blogCommentRecipe,
  'newsletter-intro': newsletterIntroRecipe,
  'podcast-pitch': podcastPitchRecipe,
  'release-notes': releaseNotesRecipe,
  'meeting-agenda': meetingAgendaRecipe,
  'decision-log': decisionLogRecipe,
  'postmortem-note': postmortemNoteRecipe,
  'network-reconnect': networkReconnectRecipe,
  'expense-explainer': expenseExplainerRecipe,
  'summary-weekly': summaryWeeklyRecipe,
  'correction-public': correctionPublicRecipe,
  'release-notes-draft': releaseNotesDraftRecipe,
  'newsletter-intro-recipe': newsletterIntroRecipeRecipe,
};

/** Draft dispatch by recipe id. */
export function draftWithRecipe(recipeId: string, request: VoiceDraftRequest, voice: StyleVector): string {
  switch (recipeId) {
    case 'follow-up-gentle': return followUpGentleDraft(request, voice);
    case 'follow-up-firm': return followUpFirmDraft(request, voice);
    case 'request-polite': return requestPoliteDraft(request, voice);
    case 'request-direct': return requestDirectDraft(request, voice);
    case 'decline-soft': return declineSoftDraft(request, voice);
    case 'decline-clear': return declineClearDraft(request, voice);
    case 'apology-sincere': return apologySincereDraft(request, voice);
    case 'update-terse': return updateTerseDraft(request, voice);
    case 'update-rich': return updateRichDraft(request, voice);
    case 'thanks-warm': return thanksWarmDraft(request, voice);
    case 'intro-formal': return introFormalDraft(request, voice);
    case 'intro-casual': return introCasualDraft(request, voice);
    case 'escalation-tactful': return escalationTactfulDraft(request, voice);
    case 'negotiation-firm': return negotiationFirmDraft(request, voice);
    case 'feedback-kind': return feedbackKindDraft(request, voice);
    case 'feedback-blunt': return feedbackBluntDraft(request, voice);
    case 'scheduling-crisp': return schedulingCrispDraft(request, voice);
    case 'reminder-light': return reminderLightDraft(request, voice);
    case 'congratulation': return congratulationDraft(request, voice);
    case 'condolence-gentle': return condolenceGentleDraft(request, voice);
    case 'clarification-short': return clarificationShortDraft(request, voice);
    case 'handoff-complete': return handoffCompleteDraft(request, voice);
    case 'announcement-brisk': return announcementBriskDraft(request, voice);
    case 'invitation-warm': return invitationWarmDraft(request, voice);
    case 'nudge-upward': return nudgeUpwardDraft(request, voice);
    case 'status-daily': return statusDailyDraft(request, voice);
    case 'status-blocked': return statusBlockedDraft(request, voice);
    case 'question-scope': return questionScopeDraft(request, voice);
    case 'answer-direct': return answerDirectDraft(request, voice);
    case 'meeting-cancel': return meetingCancelDraft(request, voice);
    case 'meeting-reschedule': return meetingRescheduleDraft(request, voice);
    case 'opinion-ask': return opinionAskDraft(request, voice);
    case 'wrap-up': return wrapUpDraft(request, voice);
    case 'risk-flag': return riskFlagDraft(request, voice);
    case 'referral-ask': return referralAskDraft(request, voice);
    case 'reference-request': return referenceRequestDraft(request, voice);
    case 'feedback-followup': return feedbackFollowupDraft(request, voice);
    case 'deadline-extension': return deadlineExtensionDraft(request, voice);
    case 'scope-change': return scopeChangeDraft(request, voice);
    case 'headcount-request': return headcountRequestDraft(request, voice);
    case 'tool-recommendation': return toolRecommendationDraft(request, voice);
    case 'vendor-renewal': return vendorRenewalDraft(request, voice);
    case 'out-of-office': return outOfOfficeDraft(request, voice);
    case 'availability-update': return availabilityUpdateDraft(request, voice);
    case 'praise-public': return praisePublicDraft(request, voice);
    case 'donation-ask': return donationAskDraft(request, voice);
    case 'volunteer-ask': return volunteerAskDraft(request, voice);
    case 'conference-bio': return conferenceBioDraft(request, voice);
    case 'paper-submission': return paperSubmissionDraft(request, voice);
    case 'blog-comment': return blogCommentDraft(request, voice);
    case 'newsletter-intro': return newsletterIntroDraft(request, voice);
    case 'podcast-pitch': return podcastPitchDraft(request, voice);
    case 'release-notes': return releaseNotesDraft(request, voice);
    case 'meeting-agenda': return meetingAgendaDraft(request, voice);
    case 'decision-log': return decisionLogDraft(request, voice);
    case 'postmortem-note': return postmortemNoteDraft(request, voice);
    case 'network-reconnect': return networkReconnectDraft(request, voice);
    case 'expense-explainer': return expenseExplainerDraft(request, voice);
    case 'summary-weekly': return summaryWeeklyDraft(request, voice);
    case 'correction-public': return correctionPublicDraft(request, voice);
    case 'release-notes-draft': return releaseNotesDraftDraft(request, voice);
    case 'newsletter-intro-recipe': return newsletterIntroRecipeDraft(request, voice);
    default: return '';
  }
}

/** Fallback dispatch by recipe id (cold profile safe). */
export function fallbackWithRecipe(recipeId: string, facts: readonly string[]): string {
  switch (recipeId) {
    case 'follow-up-gentle': return followUpGentleFallbackDraft(facts);
    case 'follow-up-firm': return followUpFirmFallbackDraft(facts);
    case 'request-polite': return requestPoliteFallbackDraft(facts);
    case 'request-direct': return requestDirectFallbackDraft(facts);
    case 'decline-soft': return declineSoftFallbackDraft(facts);
    case 'decline-clear': return declineClearFallbackDraft(facts);
    case 'apology-sincere': return apologySincereFallbackDraft(facts);
    case 'update-terse': return updateTerseFallbackDraft(facts);
    case 'update-rich': return updateRichFallbackDraft(facts);
    case 'thanks-warm': return thanksWarmFallbackDraft(facts);
    case 'intro-formal': return introFormalFallbackDraft(facts);
    case 'intro-casual': return introCasualFallbackDraft(facts);
    case 'escalation-tactful': return escalationTactfulFallbackDraft(facts);
    case 'negotiation-firm': return negotiationFirmFallbackDraft(facts);
    case 'feedback-kind': return feedbackKindFallbackDraft(facts);
    case 'feedback-blunt': return feedbackBluntFallbackDraft(facts);
    case 'scheduling-crisp': return schedulingCrispFallbackDraft(facts);
    case 'reminder-light': return reminderLightFallbackDraft(facts);
    case 'congratulation': return congratulationFallbackDraft(facts);
    case 'condolence-gentle': return condolenceGentleFallbackDraft(facts);
    case 'clarification-short': return clarificationShortFallbackDraft(facts);
    case 'handoff-complete': return handoffCompleteFallbackDraft(facts);
    case 'announcement-brisk': return announcementBriskFallbackDraft(facts);
    case 'invitation-warm': return invitationWarmFallbackDraft(facts);
    case 'nudge-upward': return nudgeUpwardFallbackDraft(facts);
    case 'status-daily': return statusDailyFallbackDraft(facts);
    case 'status-blocked': return statusBlockedFallbackDraft(facts);
    case 'question-scope': return questionScopeFallbackDraft(facts);
    case 'answer-direct': return answerDirectFallbackDraft(facts);
    case 'meeting-cancel': return meetingCancelFallbackDraft(facts);
    case 'meeting-reschedule': return meetingRescheduleFallbackDraft(facts);
    case 'opinion-ask': return opinionAskFallbackDraft(facts);
    case 'wrap-up': return wrapUpFallbackDraft(facts);
    case 'risk-flag': return riskFlagFallbackDraft(facts);
    case 'referral-ask': return referralAskFallbackDraft(facts);
    case 'reference-request': return referenceRequestFallbackDraft(facts);
    case 'feedback-followup': return feedbackFollowupFallbackDraft(facts);
    case 'deadline-extension': return deadlineExtensionFallbackDraft(facts);
    case 'scope-change': return scopeChangeFallbackDraft(facts);
    case 'headcount-request': return headcountRequestFallbackDraft(facts);
    case 'tool-recommendation': return toolRecommendationFallbackDraft(facts);
    case 'vendor-renewal': return vendorRenewalFallbackDraft(facts);
    case 'out-of-office': return outOfOfficeFallbackDraft(facts);
    case 'availability-update': return availabilityUpdateFallbackDraft(facts);
    case 'praise-public': return praisePublicFallbackDraft(facts);
    case 'donation-ask': return donationAskFallbackDraft(facts);
    case 'volunteer-ask': return volunteerAskFallbackDraft(facts);
    case 'conference-bio': return conferenceBioFallbackDraft(facts);
    case 'paper-submission': return paperSubmissionFallbackDraft(facts);
    case 'blog-comment': return blogCommentFallbackDraft(facts);
    case 'newsletter-intro': return newsletterIntroFallbackDraft(facts);
    case 'podcast-pitch': return podcastPitchFallbackDraft(facts);
    case 'release-notes': return releaseNotesFallbackDraft(facts);
    case 'meeting-agenda': return meetingAgendaFallbackDraft(facts);
    case 'decision-log': return decisionLogFallbackDraft(facts);
    case 'postmortem-note': return postmortemNoteFallbackDraft(facts);
    case 'network-reconnect': return networkReconnectFallbackDraft(facts);
    case 'expense-explainer': return expenseExplainerFallbackDraft(facts);
    case 'summary-weekly': return summaryWeeklyFallbackDraft(facts);
    case 'correction-public': return correctionPublicFallbackDraft(facts);
    case 'release-notes-draft': return releaseNotesDraftFallbackDraft(facts);
    case 'newsletter-intro-recipe': return newsletterIntroRecipeFallbackDraft(facts);
    default: return facts.join('\n');
  }
}

/** Message types covered by the registry. */
export const MESSAGE_TYPES: readonly string[] = [...new Set(VOICE_RECIPES.map((r) => r.messageType))];

/** Subject-line dispatch by recipe id. */
export function subjectWithRecipe(recipeId: string, request: VoiceDraftRequest): string {
  switch (recipeId) {
    case 'follow-up-gentle': return followUpGentleSubject(request);
    case 'follow-up-firm': return followUpFirmSubject(request);
    case 'request-polite': return requestPoliteSubject(request);
    case 'request-direct': return requestDirectSubject(request);
    case 'decline-soft': return declineSoftSubject(request);
    case 'decline-clear': return declineClearSubject(request);
    case 'apology-sincere': return apologySincereSubject(request);
    case 'update-terse': return updateTerseSubject(request);
    case 'update-rich': return updateRichSubject(request);
    case 'thanks-warm': return thanksWarmSubject(request);
    case 'intro-formal': return introFormalSubject(request);
    case 'intro-casual': return introCasualSubject(request);
    case 'escalation-tactful': return escalationTactfulSubject(request);
    case 'negotiation-firm': return negotiationFirmSubject(request);
    case 'feedback-kind': return feedbackKindSubject(request);
    case 'feedback-blunt': return feedbackBluntSubject(request);
    case 'scheduling-crisp': return schedulingCrispSubject(request);
    case 'reminder-light': return reminderLightSubject(request);
    case 'congratulation': return congratulationSubject(request);
    case 'condolence-gentle': return condolenceGentleSubject(request);
    case 'clarification-short': return clarificationShortSubject(request);
    case 'handoff-complete': return handoffCompleteSubject(request);
    case 'announcement-brisk': return announcementBriskSubject(request);
    case 'invitation-warm': return invitationWarmSubject(request);
    case 'nudge-upward': return nudgeUpwardSubject(request);
    case 'status-daily': return statusDailySubject(request);
    case 'status-blocked': return statusBlockedSubject(request);
    case 'question-scope': return questionScopeSubject(request);
    case 'answer-direct': return answerDirectSubject(request);
    case 'meeting-cancel': return meetingCancelSubject(request);
    case 'meeting-reschedule': return meetingRescheduleSubject(request);
    case 'opinion-ask': return opinionAskSubject(request);
    case 'wrap-up': return wrapUpSubject(request);
    case 'risk-flag': return riskFlagSubject(request);
    case 'referral-ask': return referralAskSubject(request);
    case 'reference-request': return referenceRequestSubject(request);
    case 'feedback-followup': return feedbackFollowupSubject(request);
    case 'deadline-extension': return deadlineExtensionSubject(request);
    case 'scope-change': return scopeChangeSubject(request);
    case 'headcount-request': return headcountRequestSubject(request);
    case 'tool-recommendation': return toolRecommendationSubject(request);
    case 'vendor-renewal': return vendorRenewalSubject(request);
    case 'out-of-office': return outOfOfficeSubject(request);
    case 'availability-update': return availabilityUpdateSubject(request);
    case 'praise-public': return praisePublicSubject(request);
    case 'donation-ask': return donationAskSubject(request);
    case 'volunteer-ask': return volunteerAskSubject(request);
    case 'conference-bio': return conferenceBioSubject(request);
    case 'paper-submission': return paperSubmissionSubject(request);
    case 'blog-comment': return blogCommentSubject(request);
    case 'newsletter-intro': return newsletterIntroSubject(request);
    case 'podcast-pitch': return podcastPitchSubject(request);
    case 'release-notes': return releaseNotesSubject(request);
    case 'meeting-agenda': return meetingAgendaSubject(request);
    case 'decision-log': return decisionLogSubject(request);
    case 'postmortem-note': return postmortemNoteSubject(request);
    case 'network-reconnect': return networkReconnectSubject(request);
    case 'expense-explainer': return expenseExplainerSubject(request);
    case 'summary-weekly': return summaryWeeklySubject(request);
    case 'correction-public': return correctionPublicSubject(request);
    case 'release-notes-draft': return releaseNotesDraftSubject(request);
    case 'newsletter-intro-recipe': return newsletterIntroRecipeSubject(request);
    default: return '';
  }
}
