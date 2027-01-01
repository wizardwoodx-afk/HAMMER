import { weeklyDigestDiagnostics } from './weekly-digest';
import { monthlyDigestDiagnostics } from './monthly-digest';
import { morningBriefDiagnostics } from './morning-brief';
import { eveningRecapDiagnostics } from './evening-recap';
import { securityDigestDiagnostics } from './security-digest';
import { researchDigestDiagnostics } from './research-digest';
import { campaignDigestDiagnostics } from './campaign-digest';
import { reliabilityDigestDiagnostics } from './reliability-digest';
import { behaviorDigestDiagnostics } from './behavior-digest';
import { yearAssemblyDiagnostics } from './year-assembly';

/** Module catalog: the ids this family ships, in registration order. */
export const DISTILLERY_DIGESTS_MODULES: readonly string[] = [
  "weekly-digest",
  "monthly-digest",
  "morning-brief",
  "evening-recap",
  "security-digest",
  "research-digest",
  "campaign-digest",
  "reliability-digest",
  "behavior-digest",
  "year-assembly",
];

/** Diagnostics for every module. */
export function distilleryDigestsDiagnostics() {
  return [
    weeklyDigestDiagnostics(),
    monthlyDigestDiagnostics(),
    morningBriefDiagnostics(),
    eveningRecapDiagnostics(),
    securityDigestDiagnostics(),
    researchDigestDiagnostics(),
    campaignDigestDiagnostics(),
    reliabilityDigestDiagnostics(),
    behaviorDigestDiagnostics(),
    yearAssemblyDiagnostics(),
  ];
}
