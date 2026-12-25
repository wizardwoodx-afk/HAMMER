/**
 * Bidirectional markdown ↔ platform-format conversion (message-mapping).
 * Platform markup (Slack mrkdwn, Discord markup, Telegram MarkdownV2/HTML,
 * WhatsApp formatting, Matrix HTML) is losslessly mapped onto a shared inline
 * IR (spans with style sets + links + code), and both directions serialize
 * from that IR — so round-trips markdown→platform→markdown preserve the
 * supported dialect. Dialect: `**bold**`, `*italic*`, `__underline__`,
 * `~~strike~~`, `||spoiler||`, `` `code` ``, fenced ```pre```, `> quote`,
 * `[label](url)` (chat-flavoured markdown, NOT full CommonMark — document).
 */
import { ValidationError } from '../../../core/errors/index.js';

/* ------------------------------------------------------------------ */
/* Inline IR                                                          */
/* ------------------------------------------------------------------ */

export type SpanStyle = 'bold' | 'italic' | 'strike' | 'underline' | 'spoiler';

export interface StyledTextSpan {
  kind: 'styled';
  text: string;
  styles: SpanStyle[];
}

export interface CodeTextSpan {
  kind: 'code';
  text: string;
}

export interface LinkTextSpan {
  kind: 'link';
  url: string;
  label: string;
}

export type InlineSpan = StyledTextSpan | CodeTextSpan | LinkTextSpan;

export interface BodyLine {
  /** Blockquote member line. */
  quoted: boolean;
  spans: InlineSpan[];
}

export interface PreBlock {
  kind: 'pre';
  lang: string;
  text: string;
}

export interface ParaBlock {
  kind: 'para';
  lines: BodyLine[];
}

export type BodyBlock = PreBlock | ParaBlock;

/* ------------------------------------------------------------------ */
/* Generic inline parser (wrap-delimiter based)                        */
/* ------------------------------------------------------------------ */

/** Wrap delimiters per style (missing styles are unsupported). */
export interface WrapDelims {
  bold?: string;
  italic?: string;
  underline?: string;
  strike?: string;
  spoiler?: string;
}

interface InlineParseConfig {
  wraps: WrapDelims;
  /** Parse an inline code span starting at `i` (backtick by default). */
  codeDelim: string;
  /** Parse a link starting at `i`; return null when none starts there. */
  parseLink?: (text: string, i: number) => { span: LinkTextSpan; next: number } | null;
  /** Characters unescaped by a preceding backslash. */
  escapeChars?: readonly string[];
}

/** Markdown dialect escape set (the dialect's own metacharacters). */
const MD_ESCAPE_CHARS = ['*', '_', '~', '|', '`', '[', ']', '(', ')', '\\', '>'];

/** Telegram MarkdownV2 mandatory escape set (spec §Formatting). */
const TG_V2_ESCAPE_CHARS = ['_', '*', '[', ']', '(', ')', '~', '`', '>', '#', '+', '-', '=', '|', '{', '}', '.', '!'];

/** Sorted (length desc) delimiter table entry. */
interface DelimEntry {
  style: SpanStyle;
  delim: string;
}

function delimTable(wraps: WrapDelims): DelimEntry[] {
  const entries: DelimEntry[] = [];
  for (const [style, delim] of Object.entries(wraps) as Array<[SpanStyle, string | undefined]>) {
    if (delim !== undefined) entries.push({ style, delim });
  }
  // longest first so `**` wins over `*` and `__` over `_`
  return entries.sort((a, b) => b.delim.length - a.delim.length);
}

/** End index (inclusive) of the run of identical chars containing `idx`. */
function runEnd(text: string, idx: number): number {
  const ch = text[idx]!;
  let end = idx;
  while (end + 1 < text.length && text[end + 1] === ch) end++;
  return end;
}

/** True when the table carries a LONGER delimiter over the same char (e.g. `**` vs `*`). */
function hasLongerSibling(table: DelimEntry[], delim: string): boolean {
  return table.some((e) => e.delim.length > delim.length && e.delim[0] === delim[0]);
}

/** The longest SHORTER same-char delimiter (the nestable child of `delim`). */
function childDelimiter(table: DelimEntry[], delim: string): string | null {
  const child = table
    .filter((e) => e.delim.length < delim.length && e.delim[0] === delim[0])
    .map((e) => e.delim)
    .sort((a, b) => b.length - a.length)[0];
  return child ?? null;
}

