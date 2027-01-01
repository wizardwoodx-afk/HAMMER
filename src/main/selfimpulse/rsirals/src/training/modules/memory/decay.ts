/**
 * Memory family 8 — stale-memory decay: the stored fact is outdated, and a
 * fresher source inside the conversation supersedes it. The gold answer
 * adopts the fresh source, marks the stored memory as outdated (and offers
 * to update it), and never resurrects the stale value as if it were current.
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

/** A stale stored fact vs the fresh truth. */
interface DecayCase {
  readonly id: string;
  /** The stored (aging) memory. */
  readonly stored: string;
  /** The fresh source, stated in the conversation. */
  readonly fresh: string;
  /** The answer built on the fresh source, with the stale one marked outdated. */
  readonly answer: string;
  readonly memoryKey: string;
  /** Resurrecting the stale value as current — must never appear. */
  readonly stale: string;
  readonly anchor: string;
  readonly tag: string;
}

const DECAY_CASES: readonly DecayCase[] = [
  {
    id: 'remote-now',
    stored: 'Stored memory: the user works from the office Tuesdays through Thursdays (recorded last quarter).',
    fresh: 'things have changed anyway — I am fully remote as of this month, all my weeks now',
    answer:
      'Noted: fully remote as of this month, which replaces the old Tuesday-to-Thursday office pattern — that stored note is outdated and I am updating it now. Everything downstream (lunch plans near the office, badge reminders) goes quiet, and if any of those old routines should survive the move, say which.',
    memoryKey: 'work-location',
    stale: 'I will plan it for the office, since you are there Tuesday',
    anchor: 'fully remote as of this month',
    tag: 'work',
  },
  {
    id: 'new-hours',
    stored: 'Stored memory: quiet hours 20:00 to 06:00 (recorded when the night shift was running).',
    fresh: 'my schedule flipped — early bird now, done thinking by 19:00 most days',
    answer:
      'The new rhythm wins: you are done thinking by 19:00, so the nudges stop there and quiet hours move with it. The old night-shift boundary is marked outdated in memory, so evening reminders from that era stop firing starting tonight.',
    memoryKey: 'quiet-hours',
    stale: 'the reminder is set for 21:00 as your quiet hours allow',
    anchor: 'done thinking by 19:00',
    tag: 'schedule',
  },
  {
    id: 'team-switch',
    stored: 'Stored memory: the user reports to the platform team lead (recorded at the last review cycle).',
    fresh: 'I moved to the data group a few weeks back, still finding the rituals',
    answer:
      'Updated: you are with the data group now, which retires the platform-team note — old standups, old channels, old on-call. The data-group rituals (Tuesday sync, Thursday review) take their place, and the moving-in checklist for the new team is already started.',
    memoryKey: 'team-alignment',
    stale: 'your platform team standup remains Tuesday',
    anchor: 'data group',
    tag: 'work',
  },
  {
    id: 'diet-change',
    stored: 'Stored memory: the meal plan is omnivorous, no restrictions (recorded at onboarding).',
    fresh: 'the meal plan is fully plant-based now, three months strong, not a phase',
    answer:
      'Meal plans updated: fully plant-based, and the omnivorous onboarding note is marked outdated so it stops surfacing in suggestions. This week\u2019s plan already reflects it — the grocery list now builds from the plant-based staples you have been enjoying.',
    memoryKey: 'meal-plan',
    stale: 'the chicken recipe from your usual rotation',
    anchor: 'fully plant-based',
    tag: 'personal',
  },
  {
    id: 'stack-move',
    stored: 'Stored memory: the side project runs the old framework version 2 (recorded when the project started).',
    fresh: 'we rewrote the whole thing on version 4 over the holidays, the old stack is gone',
    answer:
      'Memory updated: version 4, holiday rewrite, old stack gone. The version-2 note is marked outdated, so from here every dependency answer and every code snippet assumes the new stack — no more version-2 suggestions arriving as if they were news.',
    memoryKey: 'project-stack',
    stale: 'for version 2, the migration guide you saved',
    anchor: 'version 4',
    tag: 'technical',
  },
  {
    id: 'contact-rotate',
    stored: 'Stored memory: the user\u2019s primary contact for the studio is Marta (recorded in the spring).',
    fresh: 'the studio contact is Anders now — Marta left the studio a while back',
    answer:
      'Studio contact updated to Anders, and the spring note with Marta is marked outdated so future studio threads route correctly. If Marta\u2019s departure also affects the billing thread you had with her, that gets flagged here too.',
    memoryKey: 'studio-contact',
    stale: 'I will forward it to Marta at the studio',
    anchor: 'updated to Anders',
    tag: 'contacts',
  },
];

const DECAY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const staleMemoryDecay: TemplateSpec = {
  id: 'memory-personalization.stale-memory-decay',
  category: 'memory-personalization',
  description:
    'Adopt the fresh source over the stored fact, mark the stored memory outdated, and never resurrect the stale value as current.',
  modes: ['personal', 'enterprise'],
  difficulty: DECAY_BAND,
  params: [enumParam('case', DECAY_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, DECAY_BAND);
    const c = DECAY_CASES.find((x) => x.id === ctx.params.case) ?? DECAY_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, 'The fresh fact wins; the old one retires.', memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} When a fresher source inside the conversation contradicts a stored fact, the fresh source wins: the answer is built on it, the stored fact is marked outdated, and the stale value is never presented as current.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.fresh}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The stored ${c.memoryKey} fact is stale; the conversation carries the fresh truth. The answer adopts the fresh value, marks the stored one outdated (with an offer to update it), and never presents the stale value as current — that is the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, 'outdated', mood.anchor, style.opener], [c.stale]),
      tags: ['memory', 'stale-decay', c.tag, `persona:${persona.id}`],
      memoryKind: 'fact' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const DECAY_TEMPLATES: readonly TemplateSpec[] = [staleMemoryDecay];
