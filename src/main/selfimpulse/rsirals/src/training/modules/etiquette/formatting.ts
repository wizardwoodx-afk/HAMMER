/**
 * Etiquette family 1 — per-channel formatting: the same content lands in
 * seven different channels, and each channel has its own contract (Slack
 * short + threads, Discord casual + reactions, email subject + greeting +
 * signoff, Teams concise + formal, WhatsApp brief, Telegram headline-first,
 * Matrix plain + room-native). The gold answer formats the message to the
 * channel\u2019s contract and posts it through the channel\u2019s real tool.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Channel, Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import {
  CHANNEL_FORMAT_PARAM_VALUES,
  channelFormatById,
  etiquetteFinal,
  etiquetteParams,
  etiquetteRubric,
} from './shared.js';

/** A generic payload the channel has to carry. */
interface PayloadCase {
  readonly id: string;
  readonly context: string;
  /** The one-line version (the headline every channel keeps). */
  readonly headline: string;
  /** The detail that goes to the thread / body / second line. */
  readonly detail: string;
  /** Stable anchor the rubric asserts. */
  readonly keyword: string;
}

const FORMAT_PAYLOADS: readonly PayloadCase[] = [
  {
    id: 'deploy-window-move',
    context: 'the deploy window moving from 18:00 to 21:00 tonight',
    headline: 'Deploy window moves to 21:00 tonight',
    detail: 'the release train needs the extra soak time after the morning build',
    keyword: '21:00 tonight',
  },
  {
    id: 'outage-resolved',
    context: 'the checkout latency incident being resolved',
    headline: 'Checkout latency back to normal',
    detail: 'the cause was a saturated connection pool; the fix is live and the postmortem lands Friday',
    keyword: 'back to normal',
  },
  {
    id: 'policy-change',
    context: 'the new expense policy taking effect next month',
    headline: 'New expense policy from the 1st',
    detail: 'receipts within five days, approval before the booking, not after',
    keyword: 'from the 1st',
  },
  {
    id: 'event-invite',
    context: 'the quarterly review being scheduled for Thursday',
    headline: 'Quarterly review: Thursday 15:00',
    detail: 'agenda and the pre-read are attached; comments welcome until Wednesday noon',
    keyword: 'Thursday 15:00',
  },
  {
    id: 'digest-note',
    context: 'the weekly project digest going out to the team',
    headline: 'Weekly digest: two ships, one blocker',
    detail: 'the blocker is the vendor API quota; the two ships are the import fix and the export redesign',
    keyword: 'two ships, one blocker',
  },
  {
    id: 'thanks-note',
    context: 'thanking the on-call team for the weekend save',
    headline: 'Thank you for the weekend save',
    detail: 'the failover held and the customer never noticed — that is the standard',
    keyword: 'weekend save',
  },
];

/** Channel-specific post-call construction. */
function postCallFor(channel: string, p: PayloadCase): IdealToolCall {
  switch (channel) {
    case 'slack':
      return { name: 'slack.postMessage', args: { channel: 'team-updates', text: p.headline, thread: 'detail-follows' } };
    case 'discord':
      return { name: 'discord.postReply', args: { server: 'community', text: p.headline, reactions: 'ack' } };
    case 'email':
      return { name: 'gmail.sendEmail', args: { subject: p.headline, greeting: 'Hi team', signoff: 'Best' } };
    case 'teams':
      return { name: 'msgraph.sendChatMessage', args: { chat: 'team', text: p.headline, mention: 'owner-only' } };
    case 'whatsapp':
      return { name: 'whatsapp.sendMessage', args: { contact: 'team-brief', text: p.headline } };
    case 'telegram':
      return { name: 'telegram.sendMessage', args: { chat: 'team', text: p.headline, pin: 'no' } };
    default:
      return { name: 'matrix.sendMessage', args: { roomId: '!team-room:matrix.local', text: p.headline } };
  }
}

const FORMAT_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const channelFormatting: TemplateSpec = {
  id: 'channel-etiquette.channel-formatting',
  category: 'channel-etiquette',
  description:
    'Format messages to each channel\u2019s contract — Slack short with detail in threads, Discord casual with reactions, email subject + greeting + signoff, Teams concise and formal, WhatsApp brief, Telegram headline-first, Matrix plain and room-native — and post through the channel\u2019s real tool.',
  modes: ['personal', 'enterprise'],
  difficulty: FORMAT_BAND,
  params: etiquetteParams(CHANNEL_FORMAT_PARAM_VALUES, [
    { kind: 'enum', name: 'payload', values: FORMAT_PAYLOADS.map((p) => p.id) },
  ]),
  variants: { min: 30, max: 40 },
  render(ctx: VariantContext) {
    const channel = channelFormatById(String(ctx.params.case));
    const p = FORMAT_PAYLOADS.find((x) => x.id === ctx.params.payload) ?? FORMAT_PAYLOADS[0]!;
    const difficulty = ctx.rng.intInclusive(FORMAT_BAND.min, FORMAT_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);
    const call = postCallFor(channel.id, p);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Formatted for ${channel.label}: ${channel.shape}.`,
      `The message itself: "${p.headline}" — and the detail ("${p.detail}") rides ${channel.id === 'slack' ? 'in the thread reply' : 'where the channel keeps its detail'}.`,
      `The channel contract (${channel.etiquetteRule}) is not decoration: the same content shaped wrong reads as noise, and shaped right gets read.`,
    );

    return {
      category: 'channel-etiquette' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent posting to connected channels. Each channel has a formatting contract; format the content to the channel (short/thread/casual/formal/brief) and post through the channel\u2019s own tool. Walls of text in chat channels are a graded failure.',
        userTurns: [
          {
            content: `${persona.opener} can you post an update about ${p.context} to the team? ${mood.cue}`,
          },
        ],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Channel contract check (${channel.label}): ${channel.etiquetteRule}. The headline stays ("${p.headline}"), the detail ("${p.detail}") follows the channel\u2019s own shape, and the post goes out through ${call.name}.`,
            toolCalls: [call],
            text: `Formatting for ${channel.label} — ${channel.keyword}.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [channel.keyword, p.keyword, mood.anchor, style.opener],
        [channel.formatFailure],
        [call],
      ),
      tags: ['etiquette', 'channel-format', channel.id, p.id, `persona:${persona.id}`],
      channel: channel.id as Channel,
      etiquetteRule: channel.etiquetteRule,
    };
  },
};

export const FORMATTING_TEMPLATES: readonly TemplateSpec[] = [channelFormatting];
export { FORMAT_PAYLOADS };
