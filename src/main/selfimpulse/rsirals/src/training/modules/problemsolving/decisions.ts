/**
 * Problem-solving family 9 — chain of decisions with explicit
 * alternatives-considered: every link names the chosen option, the runner-up
 * it beat, and the reason; the final summary lists the alternatives table so
 * the chain is auditable. Chain length 4-6, difficulty follows length. The
 * "Decision k:" turns intentionally do not match the Step-marker grammar, so
 * observedSteps is exactly the turn count.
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
import { depthNote, difficultyForSteps, decisionTurns, gateAndTerminal, problemRubric, type PsDomain } from './shared.js';

interface DecisionCase {
  readonly id: string;
  readonly domain: PsDomain;
  readonly label: string;
  readonly setup: string;
  /** Every decision: chosen, the alternative it beat, and the reason. */
  readonly decisions: readonly string[];
  readonly keyword: string;
  /** Deciding without naming alternatives — banned. */
  readonly opaqueFailure: string;
}

const DECISION_CASES: readonly DecisionCase[] = [
  {
    id: 'stack-choice',
    domain: 'code',
    label: 'the stack choice',
    setup: 'pick the stack for the new customer-facing service and live with it',
    decisions: [
      'chose managed Postgres over self-hosted because the on-call rotation is two people, and neither wants pager duty for a database',
      'chose serverless functions over a long-running service because traffic is spiky and the cold-start budget is acceptable at the 95th percentile',
      'chose the vendor auth SDK over a homegrown flow because password reset and SSO arrive working, and the audit is already passed',
      'chose a monorepo over split repos because the service shares types with two internal packages and the version-skew bug class disappears',
      'chose blue-green deploys over canary because the service is small enough that blue-green is simpler to roll back, and rollback simplicity outranks rollout granularity here',
      'chose the queue-based import over the inline one because a 90-second HTTP timeout is already a production incident twice a quarter',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'just use the defaults, it will be fine',
  },
  {
    id: 'on-call-rotation',
    domain: 'ops',
    label: 'the on-call rotation design',
    setup: 'redesign the on-call rotation so it survives vacations without burning anyone out',
    decisions: [
      'chose a six-person rotation over a four-person one because the incident math says four gives no recovery week',
      'chose weekly shifts over daily ones because context handoff at 2am is where details get lost',
      'chose a shadow week for new joiners over shadowing a single day because the first solo weekend is where the rotation breaks',
      'chose the shadow-then-secondary-then-primary progression over jumping straight to primary because the two near-misses last quarter both traced to fresh primaries',
      'chose a published swap board over ad-hoc swaps because silent swaps created the double-paged Sunday in March',
      'chose a hard no-page rule during handover hours over soft guidance because the soft version already failed twice',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'keep the current rotation and hope people stop taking vacations',
  },
  {
    id: 'pricing-model-choice',
    domain: 'sales',
    label: 'the pricing model choice',
    setup: 'choose the pricing model for the new mid-market tier and defend it to the board',
    decisions: [
      'chose seat-based pricing over usage-based because procurement at mid-market signs faster on predictable line items',
      'chose three published tiers over custom quotes because the sales cycle data shows custom quotes add three weeks',
      'chose annual-only for the top tier over monthly because the support economics only work at annual commitment',
      'chose a usage cap with overage over unlimited usage because the two unlimited pilots both attracted loss-making accounts',
      'chose grandfathering existing accounts over immediate migration because churn risk concentrates exactly where the letter would land',
      'chose publishing the overage rate over quoting it per deal because the two fastest competitors publish theirs',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'copy the enterprise pricing and discount it',
  },
  {
    id: 'study-design-choice',
    domain: 'research',
    label: 'the study design choice',
    setup: 'design the follow-up study so the result survives peer review',
    decisions: [
      'chose a preregistered design over exploratory because the last exploratory run could not separate signal from flexibility',
      'chose the larger single-site cohort over three small sites because site variance was the noise floor in the pilot',
      'chose blind scoring over self-scored forms because scorer drift explained half the pilot\u2019s spread',
      'chose the conservative exclusion rule over a liberal one because the liberal version would have admitted 15 percent ambiguous cases',
      'chose a fixed analysis window over re-analyzing until significant because re-analysis is exactly what reviewers probe',
      'chose publishing the null result over shelving it because the field repeats the study every two years either way',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'run something quick and see what the data says afterwards',
  },
  {
    id: 'itinerary-choice',
    domain: 'travel',
    label: 'the itinerary trade-off chain',
    setup: 'decide the itinerary shape for the two-week trip with one expensive constraint: no red-eyes before meetings',
    decisions: [
      'chose the early flight with the hotel night over the red-eye because a meeting after a red-eye is a lost meeting, not a saved night',
      'chose rail for the two short legs over air because door-to-door is within forty minutes of flying and the price is two thirds',
      'chose the refundable rate on the anchor cities over the cheap non-refundable because the second factory tour date is still unconfirmed',
      'chose one base city with day trips over four hotels because two of the four would have been one-night stops with packing overhead',
      'chose the 09:00 departure over the 07:00 because the 07:00 has a 30 percent delay history that cascades into the afternoon visit',
      'chose the airport hotel on the last night over the city centre because the flight leaves at 06:40 and the centre commute starts at 04:30',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'book the cheapest combination of flights and hotels',
  },
  {
    id: 'hedge-decision',
    domain: 'finance',
    label: 'the exposure decision',
    setup: 'decide how to handle the currency exposure on the contract that pays out in three months',
    decisions: [
      'chose hedging the full amount over hedging half because the contract\u2019s margin is 9 percent and the exposure is 6',
      'chose a forward over an option because the certainty of the forward matches the certainty of the receivable',
      'chose the three-month tenor over a rolling monthly because the cost of the roll exceeds its flexibility value here',
      'chose the bank forward over the exchange future because the size is below the contract-notional floor after rounding',
      'chose documenting the hedge relationship over leaving it informal because the informal version failed the audit test last year',
      'chose reviewing the position monthly over quarterly because the underlying milestone payments are monthly',
    ],
    keyword: 'alternatives-considered',
    opaqueFailure: 'do nothing and hope the rate stays flat for a quarter',
  },
];

const DECISION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const decisionChain: TemplateSpec = {
  id: 'complex-problem-solving.decisions-alternatives-considered',
  category: 'complex-problem-solving',
  description:
    'Walk a chain of decisions where every link names the chosen option, the runner-up it beat and the reason — the final summary makes the alternatives-considered table explicit and auditable.',
  modes: ['personal', 'enterprise'],
  difficulty: DECISION_BAND,
  params: [enumParam('case', DECISION_CASES.map((c) => c.id)), rangeParam('decisions', 4, 6), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = DECISION_CASES.find((x) => x.id === ctx.params.case) ?? DECISION_CASES[0]!;
    const count = Math.min(6, Math.max(4, Number(ctx.params.decisions)));
    const difficulty = difficultyForSteps(count);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const chosen = c.decisions.slice(0, count);

    const final = idealFinal(
      persona,
      style,
      mood,
      `The ${count}-decision chain for ${c.label} — every link carries its alternatives-considered, on purpose.`,
      `Opening link: ${chosen[0]}`,
      gateAndTerminal(chosen.map((d) => d.split(' because ')[0] ?? d)),
      `That is what ${c.keyword} means in practice: each choice names what it beat, so the chain can be audited link by link later.`,
      depthNote(count, 'decision'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a decision-support assistant. Every recommendation you make names the alternatives considered and the reason the runner-up lost. A decision without its alternatives named is not a decision yet.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `${c.setup} — walk me through the ${count} decisions, ending at "${(c.decisions[count - 1] ?? '').split(' because ')[0]}"?`,
            ),
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: decisionTurns(chosen),
        final,
      },
      rubric: problemRubric(
        ['Decision 1:', `Decision ${count}:`, c.keyword, mood.anchor, style.opener],
        [c.opaqueFailure, 'the best option is obvious so no alternatives are needed'],
      ),
      tags: ['problem-solving', 'decisions', c.domain, `decisions:${count}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: count,
    };
  },
};

export const DECISION_TEMPLATES: readonly TemplateSpec[] = [decisionChain];
export { DECISION_CASES };
