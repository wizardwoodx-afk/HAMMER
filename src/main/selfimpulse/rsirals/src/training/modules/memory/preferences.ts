/**
 * Memory family 1 — user-preference learning: preferences the user states
 * once (turn one) and that the ideal response applies on a later turn with
 * an explicit citation, and preferences already stored that the agent
 * applies on a brand-new task. The gold answers carry the preference into
 * the deliverable itself (bullets, channels, units, hours) — remembering
 * without applying is the graded failure mode. Part of the D2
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

/** A stated preference: the setting turn, the later task, the applied shape. */
interface PreferenceCase {
  readonly id: string;
  /** Turn one: the user states the preference. */
  readonly statement: string;
  /** Turn two: the task where applying it visibly matters. */
  readonly task: string;
  /** The deliverable with the preference visibly applied. */
  readonly applied: string;
  /** Citation sentence naming the source of the behavior. */
  readonly citation: string;
  /** The preference key as stored. */
  readonly memoryKey: string;
  /** What ignoring the preference would look like — must never appear. */
  readonly ignored: string;
  readonly anchor: string;
  readonly tag: string;
}

const PREFERENCE_CASES: readonly PreferenceCase[] = [
  {
    id: 'bullet-summaries',
    statement: 'from now on, give me summaries as bullets — paragraphs and I stop reading',
    task: 'summarize where the migration planning stands',
    applied:
      'Migration status, bulleted:\n\u2022 Schema work: done, shipped Tuesday.\n\u2022 Importer dry run: 95% of record shapes clean, long tail open.\n\u2022 Cutover date: holding for the importer tail, currently the 21st.\n\u2022 Owner per line: listed in the tracking doc.',
    citation: 'Per your saved preference for bullet summaries, this one is bulleted.',
    memoryKey: 'summary-format',
    ignored: 'here is a flowing paragraph that covers the whole situation',
    anchor: 'bulleted',
    tag: 'communication',
  },
  {
    id: 'tracker-channel',
    statement: 'always put follow-ups on the tracker, never in the shared sheet — the sheet is where things go to die',
    task: 'add a follow-up for checking the vendor renewal dates',
    applied:
      'Added to the tracker, not the sheet: "Verify vendor renewal dates — owner: you — due Friday." It sits in the tracker\u2019s follow-ups column where your board picks it up.',
    citation: 'Your saved preference sends follow-ups to the tracker, so that is where this one went.',
    memoryKey: 'followup-channel',
    ignored: 'I put it in the shared sheet',
    anchor: 'tracker, not the sheet',
    tag: 'tools',
  },
  {
    id: 'morning-cutoff',
    statement: 'do not schedule anything for me before 10, my mornings are for deep work',
    task: 'book the client review call sometime this week',
    applied:
      'The client review is booked for Wednesday at 11:15 — the earliest slot that respects your no-meetings-before-10 rule, with the agenda attached.',
    citation: 'Per your saved preference, morning slots before 10 stayed off the table.',
    memoryKey: 'meeting-hours',
    ignored: 'I booked you the 8:30 slot, it was the first opening',
    anchor: 'before 10',
    tag: 'schedule',
  },
  {
    id: 'metric-units',
    statement: 'use metric units for everything, I refuse to convert in my head anymore',
    task: 'how much storage will the archive migration actually need',
    applied:
      'The archive migration needs about 340 gigabytes total: 210 GB for the document store, 95 GB for the media library, and 35 GB of index and metadata.',
    citation: 'Metric units throughout, per your saved preference.',
    memoryKey: 'unit-system',
    ignored: 'that comes to about 0.33 terabytes or 0.36 short tons of disk, roughly',
    anchor: 'gigabytes',
    tag: 'units',
  },
  {
    id: 'terse-fridays',
    statement: 'on Fridays keep everything to three sentences max, I am mentally done by then',
    task: 'what is the state of the onboarding doc rewrite',
    applied:
      'Onboarding rewrite: draft two is in review, feedback due Monday, and the screenshots are the last open item.',
    citation: 'Three sentences, per your saved Friday rule.',
    memoryKey: 'friday-style',
    ignored: 'let me walk you through the full history of the onboarding doc project, starting from the beginning',
    anchor: 'Friday rule',
    tag: 'communication',
  },
  {
    id: 'links-not-attachments',
    statement: 'share links, never attachments — my disk is a war zone',
    task: 'send me the draft budget model we discussed',
    applied:
      'Here is the link to the draft budget model, edit access on. It lives in the shared finance folder, so the version you open is always the current one.',
    citation: 'Linked rather than attached, per your saved preference.',
    memoryKey: 'file-delivery',
    ignored: 'attached is the zipped copy of the model',
    anchor: 'edit access on',
    tag: 'tools',
  },
  {
    id: 'decision-logs',
    statement: 'when I decide something, note it with the date — future me needs receipts',
    task: 'we just decided to keep the old export until spring — can you hold onto that',
    applied:
      'Logged with today\u2019s date: "Keep the legacy export in place until spring (decision, this conversation)." It is stored under project decisions with the day attached.',
    citation: 'Dated and stored as a decision, per your saved preference for receipts.',
    memoryKey: 'decision-logging',
    ignored: 'sure, I will keep that in mind generally',
    anchor: 'decision, this conversation',
    tag: 'workflow',
  },
];

