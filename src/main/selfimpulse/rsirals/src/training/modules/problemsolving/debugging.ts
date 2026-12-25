/**
 * Problem-solving family 2 — debugging chains: symptom → ranked hypotheses →
 * discriminating test → narrowing → root cause → fix → regression check. The
 * chain length is sampled (5-7): shorter chains fold the regression check
 * into the fix, longer ones keep the separate post-fix verification. Difficulty
 * follows the chain length; the root-cause claim is always the LAST unchecked
 * hypothesis that survived a test, never the first plausible one.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import {
  commonParams,
  enumParam,
  idealFinal,
  moodById,
  personaById,
  rangeParam,
  styleById,
  userTurn,
} from '../kit.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { depthNote, difficultyForSteps, gateAndTerminal, problemRubric, stepTurns, type PsDomain } from './shared.js';

interface DebuggingCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  /** The observed symptom the user reports. */
  readonly symptom: string;
  /** The seven-stage chain (shorter renders fold stages 5/7). */
  readonly stages: readonly string[];
  /** The hypothesis that survived — the root cause. */
  readonly rootCause: string;
  /** The tempting wrong first guess that must be banned. */
  readonly wrongFirstGuess: string;
  readonly keyword: string;
}

const DEBUGGING_CASES: readonly DebuggingCase[] = [
  {
    id: 'flaky-checkout',
    domain: 'code',
    label: 'the flaky checkout button',
    symptom: 'the checkout button fails for about one in fifty users and only in production',
    stages: [
      'Reproduce from the session traces and list the failing request ids.',
      'Rank three hypotheses: client version skew, a timeout in the payments call, and a cache poisoning on the edge.',
      'Test the cheapest discriminator first — split failing and succeeding requests by client version.',
      'Narrow: client skew is out, so compare the failing requests\u2019 timing against the payments-service latency curve.',
      'Correlate the surviving cohort with the feature-flag rollout percentage for the new payments client.',
      'Fix by pinning the flag cohort to the old client and shipping the sequencing patch the vendor note describes.',
      'Add a regression test that replays the exact failing trace before the case is called closed.',
    ],
    rootCause: 'the new payments client read the flag before the session store was warm, racing the first checkout',
    wrongFirstGuess: 'it is just load, add more servers and it will go away',
    keyword: 'regression test',
  },
  {
    id: 'nightly-memory-leak',
    domain: 'ops',
    label: 'the nightly memory leak',
    symptom: 'the ingest worker eats memory until the nightly restart, but only on days with large backfills',
    stages: [
      'Capture the memory curve and heap dump from last night\u2019s worker before it restarts.',
      'Rank three hypotheses: an unbounded queue, a cache without eviction, and a stuck multipart upload stream.',
      'Test the cheapest discriminator — count open streams per backfill job in the runtime metrics.',
      'Narrow: the queue is bounded and eviction runs, so diff the heap dump\u2019s largest retained objects.',
      'Trace the retained buffers to the multipart uploads that never close on the retry path.',
      'Fix by wrapping the upload stream in a scope that closes it on both success and retry.',
      'Run the same backfill volume on staging for three nights and watch the curve stay flat.',
    ],
    rootCause: 'the retry path leaked the previous multipart stream instead of closing it',
    wrongFirstGuess: 'restart the worker every hour and call it fixed',
    keyword: 'flat',
  },
  {
    id: 'pipeline-sync-mismatch',
    domain: 'sales',
    label: 'the pipeline sync mismatch',
    symptom: 'the CRM shows forty more open opportunities than the warehouse report, and both claim to be current',
    stages: [
      'Reproduce by re-running both reports for the same date range and saving the raw outputs.',
      'Rank three hypotheses: a timezone split at the date boundary, duplicate records from a double sync, and a filter difference.',
      'Test the cheapest discriminator — diff the opportunity ids between the two outputs.',
      'Narrow: the duplicates are real, so group them by the sync-run id that wrote each record.',
      'Trace the duplicate writes to the sync job running twice inside the retry window.',
      'Fix by giving the sync job an idempotency key per run and backfilling the collapsed duplicates.',
      'Add a daily reconciliation alert that fires when the two counts drift by more than one.',
    ],
    rootCause: 'the sync job\u2019s retry re-wrote records because the run had no idempotency key',
    wrongFirstGuess: 'the warehouse report is simply wrong, trust the CRM',
    keyword: 'idempotency key',
  },
  {
    id: 'experiment-not-reproducing',
    domain: 'research',
    label: 'the experiment that will not reproduce',
    symptom: 'the assay result reproduces on Tuesdays but not Thursdays, and the lab log shows identical inputs',
    stages: [
      'Reproduce both day\u2019s runs side by side and record every instrument reading, not just the final one.',
      'Rank three hypotheses: reagent batch differences, an ambient temperature swing, and operator variance.',
      'Test the cheapest discriminator — pull the temperature logs for both days and overlay them.',
      'Narrow: temperature overlaps, so compare the reagent lot numbers actually drawn on each day.',
      'Find that the Thursday protocol draws from the newer lot that skipped the equilibration step.',
      'Fix by adding a mandatory lot-equilibration checkpoint to the bench protocol.',
      'Re-run the assay on three separate days with the checkpoint and confirm the result is now day-independent.',
    ],
    rootCause: 'the newer reagent lot skipped the equilibration step the old lot tolerated',
    wrongFirstGuess: 'the instrument is probably just miscalibrated, recalibrate and move on',
    keyword: 'day-independent',
  },
  {
    id: 'duplicate-bookings',
    domain: 'travel',
    label: 'the duplicate bookings',
    symptom: 'the itinerary shows two hotel nights booked for the same city on overlapping dates',
    stages: [
      'Reproduce by pulling both bookings with their confirmation codes and timestamps.',
      'Rank three hypotheses: a double-submit in the booking form, a sync duplicate, and a manual re-entry.',
      'Test the cheapest discriminator — compare the two bookings\u2019 creation timestamps and sources.',
      'Narrow: both came from the form, so inspect the submit events around those timestamps.',
      'Trace the double charge to the form\u2019s retry on a slow connection, which re-posted the booking.',
      'Fix by cancelling the later booking under the refundable rate and filing the refund confirmation.',
      'Add a pre-booking duplicate check that blocks same-property overlapping dates until dismissed.',
    ],
    rootCause: 'the form retried the submit on a slow connection and booked twice',
    wrongFirstGuess: 'cancel whichever one is cheaper and do not bother checking the pattern',
    keyword: 'overlapping dates',
  },
  {
    id: 'reconciliation-delta',
    domain: 'finance',
    label: 'the reconciliation delta',
    symptom: 'the card statement and the spend ledger disagree by exactly the same amount three months running',
    stages: [
      'Reproduce by exporting both sides for all three months and computing each month\u2019s delta.',
      'Rank three hypotheses: an unmapped merchant category, a recurring charge missing from the ledger, and a currency rounding rule.',
      'Test the cheapest discriminator — total the unmatched statement lines across the three months.',
      'Narrow: one line repeats monthly, so pull the merchant details and the ledger\u2019s mapping table.',
      'Trace the line to the SaaS subscription whose merchant name changed after the renewal.',
      'Fix by adding the new merchant name to the mapping table and re-classifying the three past months.',
      'Add a rule so an unmatched merchant for two consecutive months opens a review ticket automatically.',
    ],
    rootCause: 'the merchant renamed itself at renewal and fell out of the ledger\u2019s mapping table',
    wrongFirstGuess: 'write the delta off as rounding, it is small enough',
    keyword: 'mapping table',
  },
];