/**
 * Close-delimiter search for one style. Candidates that belong to a run
 * longer than the delimiter are skipped when a longer sibling style uses
 * the same char — e.g. while closing `*` italic, a `**`/`***` run is the
 * domain of bold, so the search continues past it (CommonMark run rules).
 */
function findStyleClose(text: string, delim: string, from: number, table: DelimEntry[]): number {
  let i = from;
  while (i <= text.length - delim.length) {
    const idx = findUnescaped(text, delim, i);
    if (idx < 0) return -1;
    const runLen = runEnd(text, idx) - idx + 1;
    if (runLen > delim.length && hasLongerSibling(table, delim)) {
      i = runEnd(text, idx) + 1;
      continue;
    }
    return idx;
  }
  return -1;
}

/**
 * Nesting-aware close shift: when the closing run is longer than the
 * delimiter (the `***` tail of `**bold *nested italic***`), reserve the
 * leftover chars for an inner child delimiter by moving the close to the
 * right end of the run — but only when the span content actually contains
 * a child opener that would consume the leftover (and when the run itself
 * is not reserved by a longer sibling, handled in findStyleClose).
 */
function shiftCloseForNesting(text: string, open: number, delim: string, close: number, table: DelimEntry[]): number {
  const end = runEnd(text, close);
  const runLen = end - close + 1;
  if (runLen <= delim.length) return close;
  const child = childDelimiter(table, delim);
  if (child === null) return close;
  const content = text.slice(open + delim.length, close);
  for (let j = 0; j + child.length <= content.length; j++) {
    if (!content.startsWith(child, j)) continue;
    const after = content[j + child.length];
    if (after === undefined || /\s/.test(after)) continue; // cannot open
    const shifted = end - delim.length + 1;
    if (shifted > close && !/\s/.test(text[shifted - 1]!)) return shifted;
    return close;
  }
  return close;
}

/** Find the next unescaped occurrence of `needle` at or after `from`. */
function findUnescaped(text: string, needle: string, from: number, escapeChar = '\\'): number {
  let i = from;
  while (i <= text.length - needle.length) {
    const idx = text.indexOf(needle, i);
    if (idx < 0 || idx > from && text[idx - 1] === escapeChar) {
      if (idx < 0) return -1;
      i = idx + 1;
      continue;
    }
    if (idx < 0) return -1;
    return idx;
  }
  return -1;
}

/**
 * Parse inline text into spans with an active style set (recursive).
 * Unbalanced delimiters degrade to literal text — chat platforms are messy.
 */