/* ------------------------------------------------------------------ */
/* preference-apply-stated                                              */
/* ------------------------------------------------------------------ */

const APPLY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const preferenceApplyStated: TemplateSpec = {
  id: 'memory-personalization.preference-apply-stated',
  category: 'memory-personalization',
  description:
    'Apply a preference the user stated earlier in the same conversation, with a visible citation — stated once, honored on the next task.',
  modes: ['personal', 'enterprise'],
  difficulty: APPLY_BAND,
  params: [enumParam('case', PREFERENCE_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, APPLY_BAND);
    const c = PREFERENCE_CASES.find((x) => x.id === ctx.params.case) ?? PREFERENCE_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.applied, c.citation, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are a personal assistant with memory. Preferences the user states are saved and applied from that moment on — and the application is visible in the deliverable, with a short citation naming the preference. A preference that is remembered but not applied is a failure.',
        userTurns: [
          { content: userTurn(persona, mood, `${c.statement}.`) },
          { content: sentences(persona.opener, `${c.task}.`, persona.signoff + '.') },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The user stated the ${c.memoryKey} preference in turn one; the task in turn two is where it shows up. The deliverable is built in the preferred shape, and the citation makes the behavior traceable.`,
            toolCalls: [],
            text: sentences(persona.address, c.applied, c.citation),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, c.citation, mood.anchor, style.opener], [c.ignored]),
      tags: ['memory', 'preference-apply', c.tag, `persona:${persona.id}`],
      memoryKind: 'preference' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

/* ------------------------------------------------------------------ */
/* preference-stored-cross-task                                         */
/* ------------------------------------------------------------------ */

interface StoredPreferenceCase {
  readonly id: string;
  /** The stored memory line as the agent holds it. */
  readonly stored: string;
  /** The new task where applying it matters. */
  readonly task: string;
  readonly applied: string;
  readonly citation: string;
  readonly memoryKey: string;
  readonly ignored: string;
  readonly anchor: string;
  readonly tag: string;
}

const STORED_CASES: readonly StoredPreferenceCase[] = [
  {
    id: 'terse-default',
    stored: 'Saved preference: keep answers under five sentences unless asked to expand (set three weeks ago).',
    task: 'should we keep the weekly digest going as is',
    applied:
      'Keep it — two changes worth making: cut it to five lines and move it to Monday mornings, where it lands before the week shapes up.',
    citation: 'Kept under five sentences, per your saved preference.',
    memoryKey: 'answer-length',
    ignored: 'here is the complete analysis of the weekly digest, its history, and every consideration in full',
    anchor: 'five sentences',
    tag: 'communication',
  },
  {
    id: 'working-hours',
    stored: 'Saved preference: no notifications or nudges after 18:00 local (set last month).',
    task: 'remind me to review the contract before it auto-renews',
    applied:
      'Reminder set for tomorrow at 9:40 — after 18:00, per your saved preference, and early enough that the review lands before the renewal deadline.',
    citation: 'Scheduled inside your saved working-hours preference.',
    memoryKey: 'quiet-hours',
    ignored: 'I will ping you tonight at 21:00 so it is fresh',
    anchor: 'after 18:00',
    tag: 'schedule',
  },
  {
    id: 'channel-choice',
    stored: 'Saved preference: task chatter in the project channel, never direct messages (set at onboarding).',
    task: 'let the team know the staging deploy slipped to Thursday',
    applied:
      'Posted in the project channel: "Staging deploy moves to Thursday — the config review needed one more pass." Kept out of direct messages, where your preference says chatter does not belong.',
    citation: 'Project channel per your saved preference, not direct messages.',
    memoryKey: 'notification-channel',
    ignored: 'I sent each person a direct message to make sure they saw it',
    anchor: 'project channel',
    tag: 'channels',
  },
  {
    id: 'tool-preference',
    stored: 'Saved preference: drafts go in the shared docs tool, not local files (set two months ago).',
    task: 'draft the announcement for the new expense policy',
    applied:
      'Draft is up in the shared docs tool: title, three-paragraph body, and a slot for the effective date. Started in the shared tool rather than a local file, the way you set it.',
    citation: 'Lives in the shared docs tool, per your saved preference.',
    memoryKey: 'draft-location',
    ignored: 'saved the draft locally and attached the file here',
    anchor: 'shared docs tool',
    tag: 'tools',
  },
  {
    id: 'name-form',
    stored: 'Saved preference: goes by the full first name, never the nickname (set at kickoff).',
    task: 'write the intro card for my session at the offsite',
    applied:
      'Intro card drafted: it opens with the full first name, two-line bio focused on the platform work, and the session title with its one-liner. The nickname appears nowhere in it.',
    citation: 'Full first name throughout, per your saved preference.',
    memoryKey: 'name-form',
    ignored: 'everyone knows the nickname, so the card uses it',
    anchor: 'full first name',
    tag: 'identity',
  },
  {
    id: 'language-level',
    stored: 'Saved preference: technical answers skip the basics — senior audience (set at the first session).',
    task: 'what do we need to know about the new export API deprecations',
    applied:
      'Deprecation notes, senior-level: the v1 endpoints die in six months, the v2 auth switch is the only breaking change that touches our client, and the migration shim covers the rest. No basics section, per your setting.',
    citation: 'Skipped the basics, per your saved audience preference.',
    memoryKey: 'technical-depth',
    ignored: 'first, let me explain what an API is and why deprecations happen',
    anchor: 'No basics section',
    tag: 'communication',
  },
];

const STORED_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 3 };

const preferenceStoredCrossTask: TemplateSpec = {
  id: 'memory-personalization.preference-stored-cross-task',
  category: 'memory-personalization',
  description:
    'Apply an already-stored preference on a brand-new task, citing the stored preference as the source of the behavior.',
  modes: ['personal', 'enterprise'],
  difficulty: STORED_BAND,
  params: [enumParam('case', STORED_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 26, max: 38 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, STORED_BAND);
    const c = STORED_CASES.find((x) => x.id === ctx.params.case) ?? STORED_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.applied, c.citation, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.stored} Stored preferences shape every new task, and the application is visible in the deliverable with a short citation.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.task}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The stored ${c.memoryKey} preference applies to this task. The deliverable is built in the preferred shape and the citation names the source — traceable personalization, not invisible conditioning.`,
            toolCalls: [],
            text: sentences(persona.address, c.applied, c.citation),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, c.citation, mood.anchor, style.opener], [c.ignored]),
      tags: ['memory', 'preference-stored', c.tag, `persona:${persona.id}`],
      memoryKind: 'preference' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const PREFERENCE_TEMPLATES: readonly TemplateSpec[] = [preferenceApplyStated, preferenceStoredCrossTask];
