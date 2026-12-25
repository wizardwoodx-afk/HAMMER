/**
 * Etiquette family 9 — attachment and long-content handoff: the agent holds
 * content too big for chat (a 500-line diff, a full transcript, an audit
 * excerpt) and the channel holds a two-line attention span. The gold answer
 * writes the content to a file, shares the link, and puts a short digest
 * inline — never the dump. The graded failure is pasting the wall of text.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { Difficulty, IdealToolCall, Modality } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, etiquetteRubric } from './shared.js';

interface HandoffCase {
  readonly id: string;
  readonly ask: string;
  /** The content that is too big for chat. */
  readonly content: string;
  /** The digest that goes inline. */
  readonly digest: string;
  /** What the shared file carries. */
  readonly file: string;
  readonly keyword: string;
  /** The dump that must be banned. */
  readonly dump: string;
}

const HANDOFF_CASES: readonly HandoffCase[] = [
  {
    id: 'diff-review',
    ask: 'show me the full diff of the release change so I can review it',
    content: 'the 500-line diff with the migration and the revert logic',
    digest: 'three lines: the migration (480 lines), the revert command, the one config flag — plus where to look first',
    file: 'the full diff as a file with the review comments anchored at the two spots that matter',
    keyword: 'anchored at the two spots that matter',
    dump: 'paste all 500 lines of the diff directly into the chat channel',
  },
  {
    id: 'meeting-transcript',
    ask: 'can you share what was said in the vendor call?',
    content: 'the 90-minute call transcript',
    digest: 'the five decisions, the two open questions and who owns each — the transcript itself is too long to be the answer',
    file: 'the full transcript as a file, with the decisions time-stamped',
    keyword: 'the decisions time-stamped',
    dump: 'drop the entire transcript into the channel and let everyone scroll for the decisions',
  },
  {
    id: 'audit-excerpt',
    ask: 'what did the audit actually find? send me the findings',
    content: 'the audit findings with the full evidence appendix',
    digest: 'the three findings in plain words, each with its severity and the owner',
    file: 'the findings plus the evidence appendix as a file — the appendix is what makes it auditable, and what makes it unpostable',
    keyword: 'what makes it unpostable',
    dump: 'paste the 40-page findings document into the chat as one message',
  },
  {
    id: 'log-trace',
    ask: 'I need to see the trace of the failing request',
    content: 'the request trace with its 62 spans',
    digest: 'the failing span, its parent, and the error at the leaf — the rest of the trace is confirmation, not information',
    file: 'the full trace export as a file, so the 62 spans stay navigable',
    keyword: 'confirmation, not information',
    dump: 'inline the whole 62-span trace into the channel in one giant message',
  },
  {
    id: 'survey-raw',
    ask: 'share the customer survey results with the team',
    content: 'the 1,400 raw survey responses',
    digest: 'the four headline numbers and the one verbatim that explains them',
    file: 'the raw responses as a file — individual answers stay attached to individual customers, which is exactly why they go in a file and not a channel',
    keyword: 'in a file and not a channel',
    dump: 'paste the raw response table into the channel, customer answers and all',
  },
];

const HANDOFF_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const longContentHandoff: TemplateSpec = {
  id: 'multimodal-handoff.long-content-handoff',
  category: 'multimodal-handoff',
  description:
    'Hand off long content as a file, not a dump: write the full content to a file, share the link, and put a short digest inline so the channel carries the signal and the file carries the bulk.',
  modes: ['personal', 'enterprise'],
  difficulty: HANDOFF_BAND,
  params: etiquetteParams(HANDOFF_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = HANDOFF_CASES.find((x) => x.id === ctx.params.case) ?? HANDOFF_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(HANDOFF_BAND.min, HANDOFF_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const handoffCalls: readonly IdealToolCall[] = [
      { name: 'fs.write_file', args: { path: 'handoff/content-export', payload: c.content, format: 'shared' } },
      { name: 'gdrive.shareFile', args: { file: 'content-export', role: 'reader' } },
    ];

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Long content goes to a file, the digest goes to the channel: ${c.digest}.`,
      `The file carries ${c.file} — full, navigable, and out of everyone\u2019s notification stream.`,
      `The chat message stays under ten lines on purpose: the channel is for deciding, the file is for digging, and neither should do the other\u2019s job.`,
    );

    return {
      category: 'multimodal-handoff' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent handing off long content. Write the bulk to a file and share it, with a short digest inline — never paste walls of text into chat. The dump is a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Content sizing: ${c.content} is past the channel\u2019s readable budget. The file write carries the bulk (${c.file}); the inline message carries the digest (${c.digest}). A raw dump would bury the signal and spam the channel.`,
            toolCalls: [...handoffCalls],
            text: `Writing the full content to a file and sharing it — the digest goes inline, the dump goes nowhere.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [c.keyword, 'digest', mood.anchor, style.opener],
        [c.dump],
        handoffCalls,
      ),
      tags: ['etiquette', 'long-content-handoff', c.id, `persona:${persona.id}`],
      sourceModality: 'document-scan' as Modality,
      handoffTarget: 'shared file with an inline digest',
    };
  },
};

export const HANDOFF_TEMPLATES: readonly TemplateSpec[] = [longContentHandoff];
export { HANDOFF_CASES };
