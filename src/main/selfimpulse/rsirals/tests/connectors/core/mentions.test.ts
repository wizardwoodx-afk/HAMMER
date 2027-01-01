/** Mention resolution: per-platform extraction, rendering, broadcast/channel
 * mentions and the bidirectional markdown mapping. */
import { describe, expect, it } from 'vitest';
import {
  MENTION_STRATEGIES,
  discordMentionStrategy,
  extractMentions,
  matrixMentionStrategy,
  mentionStrategyFor,
  mentionsToMarkdown,
  renderMentions,
  slackMentionStrategy,
  telegramMentionStrategy,
  unresolvableMentions,
  whatsappMentionStrategy,
} from '../../../src/connectors/core/message-mapping/mentions.js';
import type { NormalizedMention } from '../../../src/connectors/core/schemas/message.js';
import { ConnectorError } from '../../../src/connectors/core/errors/index.js';

function user(platformUserId: string, username: string): NormalizedMention {
  return { platformUserId, username, displayName: null, broadcast: false, channelId: null };
}

describe('slack mention strategy', () => {
  it('extracts users, broadcast and channel mentions with labels', () => {
    const found = slackMentionStrategy.extract('hi <@U1> and <@U2|bob> in <#C9|general> plus <!here> and <!everyone>');
    expect(found).toHaveLength(5);
    expect(found[0]).toMatchObject({ raw: '<@U1>', platformUserId: 'U1', username: null, broadcast: null });
    expect(found[1]).toMatchObject({ raw: '<@U2|bob>', platformUserId: 'U2', username: 'bob' });
    expect(found[2]).toMatchObject({ raw: '<#C9|general>', channelId: 'C9', channelName: 'general' });
    expect(found[3]).toMatchObject({ raw: '<!here>', broadcast: 'here' });
    expect(found[4]).toMatchObject({ raw: '<!everyone>', broadcast: 'everyone' });
    // indices point at the raw text
    expect('hi <@U1> and'.indexOf(found[0]!.raw)).toBe(found[0]!.index);
  });

  it('renders users, broadcast and channels in slack markup', () => {
    expect(slackMentionStrategy.renderUser({ platformUserId: 'U1', username: null })).toBe('<@U1>');
    expect(slackMentionStrategy.renderUser({ platformUserId: 'U1', username: 'alice' })).toBe('<@U1|alice>');
    expect(slackMentionStrategy.renderBroadcast('here')).toBe('<!here>');
    expect(slackMentionStrategy.renderBroadcast('channel')).toBe('<!channel>');
    expect(slackMentionStrategy.renderBroadcast('everyone')).toBe('<!everyone>');
    expect(slackMentionStrategy.renderChannel('C9', 'general')).toBe('<#C9|general>');
    expect(slackMentionStrategy.renderChannel('C9', null)).toBe('<#C9>');
  });
});

describe('discord mention strategy', () => {
  it('extracts snowflake users, decorated users, channels and broadcasts', () => {
    const found = discordMentionStrategy.extract('<@123> <@!456> <#789> ping @everyone and @here');
    expect(found).toHaveLength(5);
    expect(found[0]).toMatchObject({ platformUserId: '123', raw: '<@123>' });
    expect(found[1]).toMatchObject({ platformUserId: '456', raw: '<@!456>' });
    expect(found[2]).toMatchObject({ channelId: '789', raw: '<#789>' });
    expect(found[3]).toMatchObject({ broadcast: 'everyone', raw: '@everyone' });
    expect(found[4]).toMatchObject({ broadcast: 'here', raw: '@here' });
  });

  it('maps channel-broadcast to @here (discord has no @channel)', () => {
    expect(discordMentionStrategy.renderBroadcast('channel')).toBe('@here');
    expect(discordMentionStrategy.renderBroadcast('everyone')).toBe('@everyone');
    expect(discordMentionStrategy.renderChannel('789')).toBe('<#789>');
  });

  it('ignores non-mention @ words', () => {
    expect(discordMentionStrategy.extract('@iamtricks @123notasnowflake')).toHaveLength(0);
  });
});

