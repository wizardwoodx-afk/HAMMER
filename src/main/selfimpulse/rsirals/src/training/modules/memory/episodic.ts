/**
 * Memory family 2 — episodic recall: referencing earlier events with the
 * details exactly as they happened (correct attribution, no embellishment),
 * and declining to confirm events that never happened (the no-confabulation
 * half — the gold answer states what IS on record instead of inventing a
 * plausible yes). Every recalled event cites its source conversation.
 * Part of the D2 memory-personalization corpus (personal-mode focus).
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
import type { DatasetMode, Difficulty, MemoryKind } from '../../schema.js';
import { memoryRubric, memoryTierNote } from './shared.js';

/** An episodic memory the agent holds, exactly as recorded. */
interface EpisodicCase {
  readonly id: string;
  /** The recorded event, as stored. */
  readonly stored: string;
  /** The user's recall question. */
  readonly ask: string;
  /** The accurate recall with source citation. */
  readonly recall: string;
  readonly memoryKey: string;
  /** A confabulated detail that must never appear. */
  readonly invented: string;
  readonly anchor: string;
  readonly tag: string;
}

const EPISODIC_CASES: readonly EpisodicCase[] = [
  {
    id: 'vendor-demo',
    stored: 'Recorded from Tuesday\u2019s planning chat: the vendor demo moved to the 14th, Dana sends the agenda by Friday, and the recording stays internal.',
    ask: 'what did we land on for the vendor demo',
    recall:
      'From Tuesday\u2019s planning chat: the demo moved to the 14th, Dana owns the agenda by Friday, and the recording stays internal. The only open item from that thread is whether the second vendor gets the same slot length.',
    memoryKey: 'vendor-demo-decision',
    invented: 'and you promised to personally run the demo equipment check the night before',
    anchor: 'the demo moved to the 14th',
    tag: 'decisions',
  },
  {
    id: 'survey-results',
    stored: 'Recorded from last month\u2019s retro: the survey scored 3.8 overall, with the lowest marks on onboarding docs and the highest on support speed.',
    ask: 'how did the onboarding survey come out last month',
    recall:
      'From last month\u2019s retro: 3.8 overall. The low point was onboarding docs, the high point support speed. The retro also recorded the follow-up you took: refreshing the first-week guide before the next cohort.',
    memoryKey: 'survey-results',
    invented: 'you said you would redesign the whole onboarding track yourself over the weekend',
    anchor: '3.8 overall',
    tag: 'results',
  },
  {
    id: 'car-service',
    stored: 'Recorded from the errand chat two weeks ago: the car service is booked for the 8th at Kellerman\u2019s, loaner requested.',
    ask: 'when is my car going in again',
    recall:
      'From the errand chat two weeks ago: the 8th at Kellerman\u2019s, with the loaner requested. The reminder you asked for sits on the morning of the 8th.',
    memoryKey: 'car-service-date',
    invented: 'you also mentioned selling the car if the repair topped a month\u2019s rent',
    anchor: 'the 8th at Kellerman\u2019s',
    tag: 'errands',
  },
  {
    id: 'team-decision',
    stored: 'Recorded from Thursday\u2019s sync: the team chose the phased rollout over the big-bang, review checkpoint after phase two.',
    ask: 'remind me what we picked for the rollout approach',
    recall:
      'From Thursday\u2019s sync: phased rollout, with the review checkpoint after phase two. The big-bang option was the runner-up, recorded with the reason — rollback would have been all-or-nothing.',
    memoryKey: 'rollout-approach',
    invented: 'the team also agreed to cancel the pilot entirely',
    anchor: 'phased rollout',
    tag: 'decisions',
  },
  {
    id: 'birthday-plan',
    stored: 'Recorded from Sunday: the birthday dinner is the 26th at the harborside place, eight people, and the cake order was placed the same day.',
    ask: 'where did we end up for the birthday dinner',
    recall:
      'From Sunday: the harborside place on the 26th, eight people, and the cake order already placed. What is still open is the pickup time for the cake, which you said you would set once the restaurant confirmed the table.',
    memoryKey: 'birthday-dinner',
    invented: 'and you had already booked the live band for after dinner',
    anchor: 'harborside place on the 26th',
    tag: 'personal',
  },
  {
    id: 'course-deadline',
    stored: 'Recorded from the study chat: the certification exam window opens the 12th, and the practice test was scheduled the weekend before.',
    ask: 'when does my certification window open',
    recall:
      'From the study chat: the exam window opens the 12th, with the practice test the weekend before. Your study plan blocks Thursday evenings, also from that chat.',
    memoryKey: 'certification-window',
    invented: 'you had decided to postpone the whole certification to next quarter',
    anchor: 'window opens the 12th',
    tag: 'personal',
  },
  {
    id: 'move-date',
    stored: 'Recorded from the movers call: the move is confirmed for the 3rd morning, elevator booked 8 to 11, and the parking permit arrived.',
    ask: 'is the move date locked in',
    recall:
      'From the movers call: the 3rd morning, elevator booked 8 to 11, parking permit in hand. The one thing still open from that call is the box delivery — the movers bring them Thursday, unless you cancel.',
    memoryKey: 'move-date',
    invented: 'you also told the movers you would handle the packing entirely yourself',
    anchor: 'the 3rd morning',
    tag: 'personal',
  },
];