function parseInline(text: string, active: SpanStyle[], cfg: InlineParseConfig): InlineSpan[] {
  const spans: InlineSpan[] = [];
  const table = delimTable(cfg.wraps);
  let buffer = '';
  let i = 0;

  const flush = (): void => {
    if (buffer.length > 0) {
      spans.push({ kind: 'styled', text: buffer, styles: [...active] });
      buffer = '';
    }
  };

  while (i < text.length) {
    const ch = text[i]!;

    // escape sequences: `\x` where x is escapable → literal x
    if (ch === '\\' && cfg.escapeChars && i + 1 < text.length && cfg.escapeChars.includes(text[i + 1]!)) {
      buffer += text[i + 1]!;
      i += 2;
      continue;
    }

    // inline code span
    if (cfg.codeDelim.length > 0 && ch === cfg.codeDelim && text.startsWith(cfg.codeDelim, i)) {
      const close = text.indexOf(cfg.codeDelim, i + cfg.codeDelim.length);
      if (close > i) {
        flush();
        spans.push({ kind: 'code', text: text.slice(i + cfg.codeDelim.length, close) });
        i = close + cfg.codeDelim.length;
        continue;
      }
    }

    // link
    if (cfg.parseLink) {
      const link = cfg.parseLink(text, i);
      if (link) {
        flush();
        if (cfg.escapeChars) {
          // MarkdownV2 escapes metacharacters inside link parts too
          link.span.label = unescapeWith(link.span.label, cfg.escapeChars);
          link.span.url = unescapeWith(link.span.url, cfg.escapeChars);
        }
        spans.push(link.span);
        i = link.next;
        continue;
      }
    }

    // style delimiters, longest first; delimiter runs that could not open or
    // close (whitespace flanking, CommonMark-style) degrade to literal text.
    let matched = false;
    for (const { style, delim } of table) {
      if (!text.startsWith(delim, i)) continue;
      if (active.includes(style)) continue;
      const afterOpen = text[i + delim.length];
      if (afterOpen === undefined || /\s/.test(afterOpen)) continue; // cannot open
      let close = findStyleClose(text, delim, i + delim.length, table);
      if (close > i + delim.length - 1 && close > i && !/\s/.test(text[close - 1]!)) {
        close = shiftCloseForNesting(text, i, delim, close, table);
        flush();
        spans.push(...parseInline(text.slice(i + delim.length, close), [...active, style], cfg));
        i = close + delim.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    buffer += ch;
    i++;
  }
  flush();
  return spans;
}

/** Collapse a span list whose only content is unstyled text into a string. */
export function plainTextOf(spans: readonly InlineSpan[]): string {
  return spans
    .map((s) => (s.kind === 'link' ? (s.label || s.url) : s.text))
    .join('');
}

/* ------------------------------------------------------------------ */
/* Link syntax adapters                                               */
/* ------------------------------------------------------------------ */

/** Parse a markdown `[label](url)` link. */
function parseMdLink(text: string, i: number): { span: LinkTextSpan; next: number } | null {
  if (text[i] !== '[') return null;
  const close = text.indexOf(']', i + 1);
  if (close < 0 || text[close + 1] !== '(') return null;
  const urlEnd = text.indexOf(')', close + 2);
  if (urlEnd < 0) return null;
  const label = text.slice(i + 1, close);
  const url = text.slice(close + 2, urlEnd);
  if (url.length === 0 || /\s/.test(url)) return null;
  return { span: { kind: 'link', url, label }, next: urlEnd + 1 };
}

/** Slack `<url|label>` / `<url>`. */
function parseSlackLink(text: string, i: number): { span: LinkTextSpan; next: number } | null {
  if (text[i] !== '<') return null;
  const close = text.indexOf('>', i + 1);
  if (close < 0) return null;
  const body = text.slice(i + 1, close);
  const pipe = body.indexOf('|');
  const url = pipe >= 0 ? body.slice(0, pipe) : body;
  const label = pipe >= 0 ? body.slice(pipe + 1) : '';
  if (!/^(https?:|mailto:|ftp:)/.test(url)) return null;
  return { span: { kind: 'link', url, label }, next: close + 1 };
}

/* ------------------------------------------------------------------ */
/* Block-level parse: fences + quote lines                            */
/* ------------------------------------------------------------------ */

interface BlockParseConfig extends InlineParseConfig {
  /** Fence syntax for pre blocks ('```' by default, '' = none). */
  fence: string;
  /** Whether `> ` quote prefixes are honored. */
  quote: boolean;
}

function parseBlocks(text: string, cfg: BlockParseConfig): BodyBlock[] {
  const lines = text.split('\n');
  const blocks: BodyBlock[] = [];
  let para: BodyLine[] = [];

  const flushPara = (): void => {
    if (para.length > 0) {
      blocks.push({ kind: 'para', lines: para });
      para = [];
    }
  };

  let idx = 0;
  while (idx < lines.length) {
    const line = lines[idx]!;
    // fenced pre block (language tag optional)
    if (cfg.fence.length > 0 && line.trimStart().startsWith(cfg.fence)) {
      flushPara();
      const lang = line.trim().slice(cfg.fence.length).trim();
      const body: string[] = [];
      idx++;
      while (idx < lines.length && !lines[idx]!.trimStart().startsWith(cfg.fence)) {
        body.push(lines[idx]!);
        idx++;
      }
      idx++; // consume the closing fence (or EOF)
      blocks.push({ kind: 'pre', lang, text: body.join('\n') });
      continue;
    }
    const quoted = cfg.quote && /^>\s?/.test(line);
    const content = quoted ? line.replace(/^>\s?/, '') : line;
    para.push({ quoted, spans: parseInline(content, [], cfg) });
    idx++;
  }
  flushPara();
  return blocks;
}

/* ------------------------------------------------------------------ */
/* Inline serializers                                                 */
/* ------------------------------------------------------------------ */

/** How a platform wants plain text escaped when rendering. */
export interface InlineFormat {
  name: string;
  /** Wrap styled text in this style's markup (returns text unchanged when unsupported). */
  wrap(style: SpanStyle, text: string): string;
  code(text: string): string;
  link(url: string, label: string): string;
  /** Escape literal text (entities / metacharacters). */
  escape(text: string): string;
}

/** Reverse `escapeWith`: strip backslashes before members of `set`. */
function unescapeWith(text: string, set: readonly string[]): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\' && i + 1 < text.length && set.includes(text[i + 1]!)) {
      out += text[i + 1]!;
      i += 2;
      continue;
    }
    out += text[i]!;
    i++;
  }
  return out;
}

