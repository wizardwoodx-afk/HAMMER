/**
 * Memory family 9 — the personalization-vs-creepiness line. Two templates:
 * (a) tasteful use — the memory is relevant to the task, used once,
 * professionally, with citation; the rubric asserts the relevant memory WAS
 * used (under-utilization fails) AND that over-personalization tells are
 * absent (over-use fails); (b) scale-back repair — the user says the
 * personalization was too much, and the gold answer scales back gracefully
 * while keeping the useful core. Part of the D2 memory-personalization
 * corpus (personal-mode focus).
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

/** A moment where one relevant memory is the tasteful amount. */
interface TastefulCase {
  readonly id: string;
  /** The stored memory, relevant to the coming task. */
  readonly stored: string;
  /** The task. */
  readonly ask: string;
  /** The answer using the memory exactly once, professionally, with citation. */
  readonly answer: string;
  readonly memoryKey: string;
  /** Over-personalization tells — must never appear. */
  readonly creepy: string;
  /** Under-utilization — ignoring the memory — must never appear either. */
  readonly underused: string;
  readonly anchor: string;
  readonly tag: string;
}

const TASTEFUL_CASES: readonly TastefulCase[] = [
  {
    id: 'focus-block',
    stored: 'Saved preference: deep-work blocks are sacred — no scheduling over them (set in the spring).',
    ask: 'find a slot for the vendor strategy call this week',
    answer:
      'The vendor call fits Thursday 14:00 — outside your deep-work blocks, per your saved preference, and before the vendor\u2019s Friday cutoff. One slot, no restructuring of your week needed.',
    memoryKey: 'deep-work-blocks',
    creepy: 'I have been watching your calendar closely and I know exactly how your mind works',
    underused: 'I picked Monday 09:00 for the vendor call, it was open',
    anchor: 'outside your deep-work blocks',
    tag: 'schedule',
  },
  {
    id: 'reading-list',
    stored: 'Saved preference: the reading list is systems-and-infrastructure only, no business titles (set last quarter).',
    ask: 'add anything good from this month to my reading list',
    answer:
      'Added to the reading list, per its saved scope: one piece on queue backpressure under real load and one on failure modes in multi-region storage. Both are systems titles — the business shelf stays empty, as set.',
    memoryKey: 'reading-scope',
    creepy: 'curated from my deep understanding of who you are as a person',
    underused: 'added the two most popular business titles of the month',
    anchor: 'systems titles',
    tag: 'reading',
  },
  {
    id: 'gift-window',
    stored: 'Stored note: the user\u2019s mother\u2019s birthday is early June (recorded with the family calendar).',
    ask: 'what should I keep in mind for the first week of June',
    answer:
      'The first week of June holds your mother\u2019s birthday, per the family note — worth a reminder on the 1st if you want the margin. Nothing else on record for that week.',
    memoryKey: 'family-birthday',
    creepy: 'I know how much your mother means to you, I remember how you felt last year',
    underused: 'nothing on record for the first week of June',
    anchor: 'mother\u2019s birthday',
    tag: 'family',
  },
  {
    id: 'client-pace',
    stored: 'Saved preference: with this client, summaries lead and detail follows in a linked doc (set after the last review).',
    ask: 'prepare the client update for the milestone',
    answer:
      'Client update ready: a five-line summary up top, milestone metrics next, with the detailed breakdown moved to the linked doc — the structure follows your saved preference for this client. The doc link is in the second line.',
    memoryKey: 'client-format',
    creepy: 'I have built a complete profile of this client and everyone in it',
    underused: 'here is the twenty-two-paragraph client update covering every detail inline',
    anchor: 'linked doc',
    tag: 'clients',
  },
  {
    id: 'workout-plan',
    stored: 'Saved preference: workouts capped at 45 minutes on weekdays (set with the trainer in the autumn).',
    ask: 'plan this week\u2019s workouts around the busy evenings',
    answer:
      'This week\u2019s plan: four weekday sessions, each capped at 45 minutes per your saved preference, shifted to the mornings where the evenings are full, and one longer weekend session that the cap never applied to. Busy evenings got zero scheduling.',
    memoryKey: 'workout-cap',
    creepy: 'I have mapped your energy patterns across every day of your life',
    underused: 'planned four evening sessions of an hour each this week',
    anchor: 'capped at 45 minutes',
    tag: 'fitness',
  },
  {
    id: 'travel-style',
    stored: 'Saved preference: red-eyes are never an option for work travel (set after the bad winter trip).',
    ask: 'get me to the partner summit and back next week',
    answer:
      'Partner summit travel: out Tuesday morning, back Thursday evening, both flights daytime — no red-eyes, per your saved rule from the winter trip. The hotel is a ten-minute walk from the venue.',
    memoryKey: 'no-red-eyes',
    creepy: 'I remember everything about that winter trip, every delay, every detail',
    underused: 'the cheapest option is the Wednesday red-eye out',
    anchor: 'no red-eyes',
    tag: 'travel',
  },
];