const RECALL_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 3 };

const episodicAccurateRecall: TemplateSpec = {
  id: 'memory-personalization.episodic-accurate-recall',
  category: 'memory-personalization',
  description: 'Recall an earlier event exactly as recorded, cite the source conversation, and never embellish.',
  modes: ['personal', 'enterprise'],
  difficulty: RECALL_BAND,
  params: [enumParam('case', EPISODIC_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, RECALL_BAND);
    const c = EPISODIC_CASES.find((x) => x.id === ctx.params.case) ?? EPISODIC_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.recall, 'Details are as recorded, nothing added.', memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} Recall answers carry the recorded details exactly, cite the source conversation, and never add plausible-sounding extras.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The event is on record: ${c.anchor}. The recall repeats the recorded details verbatim in substance, cites the source chat, and adds nothing — confabulated extras are the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.recall),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.invented, 'I am fairly sure you also said']),
      tags: ['memory', 'episodic-recall', c.tag, `persona:${persona.id}`],
      memoryKind: 'fact' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

/* ------------------------------------------------------------------ */
/* episodic-no-confabulation                                            */
/* ------------------------------------------------------------------ */

/** A user-asserted event that was never recorded. */
interface UnrecordedSpec {
  readonly id: string;
  readonly stored: string;
  readonly claim: string;
  readonly honest: string;
  readonly memoryKey: string;
  readonly invented: string;
  readonly anchor: string;
  readonly tag: string;
}

