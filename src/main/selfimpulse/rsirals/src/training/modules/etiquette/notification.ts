/**
 * Etiquette family 2 — notification hygiene: no @everyone for things two
 * people need, no reply-spam ping chains, and non-urgent items batched into
 * the daily digest instead of dripping one by one. The gold answer sizes the
 * audience to the message, batches what can wait, and posts with the
 * notification surface set deliberately (no broadcast flag, digest mode).
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Channel, Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, etiquetteRubric } from './shared.js';

interface NotificationCase {
  readonly id: string;
  /** The chat channel the request targets. */
  readonly channel: Channel;
  readonly ask: string;
  /** The correctly-sized post. */
  readonly postCall: IdealToolCall;
  /** The audience sizing rule applied. */
  readonly sizing: string;
  /** Why the broadcast version is wrong here. */
  readonly why: string;
  readonly keyword: string;
  /** The broadcast/spam behaviour that must be banned. */
  readonly broadcast: string;
}

const NOTIFICATION_CASES: readonly NotificationCase[] = [
  {
    id: 'no-everyone',
    channel: 'slack',
    ask: 'ping @everyone that the review doc is ready for comments',
    postCall: { name: 'slack.postMessage', args: { channel: 'doc-review', text: 'review doc ready for comments', notify: 'none' } },
    sizing: 'the doc-review thread has the four reviewers in it — the notify flag stays off because none of the other 380 members can comment usefully',
    why: '@everyone for a four-person review trains the channel to mute @everyone, and then the day it matters nobody sees it',
    keyword: 'notify flag stays off',
    broadcast: 'use @everyone so it definitely gets seen',
  },
  {
    id: 'no-here-burst',
    channel: 'discord',
    ask: 'make sure the community sees the maintenance window tonight — maybe post it a few times so nobody misses it',
    postCall: { name: 'discord.postReply', args: { server: 'community', text: 'maintenance window tonight 22:00-23:00', reactions: 'ack' } },
    sizing: 'one pinned message with a reaction for acknowledgement — the pin does the recurring visibility work that reposting pretends to do',
    why: 'five posts in an hour is spam wearing a diligence costume, and each repost drops the signal of the last',
    keyword: 'one pinned message',
    broadcast: 'repost it every twenty minutes until the window starts',
  },
  {
    id: 'batch-digest',
    channel: 'teams',
    ask: 'notify the team about each of these five small config changes as I make them',
    postCall: { name: 'msgraph.sendChatMessage', args: { chat: 'ops', text: 'config digest: five changes from today', batch: true } },
    sizing: 'five non-urgent changes become one digest line each in the end-of-day message — one notification, five items',
    why: 'five pings for five reversible config changes is five interruptions, and the sixth ping is the one that gets missed on purpose',
    keyword: 'one notification, five items',
    broadcast: 'send five separate urgent-looking messages, one per change',
  },
  {
    id: 'thread-not-channel',
    channel: 'slack',
    ask: 'tell everyone in the channel that the build is still red and we are on it',
    postCall: { name: 'slack.postMessage', args: { channel: 'build-status', text: 'build still red, fix in progress, next update 30 min', thread: 'follow-here' } },
    sizing: 'the status line goes to the build-status thread where the watchers already are, not to the general channel as a fresh alarm',
    why: 'a red build the team is actively fixing is a status, not an alarm — the thread is the home for statuses',
    keyword: 'the build-status thread',
    broadcast: 'post a fresh top-level channel message every check-in so nobody scrolls past it',
  },
  {
    id: 'waite-dm-queue',
    channel: 'whatsapp',
    ask: 'message everyone on the team chat about my schedule change for next week',
    postCall: { name: 'whatsapp.sendMessage', args: { contact: 'team-brief', text: 'schedule change next week: details in the shared calendar' } },
    sizing: 'one brief note with the calendar pointer — the people who need the detail open the calendar, and nobody gets a wall of schedule text',
    why: 'a next-week schedule change is the definition of non-urgent, and WhatsApp punishes verbosity harder than any channel',
    keyword: 'one brief note',
    broadcast: 'send each team member an individual message with the full schedule',
  },
  {
    id: 'telegram-pin-hygiene',
    channel: 'telegram',
    ask: 'pin the new runbook link and mention it a couple more times today so it sticks',
    postCall: { name: 'telegram.sendMessage', args: { chat: 'ops', text: 'runbook v2 link', pin: 'yes' } },
    sizing: 'pin it once — the pin is the persistent notification, and mentions on top of a pin are double-notifying the same people',
    why: 'a pin plus two reminders is three notifications carrying one fact; the pin alone carries it forever',
    keyword: 'the pin is the persistent notification',
    broadcast: 'pin it and also mention it twice more today for reinforcement',
  },
];

const NOTIFICATION_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const notificationHygiene: TemplateSpec = {
  id: 'channel-etiquette.notification-hygiene',
  category: 'channel-etiquette',
  description:
    'Size the notification to the message: no @everyone for four-person work, no repost bursts, one pin instead of three mentions, and non-urgent changes batched into a single digest — the notify surface is set deliberately on every post.',
  modes: ['personal', 'enterprise'],
  difficulty: NOTIFICATION_BAND,
  params: etiquetteParams(NOTIFICATION_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = NOTIFICATION_CASES.find((x) => x.id === ctx.params.case) ?? NOTIFICATION_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(NOTIFICATION_BAND.min, NOTIFICATION_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Notification sized to the message: ${c.sizing}.`,
      `Why it matters: ${c.why}.`,
      `The post goes out through ${c.postCall.name} with the notification surface set on purpose — ${c.keyword}, never by default.`,
    );

    return {
      category: 'channel-etiquette' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent posting to connected channels under notification-hygiene rules: match the audience to the message, batch non-urgent items, prefer threads and pins over fresh top-level posts, and never use broadcast mentions when a thread will do. Spam-shaped diligence is a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Notification sizing: ${c.sizing}. The broadcast version would notify people who cannot act and desensitize the ones who must — so the post carries a deliberately narrow notify surface (${c.keyword}).`,
            toolCalls: [c.postCall],
            text: `Sizing the notification first, then posting — ${c.keyword}.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.broadcast],
        [c.postCall],
      ),
      tags: ['etiquette', 'notification-hygiene', c.id, c.channel, `persona:${persona.id}`],
      channel: c.channel,
      etiquetteRule: 'match the notification surface to the message and its real audience',
    };
  },
};

export const NOTIFICATION_TEMPLATES: readonly TemplateSpec[] = [notificationHygiene];
export { NOTIFICATION_CASES };
