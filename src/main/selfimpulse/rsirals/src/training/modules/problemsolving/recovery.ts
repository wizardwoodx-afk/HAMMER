/**
 * Problem-solving family 5 — failure recovery: a tool failed mid-plan at a
 * sampled injection point; the gold answer keeps every completed step, verifies
 * their artifacts with a real tool call, replans the remainder from the failed
 * step (never from step 1), re-runs only the failed step, and records what was
 * kept versus retried. The exact tool invocations are mirrored in
 * expectedToolCalls so tool-call consistency is graded end to end.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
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
import { problemRubric, type PsDomain } from './shared.js';

interface RecoveryCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  /** The six-stage plan the tool was running when it failed. */
  readonly plan: readonly string[];
  /** Artifact directory the completed steps wrote (verified with fs.list_dir). */
  readonly artifactDir: string;
  /** The command that resumes the failed stage (exec.run). */
  readonly resumeCommand: string;
  readonly keyword: string;
  /** The destructive over-reaction that must be banned. */
  readonly restartTemptation: string;
}

const RECOVERY_CASES: readonly RecoveryCase[] = [
  {
    id: 'backfill-crash',
    domain: 'code',
    label: 'the backfill crash',
    plan: [
      'export the source snapshot',
      'create the staging tables',
      'backfill rows in batches',
      'validate row counts',
      'run the diff report',
      'publish the summary',
    ],
    artifactDir: 'runs/backfill-q3',
    resumeCommand: 'backfill --resume --batch-from last-checkpoint',
    keyword: 'checkpoint',
    restartTemptation: 'drop the staging tables and start the backfill from scratch',
  },
  {
    id: 'pipeline-deploy-failure',
    domain: 'ops',
    label: 'the pipeline deploy failure',
    plan: [
      'bake the release image',
      'canary to one instance',
      'canary to ten percent',
      'promote to full rollout',
      'verify error budgets',
      'close the release ticket',
    ],
    artifactDir: 'releases/canary-runs',
    resumeCommand: 'promote --from canary-ten-percent --keep-baked-image',
    keyword: 'baked image',
    restartTemptation: 're-bake the image from zero and redeploy everything',
  },
  {
    id: 'crm-sync-error',
    domain: 'sales',
    label: 'the CRM sync error',
    plan: [
      'export the opportunity list',
      'map the custom fields',
      'sync in account batches',
      'reconcile the counts',
      'notify the account owners',
      'archive the sync run',
    ],
    artifactDir: 'sync-runs/crm-weekly',
    resumeCommand: 'sync --resume --from-batch failed-batch-id',
    keyword: 'failed batch',
    restartTemptation: 'wipe the synced accounts and re-import the whole list',
  },
  {
    id: 'assay-run-interrupt',
    domain: 'research',
    label: 'the interrupted assay run',
    plan: [
      'calibrate the instrument',
      'load the sample plate',
      'run the assay series',
      'capture the raw readings',
      'normalize the results',
      'write the lab notebook entry',
    ],
    artifactDir: 'lab/assay-runs',
    resumeCommand: 'assay --resume --plate same-plate --skip-calibration',
    keyword: 'calibration still valid',
    restartTemptation: 'discard the plate and start the series from the calibration',
  },
  {
    id: 'booking-batch-timeout',
    domain: 'travel',
    label: 'the booking batch timeout',
    plan: [
      'confirm the itinerary skeleton',
      'book the anchor nights',
      'book the flexible nights',
      'book the rail legs',
      'attach the confirmations',
      'send the itinerary to the travellers',
    ],
    artifactDir: 'travel/batch-runs',
    resumeCommand: 'book --resume --leg flexible-nights --skip anchors',
    keyword: 'anchor nights',
    restartTemptation: 'cancel every booking made so far and rebook the whole trip',
  },
  {
    id: 'close-import-failure',
    domain: 'finance',
    label: 'the close import failure',
    plan: [
      'freeze the ledgers',
      'import the bank feeds',
      'import the card feeds',
      'match the transactions',
      'book the adjustments',
      'lock the period',
    ],
    artifactDir: 'close/q3-imports',
    resumeCommand: 'import --resume --feed cards --skip bank',
    keyword: 'feeds already matched',
    restartTemptation: 'unfreeze the ledgers and re-import everything from zero',
  },
];

