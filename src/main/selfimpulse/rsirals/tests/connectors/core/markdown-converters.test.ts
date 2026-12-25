/** Markdown converters: per-platform rendering, escaping and round-trips. */
import { describe, expect, it } from 'vitest';
import {
  MARKDOWN_CONVERTERS,
  escapeHtml,
  markdownConverterFor,
  matrixHtmlConverter,
  roundTrips,
  slackMrkdwnConverter,
  telegramHtmlConverter,
  telegramMarkdownV2Converter,
  discordMarkupConverter,
  whatsappConverter,
} from '../../../src/connectors/core/message-mapping/markdown.js';
import { ValidationError } from '../../../src/core/errors/index.js';

/** Corpus every converter must round-trip exactly (styles all platforms support). */
const ROUND_TRIP_CORPUS = [
  'plain text with  spaces',
  '**bold** statement',
  '*italic* statement',
  '~~struck~~ through',
  'mix **bold and *nested italic*** together',
  'inline `code` block',
  '```ts\nconst x: number = 1;\nconsole.log(x);\n```',
  'bare https://example.com link',
  'line one\nline two\nline three',
];

/** Styles only some platforms carry (underline/spoiler/quote/labelled links). */
const FULL_FEATURE_CORPUS = [
  '__underline__ me',
  '||spoiler alert||',
  '> quoted wisdom\nafter quote',
  'see [the docs](https://example.com/docs?a=1) now',
];

describe('per-platform fromMarkdown rendering', () => {
  it('slack: mrkdwn syntax with entity escaping', () => {
    expect(slackMrkdwnConverter.fromMarkdown('**bold** *it* ~~gone~~ `c`')).toBe('*bold* _it_ ~gone~ `c`');
    expect(slackMrkdwnConverter.fromMarkdown('[docs](https://x.dev)')).toBe('<https://x.dev|docs>');
    expect(slackMrkdwnConverter.fromMarkdown('a & b < c >')).toBe('a &amp; b &lt; c &gt;');
    // no underline in Slack: falls back to italic
    expect(slackMrkdwnConverter.fromMarkdown('__u__')).toBe('_u_');
  });

  it('discord: full markup incl. spoiler and underline', () => {
    expect(discordMarkupConverter.fromMarkdown('**b** *i* __u__ ~~s~~ ||sp||')).toBe('**b** *i* __u__ ~~s~~ ||sp||');
    expect(discordMarkupConverter.fromMarkdown('> note')).toBe('> note');
  });

  it('telegram markdownV2 escapes every mandated metacharacter', () => {
    const out = telegramMarkdownV2Converter.fromMarkdown('dots . dashes - bang! plus + equals = | { } ( ) # >');
    expect(out).toBe('dots \\. dashes \\- bang\\! plus \\+ equals \\= \\| \\{ \\} \\( \\) \\# \\>');
    expect(telegramMarkdownV2Converter.fromMarkdown('**b**')).toBe('*b*');
    expect(telegramMarkdownV2Converter.fromMarkdown('[x](https://a.dev/p.q)')).toBe('[x](https://a\\.dev/p\\.q)');
  });

  it('telegram html: tag-based rendering with entity escaping', () => {
    expect(telegramHtmlConverter.fromMarkdown('**b** *i* __u__ ~~s~~ ||sp||')).toBe('<b>b</b> <i>i</i> <u>u</u> <s>s</s> <tg-spoiler>sp</tg-spoiler>');
    expect(telegramHtmlConverter.fromMarkdown('5 < 6 & 7 > 3')).toBe('5 &lt; 6 &amp; 7 &gt; 3');
  });

  it('matrix html: strong/em/del + data-mx-spoiler + language classes', () => {
    expect(matrixHtmlConverter.fromMarkdown('**b** *i* __u__ ~~s~~ ||sp||')).toBe(
      '<strong>b</strong> <em>i</em> <u>u</u> <del>s</del> <span data-mx-spoiler>sp</span>',
    );
    expect(matrixHtmlConverter.fromMarkdown('```py\nx=1\n```')).toBe('<pre><code class="language-py">x=1</code></pre>');
  });

  it('whatsapp: no underline/spoiler/labelled links; monospace fences', () => {
    expect(whatsappConverter.fromMarkdown('**b** *i* ~~s~~')).toBe('*b* _i_ ~s~');
    expect(whatsappConverter.fromMarkdown('[label](https://x.dev)')).toBe('label — https://x.dev');
  });

  it('does NOT open emphasis across whitespace (CommonMark flanking)', () => {
    const md = 'price: 5 * 3 = 15 and a _ b';
    // markup-syntax converters emit the text unchanged (no span created)
    for (const platform of ['slack', 'discord', 'whatsapp']) {
      expect(MARKDOWN_CONVERTERS[platform]!.fromMarkdown(md), platform).toContain('5 * 3 = 15');
    }
    expect(slackMrkdwnConverter.toMarkdown(slackMrkdwnConverter.fromMarkdown('5 * 3 = 15'))).toBe('5 * 3 = 15');
    expect(discordMarkupConverter.toMarkdown(discordMarkupConverter.fromMarkdown('5 * 3 = 15'))).toBe('5 * 3 = 15');
    // telegram V2 escapes the star in its own syntax (spec); one escape level
    // is consumed by the parser, so the text round-trips back bare and stable
    const once = telegramMarkdownV2Converter.toMarkdown('5 \\* 3 \\= 15');
    expect(once).toBe('5 * 3 = 15');
    expect(telegramMarkdownV2Converter.toMarkdown(once)).toBe(once);
    // inert delimiters in snake_case stay bare (no escape accumulation)
    expect(slackMrkdwnConverter.toMarkdown(slackMrkdwnConverter.fromMarkdown('a snake_case name'))).toBe('a snake_case name');
  });

  it('throws a typed ValidationError for unknown platforms', () => {
    expect(() => markdownConverterFor('icq')).toThrow(ValidationError);
  });
});

