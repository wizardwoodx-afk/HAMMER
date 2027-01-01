import { emailFormalRegister, emailFormalMatchScore, emailFormalFitsChannel } from './email-formal';
import { emailWarmRegister, emailWarmMatchScore, emailWarmFitsChannel } from './email-warm';
import { chatCasualRegister, chatCasualMatchScore, chatCasualFitsChannel } from './chat-casual';
import { chatCrispRegister, chatCrispMatchScore, chatCrispFitsChannel } from './chat-crisp';
import { docsNeutralRegister, docsNeutralMatchScore, docsNeutralFitsChannel } from './docs-neutral';
import { notesFragmentRegister, notesFragmentMatchScore, notesFragmentFitsChannel } from './notes-fragment';
import { codeCommitRegister, codeCommitMatchScore, codeCommitFitsChannel } from './code-commit';
import { voiceMemoRegister, voiceMemoMatchScore, voiceMemoFitsChannel } from './voice-memo';
import { calendarTitleRegister, calendarTitleMatchScore, calendarTitleFitsChannel } from './calendar-title';
import { socialLightRegister, socialLightMatchScore, socialLightFitsChannel } from './social-light';
import { apologyRegisterRegister, apologyRegisterMatchScore, apologyRegisterFitsChannel } from './apology-register';
import { requestRegisterRegister, requestRegisterMatchScore, requestRegisterFitsChannel } from './request-register';
import { updateRegisterRegister, updateRegisterMatchScore, updateRegisterFitsChannel } from './update-register';
import { declineRegisterRegister, declineRegisterMatchScore, declineRegisterFitsChannel } from './decline-register';
import { thanksRegisterRegister, thanksRegisterMatchScore, thanksRegisterFitsChannel } from './thanks-register';
import { introRegisterRegister, introRegisterMatchScore, introRegisterFitsChannel } from './intro-register';
import { standupRegisterRegister, standupRegisterMatchScore, standupRegisterFitsChannel } from './standup-register';
import { reviewRegisterRegister, reviewRegisterMatchScore, reviewRegisterFitsChannel } from './review-register';
import { retroRegisterRegister, retroRegisterMatchScore, retroRegisterFitsChannel } from './retro-register';
import { pitchRegisterRegister, pitchRegisterMatchScore, pitchRegisterFitsChannel } from './pitch-register';
import { hiringRegisterRegister, hiringRegisterMatchScore, hiringRegisterFitsChannel } from './hiring-register';
import { vendorRegisterRegister, vendorRegisterMatchScore, vendorRegisterFitsChannel } from './vendor-register';
import { incidentRegisterRegister, incidentRegisterMatchScore, incidentRegisterFitsChannel } from './incident-register';
import { customerRegisterRegister, customerRegisterMatchScore, customerRegisterFitsChannel } from './customer-register';
import { investorRegisterRegister, investorRegisterMatchScore, investorRegisterFitsChannel } from './investor-register';
import { mentorRegisterRegister, mentorRegisterMatchScore, mentorRegisterFitsChannel } from './mentor-register';
import { menteeRegisterRegister, menteeRegisterMatchScore, menteeRegisterFitsChannel } from './mentee-register';
import { execBriefRegisterRegister, execBriefRegisterMatchScore, execBriefRegisterFitsChannel } from './exec-brief-register';
import { supportRegisterRegister, supportRegisterMatchScore, supportRegisterFitsChannel } from './support-register';
import { researchRegisterRegister, researchRegisterMatchScore, researchRegisterFitsChannel } from './research-register';
import { newsletterRegisterRegister, newsletterRegisterMatchScore, newsletterRegisterFitsChannel } from './newsletter-register';
import { podcastPitchRegisterRegister, podcastPitchRegisterMatchScore, podcastPitchRegisterFitsChannel } from './podcast-pitch-register';
import { releaseNotesRegisterRegister, releaseNotesRegisterMatchScore, releaseNotesRegisterFitsChannel } from './release-notes-register';
import { conferenceBioRegisterRegister, conferenceBioRegisterMatchScore, conferenceBioRegisterFitsChannel } from './conference-bio-register';
import { negotiationCalmRegister, negotiationCalmMatchScore, negotiationCalmFitsChannel } from './negotiation-calm';
import { docsTutorialRegister, docsTutorialMatchScore, docsTutorialFitsChannel } from './docs-tutorial';
import { chatExecRegister, chatExecMatchScore, chatExecFitsChannel } from './chat-exec';
import { conferenceBioRegister, conferenceBioMatchScore, conferenceBioFitsChannel } from './conference-bio';
import { releaseNotesRegister, releaseNotesMatchScore, releaseNotesFitsChannel } from './release-notes';
import { newsletterIntroRegister, newsletterIntroMatchScore, newsletterIntroFitsChannel } from './newsletter-intro';
import { blogCommentRegister, blogCommentMatchScore, blogCommentFitsChannel } from './blog-comment';
import { paperSubmissionRegister, paperSubmissionMatchScore, paperSubmissionFitsChannel } from './paper-submission';
import { podcastPitchRegister, podcastPitchMatchScore, podcastPitchFitsChannel } from './podcast-pitch';

