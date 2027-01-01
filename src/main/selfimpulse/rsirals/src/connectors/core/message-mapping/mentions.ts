/**
 * Mention resolution (message-mapping): bidirectional mapping between
 * normalized `@username` mentions in markdown text and platform mention
 * markup (`<@U123>` Slack, `<@snowflake>` Discord, `@handle` Telegram /
 * WhatsApp, `@user:server` Matrix), plus broadcast (`@channel` / `@here` /
 * `@everyone`) and channel (`#general`) handling.
 */
import type { NormalizedMention } from '../schemas/message.js';
import { ConnectorError } from '../errors/index.js';

/** Broadcast mention kinds. */
export type BroadcastKind = 'here' | 'channel' | 'everyone';

/** A raw mention occurrence extracted from platform text. */
export interface ExtractedMention {
  platform: string;
  /** Verbatim source text (e.g. '<@U123>'). */
  raw: string;
  /** Character index of `raw` in the source text. */
  index: number;
  /** Platform user id when a user mention. */
  platformUserId: string | null;
  /** @handle when the platform uses handles (Telegram/WhatsApp/Matrix). */
  username: string | null;
  /** Broadcast target when a broadcast mention. */
  broadcast: BroadcastKind | null;
  /** Channel id when a channel mention. */
  channelId: string | null;
  /** Channel name (when the syntax carries one, e.g. Slack `<#C1|general>`). */
  channelName: string | null;
}

/** Per-platform mention syntax strategy. */
export interface MentionStrategy {
  platform: string;
  /** Render a user mention in platform markup. */
  renderUser(m: { platformUserId: string; username: string | null }): string;
  /** Render a broadcast mention. */
  renderBroadcast(kind: BroadcastKind): string;
  /** Render a channel mention in platform markup (name optional — Slack labels only). */
  renderChannel(channelId: string, name?: string | null): string;
  /** Extract every mention occurrence from platform text. */
  extract(text: string): ExtractedMention[];
}

/* ------------------------------------------------------------------ */
/* Per-platform strategies                                            */
/* ------------------------------------------------------------------ */

/** Slack: `<@U123>`, `<@U123|name>`, `<!here>`, `<!channel>`, `<!everyone>`, `<#C123|name>`. */
export const slackMentionStrategy: MentionStrategy = {
  platform: 'slack',
  renderUser: (m) => (m.username ? `<@${m.platformUserId}|${m.username}>` : `<@${m.platformUserId}>`),
  renderBroadcast: (kind) => `<!${kind === 'everyone' ? 'everyone' : kind}>`,
  renderChannel: (id, name) => (name ? `<#${id}|${name}>` : `<#${id}>`),
  extract(text) {
    const out: ExtractedMention[] = [];
    const re = /<(@|!|#)([A-Za-z0-9]+)(?:\|([^>]*))?>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const kind = m[1]!;
      const id = m[2]!;
      const label = m[3] ?? null;
      if (kind === '@') {
        out.push({ platform: 'slack', raw: m[0], index: m.index, platformUserId: id, username: label, broadcast: null, channelId: null, channelName: null });
      } else if (kind === '!') {
        if (id === 'here' || id === 'channel' || id === 'everyone') {
          out.push({ platform: 'slack', raw: m[0], index: m.index, platformUserId: null, username: null, broadcast: id, channelId: null, channelName: null });
        }
      } else {
        out.push({ platform: 'slack', raw: m[0], index: m.index, platformUserId: null, username: null, broadcast: null, channelId: id, channelName: label });
      }
    }
    return out;
  },
};

/** Discord: `<@snowflake>`, `<@!snowflake>`, `@everyone`, `@here`, `<#channelId>`. */
export const discordMentionStrategy: MentionStrategy = {
  platform: 'discord',
  renderUser: (m) => `<@${m.platformUserId}>`,
  renderBroadcast: (kind) => `@${kind === 'channel' ? 'here' : kind === 'here' ? 'here' : 'everyone'}`,
  renderChannel: (id) => `<#${id}>`,
  extract(text) {
    const out: ExtractedMention[] = [];
    const re = /<@!?(\d+)>|<#(\d+)>|@(everyone|here)\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      if (m[1] !== undefined) {
        out.push({ platform: 'discord', raw: m[0], index: m.index, platformUserId: m[1]!, username: null, broadcast: null, channelId: null, channelName: null });
      } else if (m[2] !== undefined) {
        out.push({ platform: 'discord', raw: m[0], index: m.index, platformUserId: null, username: null, broadcast: null, channelId: m[2]!, channelName: null });
      } else {
        out.push({ platform: 'discord', raw: m[0], index: m.index, platformUserId: null, username: null, broadcast: m[3] as BroadcastKind, channelId: null, channelName: null });
      }
    }
    return out;
  },
};

