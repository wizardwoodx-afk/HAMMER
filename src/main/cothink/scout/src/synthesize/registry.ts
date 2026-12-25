import { outlineBuilderDiagnostics } from './outline-builder';
import { sectionComposerDiagnostics } from './section-composer';
import { execSummaryDiagnostics } from './exec-summary';
import { citationsInlineDiagnostics } from './citations-inline';
import { openQuestionsDiagnostics } from './open-questions';
import { contradictionBriefDiagnostics } from './contradiction-brief';
import { figureTableDiagnostics } from './figure-table';
import { briefStylesDiagnostics } from './brief-styles';
import { readTimeStamperDiagnostics } from './read-time-stamper';
import { appendixBuilderDiagnostics } from './appendix-builder';

/** Module catalog: the ids this family ships, in registration order. */
export const SCOUT_SYNTHESIZE_MODULES: readonly string[] = [
  "outline-builder",
  "section-composer",
  "exec-summary",
  "citations-inline",
  "open-questions",
  "contradiction-brief",
  "figure-table",
  "brief-styles",
  "read-time-stamper",
  "appendix-builder",
];

/** Diagnostics for every module. */
export function scoutSynthesizeDiagnostics() {
  return [
    outlineBuilderDiagnostics(),
    sectionComposerDiagnostics(),
    execSummaryDiagnostics(),
    citationsInlineDiagnostics(),
    openQuestionsDiagnostics(),
    contradictionBriefDiagnostics(),
    figureTableDiagnostics(),
    briefStylesDiagnostics(),
    readTimeStamperDiagnostics(),
    appendixBuilderDiagnostics(),
  ];
}
