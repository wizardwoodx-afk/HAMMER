import { FirstHelloFlow } from './first-hello.js';
import { FirstEnergyFlow } from './first-energy.js';
import { FirstBriefFlow } from './first-brief.js';
import { FirstCaptureFlow } from './first-capture.js';
import { FirstRecallFlow } from './first-recall.js';
import { FirstSuggestionFlow } from './first-suggestion.js';
import { FirstPlanFlow } from './first-plan.js';
import { FirstReshapeFlow } from './first-reshape.js';
import { FirstGoalFlow } from './first-goal.js';
import { FirstGuardianFlow } from './first-guardian.js';
import { FirstApprovalFlow } from './first-approval.js';
import { FirstEarsFlow } from './first-ears.js';
import { FirstEyesFlow } from './first-eyes.js';
import { FirstDayDeleteFlow } from './first-day-delete.js';
import { FirstReviewFlow } from './first-review.js';
import { FirstRecipeFlow } from './first-recipe.js';
import { FirstDelegationFlow } from './first-delegation.js';
import { FirstExperimentFlow } from './first-experiment.js';
import { TrustLocalFirstFlow } from './trust-local-first.js';
import { TrustPrivacyFlow } from './trust-privacy.js';
import { TrustApprovalFlow } from './trust-approval.js';
import { TrustQuietFlow } from './trust-quiet.js';
import { SetupCaptureSourcesFlow } from './setup-capture-sources.js';
import { SetupEnergySignalsFlow } from './setup-energy-signals.js';
import { SetupCalendarFlow } from './setup-calendar.js';
import { SetupVoiceFlow } from './setup-voice.js';
import { MomentSilentWeekFlow } from './moment-silent-week.js';
import { MomentBurnoutFlow } from './moment-burnout.js';
import { MomentFailureFlow } from './moment-failure.js';
import { MomentOverwhelmFlow } from './moment-overwhelm.js';
import { MomentTrustBreakFlow } from './moment-trust-break.js';
import { MomentBoundaryFlow } from './moment-boundary.js';
import { MomentNewJobFlow } from './moment-new-job.js';
import { MomentMoveFlow } from './moment-move.js';
import { MomentNewBabyFlow } from './moment-new-baby.js';
import { MomentHealthFlow } from './moment-health.js';
import { GraduateRecipesFlow } from './graduate-recipes.js';
import { GraduateDelegationFlow } from './graduate-delegation.js';
import { GraduateExperimentsFlow } from './graduate-experiments.js';
import { AnniversaryReportFlow } from './anniversary-report.js';

export const ALL_ONBOARDING_FLOWS = [
  new FirstHelloFlow(),
  new FirstEnergyFlow(),
  new FirstBriefFlow(),
  new FirstCaptureFlow(),
  new FirstRecallFlow(),
  new FirstSuggestionFlow(),
  new FirstPlanFlow(),
  new FirstReshapeFlow(),
  new FirstGoalFlow(),
  new FirstGuardianFlow(),
  new FirstApprovalFlow(),
  new FirstEarsFlow(),
  new FirstEyesFlow(),
  new FirstDayDeleteFlow(),
  new FirstReviewFlow(),
  new FirstRecipeFlow(),
  new FirstDelegationFlow(),
  new FirstExperimentFlow(),
  new TrustLocalFirstFlow(),
  new TrustPrivacyFlow(),
  new TrustApprovalFlow(),
  new TrustQuietFlow(),
  new SetupCaptureSourcesFlow(),
  new SetupEnergySignalsFlow(),
  new SetupCalendarFlow(),
  new SetupVoiceFlow(),
  new MomentSilentWeekFlow(),
  new MomentBurnoutFlow(),
  new MomentFailureFlow(),
  new MomentOverwhelmFlow(),
  new MomentTrustBreakFlow(),
  new MomentBoundaryFlow(),
  new MomentNewJobFlow(),
  new MomentMoveFlow(),
  new MomentNewBabyFlow(),
  new MomentHealthFlow(),
  new GraduateRecipesFlow(),
  new GraduateDelegationFlow(),
  new GraduateExperimentsFlow(),
  new AnniversaryReportFlow(),
] as const;

export const ONBOARDING_FLOW_COUNT = ALL_ONBOARDING_FLOWS.length;
