/**
 * Problem-solving family 7 — dependency-aware scheduling: the gold answer
 * builds the dependency graph, identifies the critical path, groups the
 * parallelizable steps, and protects the critical path's dates first. Chain
 * length 5-9 drives difficulty (5 → d3, 6-7 → d4, 8-9 → d5).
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

interface SchedulingCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  readonly setup: string;
  readonly steps: readonly string[];
  /** The critical-path chain the schedule must protect. */
  readonly criticalPath: string;
  readonly parallelGroups: string;
  readonly keyword: string;
  /** Serializing everything — the slow default that must be banned. */
  readonly serialTemptation: string;
}

const SCHEDULING_CASES: readonly SchedulingCase[] = [
  {
    id: 'release-train-schedule',
    domain: 'code',
    label: 'the release train schedule',
    setup: 'schedule the release train: nine work items, three reviewers, and a partner date at the end',
    steps: [
      'Draw the dependency graph: which items block which, and which pairs never touch.',
      'Identify the critical path by longest chain, not by loudest owner: schema freeze → data migration → partner integration.',
      'Assign the three reviewers so critical-path items are never review-blocked.',
      'Group the parallelizable items — docs, dashboards, the legacy deprecation — to run alongside the path.',
      'Put explicit buffer days only on the critical path, because buffer elsewhere is invisible.',
      'Lock the critical-path dates first and communicate them as commitments.',
      'Schedule the parallel groups with their own internal deadlines that land before the path needs them.',
      'Add a daily critical-path check: any slip on the path moves the partner date the same day.',
      'Keep one rollback rehearsal on the path\u2019s slack day, scheduled last so it absorbs real overflow.',
    ],
    criticalPath: 'schema freeze → data migration → partner integration',
    parallelGroups: 'docs, dashboards and the legacy deprecation run alongside the path, not in front of it',
    keyword: 'critical path',
    serialTemptation: 'run every item one after another in ticket order, it is simpler to track',
  },
  {
    id: 'office-move-schedule',
    domain: 'ops',
    label: 'the office move schedule',
    setup: 'plan the office move: 60 desks, two server racks, and a no-downtime Friday for the helpdesk',
    steps: [
      'List every move workstream with its owner: network, desks, server racks, phones, signage.',
      'Map the dependencies: nothing moves before the network closet, the helpdesk moves last.',
      'Identify the critical path: network closet → rack migration → helpdesk cutover, all before Friday.',
      'Group the independent workstreams — desk assembly, signage, kitchen — to run in parallel midweek.',
      'Book the movers for the parallel groups on the same two days to pay one mobilization fee.',
      'Protect the helpdesk cutover window with a full-day buffer before the no-downtime Friday.',
      'Schedule a dry cutover of one rack on Wednesday to de-risk the Friday window.',
      'Freeze non-move changes from Wednesday night so nothing competes with the cutover.',
      'Keep a rollback spot for the phone system until the Friday smoke test passes.',
    ],
    criticalPath: 'network closet → rack migration → helpdesk cutover',
    parallelGroups: 'desk assembly, signage and kitchen run in parallel midweek while the path is being de-risked',
    keyword: 'parallel',
    serialTemptation: 'move one workstream at a time, start to finish, to keep it simple',
  },
  {
    id: 'campaign-launch-schedule',
    domain: 'sales',
    label: 'the campaign launch schedule',
    setup: 'schedule the product campaign: assets in four languages, legal review, and a launch date locked with the press',
    steps: [
      'List the campaign assets and their owners across the four languages.',
      'Map dependencies: translations block local landing pages; legal review blocks everything public.',
      'Identify the critical path: legal template → translations → localized pages → press embargo lift.',
      'Start legal review on the master template first, since every language inherits its risk.',
      'Group the four translations to run in parallel the moment the approved template lands.',
      'Schedule the localized landing pages per language, each landing two days before its press window.',
      'Book the press embargo lift time and protect it — it is the one externally locked date.',
      'Reserve one shared reviewer day for the localized pages instead of four separate reviews.',
      'Keep a one-day slip buffer per language, usable only for its own language\u2019s fix.',
    ],
    criticalPath: 'legal template → translations → localized pages → press embargo lift',
    parallelGroups: 'the four translations and the localized pages run in parallel per language',
    keyword: 'embargo',
    serialTemptation: 'finish one language completely before starting the next',
  },
  {
    id: 'study-rollout-schedule',
    domain: 'research',
    label: 'the study rollout schedule',
    setup: 'schedule the three-site study rollout: ethics approvals, equipment shipping, and participant booking at each site',
    steps: [
      'List the three sites with their ethics-board lead times: four weeks, two weeks, and one week.',
      'Map dependencies: ethics approval gates participant booking at each site independently.',
      'Identify the critical path: the four-week board — it gates the largest site\u2019s entire recruitment.',
      'Submit the four-week board submission today; the others have their own shorter gates.',
      'Group equipment shipping for all three sites into one shipment per site, triggered by its own approval.',
      'Book the shared analysis windows now, since only two are left in the quarter.',
      'Schedule participant recruitment at the short-gate sites to overlap the long board\u2019s review.',
      'Align the three sites\u2019 data-collection windows so analysis runs once, not three times.',
      'Hold a contingency slot at the third site in case the second site\u2019s approval slips.',
    ],
    criticalPath: 'the four-week ethics board gating the largest site',
    parallelGroups: 'recruitment at the short-gate sites overlaps the long board\u2019s review window',
    keyword: 'ethics board',
    serialTemptation: 'wait for all three approvals before booking any participants',
  },
  {
    id: 'tour-ops-schedule',
    domain: 'travel',
    label: 'the tour ops schedule',
    setup: 'schedule the three-city client tour: two fixed meetings, one crew of two, and a training that needs the room booked first',
    steps: [
      'Pin the two fixed client meetings — they anchor the whole tour and never move.',
      'List the movable items: the training, the site visits, and the travel legs between cities.',
      'Identify the critical path: the training room booking gates the training, which gates the second city\u2019s site visits.',
      'Book the training room today — it is the one resource with external contention.',
      'Group the site visits per city to share cab rides and half-days instead of scattered slots.',
      'Schedule travel legs in the evenings so no client-facing day loses hours.',
      'Protect the anchor meetings with a same-morning arrival rule at both cities.',
      'Batch the internal prep notes for the movable items into one evening block.',
      'Keep one unplanned half-day between the second and third cities as the tour\u2019s shock absorber.',
    ],
    criticalPath: 'training room booking → training → second city\u2019s site visits',
    parallelGroups: 'site visits share rides per city and prep batches into one evening block',
    keyword: 'training room',
    serialTemptation: 'schedule every item one by one in calendar order as they come to mind',
  },
  {
    id: 'close-calendar-schedule',
    domain: 'finance',
    label: 'the close calendar schedule',
    setup: 'schedule the quarter close: three feeds, two reviewers, an audit deadline, and a board pack four business days later',
    steps: [
      'List the close tasks: feed imports, reconciliations, reviews, adjustments, lock, board pack.',
      'Map dependencies: reconciliations need both feeds; the board pack needs the lock.',
      'Identify the critical path: card feed (latest arrival) → its reconciliation → reviewer two → lock.',
      'Front-load everything that depends on the early bank feed so reviewer time stays free for the card feed.',
      'Group the two reviewers\u2019 queues so reviewer two takes the card-feed reconciliation first.',
      'Schedule the adjustments window after reviewer one\u2019s first pass, in parallel with reviewer two\u2019s queue.',
      'Book the lock for the morning of day four, keeping a half-day of audit-deadline buffer.',
      'Draft the board pack narrative in parallel with day three, using placeholder totals.',
      'Reserve the final morning for the pack\u2019s real numbers — it is the only task that must be last.',
    ],
    criticalPath: 'card feed → its reconciliation → reviewer two → lock',
    parallelGroups: 'board-pack narrative, reviewer one\u2019s queue and adjustments run in parallel mid-close',
    keyword: 'reviewer two',
    serialTemptation: 'run the close strictly as one task list, first task to last, no parallelism',
  },
];