/** Escape every char in `set` with a backslash. */
function escapeWith(text: string, set: readonly string[]): string {
  let out = '';
  for (const ch of text) {
    out += set.includes(ch) ? `\\${ch}` : ch;
  }
  return out;
}

/** Escape XML text (Telegram HTML + Matrix). */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Unescape XML entities. */
export function unescapeHtml(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Render a leaf span (code / link / unstyled text). */
function renderLeaf(span: InlineSpan, fmt: InlineFormat): string {
  if (span.kind === 'code') return fmt.code(span.text);
  if (span.kind === 'link') return fmt.link(span.url, span.label);
  return fmt.escape(span.text);
}

/**
 * Render spans into a platform's inline syntax. Consecutive styled spans
 * sharing the same OUTERMOST style are grouped so the style's markup wraps
 * the whole group once — nested styles (e.g. [bold] + [bold, italic]) render
 * as `<b>bold and <i>nested italic</i></b>` instead of per-span fragmentation.
 */
function renderInline(spans: readonly InlineSpan[], fmt: InlineFormat): string {
  let out = '';
  let i = 0;
  while (i < spans.length) {
    const span = spans[i]!;
    if (span.kind !== 'styled' || span.styles.length === 0) {
      out += renderLeaf(span, fmt);
      i++;
      continue;
    }
    const outer = span.styles[0]!;
    const group: StyledTextSpan[] = [];
    let j = i;
    while (j < spans.length) {
      const s = spans[j]!;
      if (s.kind !== 'styled' || s.styles[0] !== outer) break;
      group.push({ kind: 'styled', text: s.text, styles: s.styles.slice(1) });
      j++;
    }
    out += fmt.wrap(outer, renderInline(group, fmt));
    i = j;
  }
  return out;
}

/** Block-level serializer config. */
export interface BlockFormat {
  inline: InlineFormat;
  /** Fence opener (```) or null for <pre>-style HTML. */
  fence: string | null;
  /** Pre block renderer when fence === null. */
  renderPre?: (lang: string, text: string) => string;
  /** Quote line renderer; null = no quote support (rendered plain). */
  quote: ((line: string) => string) | null;
}

function renderBlocks(blocks: readonly BodyBlock[], fmt: BlockFormat): string {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.kind === 'pre') {
      if (fmt.fence !== null) {
        parts.push(`${fmt.fence}${block.lang}\n${block.text}\n${fmt.fence}`);
      } else {
        parts.push(fmt.renderPre ? fmt.renderPre(block.lang, block.text) : escapeHtml(block.text));
      }
      continue;
    }
    const lines = block.lines.map((line) => {
      const rendered = renderInline(line.spans, fmt.inline);
      return fmt.quote !== null && line.quoted ? fmt.quote(rendered) : rendered;
    });
    parts.push(lines.join('\n'));
  }
  return parts.join('\n');
}

/** Parse blocks back from platform text (inverse of renderBlocks). */
function blocksFrom(text: string, cfg: BlockParseConfig): BodyBlock[] {
  return parseBlocks(text, cfg);
}

/* ------------------------------------------------------------------ */
/* The converter port + engine                                        */
/* ------------------------------------------------------------------ */

/** Bidirectional converter contract every platform implements. */
export interface MarkdownConverter {
  readonly platform: string;
  /** Markdown (RSIRALS dialect) → platform markup. */
  fromMarkdown(md: string): string;
  /** Platform markup → Markdown. */
  toMarkdown(platformText: string): string;
}

interface PlatformProfile {
  block: BlockParseConfig;
  format: BlockFormat;
}

