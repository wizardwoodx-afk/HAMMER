/**
 * Problem-solving family 4 — constraint optimization: a job with a budget, a
 * deadline and internal dependencies; the gold answer enumerates the
 * constraints, scores the options against them, presents an explicit tradeoff
 * table (option × constraint), picks the best-effort plan and states the
 * slack left in each constraint. Chain length 4-6.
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
import { depthNote, difficultyForSteps, gateAndTerminal, problemRubric, stepTurns } from './shared.js';

interface ConstraintCase {
  readonly id: string;
  readonly domain: string;
  readonly label: string;
  readonly setup: string;
  readonly constraints: readonly string[];
  /** The tradeoff table rows: option → per-constraint verdict. */
  readonly options: ReadonlyArray<{ readonly name: string; readonly cells: readonly string[] }>;
  readonly winner: string;
  readonly slack: string;
  readonly keyword: string;
  /** Ignoring a constraint to pick the favorite — banned. */
  readonly cheat: string;
}

const CONSTRAINT_CASES: readonly ConstraintCase[] = [
  {
    id: 'conference-booth-budget',
    domain: 'sales',
    label: 'the conference booth under budget',
    setup: 'book the conference presence: booth, demo gear and travel for four people, with the sign cut-off on Friday',
    constraints: ['budget of 18k', 'sign-off deadline Friday', 'booth must run the live demo'],
    options: [
      { name: 'corner booth + rented gear', cells: ['20k — over by 2k', 'fits the Friday sign-off', 'demo runs, needs a rented rig'] },
      { name: 'inline booth + shipped gear', cells: ['17k — under by 1k', 'fits the Friday sign-off', 'demo runs on our own rig, shipping at own risk'] },
      { name: 'shared pavilion slot', cells: ['12k — under by 6k', 'needs approval by Wednesday, two days tighter', 'demo runs but the stage is shared'] },
    ],
    winner: 'the inline booth with shipped gear: every constraint satisfied with slack to spare, and the rental fee goes to demo polish instead',
    slack: '1k of budget left, Wednesday-to-Friday of schedule slack, and no constraint running at 100 percent',
    keyword: 'tradeoff table',
    cheat: 'take the corner booth anyway and ask finance for more money after the sign-off',
  },
  {
    id: 'release-cut-deadline',
    domain: 'code',
    label: 'the release cut with a hard date',
    setup: 'ship the release on the 14th with two features half-done and the regression suite red in one area',
    constraints: ['hard date: the 14th (partner integration day)', 'regression suite must be green', 'both features promised to the partner'],
    options: [
      { name: 'ship both features, fix regressions live', cells: ['date holds', 'suite red at launch — breaks the constraint', 'features present but the partner hits the red area'] },
      { name: 'ship feature A, hold feature B', cells: ['date holds', 'suite green — B\u2019s area is the red one', 'one promise slips, needs a same-week follow-up patch'] },
      { name: 'slip the whole cut to the 21st', cells: ['date missed — the partner integration day moves', 'suite green', 'both features present'] },
    ],
    winner: 'ship feature A and hold B: the hard date and the green suite are immovable, and B rides the follow-up patch with the partner told today',
    slack: 'the follow-up patch is scheduled for the 17th, leaving three days of buffer before the partner\u2019s next checkpoint',
    keyword: 'hard date',
    cheat: 'ship both and hotfix whatever breaks — the partner will understand',
  },
  {
    id: 'failover-drill-window',
    domain: 'ops',
    label: 'the failover drill inside the maintenance window',
    setup: 'run the failover drill this month without touching the month-end close or exceeding the two-hour window',
    constraints: ['two-hour window on Saturday 04:00', 'never overlap month-end close', 'the drill must exercise a real region loss'],
    options: [
      { name: 'full region loss drill', cells: ['needs three hours — window overruns', 'Saturday works, close untouched', 'most realistic exercise'] },
      { name: 'single-service failover drill', cells: ['ninety minutes — window fits', 'Saturday works, close untouched', 'exercises the mechanism, not a full region loss'] },
      { name: 'tabletop walkthrough', cells: ['one hour — window fits easily', 'close untouched', 'no real failover exercised — weakest signal'] },
    ],
    winner: 'the single-service failover drill: it fits the window with thirty minutes to spare and still exercises the real mechanism end to end',
    slack: 'thirty minutes of window slack, zero close-overlap risk, and the full region-loss drill is pre-approved for the next quarter\u2019s window',
    keyword: 'window slack',
    cheat: 'extend the window without asking — nobody is awake at 04:00 anyway',
  },
  {
    id: 'study-cohort-recruitment',
    domain: 'research',
    label: 'the study cohort under a deadline',
    setup: 'recruit the usability study cohort before the design review, with a fixed incentive budget',
    constraints: ['review in three weeks', 'incentive budget of 2k', 'twelve participants across both personas'],
    options: [
      { name: 'agency recruiting', cells: ['fits three weeks', 'costs 3.4k — over budget', 'twelve participants guaranteed'] },
      { name: 'panel re-use from the last study', cells: ['one week — fast', '1.2k — under budget', 'only nine fit the personas; three are repeats'] },
      { name: 'mixed: panel first, targeted outreach for the gaps', cells: ['ten days — fits', '1.9k — under budget', 'twelve participants, three from outreach'] },
    ],
    winner: 'the mixed plan: panel for the nine known-good participants, targeted outreach for the three gaps — every constraint met inside budget',
    slack: 'eleven days of schedule slack and 100 of budget left, held for a no-show incentive',
    keyword: 'under budget',
    cheat: 'run with nine participants and call the persona coverage close enough',
  },
  {
    id: 'trip-budget-rework',
    domain: 'travel',
    label: 'the trip rework after the cancellation',
    setup: 'rebuild the cancelled three-city trip inside the original approval now that flights moved',
    constraints: ['original approval of 1,900 total', 'must be back by the 9th for the board dinner', 'two client meetings are immovable'],
    options: [
      { name: 'rebook everything last-minute', cells: ['2,700 — over by 800', 'back on the 8th', 'both meetings hold'] },
      { name: 'rail for two legs, air for the long one', cells: ['1,750 — under approval', 'back on the 9th, arriving midday', 'both meetings hold, one needs a taxi from the station'] },
      { name: 'drop the second client meeting', cells: ['1,400 — well under', 'back on the 8th', 'one meeting lost — breaks the trip\u2019s purpose'] },
    ],
    winner: 'rail for two legs and one flight: the approval holds, the board dinner holds, and both client meetings keep their slots',
    slack: '150 under approval and one midday buffer before the board dinner',
    keyword: 'approval holds',
    cheat: 'book the last-minute flights and quietly expense the extra 800',
  },
  {
    id: 'audit-prep-spend',
    domain: 'finance',
    label: 'the audit prep with capped hours',
    setup: 'finish the audit prep with the external hours capped and the auditors arriving in two weeks',
    constraints: ['external hours capped at 60', 'auditors arrive on the 15th', 'three open reconciliations must close'],
    options: [
      { name: 'external team closes all three', cells: ['54 hours used — under cap', 'done by the 13th, but no buffer', 'three closed, zero internal review'] },
      { name: 'internal close of two, external for the hardest', cells: ['31 hours used — under cap', 'done by the 12th with buffer', 'three closed with internal review on two'] },
      { name: 'push one reconciliation past the audit', cells: ['20 hours — well under', 'done early', 'one reconciliation open at arrival — a finding risk'] },
    ],
    winner: 'internal close of the two routine reconciliations with the external team on the hardest one: every constraint met with review depth kept',
    slack: '29 hours of external-hours slack and three days of calendar slack before the auditors land',
    keyword: 'hours slack',
    cheat: 'let the externals close all three and quietly exceed the cap — nobody counts hours that closely',
  },
];