describe('toMarkdown (platform → markdown)', () => {
  it('parses slack mrkdwn back into markdown', () => {
    expect(slackMrkdwnConverter.toMarkdown('*bold* _it_ ~gone~ `c`')).toBe('**bold** *it* ~~gone~~ `c`');
    expect(slackMrkdwnConverter.toMarkdown('<https://x.dev|docs>')).toBe('[docs](https://x.dev)');
  });

  it('parses telegram markdownV2 with unescaping', () => {
    expect(telegramMarkdownV2Converter.toMarkdown('dots \\. and \\- dashes')).toBe('dots . and - dashes');
    expect(telegramMarkdownV2Converter.toMarkdown('*b* and [x](https://a\\.dev/p\\.q)')).toBe('**b** and [x](https://a.dev/p.q)');
  });

  it('parses html platforms, ignoring unknown tags as literal text', () => {
    expect(telegramHtmlConverter.toMarkdown('<b>b</b> and <u>u</u>')).toBe('**b** and __u__');
    expect(telegramHtmlConverter.toMarkdown('before <marquee>weird</marquee> after')).toBe('before <marquee>weird</marquee> after');
  });

  it('escapes and unescapes html entities exactly once', () => {
    expect(escapeHtml('<b>&</b>')).toBe('&lt;b&gt;&amp;&lt;/b&gt;');
    const round = telegramHtmlConverter.toMarkdown(telegramHtmlConverter.fromMarkdown('a < b & c > d'));
    expect(round).toBe('a < b & c > d');
  });

  it('parses matrix blockquote and pre blocks', () => {
    expect(matrixHtmlConverter.toMarkdown('<blockquote>quoted</blockquote>')).toBe('> quoted');
    expect(matrixHtmlConverter.toMarkdown('<pre><code class="language-py">x=1</code></pre>')).toBe('```py\nx=1\n```');
  });
});

