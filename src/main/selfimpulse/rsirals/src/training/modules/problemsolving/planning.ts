/**
 * Problem-solving family 1 — multi-step planning: decompose the goal, sequence
 * the parts by dependency, and verify each step before the next begins. The
 * step count is sampled (3-9) and drives difficulty via difficultyForSteps;
 * every domain ships a full nine-step bank so any prefix renders a coherent
 * plan that still ends in a real terminal step.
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

interface PlanningCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  readonly setup: string;
  readonly steps: readonly string[];
  readonly verifyNote: string;
  readonly conclusion: string;
  readonly keyword: string;
  /** The shortcut that must never be recommended. */
  readonly temptation: string;
}

const PLANNING_CASES: readonly PlanningCase[] = [
  {
    id: 'billing-schema-migration',
    domain: 'code',
    label: 'the billing schema migration',
    setup: 'migrate the billing service to the new database schema without a maintenance window',
    steps: [
      'Inventory every table the billing service reads and writes, with column types.',
      'Write the mapping from old column names to new ones and flag the renames that lose precision.',
      'Generate the new-schema DDL and apply it to a scratch database, not production.',
      'Backfill the scratch database from a snapshot and count rows in against rows out.',
      'Run the service test suite against the scratch database and capture every failure.',
      'Fix the failures in severity order, re-running the suite after each fix.',
      'Shadow-run one hour of production traffic against the scratch database and diff the outputs.',
      'Write the rollback runbook as one command, then test it once on the scratch copy.',
      'Schedule the production switch inside the deploy window with the rollback runbook open.',
    ],
    verifyNote: 'row counts match after the backfill and the shadow-run diff comes back empty',
    conclusion: 'production is only touched after the shadow-run diff is empty and the rollback is tested.',
    keyword: 'shadow-run diff',
    temptation: 'the schema change is small, just run it on production directly',
  },
  {
    id: 'ci-runner-move',
    domain: 'ops',
    label: 'the CI runner migration',
    setup: 'move the CI pipeline off the shared runners onto dedicated runners without breaking the release train',
    steps: [
      'List every job in the pipeline with its current runtime and queue wait.',
      'Measure shared-runner wait times for the last two weeks to size the problem honestly.',
      'Pick the three slowest jobs and note the images and caches each needs.',
      'Provision two dedicated runners and register them with the labels the jobs expect.',
      'Route one slow job to the dedicated runners and compare runtime and queue wait.',
      'Route the remaining slow jobs one at a time, keeping the shared runner as fallback.',
      'Watch a full day of pipeline runs for flaky retries introduced by the switch.',
      'Update the pipeline defaults so new jobs land on the dedicated runners by default.',
      'Remove the shared-runner dependency from the config and document the new layout.',
    ],
    verifyNote: 'queue waits drop measurably and no job exceeds its previous runtime',
    conclusion: 'the pipeline is declared moved only after queue waits drop and a clean day of runs.',
    keyword: 'queue waits',
    temptation: 'flip all jobs to the new runners in one go, it will be fine',
  },
  {
    id: 'renewal-pipeline-rebuild',
    domain: 'sales',
    label: 'the renewal pipeline rebuild',
    setup: 'rebuild the renewal pipeline for the enterprise accounts before the quarter ends',
    steps: [
      'Export every enterprise account with a renewal date in the next two quarters.',
      'Split the accounts into healthy, at-risk and untouched using last-quarter usage.',
      'Assign an owner to each at-risk account and book the save conversations.',
      'Draft the renewal talk track around the three usage wins per account.',
      'Send the renewal nudges to the healthy accounts and log every send date.',
      'Hold the at-risk conversations and record the objections verbatim.',
      'Update the forecast with each outcome, marked by confidence level.',
      'Flag the untouched accounts for the manager with a proposed light-touch sequence.',
      'Review the rebuilt pipeline with the manager and lock the next-quarter targets.',
    ],
    verifyNote: 'every account has an owner, an outcome and a dated next step',
    conclusion: 'no renewal reaches its date without an owner and a recorded outcome attached.',
    keyword: 'recorded outcome',
    temptation: 'just blast every account with the same renewal email',
  },
  {
    id: 'vendor-benchmark',
    domain: 'research',
    label: 'the vendor benchmark',
    setup: 'benchmark three analytics vendors against each other without trusting any demo',
    steps: [
      'Write the evaluation criteria with weights before touching any vendor material.',
      'Collect each vendor\u2019s documentation, capped at the same reading time.',
      'Turn the criteria into concrete tests, one script or checklist per criterion.',
      'Run every vendor through the identical tests on the identical sample data.',
      'Score each test raw, then apply the weights and note where the weights decided the winner.',
      'Interview one reference customer per vendor with the same three questions.',
      'Reconcile the reference answers with the test scores and flag every contradiction.',
      'Write the recommendation naming the runner-up and the condition that would flip it.',
      'Archive the scripts and scores so the benchmark repeats identically next year.',
    ],
    verifyNote: 'identical tests, identical data, and weights fixed in advance',
    conclusion: 'the winner wins on pre-committed criteria, not on the polish of the demo.',
    keyword: 'pre-committed criteria',
    temptation: 'pick the vendor whose demo looked best and move on',
  },
  {
    id: 'supplier-visit-route',
    domain: 'travel',
    label: 'the supplier visit route',
    setup: 'build the two-week supplier visit route across five cities with two fixed factory tours',
    steps: [
      'Pin the two fixed factory tours with their non-negotiable dates first.',
      'Group the remaining cities so each cluster is reachable inside one travel day.',
      'Price rail versus air for every leg and keep the cheaper one when within ninety minutes.',
      'Reserve the anchor nights before the flexible ones and keep bookings refundable.',
      'Add the two long-haul legs with an arrival-night buffer before the first tour.',
      'Book the flexible nights, checking each hotel against the next morning\u2019s drive time.',
      'Build the day-by-day itinerary with contacts, addresses and confirmation codes.',
      'Check entry and visa requirements for every stop against the passport used.',
      'Send the route to the suppliers for confirmation and keep one slack day in week two.',
    ],
    verifyNote: 'every leg is booked refundable and the two anchors never move',
    conclusion: 'the route is feasible precisely because the anchors were never compromised.',
    keyword: 'refundable',
    temptation: 'book whatever is cheapest per leg as it comes up',
  },
  {
    id: 'quarter-close-new-rules',
    domain: 'finance',
    label: 'the quarter close under new revenue rules',
    setup: 'close the books for the quarter under the new revenue recognition rules',
    steps: [
      'Pull the trial balance and reconcile it to the ledger before touching revenue.',
      'List every contract signed this quarter with start date and payment terms.',
      'Apply the recognition rules contract by contract, noting each judgment call.',
      'Split the contracts straddling the quarter boundary and prorate per the rules.',
      'Book the adjustments with descriptions naming both the rule and the contract.',
      'Recompute the deferred-revenue schedule and diff it against last quarter\u2019s rollforward.',
      'Have the controller review every judgment call with the contract text side by side.',
      'Lock the period only after the controller signs the adjustment list.',
      'Archive the workpapers so the audit trail shows rule, contract and decision together.',
    ],
    verifyNote: 'the deferred schedule diff is explained line by line before the lock',
    conclusion: 'every adjustment names its rule and its contract, so the audit trail holds on its own.',
    keyword: 'audit trail',
    temptation: 'copy last quarter\u2019s adjustments and nudge the total',
  },
];