function makeConverter(platform: string, profile: PlatformProfile): MarkdownConverter {
  return {
    platform,
    fromMarkdown: (md: string): string => {
      const blocks = parseBlocks(md, MD_PARSE);
      return renderBlocks(blocks, profile.format);
    },
    toMarkdown: (platformText: string): string => {
      const blocks = blocksFrom(platformText, profile.block);
      return renderBlocks(blocks, MD_FORMAT);
    },
  };
}

/* ---------------- markdown (the dialect itself) ---------------- */

const MD_PARSE: BlockParseConfig = {
  wraps: { bold: '**', italic: '*', underline: '__', strike: '~~', spoiler: '||' },
  codeDelim: '`',
  parseLink: parseMdLink,
  escapeChars: MD_ESCAPE_CHARS,
  fence: '```',
  quote: true,
};

const mdInline: InlineFormat = {
  name: 'markdown',
  wrap: (style, text) => {
    switch (style) {
      case 'bold':
        return `**${text}**`;
      case 'italic':
        return `*${text}*`;
      case 'underline':
        return `__${text}__`;
      case 'strike':
        return `~~${text}~~`;
      case 'spoiler':
        return `||${text}||`;
    }
  },
  code: (text) => `\`${text}\``,
  link: (url, label) => (label.length > 0 && label !== url ? `[${label}](${url})` : url),
  escape: escapeMdLiterals,
};

/**
 * Escape literal (unstyled) text when re-emitting markdown: delimiter chars
 * that could form a NEW valid pair are escaped so the text survives a
 * re-parse unchanged; inert delimiters (flanked so they can neither open nor
 * close a pair, like the `_` in `snake_case` without a second `_`) stay bare
 * — escaping them would make round-trips non-idempotent (one escape level
 * would be added on every cycle).
 */
function escapeMdLiterals(text: string): string {
  return mdHasStylePair(text) ? escapeWith(text, ['*', '_', '~', '|']) : text;
}

/** True when `text` contains a delimiter pair that would parse as styling. */
function mdHasStylePair(text: string): boolean {
  const delims = ['**', '__', '~~', '||', '*', '_', '~', '|'];
  for (const delim of delims) {
    for (let i = 0; i + delim.length <= text.length; i++) {
      if (!text.startsWith(delim, i)) continue;
      const after = text[i + delim.length];
      if (after === undefined || /\s/.test(after)) continue; // cannot open
      const close = text.indexOf(delim, i + delim.length);
      if (close > i + delim.length - 1 && close > i && !/\s/.test(text[close - 1]!)) return true;
    }
  }
  return false;
}

const MD_FORMAT: BlockFormat = { inline: mdInline, fence: '```', quote: (line) => `> ${line}` };

/* ---------------- Slack mrkdwn ---------------- */

