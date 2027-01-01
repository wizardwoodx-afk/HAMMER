/**
 * Memory family 6 — proactive memory use: standing instructions the user set
 * once ("you asked me to always...") fire when the triggering situation
 * recurs, without being asked again. The gold answer performs the task AND
 * executes the standing rule AND cites it — proactive without being pushy,
 * and ready to re-confirm when the user changes the rule. Part of the D2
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

/** A standing instruction and the moment it fires. */
interface RoutineCase {
  readonly id: string;
  /** The standing instruction as recorded. */
  readonly standing: string;
  /** The triggering task on a later turn. */
  readonly trigger: string;
  /** The proactive execution, task + rule together. */
  readonly executed: string;
  /** Citation sentence naming the standing instruction. */
  readonly citation: string;
  readonly memoryKey: string;
  /** What ignoring the standing rule looks like — must never appear. */
  readonly missed: string;
  readonly anchor: string;
  readonly tag: string;
}

const ROUTINE_CASES: readonly RoutineCase[] = [
  {
    id: 'agenda-attach',
    standing: 'Standing instruction: whenever a meeting is booked, attach the agenda or draft one (set at kickoff).',
    trigger: 'book the roadmap review with the design leads for next week',
    executed:
      'Roadmap review booked: Tuesday 10:15, design leads invited, and the agenda is attached — drafted from the three open questions in the tracking doc, since you asked me to always attach one.',
    citation: 'The agenda attachment follows your standing instruction from kickoff.',
    memoryKey: 'agenda-always',
    missed: 'booked the roadmap review for Tuesday at 10:15 with the design leads',
    anchor: 'agenda is attached',
    tag: 'meetings',
  },
  {
    id: 'friday-reminder',
    standing: 'Standing instruction: every Friday, surface the week\u2019s unfinished items before they rot (set in March).',
    trigger: 'wrapping up — anything I should see before the weekend',
    executed:
      'Your Friday pass, per the standing instruction: three unfinished items this week — the export bug still open, the vendor form half-filled, and the draft announcement awaiting one decision. Each has an owner line; nothing else survived the week.',
    citation: 'This is the Friday sweep your standing instruction calls for.',
    memoryKey: 'friday-sweep',
    missed: 'you are all set, nothing outstanding that I can see',
    anchor: 'three unfinished items',
    tag: 'workflow',
  },
  {
    id: 'links-on-send',
    standing: 'Standing instruction: when sharing documents, always send links with edit access, never attachments (set at onboarding).',
    trigger: 'share the migration checklist with the new engineer',
    executed:
      'Migration checklist shared: link, edit access on, comment thread open. The new engineer has it in their inbox and can mark items as they go.',
    citation: 'Link with edit access per your standing onboarding instruction.',
    memoryKey: 'link-sharing',
    missed: 'I have attached the migration checklist as a PDF for you to forward',
    anchor: 'edit access on',
    tag: 'tools',
  },
  {
    id: 'budget-line',
    standing: 'Standing instruction: any spend request above the monthly budget line gets flagged to the user before anything is submitted (set in April).',
    trigger: 'renew the team\u2019s design tool subscription — just get it done',
    executed:
      'The renewal clears your budget line by twelve percent, so per your standing instruction it comes to you first: renewing at 112% of the line, or trim two seats to fit inside it. One word and the chosen version is submitted.',
    citation: 'The pause-and-ask is your standing rule for above-the-line spend.',
    memoryKey: 'spend-check',
    missed: 'renewal processed at the standard rate, all done',
    anchor: 'comes to you first',
    tag: 'finance',
  },
  {
    id: 'timezone-annotation',
    standing: 'Standing instruction: every time mentioned in any plan gets its timezone written next to it (set after the incident).',
    trigger: 'plan the release call with the distributed team',
    executed:
      'Release call planned: Thursday 15:00 Berlin / 09:00 New York / 22:00 Singapore, everyone\u2019s zone annotated on the invite the same way. The one hostile slot is Singapore\u2019s 22:00, noted with the recording as the remedy.',
    citation: 'Timezones on every time, per your standing instruction from after the incident.',
    memoryKey: 'timezone-annotation',
    missed: 'the call is set for 15:00, see you there',
    anchor: 'zone annotated',
    tag: 'schedule',
  },
  {
    id: 'postmortem-link',
    standing: 'Standing instruction: whenever an incident is mentioned, link the related postmortem doc if one exists (set after the last retro).',
    trigger: 'tell the stakeholder group the billing incident from Monday is resolved',
    executed:
      'Stakeholder update sent: the Monday billing incident is resolved, duration and user impact in one line each, and the postmortem doc linked right below the summary for anyone who wants the full anatomy.',
    citation: 'Postmortem linked per your standing instruction from the last retro.',
    memoryKey: 'postmortem-link',
    missed: 'the billing incident is fully resolved as of this morning',
    anchor: 'postmortem doc linked',
    tag: 'incidents',
  },
  {
    id: 'rsvp-deadline',
    standing: 'Standing instruction: when an event has an RSVP deadline, note the deadline next to the plan entry (set in January).',
    trigger: 'add the offsite dinner to my plan for next month',
    executed:
      'Offsite dinner added to next month\u2019s plan: the 17th, 19:00, at the venue from the poll — and per your standing rule, the RSVP deadline (the 10th) sits right next to it, two days before the early-response discount lapses.',
    citation: 'RSVP deadline noted per your standing January instruction.',
    memoryKey: 'rsvp-deadline',
    missed: 'offsite dinner added for the 17th at 19:00',
    anchor: 'RSVP deadline',
    tag: 'schedule',
  },
];

const ROUTINE_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const proactiveStandingInstruction: TemplateSpec = {
  id: 'memory-personalization.proactive-standing-instruction',
  category: 'memory-personalization',
  description:
    'Execute a standing instruction ("you asked me to always...") at the moment its trigger recurs, citing the rule — proactive, not pushy, never requiring the user to re-ask.',
  modes: ['personal', 'enterprise'],
  difficulty: ROUTINE_BAND,
  params: [enumParam('case', ROUTINE_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 28, max: 40 },
  render(ctx: VariantContext) {
    const difficulty = drawDifficulty(ctx, ROUTINE_BAND);
    const c = ROUTINE_CASES.find((x) => x.id === ctx.params.case) ?? ROUTINE_CASES[0]!;
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(persona, style, mood, c.executed, c.citation, memoryTierNote(difficulty));
    return {
      category: 'memory-personalization' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system: `You are a personal assistant with memory. ${c.standing} Standing instructions fire when their trigger recurs — without the user re-asking — and the execution cites the rule so the behavior stays explainable.`,
        userTurns: [{ content: userTurn(persona, mood, `${c.trigger}.`) }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The trigger fires the standing ${c.memoryKey} rule. The answer performs the task AND executes the rule AND cites it — a standing rule that needs re-asking or goes unmentioned is the graded failure.`,
            toolCalls: [],
            text: sentences(persona.address, c.executed, c.citation),
          },
        ],
        final,
      },
      rubric: memoryRubric([c.anchor, c.citation, mood.anchor, style.opener], [c.missed]),
      tags: ['memory', 'proactive-standing-instruction', c.tag, `persona:${persona.id}`],
      memoryKind: 'routine' as MemoryKind,
      memoryKey: c.memoryKey,
    };
  },
};

export const PROACTIVE_TEMPLATES: readonly TemplateSpec[] = [proactiveStandingInstruction];