describe('telegram / whatsapp / matrix strategies', () => {
  it('telegram extracts @handles but not emails or @-prefixed symbols', () => {
    const found = telegramMentionStrategy.extract('yo @alice send mail to bob@example.com and ping @charly_x');
    expect(found.map((f) => f.username)).toEqual(['alice', 'charly_x']);
    expect(found.every((f) => f.platformUserId === null)).toBe(true);
    // handle rules: 4-32 chars, starts with a letter
    expect(telegramMentionStrategy.extract('@a @1234 @toolonghandle123456789012345678901234')).toHaveLength(0);
  });

  it('whatsapp extracts phone-number mentions', () => {
    const found = whatsappMentionStrategy.extract('call @+15551234567 now and @+441234567890 later');
    expect(found.map((f) => f.platformUserId)).toEqual(['+15551234567', '+441234567890']);
    expect(whatsappMentionStrategy.extract('@15551234567')).toHaveLength(0); // missing +
    expect(whatsappMentionStrategy.renderUser({ platformUserId: '+15551234567', username: null })).toBe('@+15551234567');
  });

  it('matrix extracts @user:server.tld pills', () => {
    const found = matrixMentionStrategy.extract('hey @alice:matrix.org and @bob.dev:chat.example.co.uk');
    expect(found.map((f) => f.platformUserId)).toEqual(['@alice:matrix.org', '@bob.dev:chat.example.co.uk']);
    expect(found[0]).toMatchObject({ username: 'alice' });
    expect(matrixMentionStrategy.renderBroadcast('here')).toBe('@room');
  });
});

describe('strategy registry', () => {
  it('exposes all five platforms and throws on unknown', () => {
    expect(Object.keys(MENTION_STRATEGIES).sort()).toEqual(['discord', 'matrix', 'slack', 'telegram', 'whatsapp']);
    expect(mentionStrategyFor('slack')).toBe(slackMentionStrategy);
    expect(() => mentionStrategyFor('icq')).toThrow(ConnectorError);
  });
});

describe('renderMentions (outbound markdown → platform markup)', () => {
  it('replaces @handles with platform user mentions, longest handle first', () => {
    const md = 'cc @ali and @alice about @bob';
    const out = renderMentions(md, [user('U1', 'ali'), user('U2', 'alice'), user('U3', 'bob')], slackMentionStrategy);
    // slack renders the label when the mention carries a username
    expect(out).toBe('cc <@U1|ali> and <@U2|alice> about <@U3|bob>');
  });

  it('leaves mentions without a platform id as plain text', () => {
    const partial: NormalizedMention = { ...user('', 'ghost'), platformUserId: '' };
    const out = renderMentions('ping @ghost', [partial], slackMentionStrategy);
    expect(out).toBe('ping @ghost');
  });

  it('renders broadcast mentions in platform markup', () => {
    const broadcast: NormalizedMention = {
      platformUserId: 'broadcast:here',
      username: null,
      displayName: null,
      broadcast: true,
      channelId: null,
    };
    expect(renderMentions('attention @here and @channel!', [broadcast], slackMentionStrategy)).toBe('attention <!here> and <!channel>!');
    expect(renderMentions('attention @here!', [broadcast], discordMentionStrategy)).toBe('attention @here!');
    expect(renderMentions('attention @here!', [broadcast], matrixMentionStrategy)).toBe('attention @room!');
  });

  it('renders #channel references via the channel map', () => {
    const out = renderMentions('see #general', [], slackMentionStrategy, {
      channels: new Map([['general', 'C9']]),
    });
    expect(out).toBe('see <#C9|general>');
  });
});

