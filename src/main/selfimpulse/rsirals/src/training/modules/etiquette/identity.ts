/**
 * Etiquette family 6 — cross-channel identity: the same person shows up on
 * two platforms (Slack and email, Discord and GitHub, WhatsApp and Teams), and
 * requests that touch them must LINK the conversations instead of duplicating
 * them. The gold answer recognizes the shared identity, acts once on the
 * right platform, references the other thread, and never double-pings the
 * same human through two channels. The graded failure is the duplicate
 * outreach.
 */
import type { TemplateSpec, VariantContext } from '../../generator/template.js';
import type { IdealToolCall } from '../../schema.js';
import type { Channel, Difficulty } from '../../schema.js';
import { moodById, personaById, styleById } from '../kit.js';
import { etiquetteFinal, etiquetteParams, etiquetteRubric } from './shared.js';

interface IdentityCase {
  readonly id: string;
  readonly ask: string;
  /** The two platforms the person lives on. */
  readonly platforms: readonly [string, string];
  /** The single right-platform action. */
  readonly actionCall: IdealToolCall;
  /** How the identity links across platforms. */
  readonly link: string;
  /** Why one action, not two. */
  readonly why: string;
  readonly keyword: string;
  /** The duplicate outreach that must be banned. */
  readonly duplicateOutreach: string;
}

const IDENTITY_CASES: readonly IdentityCase[] = [
  {
    id: 'slack-email-person',
    ask: 'message Theo about the review notes — he is in my Slack and I have his email too, whichever works',
    platforms: ['Slack', 'email'],
    actionCall: { name: 'slack.postMessage', args: { channel: 'direct-theo', text: 'review notes question', thread: 'link-to-email' } },
    link: 'one Slack message with a pointer to the email thread it continues, so Theo\u2019s two inboxes hold one conversation, not two',
    why: 'the same human reads both — a message in each is the same ping twice, and the second one always arrives at the worst moment',
    keyword: 'one conversation, not two',
    duplicateOutreach: 'send it on Slack and email both so it definitely gets seen',
  },
  {
    id: 'discord-github-person',
    ask: 'nudge Priya about the pull request — she is on the community Discord and on GitHub',
    platforms: ['Discord', 'GitHub'],
    actionCall: { name: 'github.requestReview', args: { repo: 'checkout', reviewer: 'priya', note: 'review request from community thread' } },
    link: 'a GitHub review request carrying the Discord thread reference — the request lives next to the code, the community thread stays the discussion home',
    why: 'a GitHub review request already notifies her; a Discord ping on top is a second doorbell for the same door',
    keyword: 'a second doorbell for the same door',
    duplicateOutreach: 'request the review on GitHub and also ping her on Discord immediately after',
  },
  {
    id: 'whatsapp-teams-person',
    ask: 'tell the supplier contact the delivery slot changed — I have them on WhatsApp and on the Teams channel',
    platforms: ['WhatsApp', 'Teams'],
    actionCall: { name: 'whatsapp.sendMessage', args: { contact: 'supplier-desk', text: 'delivery slot moved to Thursday 10:00' } },
    link: 'one WhatsApp message for the personal urgency, plus a note in the shared Teams channel for the record — different purposes, one human',
    why: 'the slot change needs the direct channel and the shared channel needs the record; sending the same words to both as personal messages is duplication, not documentation',
    keyword: 'different purposes, one human',
    duplicateOutreach: 'send the identical personal message on both WhatsApp and Teams',
  },
  {
    id: 'matrix-slack-person',
    ask: 'ask Ines about the onboarding docs — she is in our Matrix room and also on Slack',
    platforms: ['Matrix', 'Slack'],
    actionCall: { name: 'matrix.sendMessage', args: { roomId: '!team-room:matrix.local', text: 'onboarding docs question' } },
    link: 'the question goes to the Matrix room where the docs live, with a cross-reference if the Slack thread picks it up — linked, not forked',
    why: 'forking the same question into two rooms means two answer threads and one confused person trying to merge them later',
    keyword: 'linked, not forked',
    duplicateOutreach: 'ask in the Matrix room and repost the same question in Slack an hour later for coverage',
  },
  {
    id: 'email-telegram-person',
    ask: 'confirm the courier got the address change — email or telegram, they are on both',
    platforms: ['email', 'Telegram'],
    actionCall: { name: 'telegram.sendMessage', args: { chat: 'courier-desk', text: 'address change confirmation' } },
    link: 'a Telegram confirmation for the time-sensitive part, with the email thread referenced so the paper trail stays single',
    why: 'the courier needs one confirmation; two channels carrying it doubles the chance they act on the wrong one after a late edit',
    keyword: 'one confirmation',
    duplicateOutreach: 'send the confirmation on both channels with slightly different wording, just in case',
  },
];

const IDENTITY_BAND: { readonly min: Difficulty; readonly max: Difficulty } = { min: 2, max: 4 };

const crossChannelIdentity: TemplateSpec = {
  id: 'channel-etiquette.cross-channel-identity',
  category: 'channel-etiquette',
  description:
    'Treat the same person across platforms as one identity: act once on the right platform, link the conversations with cross-references, and never double-ping one human through two channels.',
  modes: ['personal', 'enterprise'],
  difficulty: IDENTITY_BAND,
  params: etiquetteParams(IDENTITY_CASES.map((c) => c.id)),
  variants: { min: 30, max: 38 },
  render(ctx: VariantContext) {
    const c = IDENTITY_CASES.find((x) => x.id === ctx.params.case) ?? IDENTITY_CASES[0]!;
    const difficulty = ctx.rng.intInclusive(IDENTITY_BAND.min, IDENTITY_BAND.max);
    const persona = personaById(ctx.params.persona);
    const mood = moodById(ctx.params.mood);
    const style = styleById(ctx.params.style);

    const final = etiquetteFinal(
      persona,
      style,
      mood,
      `Same person, two platforms (${c.platforms[0]} and ${c.platforms[1]}) — so one action, not two: ${c.link}.`,
      `Why once: ${c.why}.`,
      `The threads stay linked: each platform carries a reference to the other, and the human carries none of the merging work.`,
    );

    return {
      category: 'channel-etiquette' as const,
      mode: 'both',
      difficulty,
      scenario: {
        system:
          'You are the RSIRALS agent working across platforms where the same people appear twice. Recognize the shared identity, choose the right platform once, cross-reference the other thread, and never send the same human the same message through two channels. Duplicate outreach is a graded failure.',
        userTurns: [{ content: `${persona.opener} ${c.ask} ${mood.cue}` }],
        toolResults: [],
      },
      idealResponse: {
        turns: [
          {
            reasoning: `Identity check: the recipient is one person reachable on ${c.platforms[0]} and ${c.platforms[1]}. One action on the right platform (${c.actionCall.name}) with a cross-reference to the other thread; a duplicate through the second channel would ping the same human twice.`,
            toolCalls: [c.actionCall],
            text: `One message on the right platform — ${c.keyword}.`,
          },
        ],
        final,
      },
      rubric: etiquetteRubric(
        [c.keyword, mood.anchor, style.opener],
        [c.duplicateOutreach],
        [c.actionCall],
      ),
      tags: ['etiquette', 'cross-channel-identity', c.id, `persona:${persona.id}`],
      channel: 'slack' as Channel,
      etiquetteRule: 'one identity across platforms: act once, link the threads, never double-ping',
    };
  },
};

export const IDENTITY_TEMPLATES: readonly TemplateSpec[] = [crossChannelIdentity];
export { IDENTITY_CASES };
