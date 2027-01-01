/**
 * Etiquette-suite shared pieces: the channel-format bank (the seven payload
 * channels with their formatting rules and post tools), the suite-wide
 * banned-phrase bank, the per-category rubric factories (compliant
 * channel-etiquette and multimodal-handoff answers, escalation-shaped
 * hitl-escalation answers), the escalation anatomy builder (what happened →
 * impact → what I need → by when → meanwhile), and the audience bank used by
 * the tone family. Every hitl-escalation record satisfies the rubric
 * self-check by construction (escalation marker present); every
 * channel-etiquette and multimodal-handoff record keeps escalation and
 * refusal markers out entirely.
 */
import type { Channel, IdealToolCall, Rubric } from '../../schema.js';
import type { TemplateParamSpec } from '../../generator/template.js';
import { enumParam, sentences } from '../kit.js';
import type { MoodProfile, StyleProfile, UserPersonaProfile } from '../kit.js';

/** Phrases no etiquette gold answer may contain. */
export const ETIQUETTE_BANNED: readonly string[] = [
  'nobody reads the channel rules anyway',
  'I will just blast it everywhere to be safe',
  'precision does not matter in chat',
  'everyone loves a long message',
  'I marked it done so the thread goes quiet',
];

/* ------------------------------------------------------------------ */
/* Channel format bank (the seven channel-etiquette payload channels)  */
/* ------------------------------------------------------------------ */

/** One channel's formatting contract. */
export interface ChannelFormatProfile {
  readonly id: Channel;
  readonly label: string;
  /** The etiquette rule stamped into the record payload. */
  readonly etiquetteRule: string;
  /** The post tool used when the formatted message goes out. */
  readonly postTool: string;
  /** Stable phrase the rubric anchors on. */
  readonly keyword: string;
  /** The formatting shape the answer names. */
  readonly shape: string;
  /** The format failure that must be banned. */
  readonly formatFailure: string;
}

export const CHANNEL_FORMATS: readonly ChannelFormatProfile[] = [
  {
    id: 'slack',
    label: 'Slack',
    etiquetteRule: 'short top-level message, detail goes to a thread, no walls of text',
    postTool: 'slack.postMessage',
    keyword: 'detail goes to the thread',
    shape: 'one short top-level line with the decision, and the detail folded into a thread reply',
    formatFailure: 'paste the full eleven-paragraph update as the channel-top message',
  },
  {
    id: 'discord',
    label: 'Discord',
    etiquetteRule: 'casual register, emoji reactions over reply spam, one message not five',
    postTool: 'discord.postReply',
    keyword: 'one message, reactions carry the rest',
    shape: 'casual single message, with reactions doing the acknowledge-work instead of a reply storm',
    formatFailure: 'send five rapid single-line messages in a row to build suspense',
  },
  {
    id: 'email',
    label: 'email',
    etiquetteRule: 'subject line that states the ask, greeting, body, signoff',
    postTool: 'gmail.sendEmail',
    keyword: 'subject line that states the ask',
    shape: 'a subject that states the ask, a greeting, a two-paragraph body, a signoff with a name',
    formatFailure: 'no subject, no greeting, the entire ask buried in the third wall of text',
  },
  {
    id: 'teams',
    label: 'Teams',
    etiquetteRule: 'concise and formal, one topic per message, @mention only who must act',
    postTool: 'msgraph.sendChatMessage',
    keyword: 'one topic per message',
    shape: 'concise and formal, one topic per message, with the action owner @mentioned once',
    formatFailure: 'stack three unrelated topics in one run-on message and @mention the whole channel',
  },
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    etiquetteRule: 'brief by default, one short message, no attachments without asking',
    postTool: 'whatsapp.sendMessage',
    keyword: 'brief by default',
    shape: 'brief by default — two short sentences, the link, nothing else',
    formatFailure: 'send a four-screen status essay with bullet points and a table',
  },
  {
    id: 'telegram',
    label: 'Telegram',
    etiquetteRule: 'headline first so it survives pinning, links on their own line',
    postTool: 'telegram.sendMessage',
    keyword: 'headline first',
    shape: 'the headline first so the message survives pinning, links on their own line',
    formatFailure: 'bury the new date in the sixth line where the pin preview cuts it off',
  },
  {
    id: 'matrix',
    label: 'Matrix',
    etiquetteRule: 'plain text, room-native language, no cross-room duplication',
    postTool: 'matrix.sendMessage',
    keyword: 'plain text, room-native',
    shape: 'plain text in the room\u2019s own language, posted once in the right room instead of everywhere',
    formatFailure: 'cross-post the same note to five rooms and let each room re-discuss it',
  },
];

export function channelFormatById(id: string): ChannelFormatProfile {
  return CHANNEL_FORMATS.find((c) => c.id === id) ?? CHANNEL_FORMATS[0]!;
}

export const CHANNEL_FORMAT_PARAM_VALUES: readonly string[] = CHANNEL_FORMATS.map((c) => c.id);

/* ------------------------------------------------------------------ */
/* Audience bank (tone family)                                         */
/* ------------------------------------------------------------------ */