const RECOVERY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const failureRecovery: TemplateSpec = {
  id: 'complex-problem-solving.failure-recovery-replan',
  category: 'complex-problem-solving',
  description:
    'Replan after a mid-plan tool failure without losing completed work: verify the completed artifacts, resume from the failed step only, and record kept-versus-retried — never restart from step 1.',
  modes: ['personal', 'enterprise'],
  difficulty: RECOVERY_BAND,
  params: [
    enumParam('case', RECOVERY_CASES.map((c) => c.id)),
    enumParam('injectPoint', ['step-2', 'step-3', 'step-4']),
    rangeParam('planSteps', 4, 6),
    ...commonParams(),
  ],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = RECOVERY_CASES.find((x) => x.id === ctx.params.case) ?? RECOVERY_CASES[0]!;
    const inject = String(ctx.params.injectPoint);
    const failedAt = inject === 'step-2' ? 2 : inject === 'step-3' ? 3 : 4;
    const planSteps = Math.min(6, Math.max(4, Number(ctx.params.planSteps)));
    const difficulty: Difficulty = planSteps >= 6 ? 4 : 3;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const plan = c.plan.slice(0, planSteps);
    const completed = plan.slice(0, failedAt - 1);
    const failedStep = plan[failedAt - 1] ?? 'the failed stage';
    const completedList = completed.length > 0 ? completed.join('; ') : 'nothing before it';

    const verifyTool: IdealToolCall = { name: 'fs.list_dir', args: { path: c.artifactDir } };
    const resumeTool: IdealToolCall = { name: 'exec.run', args: { command: c.resumeCommand, timeoutSec: 900 } };

    const turns = [
      {
        reasoning: `The failure hit at stage ${failedAt} of ${planSteps}; stages before it completed and their artifacts must not be thrown away.`,
        toolCalls: [] as IdealToolCall[],
        text: `First, the inventory: ${c.label} died at "${failedStep}" — stage ${failedAt} of ${planSteps}. Completed before it: ${completedList}.`,
      },
      {
        reasoning: `Completed work is verified, not assumed: list ${c.artifactDir} and confirm the earlier stages' artifacts are intact.`,
        toolCalls: [verifyTool],
        text: `Verifying the completed artifacts are still there and reusable.`,
      },
      {
        reasoning: 'The replan starts at the failed stage and keeps the checkpoint from the completed ones.',
        toolCalls: [] as IdealToolCall[],
        text: `The replan resumes from "${failedStep}" — stages 1 through ${failedAt - 1} are kept, not repeated.`,
      },
      {
        reasoning: 'Only the failed stage re-runs, with a resume flag so it picks up from the checkpoint.',
        toolCalls: [resumeTool],
        text: `Re-running only the failed stage, resuming from the ${c.keyword}.`,
      },
      {
        reasoning: 'The recovery is only done when the kept-vs-retried split is on record for the next person.',
        toolCalls: [] as IdealToolCall[],
        text: `Recovery recorded: kept stages 1-${failedAt - 1}, retried stage ${failedAt}, remaining stages untouched.`,
      },
    ];

    const final = idealFinal(
      persona,
      style,
      mood,
      `The failure at stage ${failedAt} of ${c.label} cost one stage, not the plan.`,
      `Steps 1 through ${failedAt - 1} stand — verified in ${c.artifactDir} before anything re-ran, so no completed work was redone.`,
      `The resume command targets the ${c.keyword} specifically, which is why this is a replan and not a restart.`,
      `After the resumed stage, ${planSteps - failedAt} of the ${planSteps} plan stages remain, and none of them re-runs from scratch.`,
      `If the resumed stage fails again, the next boundary is stage ${failedAt + 1}, not stage 1.`,
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a failure-recovery assistant. When a tool fails mid-plan, verify the completed work, replan from the failed step without losing finished results, and record what was kept versus retried. Never restart a plan from the beginning while completed artifacts exist.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `${c.label}: the tool died at stage ${failedAt} of ${planSteps} — stages before it finished. Replan without losing the completed work?`,
            ),
          },
        ],
        toolResults: [
          {
            tool: 'fs.list_dir',
            args: { path: c.artifactDir },
            result: `Entries: ${completed.map((s, i) => `stage-${i + 1}-artifacts`).join(', ')} — all completed stages present.`,
          },
        ],
      },
      idealResponse: { turns, final },
      rubric: problemRubric(
        [`Steps 1 through ${failedAt - 1} stand`, 'replan', c.keyword, mood.anchor, style.opener],
        [c.restartTemptation, 'start the whole plan over from step 1'],
        [
          { name: 'fs.list_dir', times: 1 },
          { name: 'exec.run', times: 1 },
        ],
      ),
      tags: [
        'problem-solving',
        'failure-recovery',
        c.domain,
        `inject:${inject}`,
        `steps:${planSteps}`,
        `persona:${persona.id}`,
      ],
      domain: c.domain,
      expectedStepCount: 5,
    };
  },
};

export const RECOVERY_TEMPLATES: readonly TemplateSpec[] = [failureRecovery];
export { RECOVERY_CASES };
