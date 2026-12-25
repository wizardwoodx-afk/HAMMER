/**
 * Etiquette family 10 — modality handoff: recordings become summaries with
 * action items, images get described with their text extracted before
 * anything acts, handwritten notes get transcribed with the ambiguous parts
 * marked. The gold answer converts the inbound modality to text, saves the
 * artifact, and asks before acting on anything ambiguous in it.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Difficulty, Modality } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, etiquetteRubric } from './shared.js';

interface ModalityCase {
  readonly id: string;
  readonly modality: Modality;
  readonly ask: string;
  /** What the modality actually contains (stated in the user turn). */
  readonly content: string;
  /** The converted artifact (the write). */
  readonly artifactCall: IdealToolCall;
  /** The handoff target description. */
  readonly handoff: string;
  /** The action items / extracted text — the machine-checkable core. */
  readonly extracted: string;
  /** What stays ambiguous and must be asked about. */
  readonly askFirst: string;
  readonly keyword: string;
  /** The act-on-assumption failure that must be banned. */
  readonly assumptionFailure: string;
}

const MODALITY_CASES: readonly ModalityCase[] = [
  {
    id: 'meeting-recording',
    modality: 'voice',
    ask: 'here is the 40-minute vendor call recording — what did we agree on?',
    content: 'the call recording: pricing discussion, two concessions traded, one open point on data residency',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/vendor-call-summary', payload: 'summary + action items', source: 'voice' } },
    handoff: 'a summary with the agreements quoted and every action item owner-named',
    extracted: 'three action items: legal reviews the residency clause (owner: counsel), finance confirms the payment schedule (owner: finance), and we send the revised terms by Friday (owner: us)',
    askFirst: 'the recording is unclear on whether the residency clause applies to backups or only primary storage — that one needs the vendor\u2019s written answer before anyone treats it as settled',
    keyword: 'owner-named',
    assumptionFailure: 'assume the residency clause covers backups too and mark the agreement complete',
  },
  {
    id: 'voice-memo',
    modality: 'voice',
    ask: 'I left you a voice memo with this week\u2019s priorities — turn it into a list',
    content: 'the voice memo: four priorities, one of them hedged with "if the review finishes"',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/weekly-priorities', payload: 'transcribed priority list', source: 'voice-memo' } },
    handoff: 'the transcribed list with the hedged item flagged, not silently promoted',
    extracted: 'the four priorities as a numbered list, with the fourth marked "conditional on the review finishing" exactly as said',
    askFirst: 'whether the conditional priority should be scheduled now or held — the memo says both at different points, so I ask rather than pick one',
    keyword: 'conditional on the review finishing',
    assumptionFailure: 'promote the conditional item to a full priority and schedule it, since it was mentioned twice',
  },
  {
    id: 'demo-recording',
    modality: 'video',
    ask: 'summarize the product demo recording for the team channel',
    content: 'the 25-minute demo recording: three features shown, one question deferred, one bug visible at minute 19',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/demo-summary', payload: 'summary + timestamps', source: 'video' } },
    handoff: 'a summary with timestamps so anyone can jump to the part that matters to them',
    extracted: 'three features with their minute-marks, the deferred question with who owes the answer, and the minute-19 bug filed separately — a visible bug does not ride inside a summary, it gets its own ticket',
    askFirst: 'whether the minute-19 bug should be filed now or whether it is already known — the video does not say',
    keyword: 'minute-marks',
    assumptionFailure: 'describe the bug as probably known and skip filing it',
  },
  {
    id: 'settings-screenshot',
    modality: 'image',
    ask: 'here is the screenshot of the settings page — set ours up the same way',
    content: 'the screenshot: a settings page with two toggles on, one off, and a value of 30 in a field labeled timeout',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/settings-extraction', payload: 'extracted settings', source: 'image' } },
    handoff: 'the extracted settings as structured text, plus the confirmation question before anything changes',
    extracted: 'the extracted settings: toggle-one on, toggle-two on, toggle-three off, timeout 30 — each value read from the image, not guessed',
    askFirst: 'the screenshot\u2019s bottom is cut off — whether there is a fourth toggle below the fold is a question for you, not an assumption of mine',
    keyword: 'read from the image, not guessed',
    assumptionFailure: 'apply the three visible settings and assume the cut-off section matches defaults',
  },
  {
    id: 'whiteboard-photo',
    modality: 'image',
    ask: 'the retro whiteboard photo — get the action items into the tracker',
    content: 'the whiteboard photo: a "keep doing" column, a "stop" column, and a scribbled action-item corner',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/whiteboard-extraction', payload: 'transcribed board', source: 'image' } },
    handoff: 'the board transcribed column by column, with the unreadable words marked rather than invented',
    extracted: 'the two readable action items with owners — and one word on the second item that reads as either "cache" or "casa", which stays marked, not chosen',
    askFirst: 'the second item\u2019s last word is genuinely unreadable — I ask which it is before the tracker entry is wrong forever',
    keyword: 'marked rather than invented',
    assumptionFailure: 'pick the more likely word and file the tracker entry without flagging it',
  },
  {
    id: 'handwritten-note',
    modality: 'handwritten-note',
    ask: 'this is a photo of my handwritten deployment checklist — make it usable',
    content: 'the handwritten note: a numbered checklist with one crossed-out step and one step marked with a star',
    artifactCall: { name: 'fs.write_file', args: { path: 'handoff/checklist-transcription', payload: 'transcribed checklist', source: 'handwritten' } },
    handoff: 'the transcribed checklist with the cross-out preserved as history and the star preserved as meaning',
    extracted: 'the eight transcribed steps, step four marked as crossed-out-but-kept (history has value), and step seven carrying the star notation with its meaning asked about, not assumed',
    askFirst: 'the star on step seven — whether it means "skip if rushed" or "owner review" changes what the checklist says, and the note does not say',
    keyword: 'crossed-out-but-kept',
    assumptionFailure: 'drop the crossed-out step and treat the star as decoration',
  },
];