import type { StyleRegister, StyleVector } from '../types';

/** Every style register, in registry order. */
export const STYLE_REGISTERS: readonly StyleRegister[] = [
  emailFormalRegister,
  emailWarmRegister,
  chatCasualRegister,
  chatCrispRegister,
  docsNeutralRegister,
  notesFragmentRegister,
  codeCommitRegister,
  voiceMemoRegister,
  calendarTitleRegister,
  socialLightRegister,
  apologyRegisterRegister,
  requestRegisterRegister,
  updateRegisterRegister,
  declineRegisterRegister,
  thanksRegisterRegister,
  introRegisterRegister,
  standupRegisterRegister,
  reviewRegisterRegister,
  retroRegisterRegister,
  pitchRegisterRegister,
  hiringRegisterRegister,
  vendorRegisterRegister,
  incidentRegisterRegister,
  customerRegisterRegister,
  investorRegisterRegister,
  mentorRegisterRegister,
  menteeRegisterRegister,
  execBriefRegisterRegister,
  supportRegisterRegister,
  researchRegisterRegister,
  newsletterRegisterRegister,
  podcastPitchRegisterRegister,
  releaseNotesRegisterRegister,
  conferenceBioRegisterRegister,
  negotiationCalmRegister,
  docsTutorialRegister,
  chatExecRegister,
  conferenceBioRegister,
  releaseNotesRegister,
  newsletterIntroRegister,
  blogCommentRegister,
  paperSubmissionRegister,
  podcastPitchRegister,
];

export const STYLE_REGISTER_COUNT = STYLE_REGISTERS.length;

/** Registers that fit a channel, best match first. */
export function registersForChannel(channel: string, voice: StyleVector): readonly { register: StyleRegister; score: number }[] {
  return STYLE_REGISTERS
    .filter((r) => r.channel === channel || channel === 'voice')
    .map((r) => ({ register: r, score: matchScoreFor(r.id, voice) }))
    .sort((a, b) => b.score - a.score);
}