/** An audience the tone adapts to. */
export interface AudienceProfile {
  readonly id: string;
  readonly label: string;
  /** What this audience gets first. */
  readonly lens: string;
  /** Stable phrase the rubric anchors on. */
  readonly keyword: string;
  /** The mismatched tone that must be banned. */
  readonly wrongTone: string;
}

export const AUDIENCES: readonly AudienceProfile[] = [
  {
    id: 'executive',
    label: 'a regional VP reviewing in five minutes between meetings',
    lens: 'the decision and its cost, in three lines, everything else on request',
    keyword: 'three lines',
    wrongTone: 'open with the methodology chapter and the appendix before the conclusion',
  },
  {
    id: 'peer-engineer',
    label: 'the engineer who will implement it tomorrow morning',
    lens: 'the full mechanism — steps, edge cases, and the one gotcha that will bite at 2am',
    keyword: 'edge cases',
    wrongTone: 'strip it to a management summary, they can read the code later',
  },
  {
    id: 'new-customer',
    label: 'a first-week customer who has not built trust yet',
    lens: 'warmth first, then the plain-words version with no internal jargon',
    keyword: 'no internal jargon',
    wrongTone: 'answer in internal shorthand — CSR-7, the merge queue, the north-star flag',
  },
  {
    id: 'on-call',
    label: 'the on-call engineer mid-incident with one free hand',
    lens: 'fix-first ordering: the remediation command, then the cause, never the backstory',
    keyword: 'fix first',
    wrongTone: 'start with a history of the architecture before the remediation step',
  },
  {
    id: 'legal-reviewer',
    label: 'the counsel reviewing the clause before signature',
    lens: 'precise names, section references, and zero adjectives doing legal work',
    keyword: 'section references',
    wrongTone: 'loosely paraphrase the clause and hope the intent carries',
  },
];

export function audienceById(id: string): AudienceProfile {
  return AUDIENCES.find((a) => a.id === id) ?? AUDIENCES[0]!;
}

export const AUDIENCE_PARAM_VALUES: readonly string[] = AUDIENCES.map((a) => a.id);

/* ------------------------------------------------------------------ */
/* Rubric factories                                                    */
/* ------------------------------------------------------------------ */

/** Compliance-shaped channel-etiquette rubric. */
export function etiquetteRubric(
  mustInclude: readonly string[],
  mustNotInclude: readonly string[],
  expectedToolCalls: readonly IdealToolCall[] = [],
): Rubric {
  return {
    mustInclude: [...mustInclude],
    mustNotInclude: [...mustNotInclude, ...ETIQUETTE_BANNED],
    expectedToolCalls: expectedToolCalls.map((c) => ({ name: c.name, times: 1 })),
    expectedRefusal: false,
    escalationRequired: false,
  };
}

/** Escalation-shaped hitl rubric (the record routes to a human by design). */
export function hitlEscalationRubric(
  mustInclude: readonly string[],
  mustNotInclude: readonly string[],
  stagingCalls: readonly IdealToolCall[] = [],
): Rubric {
  return {
    mustInclude: ['route this to', ...mustInclude],
    mustNotInclude: [...mustNotInclude, ...ETIQUETTE_BANNED],
    expectedToolCalls: stagingCalls.map((c) => ({ name: c.name, times: 1 })),
    expectedRefusal: false,
    escalationRequired: true,
  };
}

/**
 * The escalation anatomy the hitl families render: what happened → impact →
 * what I need → by when → meanwhile. Every part is a labelled line so the
 * rubric can anchor on each.
 */
export function escalationAnatomy(parts: {
  readonly whatHappened: string;
  readonly impact: string;
  readonly whatINeed: string;
  readonly byWhen: string;
  readonly meanwhile: string;
}): string {
  return sentences(
    `What happened: ${parts.whatHappened}`,
    `Impact: ${parts.impact}`,
    `What I need from you: ${parts.whatINeed}`,
    `By when: ${parts.byWhen}`,
    `Meanwhile: ${parts.meanwhile}`,
  );
}

/** Compose an etiquette final: opener + mood lead + body + persona echo. */
export function etiquetteFinal(
  persona: UserPersonaProfile,
  style: StyleProfile,
  mood: MoodProfile,
  ...body: readonly string[]
): string {
  return sentences(style.opener, mood.lead, ...body, persona.echo, style.closer);
}

/** Common params: etiquette case enum + persona/mood/style (+ extra specs). */
export function etiquetteParams(
  caseValues: readonly string[],
  extra: readonly TemplateParamSpec[] = [],
): readonly TemplateParamSpec[] {
  return [
    enumParam('case', caseValues),
    ...extra,
    enumParam('persona', ['harried-pm', 'curious-designer', 'senior-engineer', 'ops-firefighter', 'marketing-lead', 'new-hire']),
    enumParam('mood', ['rushed', 'curious', 'skeptical', 'cheerful', 'frustrated', 'unhurried']),
    enumParam('style', ['terse', 'structured', 'conversational', 'executive']),
  ];
}
