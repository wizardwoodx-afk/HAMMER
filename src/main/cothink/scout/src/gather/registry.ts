import { deduperDiagnostics } from './deduper';
import { pacerDiagnostics } from './pacer';
import { breadthRiderDiagnostics } from './breadth-rider';
import { depthDiverDiagnostics } from './depth-diver';
import { authorityRankerDiagnostics } from './authority-ranker';
import { freshnessSifterDiagnostics } from './freshness-sifter';
import { languageWidenerDiagnostics } from './language-widener';
import { regionalSplitterDiagnostics } from './regional-splitter';
import { paywallTrackerDiagnostics } from './paywall-tracker';
import { rateGuardDiagnostics } from './rate-guard';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_GATHER_MODULES: readonly string[] = [
  "deduper",
  "pacer",
  "breadth-rider",
  "depth-diver",
  "authority-ranker",
  "freshness-sifter",
  "language-widener",
  "regional-splitter",
  "paywall-tracker",
  "rate-guard",
];

/** Diagnostics for every module. */
export function scoutGatherDiagnostics() {
  return [
    deduperDiagnostics(),
    pacerDiagnostics(),
    breadthRiderDiagnostics(),
    depthDiverDiagnostics(),
    authorityRankerDiagnostics(),
    freshnessSifterDiagnostics(),
    languageWidenerDiagnostics(),
    regionalSplitterDiagnostics(),
    paywallTrackerDiagnostics(),
    rateGuardDiagnostics(),
  ];
}
