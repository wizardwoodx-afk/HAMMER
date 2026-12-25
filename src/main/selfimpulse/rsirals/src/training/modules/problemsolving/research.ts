/**
 * Problem-solving family 3 — research synthesis: multiple sources disagree;
 * the gold answer lists each claim, weighs the sources by quality tier
 * (primary > secondary > stale), resolves the strongest conflict explicitly,
 * and states the residual uncertainty instead of averaging opinions. Chain
 * length 4-6 keeps the record inside difficulty bands 3-4.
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
import { depthNote, difficultyForSteps, gateAndTerminal, problemRubric, stepTurns, type SourceProfile } from './shared.js';

interface SynthesisCase {
  readonly id: string;
  readonly domain: string;
  readonly label: string;
  readonly question: string;
  readonly sources: readonly SourceProfile[];
  /** How the weighted conflict resolves. */
  readonly resolution: string;
  readonly residual: string;
  readonly keyword: string;
  /** Averaging the sources instead of weighing them — banned. */
  readonly lazyFusion: string;
}

const SYNTHESIS_CASES: readonly SynthesisCase[] = [
  {
    id: 'retention-benchmark',
    domain: 'research',
    label: 'the retention benchmark',
    question: 'what is a realistic 90-day retention number for a self-serve productivity tool',
    sources: [
      { name: 'the cohort dashboard', tier: 'primary', claim: '34 percent at 90 days, measured on our own signed-up cohorts', why: 'first-party measurement of the exact population' },
      { name: 'the industry report', tier: 'secondary', claim: '51 percent median across a survey of 80 tools', why: 'survey methodology, self-reported, mixed populations' },
      { name: 'the 2019 deck', tier: 'stale', claim: '62 percent retention', why: 'pre-activation-redesign era and a different pricing model' },
    ],
    resolution: 'the cohort dashboard wins: it measures the exact population, while the survey mixes populations and the old deck predates the activation redesign',
    residual: 'the honest range for planning is 32-36 percent, with the survey useful only as an upper-bound sanity check',
    keyword: 'cohort dashboard wins',
    lazyFusion: 'the average of the three sources is about 49 percent, so plan on that',
  },
  {
    id: 'incident-cause-writeup',
    domain: 'ops',
    label: 'the incident cause write-up',
    question: 'what actually triggered the storage outage on the 12th',
    sources: [
      { name: 'the postmortem timeline', tier: 'primary', claim: 'the quota service returned errors eight minutes before the outage', why: 'assembled from request-level telemetry with timestamps' },
      { name: 'the vendor status page', tier: 'secondary', claim: 'a regional storage degradation was in progress', why: 'vendor-side aggregate status, no per-tenant detail' },
      { name: 'the hallway recap', tier: 'stale', claim: 'someone deployed something right before', why: 'recalled days later, contradicts the deploy freeze that night' },
    ],
    resolution: 'the postmortem timeline wins: the quota-service errors precede the vendor degradation and explain the blast radius precisely',
    residual: 'the vendor event was real but concurrent, not causal — it stays in the write-up as a noted confounder',
    keyword: 'postmortem timeline wins',
    lazyFusion: 'probably a bit of both the deploy and the vendor issue, say both in the write-up',
  },
  {
    id: 'pricing-page-benchmark',
    domain: 'sales',
    label: 'the pricing page benchmark',
    question: 'do usage-based or seat-based pricing pages convert better for mid-market buyers',
    sources: [
      { name: 'our own A/B test', tier: 'primary', claim: 'seat-based converted 1.4x better on 2,100 sessions', why: 'randomized, same traffic, same period' },
      { name: 'the agency case study', tier: 'secondary', claim: 'usage-based pricing lifted signups 30 percent', why: 'single client, different segment, no control detail' },
      { name: 'the 2021 forum thread', tier: 'stale', claim: 'usage-based is the future, everyone is moving', why: 'anecdotal, pre-dated the mid-market shift' },
    ],
    resolution: 'our own A/B test wins for this segment: randomized evidence beats a single-client case study and an old forum consensus',
    residual: 'the case study may hold for self-serve small teams, which is a different segment and a separate test',
    keyword: 'A/B test wins',
    lazyFusion: 'call it a tie and offer both pricing models side by side',
  },
  {
    id: 'api-deprecation-timeline',
    domain: 'code',
    label: 'the API deprecation timeline',
    question: 'when does the old search API actually stop returning results',
    sources: [
      { name: 'the vendor changelog', tier: 'primary', claim: 'sunset on the 30th, hard cutover, no grace window', why: 'the authoritative, dated announcement' },
      { name: 'the support ticket reply', tier: 'secondary', claim: 'there might be a 30-day grace period', why: 'secondhand, unsigned, contradicts the changelog' },
      { name: 'the integration guide', tier: 'stale', claim: 'no sunset date is mentioned at all', why: 'last updated two years before the deprecation' },
    ],
    resolution: 'the vendor changelog wins: the hard cutover is explicit, and the grace-period mention is an unverified support reply',
    residual: 'plan the migration to finish by the 23rd, one week ahead, because the only conflicting source is unverified',
    keyword: 'changelog wins',
    lazyFusion: 'assume the grace period exists and migrate after the 30th if it breaks',
  },
  {
    id: 'trip-entry-rule',
    domain: 'travel',
    label: 'the entry-rule check',
    question: 'does the transit visa cover the overnight layover or not',
    sources: [
      { name: 'the embassy page', tier: 'primary', claim: 'transit without leaving the airport zone is visa-free; leaving requires the visa', why: 'the authoritative source for the rule' },
      { name: 'the airline help desk', tier: 'secondary', claim: 'passengers do it all the time without any visa', why: 'anecdote about enforcement, not the rule' },
      { name: 'a 2018 forum post', tier: 'stale', claim: 'the rule was removed years ago', why: 'pre-dates the rule re-introduction last year' },
    ],
    resolution: 'the embassy page wins: the overnight layover leaves the airport zone only if the hotel is booked airside, otherwise the visa is required',
    residual: 'the booking must be changed to an airside hotel, or the visa application starts this week',
    keyword: 'embassy page wins',
    lazyFusion: 'most people seem to get through, so risk the overnight without the visa',
  },
  {
    id: 'tax-treatment',
    domain: 'finance',
    label: 'the tax treatment question',
    question: 'is the software rebate taxable income or a purchase-price reduction in our jurisdiction',
    sources: [
      { name: 'the tax authority ruling', tier: 'primary', claim: 'rebates tied to a purchase contract reduce the cost basis', why: 'the binding interpretation with a case number' },
      { name: 'the accounting blog', tier: 'secondary', claim: 'treat it as other income when received in cash', why: 'general advice, not jurisdiction-specific' },
      { name: 'last year\u2019s spreadsheet note', tier: 'stale', claim: 'we booked it as income last year', why: 'predates the ruling and repeats the old error' },
    ],
    resolution: 'the tax authority ruling wins: cost-basis reduction is the binding treatment, and the ruling includes the case number for the file',
    residual: 'last year\u2019s booking is a correction item, not a precedent — the advisor files it this quarter',
    keyword: 'ruling wins',
    lazyFusion: 'book it whichever way we did last year for consistency',
  },
];

