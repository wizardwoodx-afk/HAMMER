import { ObWelcomeTemplate_SPEC, obWelcomeMeta } from './ob-welcome.js';
import { ObFirstGoalTemplate_SPEC, obFirstGoalMeta } from './ob-first-goal.js';
import { ObEnergyBaselineTemplate_SPEC, obEnergyBaselineMeta } from './ob-energy-baseline.js';
import { ObQuietHoursTemplate_SPEC, obQuietHoursMeta } from './ob-quiet-hours.js';
import { ObFirstCaptureTemplate_SPEC, obFirstCaptureMeta } from './ob-first-capture.js';
import { ObRolePairTemplate_SPEC, obRolePairMeta } from './ob-role-pair.js';
import { ObTeachIntroTemplate_SPEC, obTeachIntroMeta } from './ob-teach-intro.js';
import { ObPrivacyTourTemplate_SPEC, obPrivacyTourMeta } from './ob-privacy-tour.js';

export const OnboardingFlowsXRegistry: Readonly<Record<string, { readonly spec: unknown; readonly meta: { readonly key: string; readonly family: string; readonly module: string; readonly version: number } }>> = {
  'ob-welcome': { spec: ObWelcomeTemplate_SPEC, meta: obWelcomeMeta },
  'ob-first-goal': { spec: ObFirstGoalTemplate_SPEC, meta: obFirstGoalMeta },
  'ob-energy-baseline': { spec: ObEnergyBaselineTemplate_SPEC, meta: obEnergyBaselineMeta },
  'ob-quiet-hours': { spec: ObQuietHoursTemplate_SPEC, meta: obQuietHoursMeta },
  'ob-first-capture': { spec: ObFirstCaptureTemplate_SPEC, meta: obFirstCaptureMeta },
  'ob-role-pair': { spec: ObRolePairTemplate_SPEC, meta: obRolePairMeta },
  'ob-teach-intro': { spec: ObTeachIntroTemplate_SPEC, meta: obTeachIntroMeta },
  'ob-privacy-tour': { spec: ObPrivacyTourTemplate_SPEC, meta: obPrivacyTourMeta },
};

export function onboardingFlowsXKeys(): readonly string[] {
  return Object.keys(OnboardingFlowsXRegistry).sort();
}

export function onboardingFlowsXCount(): number {
  return Object.keys(OnboardingFlowsXRegistry).length;
}