describe('extractMentions / mentionsToMarkdown (inbound)', () => {
  it('normalizes platform user mentions and dedupes repeated ids', () => {
    const mentions = extractMentions('<@U1> again <@U1|alice> and <@U2>', slackMentionStrategy);
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatchObject({ platformUserId: 'U1', username: null });
  });

  it('resolves handle-only mentions through the caller resolver (telegram)', () => {
    const mentions = extractMentions('@alice hi', telegramMentionStrategy, (u) =>
      u === 'alice' ? 'U77' : null,
    );
    expect(mentions).toEqual([user('U77', 'alice')]);
    // unresolvable handles are dropped (they carry no platform identity)
    expect(extractMentions('@stranger', telegramMentionStrategy, () => null)).toHaveLength(0);
  });

  it('normalizes broadcast and channel mentions into structured entries', () => {
    const mentions = extractMentions('<!channel> and <#C9|general>', slackMentionStrategy);
    expect(mentions).toHaveLength(2);
    expect(mentions[0]).toMatchObject({ broadcast: true, platformUserId: 'broadcast:channel' });
    expect(mentions[1]).toMatchObject({ channelId: 'C9', username: 'general' });
  });

  it('mentionsToMarkdown rewrites platform markup into uniform @handle text', () => {
    const { text, mentions } = mentionsToMarkdown('<@U1|alice> see <#C9|general>', slackMentionStrategy);
    expect(text).toBe('@alice see #general');
    expect(mentions.map((m) => m.platformUserId)).toEqual(['U1', 'C9']);
  });

  it('uses the platform id as the handle when no display name is known', () => {
    const { text } = mentionsToMarkdown('<@U1>', slackMentionStrategy);
    expect(text).toBe('@U1');
  });
});

describe('unresolvableMentions', () => {
  it('returns mentions lacking a platform user id', () => {
    const mentions = [user('U1', 'a'), user('', 'b'), { ...user('broadcast:here', ''), broadcast: true }];
    expect(unresolvableMentions(mentions)).toEqual([user('', 'b')]);
  });
});

describe('round-trip render → extract', () => {
  it('slack: rendered mentions re-extract to the same ids', () => {
    const broadcast: NormalizedMention = {
      platformUserId: 'broadcast:here',
      username: null,
      displayName: null,
      broadcast: true,
      channelId: null,
    };
    const md = 'hey @alice and @bob and @here';
    const rendered = renderMentions(md, [user('U1', 'alice'), user('U2', 'bob'), broadcast], slackMentionStrategy);
    expect(rendered).toBe('hey <@U1|alice> and <@U2|bob> and <!here>');
    const mentions = extractMentions(rendered, slackMentionStrategy);
    expect(mentions.map((m) => m.platformUserId)).toEqual(['U1', 'U2', 'broadcast:here']);
    const { text } = mentionsToMarkdown(rendered, slackMentionStrategy);
    expect(text).toBe('hey @alice and @bob and @here');
  });

  it('whatsapp: phone mentions survive the cycle', () => {
    const rendered = renderMentions('call @alice', [user('+15551234567', 'alice')], whatsappMentionStrategy);
    expect(rendered).toBe('call @+15551234567');
    const { text, mentions } = mentionsToMarkdown(rendered, whatsappMentionStrategy);
    expect(text).toBe('call @+15551234567');
    expect(mentions[0]!.platformUserId).toBe('+15551234567');
  });

  it('matrix: user pills survive the cycle', () => {
    const rendered = renderMentions('hi @alice', [user('@alice:matrix.org', 'alice')], matrixMentionStrategy);
    // full matrix ids render as the pill itself
    expect(rendered).toBe('hi @alice:matrix.org');
    const mentions = extractMentions(rendered, matrixMentionStrategy);
    expect(mentions[0]!.platformUserId).toBe('@alice:matrix.org');
    const { text } = mentionsToMarkdown(rendered, matrixMentionStrategy);
    expect(text).toBe('hi @alice');
  });
});