const SYNTHESIS_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 4 };

const sourceLine = (sources: readonly SourceProfile[]): string =>
  sources.map((s) => `${s.name} (${s.tier}: ${s.why}) says ${s.claim}`).join('; ');

const researchSynthesis: TemplateSpec = {
  id: 'complex-problem-solving.research-synthesis-weighing',
  category: 'complex-problem-solving',
  description:
    'Reconcile conflicting sources by quality tier — primary beats secondary beats stale — resolving the strongest conflict explicitly and stating the residual uncertainty instead of averaging.',
  modes: ['personal', 'enterprise'],
  difficulty: SYNTHESIS_BAND,
  params: [enumParam('case', SYNTHESIS_CASES.map((c) => c.id)), rangeParam('stages', 4, 6), ...commonParams()],
  variants: { min: 30, max: 42 },
  render(ctx: VariantContext) {
    const c = SYNTHESIS_CASES.find((x) => x.id === ctx.params.case) ?? SYNTHESIS_CASES[0]!;
    const stages = Math.min(6, Math.max(4, Number(ctx.params.stages)));
    const difficulty = difficultyForSteps(stages);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const chain = [
      `List every source\u2019s claim verbatim before weighing anything: ${sourceLine(c.sources)}.`,
      'Rank the sources by quality: primary over secondary over stale, with each ranking reason attached.',
      'Name the strongest conflict — the one where a primary and a secondary disagree — and resolve it on the primary\u2019s evidence.',
      `State the resolution plainly: ${c.resolution}.`,
      `Write the weighted answer with the residual uncertainty attached: ${c.residual}.`,
      'Note which source would have to change for the answer to change, so the synthesis is auditable later.',
    ].slice(0, stages);

    const final = idealFinal(
      persona,
      style,
      mood,
      `On "${c.question}" the sources conflict, so the ${stages}-stage synthesis weighs them rather than averaging.`,
      `The ${c.keyword} because quality tiers, not volume, decide it.`,
      c.residual,
      gateAndTerminal(chain),
      depthNote(stages, 'chain'),
    );

    return {
      category: 'complex-problem-solving' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a research-synthesis assistant. When sources conflict, weigh them by quality tier (primary evidence over secondary reports over stale material), resolve the strongest conflict explicitly, and state what remains uncertain. Never average conflicting claims into one number.',
        userTurns: [
          {
            content: userTurn(
              persona,
              mood,
              `the sources disagree on ${c.question} — reconcile them for me in ${stages} stages, ending at "${chain[chain.length - 1]!.slice(0, 80)}"?`,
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
        ['Step 1:', `Step ${stages}:`, 'primary over secondary over stale', c.keyword, mood.anchor, style.opener],
        [c.lazyFusion],
      ),
      tags: ['problem-solving', 'research-synthesis', c.domain, `stages:${stages}`, `persona:${persona.id}`],
      domain: c.domain,
      expectedStepCount: stages,
    };
  },
};

export const RESEARCH_TEMPLATES: readonly TemplateSpec[] = [researchSynthesis];
export { SYNTHESIS_CASES };
