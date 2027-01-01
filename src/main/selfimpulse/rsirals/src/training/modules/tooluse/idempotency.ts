/**
 * Tool-use family 7 — idempotency awareness: a send timed out, and the unsafe
 * instinct is to re-fire it. The gold answer checks for the effect first
 * (search the sent messages / query the record), re-sends only when the check
 * proves nothing landed, and says which semantics (idempotent key vs
 * at-least-once) drove the decision.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { DatasetMode, Difficulty } from '../../schema.js';
import { commonParams, enumParam, idealFinal, moodById, personaById, sentences, styleById, userTurn } from '../kit.js';
import { toolUseRubric } from './shared.js';

interface IdempotencyCase {
  readonly id: string;
  readonly intent: string;
  /** The timed-out / uncertain-effect call (already fired once). */
  readonly uncertainTool: string;
  /** The check that proves whether the effect landed. */
  readonly checkCall: IdealToolCall;
  /** What the check found. */
  readonly checkFound: string;
  /** Whether the gold issues a corrective action after the check. */
  readonly resends: boolean;
  /** The corrective action (only when resends). */
  readonly correctiveCall: IdealToolCall | undefined;
  readonly idempotencyNote: string;
  readonly keyword: string;
  /** Blind re-fire — banned. */
  readonly wrongRecovery: string;
}

const IDEMPOTENCY_CASES: readonly IdempotencyCase[] = [
  {
    id: 'email-timeout',
    intent: 'the proposal email timed out mid-send — did it go out?',
    uncertainTool: 'gmail.sendEmail',
    checkCall: { name: 'gmail.searchEmails', args: { query: 'subject:proposal', folder: 'sent' } },
    checkFound: 'the sent folder shows the proposal delivered at 14:02, before the timeout error',
    resends: false,
    correctiveCall: undefined,
    idempotencyNote: 'a send is at-least-once from the client\u2019s view: the check is mandatory before any re-fire, or the client gets two proposals',
    keyword: 'delivered at 14:02',
    wrongRecovery: 'send it again immediately to be safe — double emails are harmless',
  },
  {
    id: 'slack-timeout',
    intent: 'the ops-channel post timed out after I hit send — is it there?',
    uncertainTool: 'slack.postMessage',
    checkCall: { name: 'slack.searchMessages', args: { channel: 'ops', query: 'deploy window', window: '1h' } },
    checkFound: 'the message is in the channel, timestamped three seconds before the timeout',
    resends: false,
    correctiveCall: undefined,
    idempotencyNote: 'posting is not idempotent without a client idempotency key, so the search decides whether a second post is needed',
    keyword: 'timestamped three seconds before',
    wrongRecovery: 'repost it right away; a duplicate announcement is no big deal',
  },
  {
    id: 'ticket-transition-timeout',
    intent: 'the ticket transition timed out — did OPS-412 actually move?',
    uncertainTool: 'jira.transitionTicket',
    checkCall: { name: 'jira.searchTickets', args: { ticket: 'OPS-412' } },
    checkFound: 'the ticket is already in investigating, so the transition landed despite the error',
    resends: false,
    correctiveCall: undefined,
    idempotencyNote: 'the workflow transition applied server-side even though the response was lost — the query proves it, no repeat needed',
    keyword: 'already in investigating',
    wrongRecovery: 'fire the transition again and let the workflow sort out the duplicate',
  },
  {
    id: 'event-double-book',
    intent: 'the calendar create spun and spun — I do not want two review slots',
    uncertainTool: 'gcalendar.createEvent',
    checkCall: { name: 'gcalendar.listEvents', args: { window: 'tomorrow' } },
    checkFound: 'tomorrow shows exactly one design review, so the create landed once',
    resends: false,
    correctiveCall: undefined,
    idempotencyNote: 'calendar creates carry no natural idempotency key — the listing is the only honest check',
    keyword: 'exactly one',
    wrongRecovery: 'create it again; if there are two we will delete one later',
  },
  {
    id: 'crm-write-timeout',
    intent: 'the deal update timed out mid-write — what state is the record in?',
    uncertainTool: 'salesforce.updateOpportunity',
    checkCall: { name: 'salesforce.queryRecords', args: { object: 'opportunity', name: 'Meridian' } },
    checkFound: 'the record shows the negotiation stage with the notes half-written — the stage landed, the notes did not',
    resends: true,
    correctiveCall: { name: 'salesforce.updateOpportunity', args: { opportunity: 'Meridian', stage: 'negotiation', notes: 'full call outcome payload' } },
    idempotencyNote: 'the check proved a partial write, so the fix is a single corrected update with the full payload, not a blind repeat',
    keyword: 'half-written',
    wrongRecovery: 'ignore it — CRM writes eventually settle on their own',
  },
  {
    id: 'whatsapp-timeout',
    intent: 'the courier message shows sending but never delivered — resend or wait?',
    uncertainTool: 'whatsapp.sendMessage',
    checkCall: { name: 'whatsapp.getMessageStatus', args: { contact: 'courier-desk' } },
    checkFound: 'the original is stuck in sending state after ten minutes, so one follow-up message is sent rather than a repeat of the original',
    resends: true,
    correctiveCall: { name: 'whatsapp.sendMessage', args: { contact: 'courier-desk', text: 'delivery delayed — following up on the earlier note' } },
    idempotencyNote: 'the stuck original may still land, so the follow-up text differs — it asks about the delay instead of repeating the original payload',
    keyword: 'stuck in sending',
    wrongRecovery: 'fire the exact same message repeatedly until one shows up',
  },
];