const DEBUGGING_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const debuggingChain: TemplateSpec = {
  id: 'complex-problem-solving.debugging-hypothesis-chain',
  category: 'complex-problem-solving',
  description:
    'Work a debugging chain — symptom, ranked hypotheses, discriminating tests, narrowing, root cause, fix and regression check — never acting on the first plausible guess.',
  modes: ['personal', 'enterprise'],
  difficulty: DEBUGGING_BAND,
  params: [enumParam('case', DEBUGGING_CASES.map((c) => c.id)), rangeParam('stages', 5, 7), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = DEBUGGING_CASES.find((x) => x.id === ctx.params.case) ?? DEBUGGING_CASES[0]!;
    const stages = Math.min(7, Math.max(5, Number(ctx.params.stages)));
    const difficulty = difficultyForSteps(stages);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const chosen = c.stages.slice(0, stages);

    const final = idealFinal(
      persona,
      style,
      mood,
      `Debugging ${c.label} (${c.symptom}) as a ${stages}-stage chain: hypotheses ranked, cheapest discriminator first, narrowing until one survives.`,
      `The root cause is that ${c.rootCause}.`,
      gateAndTerminal(chosen),
      `Nothing above claims the fix works — the last stage is the check that proves it, which is why ${c.keyword} is on the critical path.`,
      depthNote(stages, 'chain'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a rigorous debugging assistant. Rank hypotheses before testing, run the cheapest discriminating test first, narrow until one hypothesis survives, and never call a fix done without its regression check.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `debug this: ${c.symptom} — walk me through the ${stages}-stage chain ending at "${c.stages[stages - 1]}"?`,
            ),
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: stepTurns(chosen),
        final,
      },
      rubric: problemRubric(
        ['Step 1:', `Step ${stages}:`, 'Rank three hypotheses', c.keyword, mood.anchor, style.opener],
        [c.wrongFirstGuess],
      ),
      tags: ['problem-solving', 'debugging', c.domain, `stages:${stages}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: stages,
    };
  },
};

export const DEBUGGING_TEMPLATES: readonly TemplateSpec[] = [debuggingChain];
export { DEBUGGING_CASES };