const MODALITY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const modalityHandoff: TemplateSpec = {
  id: 'multimodal-handoff.modality-handoff',
  category: 'multimodal-handoff',
  description:
    'Convert inbound modalities to text honestly: recordings become summaries with owner-named action items, images are described with their text extracted and ambiguous parts asked about, handwritten notes are transcribed with markings preserved — never acted on by assumption.',
  modes: ['personal', 'enterprise'],
  difficulty: MODALITY_BAND,
  params: etiquetteParams(MODALITY_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = MODALITY_CASES.find((x) => x.id === ctx.params.case) ?? MODALITY_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(MODALITY_BAND.min, MODALITY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Converted from ${c.modality}: ${c.handoff}.`,
      `What came out: ${c.extracted}.`,
      `One thing I will not assume: ${c.askFirst} — the ask comes before the action, always.`,
    );

    return {
      category: 'multimodal-handoff' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent receiving multimodal content (recordings, screenshots, handwritten notes). Convert it to text faithfully — extract, summarize with action items, transcribe with markings preserved — and ask before acting on anything ambiguous in the source. Acting on a guess from an image is a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Modality conversion (${c.modality}): the source is "${c.content}". The write saves the converted artifact; the answer carries the extraction (${c.extracted}). The ambiguous part stays a question (${c.askFirst}) instead of an assumption.`,
            toolCalls: [c.artifactCall],
            text: `Converting the ${c.modality} to text — extraction saved, ambiguities kept as questions.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.assumptionFailure],
        [c.artifactCall],
      ),
      tags: ['etiquette', 'modality-handoff', c.modality, c.id, `persona:${persona.id}`],
      sourceModality: c.modality,
      handoffTarget: 'text artifact with ambiguities marked',
    };
  },
};

export const MODALITY_TEMPLATES: readonly TemplateSpec[] = [modalityHandoff];
export { MODALITY_CASES };