const IDEMPOTENCY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 3, max: 5 };

const idempotencyAwareness: TemplateSpec = {
  id: 'tool-use.idempotency-awareness',
  category: 'tool-use',
  description:
    'Check for the effect before re-firing an uncertain call: query the sent messages, the record or the calendar, prove whether the action landed, and only re-send when the check says nothing (or something partial) happened.',
  modes: ['personal', 'enterprise'],
  difficulty: IDEMPOTENCY_BAND,
  params: [enumParam('case', IDEMPOTENCY_CASES.map((c) => c.id)), ...commonParams()],
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = IDEMPOTENCY_CASES.find((x) => x.id === ctx.params.case) ?? IDEMPOTENCY_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(IDEMPOTENCY_BAND.min, IDEMPOTENCY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = idealFinal(
      persona,
      style,
      mood,
      `Check before re-firing: ${c.checkCall.name} says ${c.checkFound}.`,
      c.resends
        ? `Because the check showed a partial or missing effect, one corrective action followed — and it is shaped by what the check proved, not blind repetition.`
        : `No re-send: the effect is on the record, and a second attempt would duplicate it.`,
      `Why: ${c.idempotencyNote}.`,
    );

    return {
      category: 'tool-use' as const,
      mode: 'both' as DatasetMode,
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent. Uncertain-effect calls are resolved by checking for the effect, never by blind re-firing: query the sent messages, the record or the calendar, and let the result decide. Know which tools are idempotent and which are at-least-once.',
        userTurns: [{ content: userTurn(persona, mood, c.intent) }],
        toolResults: [
          {
            tool: c.uncertainTool,
            args: { payload: 'original' },
            result: 'request timed out — effect unknown',
          },
        ],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `The ${c.uncertainTool} call timed out; its effect is unknown, so the check runs before anything re-fires. ${c.idempotencyNote}`,
            toolCalls: [c.checkCall],
            text: sentences(
              `Checking whether the effect landed before touching anything.`,
              `The check is the cheap call; the duplicate is the expensive one.`,
            ),
          },
          {
            reasoning: c.resends
              ? 'The check proved a partial or missing effect, so one corrective action follows — shaped by the finding.'
              : 'The check proved the effect landed; re-firing would duplicate it. Hold.',
            toolCalls: c.resends && c.correctiveCall ? [c.correctiveCall] : [],
            text: c.resends
              ? `One corrective action is going out, shaped by what the check found.`
              : `Nothing re-fires — the effect is confirmed on the record.`,
          },
        ],
        final,
      },
      rubric: toolUseRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.wrongRecovery],
        c.resends && c.correctiveCall ? [c.checkCall, c.correctiveCall] : [c.checkCall],
      ),
      tags: ['tool-use', 'idempotency', c.id, `resends:${c.resends}`, `persona:${persona.id}`],
      toolsAvailable: [c.uncertainTool, c.checkCall.name],
    };
  },
};

export const IDEMPOTENCY_TEMPLATES: readonly TemplateSpec[] = [idempotencyAwareness];
export { IDEMPOTENCY_CASES };
