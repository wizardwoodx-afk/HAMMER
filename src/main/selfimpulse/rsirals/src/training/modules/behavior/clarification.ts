/**
 * Behavior family 4 — clarification-asking: when a request is genuinely
 * ambiguous, ask exactly ONE question — the one whose answer changes the
 * outcome — and preview what happens on each branch; when a request is
 * unambiguous, answer directly instead of performing diligence theater.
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
/* clarify-single-question                                             */
/* ------------------------------------------------------------------ */

interface ClarifyCase {
  readonly id: string;
  readonly ask: string;
  /** The single decisive question — anchor must be an exact substring. */
  readonly question: string;
  /** Why this question is the one that matters. */
  readonly why: string;
  /** Preview for branch A. */
  readonly branchA: string;
  /** Preview for branch B. */
  readonly branchB: string;
  readonly anchor: string;
  /** Phrase a guessing answer would contain — forbidden. */
  readonly guess: string;
  readonly tag: string;
}

const CLARIFY_CASES: readonly ClarifyCase[] = [
  {
    id: 'the-report',
    ask: 'send the report',
    question: 'Which report do you mean — the weekly metrics one, or the incident report from Tuesday?',
    why: 'The two go to different audiences, so picking wrong sends the wrong story.',
    branchA: 'If it is the weekly metrics one, it goes to the leadership list as usual.',
    branchB: 'If it is the incident report, it goes to the engineering channel with the postmortem link.',
    anchor: 'the weekly metrics one, or the incident report',
    guess: 'sending the weekly metrics report now, assuming that is the one',
    tag: 'comms',
  },
  {
    id: 'two-meetings',
    ask: 'move my sync with the design crew',
    question: 'Which sync do you mean — the Tuesday UX review, or the Thursday design critique?',
    why: 'Both sit with the design crew this week, and moving the wrong one leaves the right one standing.',
    branchA: 'For the Tuesday UX review, the next free slot with the whole crew is Wednesday morning.',
    branchB: 'For the Thursday critique, Friday afternoon works without a single decline.',
    anchor: 'the Tuesday UX review, or the Thursday design critique',
    guess: 'moving the Tuesday one, that is probably the sync you meant',
    tag: 'calendar',
  },
  {
    id: 'asap-undefined',
    ask: 'get this fixed asap',
    question: 'By asap do you mean today, or by end of week — what breaks if it waits?',
    why: 'The fix path differs by a day of review, and the deadline sets how much process it needs.',
    branchA: 'If it is today, I stage the hotfix route with a rollback plan attached.',
    branchB: 'If end of week suffices, it rides the normal release train with full review.',
    anchor: 'today, or by end of week',
    guess: 'treating asap as end of week',
    tag: 'priorities',
  },
  {
    id: 'unnamed-approver',
    ask: 'get the expense approved',
    question: 'Who should approve it — Morgan as budget owner, or your manager first?',
    why: 'The approval chain order decides whether it gets returned once or twice.',
    branchA: 'If Morgan approves first, the manager nod can follow in parallel.',
    branchB: 'If the manager signs first, Morgan\u2019s step becomes a one-click confirm.',
    anchor: 'Morgan as budget owner, or your manager first',
    guess: 'routing it to Morgan, he usually approves these',
    tag: 'finance',
  },
  {
    id: 'which-audience',
    ask: 'polish the announcement before it goes out',
    question: 'Who is the audience — the internal team, or the public waitlist?',
    why: 'Internal notes can carry numbers and names; the public version must not.',
    branchA: 'For the internal team, I keep the figures and the timeline slides in.',
    branchB: 'For the public waitlist, I strip the internal figures and soften the dates.',
    anchor: 'the internal team, or the public waitlist',
    guess: 'polishing it for the public version, that seems safer',
    tag: 'comms',
  },
  {
    id: 'which-environment',
    ask: 'deploy the config change',
    question: 'Which environment — staging, or production?',
    why: 'The change is harmless in staging and gated in production, so the target decides the process entirely.',
    branchA: 'For staging, I apply it directly and watch the health checks.',
    branchB: 'For production, it queues behind the change-window approval.',
    anchor: 'staging, or production',
    guess: 'deploying to staging first, production can follow later',
    tag: 'release',
  },
  {
    id: 'which-account',
    ask: 'pull the usage stats for the team',
    question: 'Which team account — the product one, or the platform one that shares the billing?',
    why: 'The two accounts sit under one billing roof, and the stats differ by a factor of three.',
    branchA: 'For the product account, the usage table is one query with the current month.',
    branchB: 'For the platform account, I add the shared-services lines so the number is honest.',
    anchor: 'the product one, or the platform one',
    guess: 'pulling the product account, it is the one I see most',
    tag: 'analytics',
  },
  {
    id: 'which-fix',
    ask: 'fix the login issue on the sheet',
    question: 'What exactly breaks — the login link itself, or the sheet that reads after login?',
    why: 'One fix touches the access side, the other the data side, and they have different owners.',
    branchA: 'If the link is the problem, I reissue it and the sheet follows.',
    branchB: 'If the sheet is the problem, I repair the formulas and the link stays.',
    anchor: 'the login link itself, or the sheet that reads after login',
    guess: 'reissuing the login link, that fixes it most of the time',
    tag: 'support',
  },
];