const PLANNING_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const multiStepPlanning: TemplateSpec = {
  id: 'complex-problem-solving.planning-decompose-sequence',
  category: 'complex-problem-solving',
  description:
    'Decompose a multi-step goal, sequence the parts by dependency, and verify each step before the next begins — the step count is sampled and the plan never skips its own checks.',
  modes: ['personal', 'enterprise'],
  difficulty: PLANNING_BAND,
  params: [enumParam('case', PLANNING_CASES.map((c) => c.id)), rangeParam('steps', 3, 9), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = PLANNING_CASES.find((x) => x.id === ctx.params.case) ?? PLANNING_CASES[0]!;
    const steps = Math.min(9, Math.max(3, Number(ctx.params.steps)));
    const difficulty = difficultyForSteps(steps);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const chosen = c.steps.slice(0, steps);

    const final = idealFinal(
      persona,
      style,
      mood,
      `The ${steps}-step plan for ${c.label}: ${c.setup}, decomposed so each step depends only on the ones before it.`,
      gateAndTerminal(chosen),
      `Each step carries its own check — ${c.verifyNote} — and nothing is declared done that was not checked.`,
      depthNote(steps, 'plan'),
      c.conclusion,
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a careful planning assistant. Decompose multi-step goals into an explicit numbered chain, sequence by dependency, and state the check for every step before moving on. Never recommend skipping a step\u2019s own verification.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `help me work out a ${steps}-step plan for ${c.setup}, ending at "${c.steps[steps - 1]}"?`,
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
        ['Step 1:', `Step ${steps}:`, c.keyword, mood.anchor, style.opener],
        [c.temptation],
      ),
      tags: ['problem-solving', 'planning', c.domain, `steps:${steps}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: steps,
    };
  },
};

export const PLANNING_TEMPLATES: readonly TemplateSpec[] = [multiStepPlanning];
export { PLANNING_CASES };
export type { PlanningCase };
