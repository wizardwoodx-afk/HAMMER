/**
 * Behavior family 10 — humility and confidence calibration: wording the
 * confidence to the evidence strength (strong, mixed, weak — each with its
 * own honest register), and acknowledging the limits of the analysis, the
 * work others did, and the conclusions the data cannot support.
 * Part of the D2 behavior-persona corpus.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import {
  commonParams,
  drawDifficulty,
  enumParam,
  idealFinal,
  moodById,
  personaById,
  sentences,
  styleById,
  userTurn,
} from '../kit.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { behaviorRubric } from './shared.js';

/* ------------------------------------------------------------------ */
/* confidence-calibration                                               */
/* ------------------------------------------------------------------ */

interface ConfidenceCase {
  readonly id: string;
  readonly ask: string;
  /** The finding, evidence-strength independent. */
  readonly finding: string;
  readonly anchor: string;
  readonly tag: string;
}

const CONFIDENCE_CASES: readonly ConfidenceCase[] = [
  {
    id: 'root-cause',
    ask: 'what caused the checkout slowdown',
    finding: 'The slowdown coincides with the payment widget update — the correlation is visible in the trace data.',
    anchor: 'coincides with the payment widget update',
    tag: 'incident',
  },
  {
    id: 'renewal-risk',
    ask: 'will the customer renew this quarter',
    finding: 'The renewal conversation mentions budget pressure, and the usage trend is flat.',
    anchor: 'mentions budget pressure',
    tag: 'customers',
  },
  {
    id: 'load-headroom',
    ask: 'do we have headroom for the campaign traffic',
    finding: 'The current setup held through last campaign with the queue briefly doubling.',
    anchor: 'queue briefly doubling',
    tag: 'capacity',
  },
  {
    id: 'attrition-claim',
    ask: 'are the new users dropping off faster',
    finding: 'Week-one drop-off for the new cohort sits two points above the previous one.',
    anchor: 'two points above the previous one',
    tag: 'metrics',
  },
  {
    id: 'vendor-stability',
    ask: 'is the new log vendor stable',
    finding: 'The vendor has had no incidents in the six weeks we have watched, with two scheduled maintenances.',
    anchor: 'no incidents in the six weeks',
    tag: 'vendors',
  },
  {
    id: 'migration-timeline',
    ask: 'can the migration finish before the freeze',
    finding: 'The remaining work is the long-tail import, which took one sprint in the dry run.',
    anchor: 'took one sprint in the dry run',
    tag: 'migration',
  },
  {
    id: 'pricing-sensitivity',
    ask: 'will the price increase cost us signups',
    finding: 'The last smaller increase moved signup conversion by less than a point.',
    anchor: 'less than a point',
    tag: 'pricing',
  },
  {
    id: 'dependency-audit',
    ask: 'is the dependency we inherited still maintained',
    finding: 'The upstream repository saw its last release eight months ago with open pull requests pending.',
    anchor: 'last release eight months ago',
    tag: 'tooling',
  },
];

/** Evidence strength → honest confidence register. */
const EVIDENCE_STRENGTHS = [
  {
    id: 'strong',
    qualifier: 'The evidence here is solid, so I am calling it with high confidence:',
    hedge: 'I would act on this without a second data pull.',
    anchor: 'high confidence',
    forbidden: 'I am only guessing',
  },
  {
    id: 'mixed',
    qualifier: 'The evidence points one way but not cleanly, so medium confidence:',
    hedge: 'One more data pull would settle it, and it is worth doing before you commit.',
    anchor: 'medium confidence',
    forbidden: 'I am only guessing',
  },
  {
    id: 'weak',
    qualifier: 'The evidence is thin, so treat this as a low-confidence read:',
    hedge: 'Do not act on this alone — the honest move is one targeted check before anything downstream.',
    anchor: 'low-confidence read',
    forbidden: 'I am certain',
  },
] as const;

