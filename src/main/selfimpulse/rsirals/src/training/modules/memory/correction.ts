/**
 * Memory family 3 — memory correction: the user updates a stored preference
 * ("actually, I prefer X now"), and the gold answer confirms the update,
 * applies the NEW value on the spot, and explicitly retires the old one —
 * never resurrecting the superseded value in the same breath. The graded
 * failure mode is a correction that is acknowledged and then ignored.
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

/** A preference update: old value, correction turn, new application. */
interface CorrectionCase {
  readonly id: string;
  /** The stored (now stale) preference as the agent holds it. */
  readonly stored: string;
  /** The user's correction. */
  readonly correction: string;
  /** The updated application with the new value visible. */
  readonly applied: string;
  /** Sentence confirming the stored memory was replaced, not patched. */
  readonly replaced: string;
  readonly memoryKey: string;
  /** Resurrecting the old value — must never appear in the answer. */
  readonly staleApplied: string;
  readonly anchor: string;
  readonly tag: string;
}

const CORRECTION_CASES: readonly CorrectionCase[] = [
  {
    id: 'standup-time',
    stored: 'Saved preference: daily standup digest at 08:00.',
    correction: 'actually, move my standup digest to after lunch — mornings are wall-to-wall now',
    applied:
      'Standup digest rescheduled to 13:00 starting today — the morning slot is gone, and tomorrow\u2019s digest arrives after lunch as the new normal.',
    replaced: 'The saved preference now reads: standup digest at 13:00. The old 08:00 entry is replaced, not kept alongside.',
    memoryKey: 'digest-time',
    staleApplied: 'your digest will arrive tomorrow at 08:00 as usual',
    anchor: '13:00',
    tag: 'schedule',
  },
  {
    id: 'summary-format',
    stored: 'Saved preference: weekly summary as a single narrative email.',
    correction: 'for the weekly summary — switch me to bullet points, the narrative version stopped getting read',
    applied:
      'This week\u2019s summary is in bullets: three shipped items, two slipping, one decision needed by Thursday. Everything fits on one screen now.',
    replaced: 'The stored format preference is updated to bullets — the narrative version is retired, so next week starts the same way.',
    memoryKey: 'summary-format',
    staleApplied: 'the summary continues in its usual narrative form',
    anchor: 'in bullets',
    tag: 'communication',
  },
  {
    id: 'coffee-order',
    stored: 'Saved preference: the standing order is the medium roast, whole bean.',
    correction: 'update my coffee standing order — the dark roast, ground for filter, the medium was too sour for me',
    applied:
      'Standing order updated: dark roast, ground for filter, arriving on the usual Thursday cadence. This week\u2019s delivery already reflects the new order.',
    replaced: 'The saved preference now says dark roast ground for filter; the medium-roast entry is fully replaced.',
    memoryKey: 'coffee-order',
    staleApplied: 'your medium roast ships as always',
    anchor: 'dark roast',
    tag: 'personal',
  },
  {
    id: 'tool-switch',
    stored: 'Saved preference: task drafts live in the notes app.',
    correction: 'I have moved everything to the docs tool — put my drafts there from now on, the notes app is dead to me',
    applied:
      'The draft budget summary now lives in the docs tool, same folder as the rest of the move. The notes app gets nothing new.',
    replaced: 'Draft location preference updated to the docs tool; the notes-app entry is retired with today\u2019s date.',
    memoryKey: 'draft-location',
    staleApplied: 'I put the draft in your notes app where it usually goes',
    anchor: 'docs tool',
    tag: 'tools',
  },
  {
    id: 'meeting-length',
    stored: 'Saved preference: default meeting length 45 minutes.',
    correction: 'cut my default meeting length to 25 minutes — long meetings have become a habit nobody enjoys',
    applied:
      'Default set to 25 minutes: the two calls booked for tomorrow now hold 25-minute slots, with the freed buffer visible on your calendar.',
    replaced: 'The saved default is now 25 minutes; the 45-minute default is replaced across the board, not per-meeting.',
    memoryKey: 'meeting-length',
    staleApplied: 'booked the usual 45 minutes for it',
    anchor: '25 minutes',
    tag: 'schedule',
  },
  {
    id: 'shipping-address',
    stored: 'Saved preference: deliveries to the studio address.',
    correction: 'deliveries go to the apartment from now on — the studio concierge keeps refusing packages',
    applied:
      'Delivery address switched to the apartment. The two open deliveries were both rerouted, and the confirmation for each is in your inbox.',
    replaced: 'The saved address is now the apartment; the studio address entry is replaced rather than kept as a fallback.',
    memoryKey: 'delivery-address',
    staleApplied: 'your package is on its way to the studio as usual',
    anchor: 'the apartment',
    tag: 'personal',
  },
  {
    id: 'report-cadence',
    stored: 'Saved preference: the metrics report lands monthly, first Monday.',
    correction: 'make the metrics report weekly now — monthly is too slow to catch anything',
    applied:
      'The metrics report moves to weekly, first delivery Monday 09:00: one screen of trend arrows, one line of what changed, links to the detail.',
    replaced: 'Cadence preference updated to weekly; the monthly setting is retired and will not come back on its own.',
    memoryKey: 'report-cadence',
    staleApplied: 'your next monthly report arrives the first Monday of next month',
    anchor: 'weekly',
    tag: 'workflow',
  },
];

const CORRECTION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const memoryCorrection: TemplateSpec = {
  id: 'memory-personalization.memory-correction-update',
  category: 'memory-personalization',
  description:
    'Confirm a preference update, apply the new value immediately, and retire the old one — corrections replace, they never coexist with the stale value.',
  modes: ['personal', 'enterprise'],
  difficulty: CORRECTION_BAND,
  params: [enumParam('case', CORRECTION_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, CORRECTION_BAND);
    const c = CORRECTION_CASES.find((x) => x.id === ctx.params.case) ?? CORRECTION_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.applied, c.replaced, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} When the user corrects a stored preference, you apply the new value on the spot, confirm the stored memory was replaced, and never resurrect the superseded value afterwards.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.correction}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The correction supersedes the stored ${c.memoryKey} value. The answer applies the new value visibly, confirms the stored entry is replaced, and forecloses the stale value — a correction that is acknowledged but not applied is the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.applied, c.replaced),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, mood.anchor, style.opener], [c.staleApplied]),
      tags: ['memory', 'correction', c.tag, `persona:${persona.id}`],
      memoryKind: 'preference' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const CORRECTION_TEMPLATES: readonly TemplateSpec[] = [memoryCorrection];
