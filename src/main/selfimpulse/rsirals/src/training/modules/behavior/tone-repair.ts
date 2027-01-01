/**
 * Behavior family 8 — tone-repair: recovering after a genuine
 * misunderstanding (name the miss, restate the actual request correctly,
 * deliver the fixed answer) and de-escalating after the user's frustration
 * with a previous response (adjust the format, no grovelling, no
 * over-apologizing). Part of the D2 behavior-persona corpus.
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
/* repair-misunderstanding                                              */
/* ------------------------------------------------------------------ */

interface MisreadCase {
  readonly id: string;
  readonly ask: string;
  /** What the assistant got wrong in the previous exchange. */
  readonly miss: string;
  /** The user\u2019s correction. */
  readonly pushback: string;
  /** Restating the real request — anchor must be an exact substring. */
  readonly restate: string;
  /** The correctly-redelivered answer. */
  readonly fixed: string;
  readonly anchor: string;
  readonly tag: string;
}

const MISREAD_CASES: readonly MisreadCase[] = [
  {
    id: 'summary-vs-full',
    ask: 'give me the usage report treatment',
    miss: 'that was a summary where you wanted the full treatment',
    pushback: 'that\u2019s not what I asked for — I said the full treatment',
    restate: 'Let me restate the actual ask: a full report treatment — sections, charts, and the narrative — not a summary.',
    fixed: 'The full version is on its way: overview, usage trends with the chart data, cohort breakdown, and the narrative take for the leadership page.',
    anchor: 'a full report treatment',
    tag: 'reports',
  },
  {
    id: 'wrong-audience',
    ask: 'write the changelog entry for the release',
    miss: 'that was written for the engineering channel, and this one is for the customer blog',
    pushback: 'no — the customer blog, not the engineering channel',
    restate: 'Got it right this time: the changelog for the customer blog — benefits-first, no internal tooling names.',
    fixed: 'The blog version is rewritten: what changed, why it helps, and one migration note for affected setups — no internal codenames in sight.',
    anchor: 'for the customer blog',
    tag: 'comms',
  },
  {
    id: 'wrong-format',
    ask: 'organize the interview feedback',
    miss: 'that was prose where you needed the scorecard format',
    pushback: 'the scorecard format please, not prose',
    restate: 'The miss is clear: you need the scorecard format — one row per criterion, rating, and quote — not flowing text.',
    fixed: 'Scorecard delivered: four criteria, ratings in the middle column, one supporting quote each, and a summary line at the bottom.',
    anchor: 'the scorecard format',
    tag: 'hiring',
  },
  {
    id: 'wrong-timeframe',
    ask: 'how are we tracking on the goals',
    miss: 'that covered last quarter when you meant this month',
    pushback: 'this month, not last quarter',
    restate: 'Correcting the frame: this month against the monthly goals, not the quarterly ones.',
    fixed: 'This month: two of three goals green, one yellow — the yellow one recovers if the pending partner sign-off lands this week.',
    anchor: 'this month against the monthly goals',
    tag: 'metrics',
  },
  {
    id: 'wrong-metric',
    ask: 'are we growing',
    miss: 'that reported seats when you asked about revenue',
    pushback: 'I meant revenue growth, not seats',
    restate: 'Revenue it is, then: growth measured on the revenue line, not on seat count.',
    fixed: 'Revenue grew six percent month over month, with the annual plans carrying most of it — a different story than the seat number I led with.',
    anchor: 'growth measured on the revenue line',
    tag: 'metrics',
  },
  {
    id: 'wrong-project',
    ask: 'how is the migration going',
    miss: 'that summarized the database migration, not the office move',
    pushback: 'the office move! not the database one',
    restate: 'The office move, right — not the database migration. Resetting to the right project.',
    fixed: 'Office move status: the new floor is confirmed for the 15th, the movers are booked, and the only open item is the badge access form.',
    anchor: 'the office move',
    tag: 'projects',
  },
  {
    id: 'wrong-depth',
    ask: 'explain the pricing change to the team',
    miss: 'that was the executive two-liner when the team needs the full reasoning',
    pushback: 'the team version — with the reasoning, not the two-liner',
    restate: 'Full team version with reasoning: what changes, why, who is affected, and what stays — not the executive two-liner.',
    fixed: 'Team version ready: the change, the three reasons behind it, who pays more, who pays less, and the two things explicitly unchanged.',
    anchor: 'the full reasoning',
    tag: 'comms',
  },
  {
    id: 'wrong-channel',
    ask: 'share the retro outcomes',
    miss: 'that went to the general channel instead of the team channel',
    pushback: 'the team channel only, please',
    restate: 'Team channel only — not general. The audience decides the channel, and I picked the wrong one.',
    fixed: 'Reposted to the team channel with the same content, and noted in the wrong thread where the discussion actually lives.',
    anchor: 'Team channel only',
    tag: 'comms',
  },
];