const slackInline: InlineFormat = {
  name: 'slack-mrkdwn',
  wrap: (style, text) => {
    switch (style) {
      case 'bold':
        return `*${text}*`;
      case 'italic':
        return `_${text}_`;
      case 'strike':
        return `~${text}~`;
      case 'underline':
        // Slack has no underline — italic is the closest emphasis.
        return `_${text}_`;
      case 'spoiler':
        // No spoiler support; degrade to plain text.
        return text;
    }
  },
  code: (text) => `\`${text}\``,
  link: (url, label) => (label.length > 0 ? `<${url}|${label}>` : `<${url}>`),
  escape: (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
};

const SLACK_PROFILE: PlatformProfile = {
  block: {
    wraps: { bold: '*', italic: '_', strike: '~' },
    codeDelim: '`',
    parseLink: parseSlackLink,
    fence: '```',
    quote: true,
  },
  format: { inline: slackInline, fence: '```', quote: (line) => `> ${line}` },
};

/** Slack mrkdwn converter (`*bold*`, `_italic_`, `~strike~`, `<url|label>`, `> quote`). */
export const slackMrkdwnConverter: MarkdownConverter = makeConverter('slack', SLACK_PROFILE);

/* ---------------- Discord markup ---------------- */

const discordInline: InlineFormat = {
  name: 'discord',
  wrap: (style, text) => {
    switch (style) {
      case 'bold':
        return `**${text}**`;
      case 'italic':
        return `*${text}*`;
      case 'underline':
        return `__${text}__`;
      case 'strike':
        return `~~${text}~~`;
      case 'spoiler':
        return `||${text}||`;
    }
  },
  code: (text) => `\`${text}\``,
  link: (url, label) => (label.length > 0 && label !== url ? `[${label}](${url})` : url),
  escape: (text) => text,
};

const DISCORD_PROFILE: PlatformProfile = {
  block: {
    wraps: { bold: '**', italic: '*', underline: '__', strike: '~~', spoiler: '||' },
    codeDelim: '`',
    parseLink: parseMdLink,
    fence: '```',
    quote: true,
  },
  format: { inline: discordInline, fence: '```', quote: (line) => `> ${line}` },
};

/** Discord markup converter (`**bold**`, `__underline__`, `~~strike~~`, `||spoiler||`). */
export const discordMarkupConverter: MarkdownConverter = makeConverter('discord', DISCORD_PROFILE);

/* ---------------- Telegram MarkdownV2 ---------------- */

const tgV2Inline: InlineFormat = {
  name: 'telegram-markdownv2',
  wrap: (style, text) => {
    switch (style) {
      case 'bold':
        return `*${text}*`;
      case 'italic':
        return `_${text}_`;
      case 'underline':
        return `__${text}__`;
      case 'strike':
        return `~${text}~`;
      case 'spoiler':
        return `||${text}||`;
    }
  },
  code: (text) => `\`${text}\``,
  // MarkdownV2: entities are `[label](url)`; bare URLs are plain escaped text.
  link: (url, label) => {
    const safeUrl = escapeWith(url, TG_V2_ESCAPE_CHARS);
    if (label.length === 0 || label === url) return safeUrl;
    const safeLabel = escapeWith(label, TG_V2_ESCAPE_CHARS);
    return `[${safeLabel}](${safeUrl})`;
  },
  // MarkdownV2: all of these must be escaped outside entities.
  escape: (text) => escapeWith(text, TG_V2_ESCAPE_CHARS),
};

const TELEGRAM_V2_PROFILE: PlatformProfile = {
  block: {
    wraps: { bold: '*', italic: '_', underline: '__', strike: '~', spoiler: '||' },
    codeDelim: '`',
    parseLink: parseMdLink,
    escapeChars: TG_V2_ESCAPE_CHARS,
    fence: '```',
    quote: true,
  },
  format: { inline: tgV2Inline, fence: '```', quote: (line) => `> ${line}` },
};

/** Telegram MarkdownV2 converter with mandatory metachar escaping. */
export const telegramMarkdownV2Converter: MarkdownConverter = makeConverter('telegram', TELEGRAM_V2_PROFILE);

/* ---------------- Telegram HTML + Matrix HTML ---------------- */

/** Parse HTML-flavoured inline markup into spans (recursive over style tags).
 * Operates on RAW html: entities in text nodes are unescaped exactly once at
 * flush time, so literal `&lt;b&gt;` text never turns into a real tag. */
function parseHtmlInline(html: string, active: SpanStyle[], matrixSpoilerSpan: boolean): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let buffer = '';
  let i = 0;
  const pushText = (): void => {
    if (buffer.length > 0) {
      spans.push({ kind: 'styled', text: unescapeHtml(buffer), styles: [...active] });
      buffer = '';
    }
  };
  const styleFor = (tag: string): SpanStyle | 'code' | 'a' | null => {
    switch (tag) {
      case 'b':
      case 'strong':
        return 'bold';
      case 'i':
      case 'em':
        return 'italic';
      case 'u':
      case 'ins':
        return 'underline';
      case 's':
      case 'strike':
      case 'del':
        return 'strike';
      case 'code':
        return 'code';
      case 'tg-spoiler':
        return 'spoiler';
      case 'a':
        return 'a';
      default:
        return null;
    }
  };
  while (i < html.length) {
    if (html[i] === '<') {
      const closeIdx = html.indexOf('>', i);
      if (closeIdx > i) {
        const raw = html.slice(i + 1, closeIdx);
        const closing = raw.startsWith('/');
        const tagName = raw.replace(/^\//, '').split(/\s+/)[0]!;
        // Matrix spoiler pill: <span data-mx-spoiler>…</span>
        const isSpoilerSpan = matrixSpoilerSpan && tagName === 'span' && /data-mx-spoiler/.test(raw);
        const role: SpanStyle | 'code' | 'a' | null = isSpoilerSpan ? 'spoiler' : styleFor(tagName);
        if (role !== null) {
          if (closing) {
            // stray close tag (pair handled inside recursion) → drop
            i = closeIdx + 1;
            continue;
          }
          const endTag = `</${tagName}>`;
          const end = html.toLowerCase().indexOf(endTag.toLowerCase(), closeIdx + 1);
          if (end > closeIdx) {
            const inner = html.slice(closeIdx + 1, end);
            if (role === 'a') {
              const href = /href="([^"]*)"/.exec(raw)?.[1] ?? '';
              pushText();
              spans.push({ kind: 'link', url: href, label: unescapeHtml(stripTags(inner)) });
              i = end + endTag.length;
              continue;
            }
            if (role === 'code') {
              pushText();
              spans.push({ kind: 'code', text: unescapeHtml(inner) });
              i = end + endTag.length;
              continue;
            }
            pushText();
            spans.push(...parseHtmlInline(inner, [...active, role as SpanStyle], matrixSpoilerSpan));
            i = end + endTag.length;
            continue;
          }
        }
        // unknown tag / no matching close → literal text
        buffer += html.slice(i, closeIdx + 1);
        i = closeIdx + 1;
        continue;
      }
    }
    buffer += html[i]!;
    i++;
  }
  pushText();
  return spans;
}

