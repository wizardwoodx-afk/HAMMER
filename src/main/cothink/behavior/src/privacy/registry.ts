import { healthCategoryGuard, healthCategoryScreen, healthCategorySummary } from './health-category';
import { financeCategoryGuard, financeCategoryScreen, financeCategorySummary } from './finance-category';
import { relationshipCategoryGuard, relationshipCategoryScreen, relationshipCategorySummary } from './relationship-category';
import { rawTextMinimizerGuard, rawTextMinimizerScreen, rawTextMinimizerSummary } from './raw-text-minimizer';
import { retentionSweepGuard, retentionSweepScreen, retentionSweepSummary } from './retention-sweep';
import { consentGateGuard, consentGateScreen, consentGateSummary } from './consent-gate';
import { channelAllowlistGuard, channelAllowlistScreen, channelAllowlistSummary } from './channel-allowlist';
import { identifierRedactionGuard, identifierRedactionScreen, identifierRedactionSummary } from './identifier-redaction';
import { auditTrailGuard, auditTrailScreen, auditTrailSummary } from './audit-trail';
import { aggregateOnlyModeGuard, aggregateOnlyModeScreen, aggregateOnlyModeSummary } from './aggregate-only-mode';
import { locationCategoryGuard, locationCategoryScreen, locationCategorySummary } from './location-category';
import { biometricCategoryGuard, biometricCategoryScreen, biometricCategorySummary } from './biometric-category';
import { minorContactCategoryGuard, minorContactCategoryScreen, minorContactCategorySummary } from './minor-contact-category';
import { workspaceCategoryGuard, workspaceCategoryScreen, workspaceCategorySummary } from './workspace-category';
import { legalCategoryGuard, legalCategoryScreen, legalCategorySummary } from './legal-category';
import { insuranceCategoryGuard, insuranceCategoryScreen, insuranceCategorySummary } from './insurance-category';
import { jobSearchCategoryGuard, jobSearchCategoryScreen, jobSearchCategorySummary } from './job-search-category';
import { calendarPrivateGuardGuard, calendarPrivateGuardScreen, calendarPrivateGuardSummary } from './calendar-private-guard';
import { contactGraphGuardGuard, contactGraphGuardScreen, contactGraphGuardSummary } from './contact-graph-guard';
import { draftContentGuardGuard, draftContentGuardScreen, draftContentGuardSummary } from './draft-content-guard';
import { voiceTranscriptGuardGuard, voiceTranscriptGuardScreen, voiceTranscriptGuardSummary } from './voice-transcript-guard';
import { searchHistoryGuardGuard, searchHistoryGuardScreen, searchHistoryGuardSummary } from './search-history-guard';
import { travelDocumentsCategoryGuard, travelDocumentsCategoryScreen, travelDocumentsCategorySummary } from './travel-documents-category';

import type { BehaviorEvent, PrivacyGuard } from '../types';

/** Every privacy guard, in enforcement order. */
export const PRIVACY_GUARDS: readonly PrivacyGuard[] = [
  healthCategoryGuard,
  financeCategoryGuard,
  relationshipCategoryGuard,
  rawTextMinimizerGuard,
  retentionSweepGuard,
  consentGateGuard,
  channelAllowlistGuard,
  identifierRedactionGuard,
  auditTrailGuard,
  aggregateOnlyModeGuard,
  locationCategoryGuard,
  biometricCategoryGuard,
  minorContactCategoryGuard,
  workspaceCategoryGuard,
  legalCategoryGuard,
  insuranceCategoryGuard,
  jobSearchCategoryGuard,
  calendarPrivateGuardGuard,
  contactGraphGuardGuard,
  draftContentGuardGuard,
  voiceTranscriptGuardGuard,
  searchHistoryGuardGuard,
  travelDocumentsCategoryGuard,
];

export const PRIVACY_GUARD_COUNT = PRIVACY_GUARDS.length;

/** Screen one event through every guard; first block wins. */
export function screenThroughGuards(event: BehaviorEvent): { allowed: boolean; flags: readonly string[]; blockedBy: string | null } {
  const flags: string[] = [];
  for (const screen of GUARD_SCREENS) {
    const verdict = screen(event);
    if (verdict.flagged) flags.push(`${verdict.reason}`);
    if (!verdict.allowed) return { allowed: false, flags, blockedBy: screen.name };
  }
  return { allowed: true, flags, blockedBy: null };
}

const GUARD_SCREENS: readonly ((event: BehaviorEvent) => { allowed: boolean; flagged: boolean; reason: string })[] = [
  healthCategoryScreen,
  financeCategoryScreen,
  relationshipCategoryScreen,
  rawTextMinimizerScreen,
  retentionSweepScreen,
  consentGateScreen,
  channelAllowlistScreen,
  identifierRedactionScreen,
  auditTrailScreen,
  aggregateOnlyModeScreen,
  locationCategoryScreen,
  biometricCategoryScreen,
  minorContactCategoryScreen,
  workspaceCategoryScreen,
  legalCategoryScreen,
  insuranceCategoryScreen,
  jobSearchCategoryScreen,
  calendarPrivateGuardScreen,
  contactGraphGuardScreen,
  draftContentGuardScreen,
  voiceTranscriptGuardScreen,
  searchHistoryGuardScreen,
  travelDocumentsCategoryScreen,
];

/** Batch summary across all guards. */
export function guardSummary(events: readonly BehaviorEvent[]): Readonly<Record<string, { total: number; flagged: number; rejected: number }>> {
  return {
    'health-category': healthCategorySummary(events),
    'finance-category': financeCategorySummary(events),
    'relationship-category': relationshipCategorySummary(events),
    'raw-text-minimizer': rawTextMinimizerSummary(events),
    'retention-sweep': retentionSweepSummary(events),
    'consent-gate': consentGateSummary(events),
    'channel-allowlist': channelAllowlistSummary(events),
    'identifier-redaction': identifierRedactionSummary(events),
    'audit-trail': auditTrailSummary(events),
    'aggregate-only-mode': aggregateOnlyModeSummary(events),
    'location-category': locationCategorySummary(events),
    'biometric-category': biometricCategorySummary(events),
    'minor-contact-category': minorContactCategorySummary(events),
    'workspace-category': workspaceCategorySummary(events),
    'legal-category': legalCategorySummary(events),
    'insurance-category': insuranceCategorySummary(events),
    'job-search-category': jobSearchCategorySummary(events),
    'calendar-private-guard': calendarPrivateGuardSummary(events),
    'contact-graph-guard': contactGraphGuardSummary(events),
    'draft-content-guard': draftContentGuardSummary(events),
    'voice-transcript-guard': voiceTranscriptGuardSummary(events),
    'search-history-guard': searchHistoryGuardSummary(events),
    'travel-documents-category': travelDocumentsCategorySummary(events),
  };
}