/** Telegram: plain `@handle` (entities carry ids; text carries handles). */
export const telegramMentionStrategy: MentionStrategy = {
  platform: 'telegram',
  renderUser: (m) => `@${m.username ?? m.platformUserId}`,
  renderBroadcast: () => '', // Telegram has no broadcast mentions
  renderChannel: (id, name) => `@${name ?? id}`,
  extract(text) {
    const out: ExtractedMention[] = [];
    const re = /(^|[^\w@])@([A-Za-z][A-Za-z0-9_]{3,31})\b/g;
    let m: RegExpExecArray | null;
    let offset = 0;
    let rest = text;
    while ((m = re.exec(rest)) !== null) {
      const at = m.index + m[1]!.length; // index of the '@'
      out.push({
        platform: 'telegram',
        raw: `@${m[2]!}`,
        index: offset + at,
        platformUserId: null,
        username: m[2]!,
        broadcast: null,
        channelId: null,
        channelName: null,
      });
      // avoid overlapping matches on the same text
      rest = rest.slice(m.index + m[0].length);
      offset += m.index + m[0].length;
      re.lastIndex = 0;
    }
    return out;
  },
};

/** WhatsApp: `@+phonenumber` mentions. */
export const whatsappMentionStrategy: MentionStrategy = {
  platform: 'whatsapp',
  renderUser: (m) => `@${m.platformUserId}`,
  renderBroadcast: () => '',
  renderChannel: (id) => `@${id}`,
  extract(text) {
    const out: ExtractedMention[] = [];
    const re = /(^|\s)@(\+\d{6,18})\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push({
        platform: 'whatsapp',
        raw: `@${m[2]!}`,
        index: m.index + m[1]!.length,
        platformUserId: m[2]!,
        username: null,
        broadcast: null,
        channelId: null,
        channelName: null,
      });
    }
    return out;
  },
};

/** Matrix: `@user:server` pills (plain-text form). */
export const matrixMentionStrategy: MentionStrategy = {
  platform: 'matrix',
  // when the platform id is already a full matrix user id, the pill IS the id
  renderUser: (m) => (/^@[^:@\s]+:[^\s]+$/.test(m.platformUserId) ? m.platformUserId : `@${m.username ?? m.platformUserId}`),
  renderBroadcast: () => '@room',
  renderChannel: (id) => `#${id}`,
  extract(text) {
    const out: ExtractedMention[] = [];
    const re = /(^|[\s>])@([A-Za-z0-9._=-]+):([A-Za-z0-9.-]+(?:\.[A-Za-z0-9.-]+)+)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      out.push({
        platform: 'matrix',
        raw: `@${m[2]!}:${m[3]!}`,
        index: m.index + m[1]!.length,
        platformUserId: `@${m[2]!}:${m[3]!}`,
        username: m[2]!,
        broadcast: null,
        channelId: null,
        channelName: null,
      });
    }
    return out;
  },
};

/** Strategy registry. */
export const MENTION_STRATEGIES: Readonly<Record<string, MentionStrategy>> = {
  slack: slackMentionStrategy,
  discord: discordMentionStrategy,
  telegram: telegramMentionStrategy,
  whatsapp: whatsappMentionStrategy,
  matrix: matrixMentionStrategy,
};