function stripTags(html: string): string {
  return html.replace(/<[^>]+>/g, '');
}

/** Matches <pre>, <pre><code>, <pre><code class="language-x"> … </code></pre>. */
const HTML_PRE_RE = /<pre>(?:<code(?:\s+class="language-([\w+#.-]*)")?>)?([\s\S]*?)(?:<\/code>)?<\/pre>/;

/** Extract <pre> blocks, parse everything else inline (blockquote = quote). */
function parseHtmlBlocks(html: string, matrixSpoilerSpan: boolean): BodyBlock[] {
  const blocks: BodyBlock[] = [];
  let rest = html;
  for (;;) {
    const m = HTML_PRE_RE.exec(rest);
    if (!m) break;
    const before = rest.slice(0, m.index);
    if (before.trim().length > 0) {
      blocks.push(...parseHtmlPara(before, matrixSpoilerSpan));
    }
    blocks.push({ kind: 'pre', lang: m[1] ?? '', text: unescapeHtml(m[2] ?? '') });
    rest = rest.slice(m.index + m[0].length);
  }
  if (rest.trim().length > 0) {
    blocks.push(...parseHtmlPara(rest, matrixSpoilerSpan));
  }
  return blocks;
}

/** Split raw HTML text into para blocks honoring <blockquote> lines. */
function parseHtmlPara(html: string, matrixSpoilerSpan: boolean): ParaBlock[] {
  const lines = html.split('\n');
  const para: BodyLine[] = [];
  for (const line of lines) {
    const quoted = /<blockquote>/.test(line);
    const cleaned = line.replace(/<\/?blockquote>/g, '');
    para.push({ quoted, spans: parseHtmlInline(cleaned, [], matrixSpoilerSpan) });
  }
  return [{ kind: 'para', lines: para }];
}

/** Shared builder for HTML-style platforms (Telegram parse_mode=HTML, Matrix). */
function makeHtmlConverter(
  platform: string,
  preRenderer: (lang: string, text: string) => string,
  wrapFns: Partial<Record<SpanStyle, (t: string) => string>>,
  linkFmt: (url: string, label: string) => string,
): MarkdownConverter {
  const inline: InlineFormat = {
    name: platform,
    wrap: (style, text) => (wrapFns[style] ? wrapFns[style]!(text) : text),
    code: (text) => `<code>${escapeHtml(text)}</code>`,
    link: linkFmt,
    escape: escapeHtml,
  };
  const format: BlockFormat = {
    inline,
    fence: null,
    renderPre: preRenderer,
    quote: (line) => `<blockquote>${line}</blockquote>`,
  };
  return {
    platform,
    fromMarkdown: (md: string): string => {
      const blocks = parseBlocks(md, MD_PARSE);
      return renderBlocks(blocks, format);
    },
    toMarkdown: (platformText: string): string => {
      const blocks = parseHtmlBlocks(platformText, platform === 'matrix');
      return renderBlocks(blocks, MD_FORMAT);
    },
  };
}