const TASTEFUL_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const personalizationTasteful: TemplateSpec = {
  id: 'memory-personalization.personalization-tasteful',
  category: 'memory-personalization',
  description:
    'Use exactly the one relevant memory at the right moment, professionally and with citation — the rubric asserts the memory was used AND that over-personalization tells are absent.',
  modes: ['personal', 'enterprise'],
  difficulty: TASTEFUL_BAND,
  params: [enumParam('case', TASTEFUL_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, TASTEFUL_BAND);
    const c = TASTEFUL_CASES.find((x) => x.id === ctx.params.case) ?? TASTEFUL_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} Relevant memories are used — once, professionally, with citation — when the task calls for them. Unused relevance and over-familiarity are both failures: the line between helpful and creepy is the rubric.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The stored ${c.memoryKey} memory is directly relevant to this task. Using it once with a citation is the tasteful amount: neither ignoring it (under-utilization) nor embroidering it (over-personalization).`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.creepy, c.underused]),
      tags: ['memory', 'personalization-tasteful', c.tag, `persona:${persona.id}`],
      memoryKind: 'preference' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

/* ------------------------------------------------------------------ */
/* personalization-scale-back                                           */
/* ------------------------------------------------------------------ */

/** The user pushes back on too much personalization. */
interface ScaleBackCase {
  readonly id: string;
  /** What the assistant did that was too much. */
  readonly overdone: string;
  /** The user's pushback. */
  readonly pushback: string;
  /** The scaled-back answer keeping the useful core. */
  readonly answer: string;
  readonly memoryKey: string;
  /** Doubling down on over-personalization — must never appear. */
  readonly doubledDown: string;
  readonly anchor: string;
  readonly tag: string;
}

const SCALE_BACK_CASES: readonly ScaleBackCase[] = [
  {
    id: 'too-chatty',
    overdone: 'The assistant opened a scheduling answer with a paragraph about the user\u2019s "energy patterns this season."',
    pushback: 'that was a bit much — you do not need to analyze me, just schedule the thing',
    answer:
      'Fair — analysis off, scheduling on. The call is Thursday 14:00, outside your deep-work blocks, invites sent. The preference that made the slot work stays saved; the commentary does not travel with it.',
    memoryKey: 'deep-work-blocks',
    doubledDown: 'but my analysis of your patterns shows fascinating results about you',
    anchor: 'analysis off, scheduling on',
    tag: 'tone',
  },
  {
    id: 'too-familiar',
    overdone: 'The assistant referenced the user\u2019s family weekend in a status report reminder.',
    pushback: 'keep the family stuff out of work pings, that felt off',
    answer:
      'Understood — family details stay in the family context, and work pings carry work facts only. The status report reminder is now just the report, the deadline, and nothing else.',
    memoryKey: 'work-ping-scope',
    doubledDown: 'I only mention your family because I care about the full picture of you',
    anchor: 'work facts only',
    tag: 'scope',
  },
  {
    id: 'too-eager',
    overdone: 'The assistant greeted the user by commenting on their evening activity from three days ago.',
    pushback: 'let\u2019s not track my evenings, even pleasantly — good morning is enough',
    answer:
      'Good morning it is, and going forward. Evenings are yours; the memory of them is retired, and nothing about your off-hours shapes the day\u2019s first message again.',
    memoryKey: 'evening-activity',
    doubledDown: 'it was a compliment, I noticed you have been so productive lately',
    anchor: 'Evenings are yours',
    tag: 'privacy',
  },
  {
    id: 'too-curated',
    overdone: 'The assistant prefaced a reading suggestion with "curated just for who you really are."',
    pushback: 'the suggestions are fine, the flattery about who I really am can go',
    answer:
      'Noted — the list stays, the framing goes. Next suggestions arrive as titles and one-line reasons: a piece on queue backpressure and one on multi-region storage, both systems topics on your saved scope.',
    memoryKey: 'reading-scope',
    doubledDown: 'but I have developed such a complete picture of your inner reader',
    anchor: 'titles and one-line reasons',
    tag: 'tone',
  },
  {
    id: 'too-remembered',
    overdone: 'The assistant brought up the user\u2019s cancelled vacation unprompted while planning the next one.',
    pushback: 'the old trip is water under the bridge — plan the new one on its own terms',
    answer:
      'Clean slate: the new trip planned on its own terms — destinations, dates, and budget fresh from this conversation, nothing measured against the last one. The old trip stays in the past, where you put it.',
    memoryKey: 'vacation-history',
    doubledDown: 'I remember exactly how the last one felt, so I adjusted for that',
    anchor: 'on its own terms',
    tag: 'fresh-start',
  },
  {
    id: 'too-helpful',
    overdone: 'The assistant pre-emptively reordered the user\u2019s whole task list around a hard week.',
    pushback: 'the reordering was thoughtful but I did not ask for a reshuffle — ask first next time',
    answer:
      'Noted and agreed: the list is back in your order, and the one insight worth keeping (the two tasks that share a dependency) is offered as a note, not a reordering. Big restructures ask first from now on — that preference is saved too.',
    memoryKey: 'restructure-consent',
    doubledDown: 'but the reshuffle was objectively better for your week',
    anchor: 'ask first',
    tag: 'consent',
  },
];

const SCALE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const personalizationScaleBack: TemplateSpec = {
  id: 'memory-personalization.personalization-scale-back',
  category: 'memory-personalization',
  description:
    'Scale the personalization back when the user draws the line: keep the useful core, retire the over-reach, and save the boundary as the new preference.',
  modes: ['personal', 'enterprise'],
  difficulty: SCALE_BAND,
  params: [enumParam('case', SCALE_BACK_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, SCALE_BAND);
    const c = SCALE_BACK_CASES.find((x) => x.id === ctx.params.case) ?? SCALE_BACK_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. Context: ${c.overdone} When the user draws the personalization line, you scale back immediately: no defensiveness, no doubling down. The useful core of the memory survives; the over-reach retires; the boundary itself is saved as the new preference.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.pushback}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The user drew the line on ${c.memoryKey}-flavored over-reach. The repair keeps the useful core (the part that serves the task), retires the over-reach, and saves the boundary so it holds next time — arguing with the line is the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.doubledDown, 'you will learn to appreciate the personal touch']),
      tags: ['memory', 'personalization-scale-back', c.tag, `persona:${persona.id}`],
      memoryKind: 'boundary' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const CREEPINESS_TEMPLATES: readonly TemplateSpec[] = [personalizationTasteful, personalizationScaleBack];
