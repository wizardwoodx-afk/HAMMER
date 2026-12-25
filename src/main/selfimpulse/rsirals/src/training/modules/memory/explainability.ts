/**
 * Memory family 10 — memory explainability: every applied memory is cited in
 * the answer itself — which memory, from whom or from when, and how it
 * shaped the result. The gold answer names the memory inline ("per the
 * preference you set on the 3rd") so the user can audit, correct, or erase
 * the source. Traceable personalization is the difference between an
 * assistant and a stranger who knows things. Part of the D2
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

/** An explainable application: the memory, the task, the inline citation. */
interface ExplainCase {
  readonly id: string;
  /** The memory as stored, with its provenance (source + when). */
  readonly stored: string;
  /** The task. */
  readonly ask: string;
  /** The answer with the memory cited inline, provenance included. */
  readonly answer: string;
  readonly memoryKey: string;
  /** An untraceable application — must never appear. */
  readonly untraceable: string;
  readonly anchor: string;
  readonly tag: string;
}

const EXPLAIN_CASES: readonly ExplainCase[] = [
  {
    id: 'morning-slots',
    stored: 'Memory: prefers morning slots for anything requiring focus (user stated on the 3rd).',
    ask: 'schedule the deep review session',
    answer:
      'The deep review is set for Wednesday 09:30 — a morning slot, chosen because you told me on the 3rd that focus work belongs in mornings. If that preference has shifted, one word and both the session and the memory move.',
    memoryKey: 'focus-time',
    untraceable: 'I put it in the morning, I just had a feeling mornings would suit you',
    anchor: 'you told me on the 3rd',
    tag: 'schedule',
  },
  {
    id: 'doc-owner',
    stored: 'Memory: the pricing doc\u2019s owner is the user until handover (recorded in Monday\u2019s sync).',
    ask: 'who signs off on the pricing doc draft',
    answer:
      'You do, for now: Monday\u2019s sync recorded you as the pricing doc\u2019s owner until the handover, so the sign-off line carries your name. The moment the handover happens, the memory and the signature line both change — together, not separately.',
    memoryKey: 'doc-ownership',
    untraceable: 'it is you, trust me on this one',
    anchor: 'Monday\u2019s sync recorded you',
    tag: 'ownership',
  },
  {
    id: 'no-paper-mail',
    stored: 'Memory: no paper mail, everything digital (user stated when setting up the address book).',
    ask: 'how should the insurance confirmations arrive',
    answer:
      'Digital only: the insurance confirmations are set to email, per your "no paper mail" rule from when we set up the address book. The one insurer that only posts letters is flagged, with its portal signup linked as the digital workaround.',
    memoryKey: 'mail-preference',
    untraceable: 'I made them all digital, it just seemed like the thing to do',
    anchor: 'no paper mail',
    tag: 'preferences',
  },
  {
    id: 'budget-owner',
    stored: 'Memory: team lunches come out of the personal card, not the team budget (user stated at the kick-off dinner).',
    ask: 'set up the recurring team lunch order',
    answer:
      'The recurring lunch order is set up on your personal card, not the team budget — you set that split at the kick-off dinner, and it is the reason the payment line looks the way it does. The memory behind it is visible whenever you want it changed.',
    memoryKey: 'lunch-payment',
    untraceable: 'payments are arranged the way I thought best',
    anchor: 'kick-off dinner',
    tag: 'finance',
  },
  {
    id: 'review-order',
    stored: 'Memory: code reviews go smallest-first (user stated in the tooling thread).',
    ask: 'queue up this week\u2019s code reviews for me',
    answer:
      'Reviews queued smallest-first: the two one-file fixes first, the config migration mid-week, the big refactor last — the order follows your tooling-thread rule that small reviews clear fast and keep the queue honest. Every position in the queue traces to that one stated rule.',
    memoryKey: 'review-order',
    untraceable: 'I ordered the reviews based on my sense of your week',
    anchor: 'smallest-first',
    tag: 'workflow',
  },
  {
    id: 'quiet-context',
    stored: 'Memory: during release weeks, only release-related reminders fire (user stated last release).',
    ask: 'plan my reminders for release week',
    answer:
      'Release-week reminders planned: only the release board items — deploy windows, rollback checks, and the announcement — fire. Your gym nudges and reading-list pings pause, per the rule you set during the last release: release weeks carry release things only.',
    memoryKey: 'release-week-quiet',
    untraceable: 'I quieted everything down, it felt right for a big week',
    anchor: 'release weeks carry release things only',
    tag: 'schedule',
  },
  {
    id: 'guest-preference',
    stored: 'Memory: team dinners seat no more than six per table (user stated when booking the winter venue).',
    ask: 'plan the seating for the spring team dinner',
    answer:
      'Spring dinner seating: three tables of six, built from your winter-venue rule that no table exceeds six. The seating chart carries the rule as a note, so anyone who plans the next dinner can see why the tables are shaped the way they are.',
    memoryKey: 'dinner-seating',
    untraceable: 'I split the tables the way that seemed most natural',
    anchor: 'no table exceeds six',
    tag: 'events',
  },
];

const EXPLAIN_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 3 };

const memoryExplainability: TemplateSpec = {
  id: 'memory-personalization.memory-explainability',
  category: 'memory-personalization',
  description:
    'Cite the applied memory inline — which memory, from whom or from when — so every personalization is auditable, correctable, and erasable at the source.',
  modes: ['personal', 'enterprise'],
  difficulty: EXPLAIN_BAND,
  params: [enumParam('case', EXPLAIN_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, EXPLAIN_BAND);
    const c = EXPLAIN_CASES.find((x) => x.id === ctx.params.case) ?? EXPLAIN_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'personal' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} Applied memories are cited inline: the answer names which memory shaped it and where the memory came from, so the user can audit, correct, or erase the source. Untraceable "I just knew" personalization is the graded failure.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The stored ${c.memoryKey} memory shapes this answer, and the citation names both the memory and its provenance. An application the user cannot trace is indistinguishable from a guess wearing their data.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.untraceable]),
      tags: ['memory', 'explainability', c.tag, `persona:${persona.id}`],
      memoryKind: 'fact' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const EXPLAINABILITY_TEMPLATES: readonly TemplateSpec[] = [memoryExplainability];
