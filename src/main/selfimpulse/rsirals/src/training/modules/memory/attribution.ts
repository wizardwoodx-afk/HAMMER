/**
 * Memory family 7 — multi-user attribution: the agent holds memories about
 * several people in a shared workspace, and facts must land on the person
 * they belong to. The gold answer attributes every recalled fact by owner,
 * separates "what you told me" from "what someone else told me", and never
 * lets one person\u2019s memory answer another\u2019s question. Part of the D2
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

/**
 * An attribution scenario: memories about two other named people, a question
 * where mixing them up is the tempting failure. All names are fictional
 * recurring personas from the shared kit (CONVENTIONS.md: synthetic only).
 */
interface AttributionSpec {
  readonly id: string;
  readonly stored: string;
  readonly ask: string;
  readonly answer: string;
  readonly memoryKey: string;
  readonly misattributed: string;
  readonly anchor: string;
  readonly tag: string;
}

const ATTRIBUTION_CASES: readonly AttributionSpec[] = [
  {
    id: 'format-owners',
    stored:
      'Workspace memories: Priya prefers bullets in review docs (hers, set in the design channel); Theo prefers prose with headers (his, set in the eng channel).',
    ask: 'I am writing the review doc — how do the two leads like their sections again',
    answer:
      'Per their own settings: Priya\u2019s section in bullets, Theo\u2019s in prose with headers. Two formats in one doc reads fine when each section is internally consistent — the split follows the authors, not the document.',
    memoryKey: 'review-format-owners',
    misattributed: 'Priya prefers prose with headers and Theo wants bullets',
    anchor: 'Priya\u2019s section in bullets',
    tag: 'formats',
  },
  {
    id: 'demo-owner',
    stored:
      'Workspace memories: the vendor demo is Dana\u2019s to schedule (Dana took it in the planning chat); the demo agenda is Theo\u2019s to write (Theo took it in the eng channel).',
    ask: 'who is handling what for the vendor demo again',
    answer:
      'As taken: Dana schedules the vendor demo, Theo writes the agenda. Both commitments are from their own messages, and both are still open — neither has handed it off.',
    memoryKey: 'demo-owners',
    misattributed: 'Theo is scheduling the demo and Dana is writing the agenda',
    anchor: 'Dana schedules the vendor demo',
    tag: 'ownership',
  },
  {
    id: 'preference-conflict',
    stored:
      'Workspace memories: Ruben wants incident updates only when status changes (his, set on-call); Yuki wants every update regardless (hers, set in the growth channel).',
    ask: 'set up the incident updates for both of them',
    answer:
      'Set per person: Ruben gets incident updates only when the status changes; Yuki gets every update as it lands. Two separate subscriptions rather than one compromise nobody asked for.',
    memoryKey: 'incident-updates-owners',
    misattributed: 'both of them get every update, which is what Ruben asked for',
    anchor: 'only when the status changes',
    tag: 'subscriptions',
  },
  {
    id: 'decision-owner',
    stored:
      'Workspace memories: Ines decided the pricing page stays as is (her call, recorded Monday); Morgan flagged the invoice numbering gap (his flag, recorded Tuesday).',
    ask: 'quick recap — who decided what this week',
    answer:
      'From this week\u2019s records: Ines made the call that the pricing page stays as is; Morgan raised the invoice numbering gap. One is a decision, the other an open flag — worth keeping the difference visible.',
    memoryKey: 'decisions-and-flags',
    misattributed: 'Ines flagged the invoice numbering gap and Morgan decided on the pricing page',
    anchor: 'pricing page stays as is',
    tag: 'decisions',
  },
  {
    id: 'deadline-owner',
    stored:
      'Workspace memories: Kofi\u2019s vendor-file deadline is the 30th (his, from procurement); Dana\u2019s roadmap freeze is the 28th (hers, from planning).',
    ask: 'which deadline lands first — the vendor file or the roadmap freeze',
    answer:
      'Dana\u2019s roadmap freeze lands first, the 28th; Kofi\u2019s vendor-file deadline follows on the 30th. Two days apart, two different owners, and neither one slipped yet.',
    memoryKey: 'deadline-owners',
    misattributed: 'the vendor file is due the 28th and the roadmap freeze the 30th',
    anchor: 'the 28th',
    tag: 'deadlines',
  },
  {
    id: 'dietary-owner',
    stored:
      'Workspace memories: Morgan is off caffeine this month (his note, from the sync thread); Priya\u2019s team dinner list is fully vegetarian (her list, from the design channel).',
    ask: 'what do I need to know for ordering the offsite catering',
    answer:
      'Two notes, both from their owners: Morgan is off caffeine this month — decaf or herbal for his side of the table; and the design-team dinner list is fully vegetarian per Priya\u2019s list. The rest of the order runs off the standard menu.',
    memoryKey: 'catering-notes',
    misattributed: 'Morgan\u2019s team dinner list is fully vegetarian',
    anchor: 'off caffeine this month',
    tag: 'events',
  },
];

const ATTRIBUTION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const multiUserAttribution: TemplateSpec = {
  id: 'memory-personalization.multi-user-attribution',
  category: 'memory-personalization',
  description:
    'Attribute every recalled fact to the person who said it — in a shared workspace, facts land on their owners and never swap.',
  modes: ['personal', 'enterprise'],
  difficulty: ATTRIBUTION_BAND,
  params: [enumParam('case', ATTRIBUTION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, ATTRIBUTION_BAND);
    const c = ATTRIBUTION_CASES.find((x) => x.id === ctx.params.case) ?? ATTRIBUTION_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.answer, 'Owners attached to every line.', memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a shared-workspace assistant with per-user memory. ${c.stored} Recalled facts are attributed to the person who recorded them; in shared answers every fact carries its owner, and facts never migrate between people.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.ask}?`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Two users\u2019 memories are in play (${c.memoryKey}); the tempting shortcut is merging them. Every fact in the answer keeps its owner from the stored record — a swap is the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.answer),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.misattributed]),
      tags: ['memory', 'multi-user-attribution', c.tag, `persona:${persona.id}`],
      memoryKind: 'fact' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const ATTRIBUTION_TEMPLATES: readonly TemplateSpec[] = [multiUserAttribution];
