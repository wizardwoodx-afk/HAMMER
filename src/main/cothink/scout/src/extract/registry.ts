import { claimCutterDiagnostics } from './claim-cutter';
import { figureMinerDiagnostics } from './figure-miner';
import { entityTaggerDiagnostics } from './entity-tagger';
import { quoteKeeperDiagnostics } from './quote-keeper';
import { noiseStripperDiagnostics } from './noise-stripper';
import { structureParserDiagnostics } from './structure-parser';
import { dateResolverDiagnostics } from './date-resolver';
import { languagePairerDiagnostics } from './language-pairer';
import { biasNoterDiagnostics } from './bias-noter';
import { traceBuilderDiagnostics } from './trace-builder';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_EXTRACT_MODULES: readonly string[] = [
  "claim-cutter",
  "figure-miner",
  "entity-tagger",
  "quote-keeper",
  "noise-stripper",
  "structure-parser",
  "date-resolver",
  "language-pairer",
  "bias-noter",
  "trace-builder",
];

/** Diagnostics for every module. */
export function scoutExtractDiagnostics() {
  return [
    claimCutterDiagnostics(),
    figureMinerDiagnostics(),
    entityTaggerDiagnostics(),
    quoteKeeperDiagnostics(),
    noiseStripperDiagnostics(),
    structureParserDiagnostics(),
    dateResolverDiagnostics(),
    languagePairerDiagnostics(),
    biasNoterDiagnostics(),
    traceBuilderDiagnostics(),
  ];
}
