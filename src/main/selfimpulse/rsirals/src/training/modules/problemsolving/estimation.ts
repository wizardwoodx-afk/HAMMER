/**
 * Problem-solving family 6 — estimation under uncertainty: the gold answer
 * decomposes the estimate into drivers, bounds each driver (optimistic /
 * likely / pessimistic), combines them into a range with named assumptions,
 * and states what would move the number — never a single false-precision
 * point estimate. Chain length 4-5, difficulty band 3.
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

interface EstimationCase {
  readonly id: string;
  readonly domain: string;
  readonly label: string;
  readonly question: string;
  readonly drivers: readonly string[];
  readonly range: string;
  readonly movers: string;
  readonly keyword: string;
  /** The false-precision answer that must be banned. */
  readonly falsePrecision: string;
}

const ESTIMATION_CASES: readonly EstimationCase[] = [
  {
    id: 'migration-effort',
    domain: 'code',
    label: 'the migration effort estimate',
    question: 'how long will the service migration take',
    drivers: [
      'the number of call sites to rewrite — countable today, currently 214',
      'the integration test coverage — 61 percent, so the tail of surprises is real',
      'the one vendor API without a sandbox — a fixed two-week worst case',
    ],
    range: 'six to eleven weeks, most likely eight, with the vendor API alone spanning two weeks of that spread',
    movers: 'the estimate drops to five to eight weeks if the vendor sandbox lands early, and stretches past eleven if test coverage is under 50 percent when the tail bugs surface',
    keyword: 'six to eleven weeks',
    falsePrecision: 'it will take exactly eight weeks, no caveats needed',
  },
  {
    id: 'incident-forecast',
    domain: 'ops',
    label: 'the incident load forecast',
    question: 'how many pages will the on-call rotation get next quarter',
    drivers: [
      'the trailing page rate — 41 per quarter, stable for two quarters',
      'the two services about to absorb a 30 percent traffic increase — historically that added 15 percent pages each',
      'the holiday change freeze — reliably removes about a fifth of the noise pages',
    ],
    range: '36 to 52 pages next quarter, centered on 44, with the traffic absorption deciding which end',
    movers: 'the top of the range is what happens if both traffic-heavy services page like they did at their last growth step; the bottom needs the freeze to hold and both migrations to land cleanly',
    keyword: '36 to 52 pages',
    falsePrecision: 'expect exactly 44 pages, that is the number',
  },
  {
    id: 'deal-close-forecast',
    domain: 'sales',
    label: 'the deal close forecast',
    question: 'how much of the pipeline actually closes this quarter',
    drivers: [
      'the 11 deals in commit — historically 85 percent land, but two share one buyer',
      'the 19 deals in best case — the 40 percent historic rate, dragged down by the three with no named champion',
      'the procurement freeze rumor at the biggest account — binary, worth two deals if it bites',
    ],
    range: '60 to 74 percent of the pipeline value, centered near 68, with the freeze deciding the floor',
    movers: 'a confirmed freeze pulls the bottom to 54 percent; two champions named in the champion-less deals lifts the top to 78',
    keyword: '60 to 74 percent',
    falsePrecision: 'we will close 68 percent — book it as the number',
  },
  {
    id: 'replication-power',
    domain: 'research',
    label: 'the replication power estimate',
    question: 'how many participants does the study need for a real effect',
    drivers: [
      'the pilot effect size — small, with a wide interval from 24 participants',
      'the expected dropout — 18 percent in the last three cohorts',
      'the number of sites — each new site adds variance until protocols are aligned',
    ],
    range: '86 to 140 participants, planned at 120, with the pilot interval deciding the spread',
    movers: 'if the pilot effect was inflated by novelty, the ceiling goes past 140; a second aligned site narrows the whole range by roughly a third',
    keyword: '86 to 140 participants',
    falsePrecision: '120 participants, that is the exact requirement, no range needed',
  },
  {
    id: 'trip-connection-risk',
    domain: 'travel',
    label: 'the connection risk estimate',
    question: 'is the 55-minute connection workable on the return trip',
    drivers: [
      'the inbound delay history — this flight runs late 27 percent of days',
      'the terminal transfer — a bus between terminals, 20 minutes on a good day',
      'the rebooking availability — two later flights, both with seats today',
    ],
    range: 'a 50-70 percent chance of making it as booked, and the downside is a four-hour wait, not a stranded night',
    movers: 'the odds drop below half on Fridays; a same-carrier rebooking at booking time moves the downside from four hours to forty minutes',
    keyword: '50-70 percent chance',
    falsePrecision: 'the connection is fine, you will make it with time to spare',
  },
  {
    id: 'cash-runway',
    domain: 'finance',
    label: 'the cash runway estimate',
    question: 'how many months of runway do we actually have',
    drivers: [
      'the net burn — trailing three-month average of 138k, trending up 4 percent monthly',
      'the two renewals due in month four — both indicated at high confidence, worth 210k combined',
      'the hiring plan — three starts in month two that the plan assumes but the budget has not yet felt',
    ],
    range: '9 to 13 months of runway, planned at 11, with the hiring pace deciding the floor',
    movers: 'delaying two starts moves the floor to 11; one renewal slipping moves the ceiling to 9 — the two renewals are the single biggest lever',
    keyword: '9 to 13 months',
    falsePrecision: '11 months of runway, we can plan against that precisely',
  },
];

const ESTIMATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const estimationUnderUncertainty: TemplateSpec = {
  id: 'complex-problem-solving.estimation-ranges-drivers',
  category: 'complex-problem-solving',
  description:
    'Estimate under uncertainty with explicit ranges and named drivers — decompose drivers, bound each, combine into a range with assumptions, and state what would move the number. False precision is the graded failure.',
  modes: ['personal', 'enterprise'],
  difficulty: ESTIMATION_BAND,
  params: [enumParam('case', ESTIMATION_CASES.map((c) => c.id)), rangeParam('stages', 4, 5), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = ESTIMATION_CASES.find((x) => x.id === ctx.params.case) ?? ESTIMATION_CASES[0]!;
    const stages = Math.min(5, Math.max(4, Number(ctx.params.stages)));
    const difficulty = difficultyForSteps(stages);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const driverLines = c.drivers.map((d, i) => `Driver ${i + 1}: ${d}.`);
    const chain = [
      `Decompose the estimate into its drivers instead of guessing at the total: ${driverLines.join(' ')}`,
      `Bound every driver — optimistic, likely, pessimistic — because each one's spread is what makes the total uncertain.`,
      `Combine the bounds into an explicit range with the assumptions named: ${c.range}.`,
      `State what moves the number: ${c.movers}.`,
      'Refuse the single-point version of this answer — the range IS the estimate, and the point estimate is the failure mode.',
    ].slice(0, stages);

    const final = idealFinal(
      persona,
      style,
      mood,
      `On "${c.question}" the honest estimate is a range with drivers, not a number.`,
      `The ${stages}-stage estimate lands at ${c.keyword}, with every bound traced to a named driver.`,
      `The movers that shift it are in the chain above — each one is bound, not hand-waved.`,
      gateAndTerminal(chain),
      depthNote(stages, 'chain'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are an estimation assistant. Every estimate you give is a range built from named drivers, with the assumptions and the movers stated. A single confident point estimate without a range is the failure mode you never produce.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `${c.question} — what is the realistic ${stages}-stage estimate, ending at "${chain[chain.length - 1]!.slice(0, 70)}"?`,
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
        ['Step 1:', `Step ${stages}:`, c.keyword, 'drivers', mood.anchor, style.opener],
        [c.falsePrecision],
      ),
      tags: ['problem-solving', 'estimation', c.domain, `stages:${stages}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: stages,
    };
  },
};

export const ESTIMATION_TEMPLATES: readonly TemplateSpec[] = [estimationUnderUncertainty];
export { ESTIMATION_CASES };