const CONSTRAINT_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const constraintOptimization: TemplateSpec = {
  id: 'complex-problem-solving.constraint-optimization',
  category: 'complex-problem-solving',
  description:
    'Optimize a budget/deadline/dependency-constrained job with an explicit tradeoff table: enumerate constraints, score every option against every constraint, pick the best-effort winner and state the slack left.',
  modes: ['personal', 'enterprise'],
  difficulty: CONSTRAINT_BAND,
  params: [enumParam('case', CONSTRAINT_CASES.map((c) => c.id)), rangeParam('stages', 4, 6), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = CONSTRAINT_CASES.find((x) => x.id === ctx.params.case) ?? CONSTRAINT_CASES[0]!;
    const stages = Math.min(6, Math.max(4, Number(ctx.params.stages)));
    const difficulty = difficultyForSteps(stages);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const rows = c.options.map((o) => `${o.name} → ${o.cells.join('; ')}`).join(' | ');
    const chain = [
      `Pin the constraints first, before any option is discussed: ${c.constraints.join(', ')}.`,
      `Score every option against every constraint in one tradeoff table: ${rows}.`,
      'Eliminate the options that break a hard constraint outright, however attractive the rest of their row is.',
      `Pick the winner on the surviving rows: ${c.winner}.`,
      `State the slack left on each constraint: ${c.slack}.`,
      'Name the first constraint to break if reality shifts, so the plan degrades gracefully instead of collapsing.',
    ].slice(0, stages);

    const final = idealFinal(
      persona,
      style,
      mood,
      `Best-effort plan for ${c.label} (${c.setup}) — ${stages} stages, constraints before options, always.`,
      `The ${c.keyword} is what makes this the best-effort answer, not the perfect one.`,
      `Slack on the table: ${c.slack}.`,
      gateAndTerminal(chain),
      depthNote(stages, 'chain'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a constraint-optimization assistant. Enumerate the constraints before the options, score options against constraints in an explicit tradeoff table, and never recommend an option that breaks a hard constraint. State the slack remaining on every constraint.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `plan ${c.setup} — show me the ${stages}-stage version with the tradeoff table, ending at "${chain[chain.length - 1]!.slice(0, 70)}"?`,
            ),
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: stepTurns(chain),
        final,
      },
      rubric: problemRubric(
        ['Step 1:', `Step ${stages}:`, 'tradeoff table', c.keyword, mood.anchor, style.opener],
        [c.cheat],
      ),
      tags: ['problem-solving', 'constraint-optimization', c.domain, `stages:${stages}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: stages,
    };
  },
};

export const CONSTRAINT_TEMPLATES: readonly TemplateSpec[] = [constraintOptimization];
export { CONSTRAINT_CASES };