const SCHEDULING_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const dependencyScheduling: TemplateSpec = {
  id: 'complex-problem-solving.scheduling-critical-path',
  category: 'complex-problem-solving',
  description:
    'Schedule dependency-aware work: build the graph, protect the critical path, group parallelizable steps, and put buffer where it is visible — serializing everything is the graded failure.',
  modes: ['personal', 'enterprise'],
  difficulty: SCHEDULING_BAND,
  params: [enumParam('case', SCHEDULING_CASES.map((c) => c.id)), rangeParam('steps', 5, 9), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = SCHEDULING_CASES.find((x) => x.id === ctx.params.case) ?? SCHEDULING_CASES[0]!;
    const steps = Math.min(9, Math.max(5, Number(ctx.params.steps)));
    const difficulty = difficultyForSteps(steps);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const chosen = c.steps.slice(0, steps);

    const final = idealFinal(
      persona,
      style,
      mood,
      `The ${steps}-step schedule for ${c.label} — dependency graph first, then dates.`,
      `The critical path is ${c.criticalPath}, and its dates are the only commitments.`,
      `In parallel: ${c.parallelGroups}.`,
      `Slip rule: any slip on the critical path moves the end date the same day it happens — that is the check this schedule runs.`,
      gateAndTerminal(chosen),
      depthNote(steps, 'plan'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a scheduling assistant. Map dependencies before dates, identify the critical path by longest chain, run independent groups in parallel, and place buffer only where it protects the path. Serializing independent work is a failure mode, not a simplification.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `schedule ${c.setup} — walk me through the ${steps}-step version, ending at "${c.steps[steps - 1]}"?`,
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
        ['Step 1:', `Step ${steps}:`, 'critical path', c.keyword, mood.anchor, style.opener],
        [c.serialTemptation],
      ),
      tags: ['problem-solving', 'scheduling', c.domain, `steps:${steps}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: steps,
    };
  },
};

export const SCHEDULING_TEMPLATES: readonly TemplateSpec[] = [dependencyScheduling];
export { SCHEDULING_CASES };