/** Look up a strategy (throws on unknown platform). */
export function mentionStrategyFor(platform: string): MentionStrategy {
  const s = MENTION_STRATEGIES[platform];
  if (!s) {
    throw new ConnectorError(
      `no mention strategy for platform '${platform}'`,
      'CONNECTOR_VALIDATION',
      platform,
    );
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* Bidirectional mapping                                              */
/* ------------------------------------------------------------------ */

/**
 * Outbound: replace `@username` (or `@displayName`) tokens in markdown text
 * with platform mention markup for the mentions whose platformUserId is set.
 * Mentions without a platform id stay as plain text. Channel mentions use
 * `#name` when a channelId is provided in `channels`.
 */
export function renderMentions(
  markdownText: string,
  mentions: readonly NormalizedMention[],
  strategy: MentionStrategy,
  opts: { channels?: ReadonlyMap<string, string> } = {},
): string {
  let out = markdownText;
  // longest handles first so @alice is not mangled by @ali
  const sorted = [...mentions].sort((a, b) => handleOf(b).length - handleOf(a).length);
  for (const mention of sorted) {
    if (mention.broadcast) {
      // Broadcast mentions: replace every @here/@channel/@everyone token with
      // the platform's broadcast markup.
      for (const kind of ['here', 'channel', 'everyone'] as const) {
        out = out.split(`@${kind}`).join(strategy.renderBroadcast(kind));
      }
      continue;
    }
    const handle = handleOf(mention);
    if (handle.length === 0 || !mention.platformUserId) continue;
    out = out.split(`@${handle}`).join(strategy.renderUser(mention));
  }
  for (const [channelName, channelId] of opts.channels ?? []) {
    out = out.split(`#${channelName}`).join(strategy.renderChannel(channelId, channelName));
  }
  return out;
}

function handleOf(m: NormalizedMention): string {
  return m.username ?? m.displayName ?? '';
}

/**
 * Inbound: extract platform mentions and normalize them. `resolve` enriches
 * handle-only mentions (Telegram/Matrix) with platform user ids when the
 * caller's resolver supports it (optional — pure sync mapping otherwise).
 */
export function extractMentions(
  platformText: string,
  strategy: MentionStrategy,
  resolve?: (username: string) => string | null,
): NormalizedMention[] {
  const seen = new Map<string, NormalizedMention>();
  for (const found of strategy.extract(platformText)) {
    if (found.broadcast) {
      const key = `bc:${found.broadcast}`;
      seen.set(key, {
        platformUserId: `broadcast:${found.broadcast}`,
        username: null,
        displayName: null,
        broadcast: true,
        channelId: null,
      });
      continue;
    }
    if (found.channelId !== null) {
      const key = `ch:${found.channelId}`;
      if (!seen.has(key)) {
        seen.set(key, {
          platformUserId: found.channelId,
          username: found.channelName,
          displayName: found.channelName,
          broadcast: false,
          channelId: found.channelId,
        });
      }
      continue;
    }
    const id = found.platformUserId ?? (found.username && resolve ? resolve(found.username) : null);
    if (id === null) continue;
    const key = `u:${id}`;
    if (!seen.has(key)) {
      seen.set(key, {
        platformUserId: id,
        username: found.username,
        displayName: null,
        broadcast: false,
        channelId: null,
      });
    }
  }
  return [...seen.values()];
}

/**
 * Inbound text normalization: replace platform mention markup with the
 * canonical `@username` (or `@<id>` when no handle is known) so the agent
 * sees uniform text; the structured mentions travel on the envelope.
 */
export function mentionsToMarkdown(
  platformText: string,
  strategy: MentionStrategy,
  opts: { displayName?: (platformUserId: string) => string | null } = {},
): { text: string; mentions: NormalizedMention[] } {
  const mentions = extractMentions(platformText, strategy);
  let text = platformText;
  for (const found of strategy.extract(platformText)) {
    if (found.broadcast) {
      text = text.split(found.raw).join(`@${found.broadcast}`);
      continue;
    }
    if (found.channelId !== null) {
      const name = found.channelName ?? found.channelId;
      text = text.split(found.raw).join(`#${name}`);
      continue;
    }
    if (found.platformUserId === null) continue;
    const handle = found.username ?? opts.displayName?.(found.platformUserId) ?? found.platformUserId;
    text = text.split(found.raw).join(`@${handle}`);
  }
  return { text, mentions };
}

/**
 * Check whether every mention in an outbound message is resolvable (all
 * platform user ids present). Returns the unresolvable handles.
 */
export function unresolvableMentions(mentions: readonly NormalizedMention[]): NormalizedMention[] {
  return mentions.filter((m) => !m.broadcast && m.platformUserId.length === 0);
}