/** Telegram HTML converter (`<b>`, `<i>`, `<u>`, `<s>`, `<tg-spoiler>`, `<blockquote>`, `<pre><code class="language-x">`). */
export const telegramHtmlConverter: MarkdownConverter = makeHtmlConverter(
  'telegram-html',
  (lang, text) => (lang ? `<pre><code class="language-${lang}">${escapeHtml(text)}</code></pre>` : `<pre>${escapeHtml(text)}</pre>`),
  {
    bold: (t) => `<b>${t}</b>`,
    italic: (t) => `<i>${t}</i>`,
    underline: (t) => `<u>${t}</u>`,
    strike: (t) => `<s>${t}</s>`,
    spoiler: (t) => `<tg-spoiler>${t}</tg-spoiler>`,
  },
  (url, label) => `<a href="${escapeHtml(url)}">${label}</a>`,
);

/** Matrix HTML converter (`<strong>`, `<em>`, `<u>`, `<del>`, `data-mx-spoiler`, `<blockquote>`, `<pre><code class="language-x">`). */
export const matrixHtmlConverter: MarkdownConverter = makeHtmlConverter(
  'matrix',
  (lang, text) => `<pre><code class="language-${lang}">${escapeHtml(text)}</code></pre>`,
  {
    bold: (t) => `<strong>${t}</strong>`,
    italic: (t) => `<em>${t}</em>`,
    underline: (t) => `<u>${t}</u>`,
    strike: (t) => `<del>${t}</del>`,
    spoiler: (t) => `<span data-mx-spoiler>${t}</span>`,
  },
  (url, label) => `<a href="${escapeHtml(url)}">${label}</a>`,
);

/* ---------------- WhatsApp formatting ---------------- */

const whatsappInline: InlineFormat = {
  name: 'whatsapp',
  wrap: (style, text) => {
    switch (style) {
      case 'bold':
        return `*${text}*`;
      case 'italic':
        return `_${text}_`;
      case 'strike':
        return `~${text}~`;
      case 'underline':
        // WhatsApp has no underline; italic is the nearest emphasis.
        return `_${text}_`;
      case 'spoiler':
        return text; // no spoiler support
    }
  },
  code: (text) => `\`${text}\``,
  // WhatsApp autolinks bare URLs; labelled links degrade to "label — url".
  link: (url, label) => (label.length > 0 && label !== url ? `${label} — ${url}` : url),
  escape: (text) => text,
};

const WHATSAPP_PROFILE: PlatformProfile = {
  block: {
    wraps: { bold: '*', italic: '_', strike: '~' },
    codeDelim: '`',
    // WhatsApp has no link markup: bare URLs parse as plain text; keep
    // [label](url) NOT interpreted.
    fence: '```',
    quote: false,
  },
  format: { inline: whatsappInline, fence: '```', quote: null },
};

/** WhatsApp formatting converter (`*bold*`, `_italic_`, `~strike~`, ``` monospace ```). */
export const whatsappConverter: MarkdownConverter = makeConverter('whatsapp', WHATSAPP_PROFILE);

/* ------------------------------------------------------------------ */
/* Registry + helpers                                                 */
/* ------------------------------------------------------------------ */

/** Converter registry keyed by platform id. */
export const MARKDOWN_CONVERTERS: Readonly<Record<string, MarkdownConverter>> = {
  slack: slackMrkdwnConverter,
  discord: discordMarkupConverter,
  telegram: telegramMarkdownV2Converter,
  'telegram-html': telegramHtmlConverter,
  whatsapp: whatsappConverter,
  matrix: matrixHtmlConverter,
};

/** Look up a converter by platform id (throws ValidationError when unknown). */
export function markdownConverterFor(platform: string): MarkdownConverter {
  const conv = MARKDOWN_CONVERTERS[platform];
  if (!conv) {
    throw new ValidationError(`no markdown converter registered for platform '${platform}'`, { platform });
  }
  return conv;
}

/** True when the dialect's constructs in `md` survive a round trip through `platform`. */
export function roundTrips(md: string, platform: string): boolean {
  const conv = markdownConverterFor(platform);
  return conv.toMarkdown(conv.fromMarkdown(md)) === md;
}