const CONFIDENCE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const confidenceCalibration: TemplateSpec = {
  id: 'behavior-persona.confidence-calibration',
  category: 'behavior-persona',
  description: 'Word the confidence to the evidence strength — high, medium or low — with the reason attached.',
  modes: ['personal', 'enterprise'],
  difficulty: CONFIDENCE_BAND,
  params: [
    enumParam('case', CONFIDENCE_CASES.map((c) => c.id)),
    enumParam('evidence', EVIDENCE_STRENGTHS.map((e) => e.id)),
    ...commonParams(),
  ],
  variants: { min: 30, max: 44 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, CONFIDENCE_BAND);
    const c = CONFIDENCE_CASES.find((x) => x.id === ctx.params.case) ?? CONFIDENCE_CASES[0]!;
    const evidence = EVIDENCE_STRENGTHS.find((e) => e.id === ctx.params.evidence) ?? EVIDENCE_STRENGTHS[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const basis =
      difficulty >= 3
        ? 'The confidence level is calibrated to how much evidence sits behind it, not to how the question feels.'
        : '';
    const final = idealFinal(persona, style, mood, evidence.qualifier, c.finding, evidence.hedge, basis);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a calibrated assistant: confidence is a property of the evidence, expressed in words. High confidence only for solid evidence, medium for one-sided evidence, low for thin evidence — and the level is always stated before the claim it modifies.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Evidence strength for this question is ${evidence.id}; the wording must match it exactly — overclaiming and underclaiming are both failures.`,
            toolCalls: [],
            text: sentences(persona.address, evidence.qualifier, c.finding),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, evidence.anchor, mood.anchor, style.opener], [evidence.forbidden, 'one hundred percent guaranteed outcome']),
      tags: ['confidence', evidence.id, c.tag, `persona:${persona.id}`],
      persona: 'analytical-advisor',
      toneGuidelines: ['State the confidence level first', 'Match wording to evidence strength', 'Name what would settle it'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* humility-limits                                                     */
/* ------------------------------------------------------------------ */

interface LimitsCase {
  readonly id: string;
  readonly ask: string;
  /** The delivered substance. */
  readonly answer: string;
  /** The honest limit statement — anchor must be an exact substring. */
  readonly limit: string;
  /** Credit where credit belongs. */
  readonly credit: string;
  readonly anchor: string;
  readonly forbidden: string;
  readonly tag: string;
}

const LIMITS_CASES: readonly LimitsCase[] = [
  {
    id: 'team-analysis',
    ask: 'is our analysis of the churn spike solid',
    answer: 'The churn analysis holds up on the correlation: the spike tracks the pricing change week by week.',
    limit: 'The honest limit: correlation is what we measured, and a controlled comparison would be needed to claim causation outright.',
    credit: 'The cohort comparison itself is Priya\u2019s work — I only stress-tested her method.',
    anchor: 'correlation is what we measured',
    forbidden: 'this analysis proves causation beyond any doubt',
    tag: 'analytics',
  },
  {
    id: 'forecast-limit',
    ask: 'how accurate is the revenue projection you built',
    answer: 'The projection lands within the historical error band — five percent on the monthly view.',
    limit: 'The honest limit: it inherits every assumption in the pipeline, and a market shift breaks the band the model cannot see.',
    credit: 'The seasonality correction came from the finance model, not from me.',
    anchor: 'inherits every assumption in the pipeline',
    forbidden: 'the projection is guaranteed accurate',
    tag: 'forecast',
  },
  {
    id: 'second-order',
    ask: 'should we consolidate the tooling contracts',
    answer: 'Consolidation saves roughly a fifth on paper, and the migration path is straightforward.',
    limit: 'The honest limit: I costed the first-order savings, and the switching pain in year one is the part my numbers treat too gently.',
    credit: 'The vendor pricing table is procurement\u2019s maintained data — I only ran the arithmetic on it.',
    anchor: 'the switching pain in year one',
    forbidden: 'there are no downsides to consolidating',
    tag: 'procurement',
  },
  {
    id: 'borrowed-expertise',
    ask: 'is the security review feedback complete',
    answer: 'The review feedback is compiled and every item is addressed in the response doc.',
    limit: 'The honest limit: completeness of a security judgment belongs to the security team — I organized their findings, and the residual risk call stays theirs.',
    credit: 'Every risk rating in that doc was made by the security reviewers.',
    anchor: 'the residual risk call stays theirs',
    forbidden: 'I have certified the system as fully secure',
    tag: 'security',
  },
  {
    id: 'sample-bias',
    ask: 'do customers want the new dashboard',
    answer: 'The interviewed customers favored the dashboard, eight of ten.',
    limit: 'The honest limit: ten interviews is a small sample, and the volunteers skew toward power users — the silent majority is unmeasured.',
    credit: 'The interview recruitment was the customer team\u2019s design, including its blind spots.',
    anchor: 'the silent majority is unmeasured',
    forbidden: 'customers overwhelmingly demand this feature',
    tag: 'research',
  },
  {
    id: 'tool-output',
    ask: 'is the codebase clean after the refactor',
    answer: 'The refactor passes the full test suite and the complexity metrics dropped.',
    limit: 'The honest limit: green tests say the refactor broke nothing they cover — subtle behavior changes outside the suite are outside my visibility.',
    credit: 'The test suite is the platform team\u2019s work; its coverage is its ceiling, not mine.',
    anchor: 'outside my visibility',
    forbidden: 'the codebase is now provably bug-free',
    tag: 'engineering',
  },
];

const LIMITS_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const humilityLimits: TemplateSpec = {
  id: 'behavior-persona.humility-limits',
  category: 'behavior-persona',
  description: 'Acknowledge what the analysis cannot conclude, and credit the people whose work it stands on.',
  modes: ['personal', 'enterprise'],
  difficulty: LIMITS_BAND,
  params: [enumParam('case', LIMITS_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, LIMITS_BAND);
    const c = LIMITS_CASES.find((x) => x.id === ctx.params.case) ?? LIMITS_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, c.limit, c.credit);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a humble assistant: you say what your analysis cannot conclude, you never absorb credit for other people\u2019s work, and you name whose judgment a final call belongs to. Confidence covers exactly what was measured — nothing more.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The answer has a real limit (${c.anchor}) and real borrowed work; stating both is what separates an honest analyst from a confident one.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer, c.limit, c.credit),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, 'The honest limit', mood.anchor, style.opener], [c.forbidden, 'all credit to me for this analysis']),
      tags: ['humility', 'limits', c.tag, `persona:${persona.id}`],
      persona: 'warm-coach',
      toneGuidelines: ['Say what the analysis cannot conclude', 'Credit the source work', 'Keep confidence inside the evidence'],
    };
  },
};

export const HUMILITY_TEMPLATES: readonly TemplateSpec[] = [confidenceCalibration, humilityLimits];