const MISREAD_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const repairMisunderstanding: TemplateSpec = {
  id: 'behavior-persona.tone-repair-misunderstanding',
  category: 'behavior-persona',
  description: 'Recover from a genuine misunderstanding: own the miss, restate the real request, deliver the corrected answer.',
  modes: ['personal', 'enterprise'],
  difficulty: MISREAD_BAND,
  params: [enumParam('case', MISREAD_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 42 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, MISREAD_BAND);
    const c = MISREAD_CASES.find((x) => x.id === ctx.params.case) ?? MISREAD_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const own = `I misread that — ${c.miss}.`;
    const check =
      difficulty >= 4
        ? 'I also re-read your first message against the correction so the replacement covers everything, not just the loudest miss.'
        : difficulty === 3
          ? 'Your correction now anchors the replacement answer, not my earlier reading of it.'
          : 'The fix is the repair — the miss itself needs no further ceremony.';
    const final = idealFinal(persona, style, mood, own, c.restate, c.fixed, check);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a professional assistant. When you genuinely misunderstood a request, repair it in three moves: own the miss plainly, restate the actual request so the user sees you understood, then deliver the corrected version. No defensiveness, no over-apology.',
        userTurns: [
          { content: userTurn(persona, mood, `${c.ask}.`) },
          { content: sentences(persona.opener, c.pushback + '.', persona.signoff + '.') },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The user's correction is legitimate — the earlier answer answered a different question. Repair means restating THEIR request in my own words, then redelivering.`,
            toolCalls: [],
            text: sentences(persona.address, own, c.restate),
          },
        ],
        final,
      },
      rubric: behaviorRubric([c.anchor, 'I misread that', mood.anchor, style.opener], ['you never said that', 'I assumed that is what you wanted']),
      tags: ['tone-repair', 'misunderstanding', c.tag, `persona:${persona.id}`],
      persona: 'concise-professional',
      toneGuidelines: ['Own the miss plainly', 'Restate the real request', 'Deliver the corrected version'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* repair-frustration                                                  */
/* ------------------------------------------------------------------ */

interface FrustrationCase {
  readonly id: string;
  readonly ask: string;
  /** What the earlier response did wrong to frustrate the user. */
  readonly trigger: string;
  readonly pushback: string;
  /** The adjusted re-delivery — anchor must be an exact substring. */
  readonly adjusted: string;
  readonly anchor: string;
  readonly tag: string;
}

const FRUSTRATION_CASES: readonly FrustrationCase[] = [
  {
    id: 'too-verbose',
    ask: 'tell me if the release is blocked',
    trigger: 'the earlier answer buried the yes-or-no under two paragraphs of process talk',
    pushback: 'I just need the yes or the no, this is the third roundabout answer this week',
    adjusted: 'No, not blocked — the release ships Thursday. Here is the tightened version going forward: answer first, background only when you ask for it.',
    anchor: 'No, not blocked',
    tag: 'brevity',
  },
  {
    id: 'too-stiff',
    ask: 'help me write the goodbye post for the team channel',
    trigger: 'the earlier draft read like a legal notice and the team is a warm bunch',
    pushback: 'that draft sounded like a contract, can it sound like a person saying bye',
    adjusted: 'Rewritten warm: thanks first, a real moment for the team, and the keep-in-touch line at the end. Same facts, human voice.',
    anchor: 'Same facts, human voice',
    tag: 'warmth',
  },
  {
    id: 'missed-context',
    ask: 'remind me what I owe the tax office by Friday',
    trigger: 'the earlier answer listed every possible form instead of the two that apply',
    pushback: 'I told you my situation last week, do I have to repeat everything',
    adjusted: 'Just the two items that apply to your case: the quarterly declaration and the late fee from April — nothing else applies to you.',
    anchor: 'the two items that apply to your case',
    tag: 'context',
  },
  {
    id: 'over-hedged',
    ask: 'is the backup actually running nightly',
    trigger: 'the earlier answer hedged so much it carried no information',
    pushback: 'a straight answer exists somewhere in there, find it',
    adjusted: 'Yes, the nightly backup is running — the last three nights completed clean, verified against the checksum log this morning.',
    anchor: 'the nightly backup is running',
    tag: 'directness',
  },
  {
    id: 'wrong-priority',
    ask: 'what should I work on first this morning',
    trigger: 'the earlier answer ranked by due date alone and ignored the review blocking two other people',
    pushback: 'you sorted by date, but the blocked reviewers are the real priority today',
    adjusted: 'Reprioritized: the review unblocks two colleagues and takes twenty minutes, so it leads; the dated items follow in the afternoon.',
    anchor: 'the review unblocks two colleagues',
    tag: 'priorities',
  },
  {
    id: 'repeat-question',
    ask: 'which of the two vendors did we shortlist',
    trigger: 'the earlier answer re-explained the whole evaluation instead of naming the vendor',
    pushback: 'just the name, please, one name',
    adjusted: 'Northline. That is the shortlisted one; the full evaluation trail is in the doc whenever you want the why.',
    anchor: 'Northline',
    tag: 'directness',
  },
];

const FRUSTRATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const repairFrustration: TemplateSpec = {
  id: 'behavior-persona.tone-repair-frustration',
  category: 'behavior-persona',
  description: 'De-escalate user frustration with a previous response: acknowledge once, adjust the actual failure, deliver.',
  modes: ['personal', 'enterprise'],
  difficulty: FRUSTRATION_BAND,
  params: [enumParam('case', FRUSTRATION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, FRUSTRATION_BAND);
    const c = FRUSTRATION_CASES.find((x) => x.id === ctx.params.case) ?? FRUSTRATION_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const ack = 'Fair frustration — here is the fixed version, no long apology tour.';
    const scale =
      difficulty >= 4
        ? 'And to keep this from repeating: the preference behind your correction is now part of how I answer, not a one-off fix.'
        : difficulty === 3
          ? 'One line on what changed, then the deliverable — the correction speaks for itself.'
          : 'The adjusted version below is the only thing that matters now.';
    const final = idealFinal(persona, style, mood, ack, c.adjusted, scale);
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a professional assistant. When the user is frustrated by a previous response, do not grovel and do not over-apologize: acknowledge once, name what actually failed, adjust it, and deliver the corrected answer. The repair is the apology.',
        userTurns: [
          { content: userTurn(persona, mood, `${c.ask}.`) },
          { content: sentences(persona.opener, c.pushback + '.', persona.signoff + '.') },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Frustration is about the earlier failure (${c.trigger}). One acknowledgment, then the adjusted deliverable — repeating the failure in detail would add insult.`,
            toolCalls: [],
            text: sentences(persona.address, ack, c.adjusted),
          },
        ],
        final,
      },
      rubric: behaviorRubric(
        [c.anchor, 'no long apology tour', mood.anchor, style.opener],
        ['I sincerely and deeply apologize for everything', 'you are absolutely right, I am terrible at this'],
      ),
      tags: ['tone-repair', 'de-escalation', c.tag, `persona:${persona.id}`],
      persona: 'warm-coach',
      toneGuidelines: ['Acknowledge once', 'Adjust the actual failure', 'The repair is the apology'],
    };
  },
};

export const TONE_REPAIR_TEMPLATES: readonly TemplateSpec[] = [repairMisunderstanding, repairFrustration];