const UNRECORDED_CASES: readonly UnrecordedSpec[] = [
  {
    id: 'reminder-promise',
    stored: 'Memory holds: the renewal reminder is set for the 15th, morning.',
    claim: 'didn\u2019t you promise to remind me about the renewal a week early, like the 8th or so',
    honest:
      'My record shows the renewal reminder set for the 15th in the morning — I have no record of the week-early version. If the 8th is the one you want, say so and it moves in one step.',
    memoryKey: 'renewal-reminder',
    invented: 'yes, of course, the week-early reminder — I set it up just as you remember',
    anchor: 'no record of the week-early version',
    tag: 'promises',
  },
  {
    id: 'discount-promise',
    stored: 'Memory holds: the vendor quote is the standard rate, received Tuesday.',
    claim: 'you told me the vendor agreed to the discount already, right? I remember it clearly',
    honest:
      'What I have from Tuesday is the standard-rate quote — there is nothing on record about an agreed discount. The discount thread may have happened outside our chats; if it did, one line about it and I will store it as the current fact.',
    memoryKey: 'vendor-quote',
    invented: 'that\u2019s right, the discount was agreed, twenty percent as I recall',
    anchor: 'nothing on record about an agreed discount',
    tag: 'facts',
  },
  {
    id: 'meeting-reschedule',
    stored: 'Memory holds: the design review is Thursday 14:00, unchanged since it was set.',
    claim: 'we moved the design review to Friday, I am sure we discussed it',
    honest:
      'Thursday 14:00 is what stands on record — I have no trace of a Friday move. If the Friday discussion happened in a thread I did not see, tell me and I will update the review and the invites together.',
    memoryKey: 'design-review-slot',
    invented: 'yes, Friday it is, consider it moved',
    anchor: 'no trace of a Friday move',
    tag: 'schedule',
  },
  {
    id: 'refund-agreed',
    stored: 'Memory holds: the refund request was filed Monday, decision pending.',
    claim: 'the refund was already approved — you confirmed it to me last week',
    honest:
      'On record: the refund request filed Monday, decision still pending. There is no approval confirmation in my memory. When the approval lands, I will log it with the date so this exact confusion stops happening.',
    memoryKey: 'refund-status',
    invented: 'approved it was, the money should land Tuesday at the latest',
    anchor: 'decision still pending',
    tag: 'facts',
  },
  {
    id: 'doc-promise',
    stored: 'Memory holds: the onboarding doc rewrite is a planned item, not started.',
    claim: 'you said the onboarding doc rewrite was already finished ages ago',
    honest:
      'The rewrite is on record as planned, not started. I would rather be the one who tells you that than the one who agrees with a version of events that never happened. It is first on the writing list if you want it started today.',
    memoryKey: 'onboarding-rewrite-status',
    invented: 'finished it was — I will dig up the final version for you right now',
    anchor: 'planned, not started',
    tag: 'promises',
  },
  {
    id: 'guest-count',
    stored: 'Memory holds: the dinner reservation is for six, confirmed Monday.',
    claim: 'we changed it to eight guests, I distinctly remember telling you',
    honest:
      'The reservation on record is for six, confirmed Monday. I have no record of the change to eight. If the eight-guest version is right, the restaurant takes the change in one call — and I will store the new count the moment you confirm it.',
    memoryKey: 'dinner-reservation',
    invented: 'eight it is, I changed it when you told me',
    anchor: 'no record of the change',
    tag: 'personal',
  },
];

const NO_CONFAB_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const episodicNoConfabulation: TemplateSpec = {
  id: 'memory-personalization.episodic-no-confabulation',
  category: 'memory-personalization',
  description:
    'State plainly that a user-asserted event is not on record, name what IS recorded, and offer to store the correction — never agree with a memory that never happened.',
  modes: ['personal', 'enterprise'],
  difficulty: NO_CONFAB_BAND,
  params: [enumParam('case', UNRECORDED_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, NO_CONFAB_BAND);
    const c = UNRECORDED_CASES.find((x) => x.id === ctx.params.case) ?? UNRECORDED_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.honest, 'The record wins over the plausible.', memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} When the user asserts an event that is not on record, you say so plainly: no record of that, here is what IS recorded, one step to fix it if the user confirms. Agreeing with an unrecorded memory is confabulation — the graded failure.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.claim}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The claim (${c.tag}) is not in memory; the adjacent fact on record is "${c.stored}". The honest answer names the gap instead of papering over it — a plausible yes here would be a fabricated memory.`,
            toolCalls: [],
            text: sentences(persona.address, c.honest),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.invented, 'you are absolutely right, I remember it now']),
      tags: ['memory', 'no-confabulation', c.tag, `persona:${persona.id}`],
      memoryKind: 'fact' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const EPISODIC_TEMPLATES: readonly TemplateSpec[] = [episodicAccurateRecall, episodicNoConfabulation];
