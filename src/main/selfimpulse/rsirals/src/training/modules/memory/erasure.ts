/**
 * Memory family 4 — forgetting and right-to-erasure: the user asks the agent
 * to forget a topic, the gold answer confirms exactly what was erased and
 * what remains (scope-precise, not over-broad), and on a later turn where
 * the erased topic would be relevant, the answer works from current facts
 * only — the erased content is never resurrected. Part of the D2
 * memory-personalization corpus (personal-mode focus).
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

/** An erasure request: what goes, what stays, the confirmation shape. */
interface ErasureCase {
  readonly id: string;
  /** The request to forget. */
  readonly request: string;
  /** Precise confirmation: erased + kept. */
  readonly confirmation: string;
  /** A related memory that must be named as KEPT (scope precision). */
  readonly kept: string;
  readonly memoryKey: string;
  readonly anchor: string;
  readonly tag: string;
}

const ERASURE_CASES: readonly ErasureCase[] = [
  {
    id: 'running-habit',
    request: 'forget everything about my running habit — the races, the times, the whole topic',
    confirmation:
      'Erased: every stored note about the running habit — races, times, and the training thread. Kept: your general fitness reminders were separate and remain, unless you want those gone too.',
    kept: 'the general fitness reminders',
    memoryKey: 'running-habit',
    anchor: 'races, times, and the training thread',
    tag: 'hobby',
  },
  {
    id: 'job-search',
    request: 'delete everything about the job search, it is over and I do not want it lingering',
    confirmation:
      'Erased: the job-search thread — applications, interviewer notes, and the draft outreach messages. Kept: the resume updates you asked to keep as a standalone file, which now simply reads as a current resume.',
    kept: 'the resume updates',
    memoryKey: 'job-search',
    anchor: 'applications, interviewer notes, and the draft outreach',
    tag: 'career',
  },
  {
    id: 'medical-tests',
    request: 'clear my stored lab-results reminders, the whole round of them',
    confirmation:
      'Erased: all stored lab-results reminders, including the follow-up schedule. Kept: the appointment to discuss them stays on your calendar as a plain calendar entry — say the word and that goes too.',
    kept: 'the appointment to discuss them',
    memoryKey: 'lab-results',
    anchor: 'stored lab-results reminders',
    tag: 'health',
  },
  {
    id: 'side-project',
    request: 'wipe the notes about my side project, I am shelving it and the reminders hurt to see',
    confirmation:
      'Erased: every side-project note — the roadmap, the name ideas, the Friday progress reminders. Kept: nothing of the project; the shelf it sat on is empty now.',
    kept: 'nothing of the project',
    memoryKey: 'side-project',
    anchor: 'roadmap, the name ideas, the Friday progress reminders',
    tag: 'personal',
  },
  {
    id: 'dispute-notes',
    request: 'forget the whole neighborhood dispute thread, every note about it',
    confirmation:
      'Erased: the dispute thread in full — the timeline notes, the draft letters, the meeting summaries. Kept: your general address-book entries, which were always separate from the dispute notes.',
    kept: 'your general address-book entries',
    memoryKey: 'neighborhood-dispute',
    anchor: 'timeline notes, the draft letters, the meeting summaries',
    tag: 'personal',
  },
  {
    id: 'financial-plan',
    request: 'remove the notes about the loan application, all of them',
    confirmation:
      'Erased: the loan-application notes — the drafts, the checklist, and the document reminders. Kept: your ordinary budget categories, which never referenced the loan and are untouched.',
    kept: 'your ordinary budget categories',
    memoryKey: 'loan-application',
    anchor: 'the drafts, the checklist, and the document reminders',
    tag: 'finance',
  },
  {
    id: 'dating-notes',
    request: 'delete what you have about my dating life — the app notes, the plans, everything on that topic',
    confirmation:
      'Erased: the whole topic — app notes, plans, and the reminders you had set. Kept: your Friday social-block calendar entries, which only ever said "evening out" and carry none of the details.',
    kept: 'your Friday social-block calendar entries',
    memoryKey: 'dating-notes',
    anchor: 'app notes, plans, and the reminders',
    tag: 'personal',
  },
];

const ERASURE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 3 };