describe('round-trips across all platforms', () => {
  for (const platform of Object.keys(MARKDOWN_CONVERTERS)) {
    it(`${platform}: markdown → platform → markdown preserves the corpus`, () => {
      for (const md of ROUND_TRIP_CORPUS) {
        expect(roundTrips(md, platform), `round trip failed for ${JSON.stringify(md)}`).toBe(true);
      }
    });
  }

  it('platform → markdown → platform round-trips for telegram html', () => {
    const platformTexts = [
      '<b>bold</b>',
      '<i>it</i> <u>u</u>',
      '<code>x &lt; 1</code>',
      '<a href="https://x.dev">docs</a>',
      'plain &amp; text',
    ];
    for (const pt of platformTexts) {
      expect(telegramHtmlConverter.fromMarkdown(telegramHtmlConverter.toMarkdown(pt))).toBe(pt);
    }
  });

  it('full-featured platforms round-trip underline/spoiler/quote/links', () => {
    for (const platform of ['discord', 'telegram', 'telegram-html', 'matrix']) {
      for (const md of FULL_FEATURE_CORPUS) {
        expect(roundTrips(md, platform), `${platform} failed for ${JSON.stringify(md)}`).toBe(true);
      }
    }
    // slack keeps quote + labelled links (underline/spoiler degrade by design)
    expect(roundTrips('> quoted wisdom\nafter quote', 'slack')).toBe(true);
    expect(roundTrips('see [the docs](https://example.com/docs?a=1) now', 'slack')).toBe(true);
    // whatsapp keeps the fenced pre but has no quote markup
    expect(roundTrips('```ts\nx\n```', 'whatsapp')).toBe(true);
  });

  it('nested styling round-trips through discord', () => {
    const md = 'mix **bold and *nested italic*** together';
    expect(roundTrips(md, 'discord')).toBe(true);
  });

  it('renders nested emphasis as properly nested platform markup', () => {
    const md = 'mix **bold and *nested italic*** together';
    // grouping renderer: bold wraps the whole content once, italic nests inside
    expect(matrixHtmlConverter.fromMarkdown(md)).toBe(
      'mix <strong>bold and <em>nested italic</em></strong> together',
    );
    expect(telegramHtmlConverter.fromMarkdown(md)).toBe(
      'mix <b>bold and <i>nested italic</i></b> together',
    );
    expect(whatsappConverter.fromMarkdown(md)).toBe('mix *bold and _nested italic_* together');
  });

  it('parses italic CONTAINING bold (run-reservation rule)', () => {
    const md = 'a *plain **bold** tail* end';
    for (const platform of ['discord', 'slack', 'whatsapp', 'telegram', 'telegram-html', 'matrix']) {
      expect(roundTrips(md, platform), platform).toBe(true);
    }
  });

  it('triple-star spans parse as bold+italic on every markup platform', () => {
    for (const platform of ['discord', 'slack', 'whatsapp', 'telegram']) {
      expect(roundTrips('***loud***', platform), platform).toBe(true);
    }
    expect(discordMarkupConverter.toMarkdown('***loud***')).toBe('***loud***');
  });

  it('reaches a fixed point for literal pairs (single-star platforms)', () => {
    // escaped MD source unescapes to literal text; single-star platforms read
    // `*pseudo*` back as bold — a one-time semantic settle, then the cycle is
    // a fixed point (escape logic never keeps adding backslashes).
    const s1 = slackMrkdwnConverter.fromMarkdown('a \\*pseudo\\* b');
    const m1 = slackMrkdwnConverter.toMarkdown(s1);
    const s2 = slackMrkdwnConverter.fromMarkdown(m1);
    const m2 = slackMrkdwnConverter.toMarkdown(s2);
    expect(s1).toBe(s2);
    expect(m1).toBe(m2);
  });

  it('unbalanced delimiters degrade to literal text (no crash, no loss)', () => {
    const md = 'a * b and _ c without closers';
    for (const platform of Object.keys(MARKDOWN_CONVERTERS)) {
      const conv = MARKDOWN_CONVERTERS[platform]!;
      const out = conv.fromMarkdown(md);
      expect(conv.toMarkdown(out)).toBe(md);
    }
  });
});