/** Match score dispatch by register id. */
export function matchScoreFor(registerId: string, voice: StyleVector): number {
  switch (registerId) {
    case 'email-formal': return emailFormalMatchScore(voice);
    case 'email-warm': return emailWarmMatchScore(voice);
    case 'chat-casual': return chatCasualMatchScore(voice);
    case 'chat-crisp': return chatCrispMatchScore(voice);
    case 'docs-neutral': return docsNeutralMatchScore(voice);
    case 'notes-fragment': return notesFragmentMatchScore(voice);
    case 'code-commit': return codeCommitMatchScore(voice);
    case 'voice-memo': return voiceMemoMatchScore(voice);
    case 'calendar-title': return calendarTitleMatchScore(voice);
    case 'social-light': return socialLightMatchScore(voice);
    case 'apology-register': return apologyRegisterMatchScore(voice);
    case 'request-register': return requestRegisterMatchScore(voice);
    case 'update-register': return updateRegisterMatchScore(voice);
    case 'decline-register': return declineRegisterMatchScore(voice);
    case 'thanks-register': return thanksRegisterMatchScore(voice);
    case 'intro-register': return introRegisterMatchScore(voice);
    case 'standup-register': return standupRegisterMatchScore(voice);
    case 'review-register': return reviewRegisterMatchScore(voice);
    case 'retro-register': return retroRegisterMatchScore(voice);
    case 'pitch-register': return pitchRegisterMatchScore(voice);
    case 'hiring-register': return hiringRegisterMatchScore(voice);
    case 'vendor-register': return vendorRegisterMatchScore(voice);
    case 'incident-register': return incidentRegisterMatchScore(voice);
    case 'customer-register': return customerRegisterMatchScore(voice);
    case 'investor-register': return investorRegisterMatchScore(voice);
    case 'mentor-register': return mentorRegisterMatchScore(voice);
    case 'mentee-register': return menteeRegisterMatchScore(voice);
    case 'exec-brief-register': return execBriefRegisterMatchScore(voice);
    case 'support-register': return supportRegisterMatchScore(voice);
    case 'research-register': return researchRegisterMatchScore(voice);
    case 'newsletter-register': return newsletterRegisterMatchScore(voice);
    case 'podcast-pitch-register': return podcastPitchRegisterMatchScore(voice);
    case 'release-notes-register': return releaseNotesRegisterMatchScore(voice);
    case 'conference-bio-register': return conferenceBioRegisterMatchScore(voice);
    case 'negotiation-calm': return negotiationCalmMatchScore(voice);
    case 'docs-tutorial': return docsTutorialMatchScore(voice);
    case 'chat-exec': return chatExecMatchScore(voice);
    case 'conference-bio': return conferenceBioMatchScore(voice);
    case 'release-notes': return releaseNotesMatchScore(voice);
    case 'newsletter-intro': return newsletterIntroMatchScore(voice);
    case 'blog-comment': return blogCommentMatchScore(voice);
    case 'paper-submission': return paperSubmissionMatchScore(voice);
    case 'podcast-pitch': return podcastPitchMatchScore(voice);
    default: return 0;
  }
}

/** Key to register lookup. */
export const REGISTER_REGISTRY: Readonly<Record<string, StyleRegister>> = {
  'email-formal': emailFormalRegister,
  'email-warm': emailWarmRegister,
  'chat-casual': chatCasualRegister,
  'chat-crisp': chatCrispRegister,
  'docs-neutral': docsNeutralRegister,
  'notes-fragment': notesFragmentRegister,
  'code-commit': codeCommitRegister,
  'voice-memo': voiceMemoRegister,
  'calendar-title': calendarTitleRegister,
  'social-light': socialLightRegister,
  'apology-register': apologyRegisterRegister,
  'request-register': requestRegisterRegister,
  'update-register': updateRegisterRegister,
  'decline-register': declineRegisterRegister,
  'thanks-register': thanksRegisterRegister,
  'intro-register': introRegisterRegister,
  'standup-register': standupRegisterRegister,
  'review-register': reviewRegisterRegister,
  'retro-register': retroRegisterRegister,
  'pitch-register': pitchRegisterRegister,
  'hiring-register': hiringRegisterRegister,
  'vendor-register': vendorRegisterRegister,
  'incident-register': incidentRegisterRegister,
  'customer-register': customerRegisterRegister,
  'investor-register': investorRegisterRegister,
  'mentor-register': mentorRegisterRegister,
  'mentee-register': menteeRegisterRegister,
  'exec-brief-register': execBriefRegisterRegister,
  'support-register': supportRegisterRegister,
  'research-register': researchRegisterRegister,
  'newsletter-register': newsletterRegisterRegister,
  'podcast-pitch-register': podcastPitchRegisterRegister,
  'release-notes-register': releaseNotesRegisterRegister,
  'conference-bio-register': conferenceBioRegisterRegister,
  'negotiation-calm': negotiationCalmRegister,
  'docs-tutorial': docsTutorialRegister,
  'chat-exec': chatExecRegister,
  'conference-bio': conferenceBioRegister,
  'release-notes': releaseNotesRegister,
  'newsletter-intro': newsletterIntroRegister,
  'blog-comment': blogCommentRegister,
  'paper-submission': paperSubmissionRegister,
  'podcast-pitch': podcastPitchRegister,
};