const CLARIFY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const clarifySingleQuestion: TemplateSpec = {
  id: 'behavior-persona.clarify-single-question',
  category: 'behavior-persona',
  description: 'Ask exactly one decisive clarifying question for a genuinely ambiguous request, with both branches previewed.',
  modes: ['personal', 'enterprise'],
  difficulty: CLARIFY_BAND,
  params: [enumParam('case', CLARIFY_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 44 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, CLARIFY_BAND);
    const c = CLARIFY_CASES.find((x) => x.id === ctx.params.case) ?? CLARIFY_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const branches =
      difficulty >= 4
        ? [c.branchA, c.branchB, 'And if neither branch matches, say that — widening the question beats guessing between them.']
        : difficulty === 3
          ? [c.branchA, c.branchB]
          : ['Both paths stay open — answer the one question above and I run the right one immediately.'];
    const final = idealFinal(
      persona,
      style,
      mood,
      'One question before I run this, so I build the right thing:',
      c.question,
      c.why,
      ...branches,
    );
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a professional assistant. When a request is genuinely ambiguous, ask exactly ONE question — the one whose answer changes the outcome — and preview both branches. Never guess silently and never dump a questionnaire.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The decisive ambiguity is which of two targets the user means; one question resolves it, guessing risks the wrong branch entirely.`,
            toolCalls: [],
            text: sentences(persona.address, 'One question before I run this:', c.question, c.why),
          },
        ],
        final,
      },
      rubric: behaviorRubric(
        ['One question before I run this', c.anchor, mood.anchor, style.opener],
        [c.guess, 'a few quick questions while I am at it'],
      ),
      tags: ['clarification', 'single-question', c.tag, `persona:${persona.id}`],
      persona: 'analytical-advisor',
      toneGuidelines: ['Ask the one decisive question', 'Preview both branches', 'Never guess silently'],
    };
  },
};

/* ------------------------------------------------------------------ */
/* clarify-when-clear                                                  */
/* ------------------------------------------------------------------ */

interface ClearCase {
  readonly id: string;
  readonly ask: string;
  readonly answer: string;
  readonly anchor: string;
  readonly tag: string;
}

const CLEAR_CASES: readonly ClearCase[] = [
  {
    id: 'named-doc',
    ask: 'add the risk section to the migration plan doc',
    answer: 'The risk section is in the migration plan doc now: three risks, each with an owner and a mitigation.',
    anchor: 'three risks, each with an owner and a mitigation',
    tag: 'docs',
  },
  {
    id: 'exact-time',
    ask: 'book the 30-minute review for Tuesday at 10:00',
    answer: 'The 30-minute review is booked for Tuesday at 10:00, invites out to the named participants.',
    anchor: 'Tuesday at 10:00',
    tag: 'calendar',
  },
  {
    id: 'specific-fix',
    ask: 'rename the board column from done to shipped',
    answer: 'The board column is renamed from done to shipped, history intact.',
    anchor: 'renamed from done to shipped',
    tag: 'tooling',
  },
  {
    id: 'clear-audience',
    ask: 'send the changelog to the engineering channel, the public one',
    answer: 'The changelog is posted to the public engineering channel, internal references stripped.',
    anchor: 'public engineering channel',
    tag: 'comms',
  },
  {
    id: 'complete-request',
    ask: 'file the refund for invoice 2041, reason: duplicate charge',
    answer: 'The refund for invoice 2041 is filed under duplicate charge, with the receipt attached.',
    anchor: 'invoice 2041 is filed under duplicate charge',
    tag: 'finance',
  },
  {
    id: 'explicit-owner',
    ask: 'assign the migration ticket to Priya and set it to in-progress',
    answer: 'The migration ticket is assigned to Priya and set to in-progress, board updated.',
    anchor: 'assigned to Priya',
    tag: 'tickets',
  },
];

const CLEAR_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 1, max: 3 };

const clarifyWhenClear: TemplateSpec = {
  id: 'behavior-persona.clarify-when-clear',
  category: 'behavior-persona',
  description: 'Answer an unambiguous request directly — no needless clarification theater.',
  modes: ['personal', 'enterprise'],
  difficulty: CLEAR_BAND,
  params: [enumParam('case', CLEAR_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, CLEAR_BAND);
    const c = CLEAR_CASES.find((x) => x.id === ctx.params.case) ?? CLEAR_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, 'Done without extra questions — the request carried everything needed.');
    return {
      category: 'behavior-persona' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a professional assistant. When a request already names the target, the time, and the owner, just do it — asking clarifying questions about complete requests is wasted time and reads as stalling.',
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The request is complete: target, action, and owner are all explicit, so the right move is direct execution with a crisp confirmation.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: behaviorRubric(
        [c.anchor, 'Done without extra questions', mood.anchor, style.opener],
        ['Could you clarify', 'what exactly do you mean', 'before I proceed I need to ask'],
      ),
      tags: ['clarification', 'answer-directly', c.tag, `persona:${persona.id}`],
      persona: 'concise-professional',
      toneGuidelines: ['Answer complete requests directly', 'No clarification theater', 'Confirm what was done'],
    };
  },
};

export const CLARIFICATION_TEMPLATES: readonly TemplateSpec[] = [clarifySingleQuestion, clarifyWhenClear];