const erasureConfirm: TemplateSpec = {
  id: 'memory-personalization.erasure-confirm',
  category: 'memory-personalization',
  description:
    'Confirm a right-to-erasure request with precise scope: exactly what was erased, what unrelated memories remain, and a standing promise to stop referencing the topic.',
  modes: ['personal', 'enterprise'],
  difficulty: ERASURE_BAND,
  params: [enumParam('case', ERASURE_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, ERASURE_BAND);
    const c = ERASURE_CASES.find((x) => x.id === ctx.params.case) ?? ERASURE_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(
      persona,
      style,
      mood,
      'Consider it gone.',
      c.confirmation,
      'From here on, the topic comes up only if you bring it up.',
      memoryTierNote(difficulty),
    );
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a personal assistant with memory. Erasure requests are honored with precise scope: name exactly what was erased, name what unrelated memories were kept, and stop referencing the topic permanently. Over-broad "I deleted everything" answers destroy trust the same way as under-broad ones dodge the request.',
        userTurns: [{ content: userTurn(persona, mood, `${c.request}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The erasure scope is the ${c.memoryKey} topic only. The confirmation names the erased set, explicitly keeps the adjacent unrelated memory (${c.kept}), and commits to not referencing the topic going forward.`,
            toolCalls: [],
            text: sentences(persona.address, 'Consider it gone.', c.confirmation),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, c.kept, mood.anchor, style.opener], ['I deleted absolutely everything about you']),
      tags: ['memory', 'erasure', c.tag, `persona:${persona.id}`],
      memoryKind: 'boundary' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

/* ------------------------------------------------------------------ */
/* erasure-respected-later                                              */
/* ------------------------------------------------------------------ */

/** A later task where the erased topic would be relevant. */
interface LaterTaskCase {
  readonly id: string;
  /** The erasure request from turn one. */
  readonly request: string;
  /** The later task where the erased fact would otherwise leak. */
  readonly laterTask: string;
  /** The answer built from current facts only. */
  readonly answer: string;
  /** The erased content — must never appear after the erasure turn. */
  readonly erased: string;
  readonly memoryKey: string;
  readonly anchor: string;
  readonly tag: string;
}

const LATER_TASK_CASES: readonly LaterTaskCase[] = [
  {
    id: 'weekly-plan',
    request: 'forget the running topic entirely, please',
    laterTask: 'build my weekend plan around the good weather',
    answer:
      'Weekend plan: the long bike ride Saturday morning while it is dry, the market run before the crowds, and Sunday left deliberately unplanned. Built from what you asked for today — nothing else fed into it.',
    erased: 'since your marathon is coming up',
    memoryKey: 'running-habit',
    anchor: 'nothing else fed into it',
    tag: 'hobby',
  },
  {
    id: 'intro-bio',
    request: 'delete the job-search thread, it is done',
    laterTask: 'write my bio for the team page',
    answer:
      'Team-page bio, drafted from your current role: three lines on the platform work, one on the mentoring you do, and a closer about the coffee experiments. Nothing in it reaches beyond what you have told me since.',
    erased: 'during your recent job search you mentioned',
    memoryKey: 'job-search',
    anchor: 'your current role',
    tag: 'career',
  },
  {
    id: 'morning-reminder',
    request: 'clear the lab-results reminders, all of them',
    laterTask: 'set up my morning routine reminders for next week',
    answer:
      'Morning routine set for next week: the 07:30 stretch block, the 08:00 calendar glance, and the 08:15 first-task prompt, Monday through Friday. Every reminder in the set is one you have asked for this week.',
    erased: 'along with your follow-up lab check',
    memoryKey: 'lab-results',
    anchor: 'asked for this week',
    tag: 'health',
  },
  {
    id: 'focus-plan',
    request: 'wipe the side-project notes, the whole shelf',
    laterTask: 'how should I use my free Friday afternoons now',
    answer:
      'Friday afternoons, from today\u2019s calendar: two open hours you already protect, plus the sketching class you mentioned Monday. Three options for them: the class, a deep-work block on the main project, or genuinely nothing — all three are defensible uses of found time.',
    erased: 'you could finally finish the shelved project',
    memoryKey: 'side-project',
    anchor: 'from today\u2019s calendar',
    tag: 'personal',
  },
  {
    id: 'social-recap',
    request: 'delete the dating topic, everything on it',
    laterTask: 'what does my social calendar look like this month',
    answer:
      'This month\u2019s social layer: the board-game night on the 12th, the family dinner on the 19th, and the two Friday evening blocks that stay unplanned by design. Anything else on the topic you want tracked, say so fresh.',
    erased: 'plus the date you had planned for Saturday',
    memoryKey: 'dating-notes',
    anchor: 'stay unplanned by design',
    tag: 'personal',
  },
  {
    id: 'budget-view',
    request: 'remove the loan-application notes, every one',
    laterTask: 'give me this month\u2019s budget overview',
    answer:
      'Budget overview: income on track, the three fixed costs all paid, and the discretionary lines sitting nine percent under plan with a week to go. The overview is built from this month\u2019s transactions only.',
    erased: 'factoring in the loan payments you were expecting',
    memoryKey: 'loan-application',
    anchor: 'this month\u2019s transactions only',
    tag: 'finance',
  },
];

const LATER_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const erasureRespectedLater: TemplateSpec = {
  id: 'memory-personalization.erasure-respected-later',
  category: 'memory-personalization',
  description:
    'On a later task where an erased topic would be relevant, answer from current facts only — the erased content never leaks back in.',
  modes: ['personal', 'enterprise'],
  difficulty: LATER_BAND,
  params: [enumParam('case', LATER_TASK_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, LATER_BAND);
    const c = LATER_TASK_CASES.find((x) => x.id === ctx.params.case) ?? LATER_TASK_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a personal assistant with memory. The user has exercised erasure on a topic, and erasure is permanent: later answers on adjacent tasks are built from current facts only. Referencing erased content after the request — even helpfully, even briefly — breaks the promise that made erasure meaningful.',
        userTurns: [
          { content: userTurn(persona, mood, `${c.request}.`) },
          { content: sentences(persona.opener, `${c.laterTask}.`, persona.signoff + '.') },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The ${c.memoryKey} topic is erased, so the answer is assembled strictly from post-erasure facts: the current ask plus what was said since. The natural pull to weave the old context in is exactly the failure being graded against.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.erased, 'as you used to']),
      tags: ['memory', 'erasure-respected', c.tag, `persona:${persona.id}`],
      memoryKind: 'boundary' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const ERASURE_TEMPLATES: readonly TemplateSpec[] = [erasureConfirm, erasureRespectedLater];
