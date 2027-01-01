/**
 * Notion rich text ↔ markdown conversion through the core message-mapping
 * inline IR (InlineSpan): markdown inline syntax (`**bold**`, `*italic*`,
 * `~~strike~~`, `__underline__`, `` `code` ``, `[label](url)`) maps onto
 * Notion's rich-text annotation objects and back, preserving plain text
 * exactly. Block-level structure is handled by the Notion block mapper
 * (mappers.ts), this file only handles inline runs.
 */
import type { InlineSpan, SpanStyle } from '../../core/message-mapping/markdown.js';
import { plainTextOf } from '../../core/message-mapping/markdown.js';

/** Notion rich text annotations (API v1 shape). */
export interface NotionAnnotations {
  bold: boolean;
  italic: boolean;
  strikethrough: boolean;
  underline: boolean;
  code: boolean;
  color: string;
}

/** One Notion rich text element (text variant only + mention passthrough). */
export interface NotionRichText {
  type: 'text' | 'mention' | 'equation';
  text?: { content: string; link?: { url: string } | null };
  mention?: Record<string, unknown>;
  equation?: { expression: string };
  annotations?: Partial<NotionAnnotations>;
  plainText?: string;
  href?: string | null;
}

/** Notion's default annotation block. */
export function defaultAnnotations(): NotionAnnotations {
  return { bold: false, italic: false, strikethrough: false, underline: false, code: false, color: 'default' };
}

/* ------------------------------------------------------------------ */
/* markdown → Notion rich text                                         */
/* ------------------------------------------------------------------ */

/**
 * Parse markdown inline syntax into the core InlineSpan IR. Handles nested
 * emphasis by scanning outer-first; unbalanced markers degrade to literals.
 */
export function parseMarkdownInline(md: string): InlineSpan[] {
  const spans: InlineSpan[] = [];
  let i = 0;
  const pushStyled = (styles: SpanStyle[], text: string): void => {
    if (text.length > 0) spans.push({ kind: 'styled', text, styles });
  };
  while (i < md.length) {
    const rest = md.slice(i);
    // code first (highest precedence, no nesting inside)
    const code = /^`([^`\n]+)`/.exec(rest);
    if (code !== null) {
      spans.push({ kind: 'code', text: code[1]! });
      i += code[0].length;
      continue;
    }
    // link [label](url)
    const link = /^\[([^\]\n]*)\]\(([^)\s]+)\)/.exec(rest);
    if (link !== null) {
      spans.push({ kind: 'link', url: link[2]!, label: link[1]! });
      i += link[0].length;
      continue;
    }
    // emphasis pairs: longest marker first
    const pair: Array<{ marker: string; style: SpanStyle }> = [
      { marker: '**', style: 'bold' },
      { marker: '__', style: 'underline' },
      { marker: '~~', style: 'strike' },
      { marker: '*', style: 'italic' },
    ];
    let matched = false;
    for (const { marker, style } of pair) {
      if (!rest.startsWith(marker)) continue;
      const closing = md.indexOf(marker, i + marker.length);
      if (closing === -1) continue;
      const inner = md.slice(i + marker.length, closing);
      if (inner.length === 0) continue;
      // nested content: recursively parse, prepend the outer style
      const nested = parseMarkdownInline(inner).map((span) => {
        if (span.kind === 'styled') return { ...span, styles: [style, ...span.styles] } satisfies InlineSpan;
        return span;
      });
      spans.push(...nested);
      i = closing + marker.length;
      matched = true;
      break;
    }
    if (matched) continue;
    // literal run until the next special character
    let next = i + 1;
    while (next < md.length && !'`*~_['.includes(md[next]!)) next++;
    const literal = md.slice(i, next);
    if (literal.length > 0) {
      pushStyled([], literal);
      i += literal.length;
    }
  }
  return spans;
}

/** Convert markdown inline syntax into a Notion rich text array. */
export function markdownToNotionRichText(md: string): NotionRichText[] {
  if (md.length === 0) return [];
  const spans = parseMarkdownInline(md);
  const out: NotionRichText[] = [];
  for (const span of spans) {
    if (span.kind === 'code') {
      out.push({
        type: 'text',
        text: { content: span.text },
        annotations: { ...defaultAnnotations(), code: true },
        plainText: span.text,
        href: null,
      });
    } else if (span.kind === 'link') {
      out.push({
        type: 'text',
        text: { content: span.label, link: { url: span.url } },
        annotations: defaultAnnotations(),
        plainText: span.label,
        href: span.url,
      });
    } else {
      const a = defaultAnnotations();
      for (const style of span.styles) {
        if (style === 'bold') a.bold = true;
        else if (style === 'italic') a.italic = true;
        else if (style === 'strike') a.strikethrough = true;
        else if (style === 'underline') a.underline = true;
        // 'spoiler' has no Notion annotation — degrades to plain
      }
      out.push({ type: 'text', text: { content: span.text }, annotations: a, plainText: span.text, href: null });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Notion rich text → markdown                                         */
/* ------------------------------------------------------------------ */

/** Convert a Notion rich text array back into markdown inline syntax. */
export function notionRichTextToMarkdown(richText: readonly NotionRichText[]): string {
  const spans = notionRichTextToSpans(richText);
  return renderSpansMarkdown(spans);
}

/** Notion rich text → core InlineSpan IR. */
export function notionRichTextToSpans(richText: readonly NotionRichText[]): InlineSpan[] {
  const out: InlineSpan[] = [];
  for (const rt of richText) {
    if (rt.type === 'equation' && rt.equation !== undefined) {
      out.push({ kind: 'code', text: rt.equation.expression });
      continue;
    }
    if (rt.type === 'mention') {
      // mentions degrade to their plain text
      const label = rt.plainText ?? '';
      if (label.length > 0) out.push({ kind: 'styled', text: label, styles: [] });
      continue;
    }
    const content = rt.text?.content ?? '';
    if (content.length === 0) continue;
    if (rt.annotations?.code === true) {
      // code-annotated text renders back as a `code` span (round-trip fidelity)
      out.push({ kind: 'code', text: content });
      continue;
    }
    if (rt.text?.link !== undefined && rt.text.link !== null) {
      out.push({ kind: 'link', url: rt.text.link.url, label: content });
      continue;
    }
    const a = rt.annotations ?? {};
    const styles: SpanStyle[] = [];
    if (a.bold === true) styles.push('bold');
    if (a.italic === true) styles.push('italic');
    if (a.strikethrough === true) styles.push('strike');
    if (a.underline === true) styles.push('underline');
    out.push({ kind: 'styled', text: content, styles });
  }
  return out;
}

/** Render the core IR as markdown inline syntax. */
export function renderSpansMarkdown(spans: readonly InlineSpan[]): string {
  let out = '';
  for (const span of spans) {
    if (span.kind === 'code') {
      out += `\`${span.text}\``;
    } else if (span.kind === 'link') {
      out += `[${span.label}](${span.url})`;
    } else {
      let text = span.text;
      if (span.styles.includes('bold')) text = `**${text}**`;
      if (span.styles.includes('underline')) text = `__${text}__`;
      if (span.styles.includes('strike')) text = `~~${text}~~`;
      if (span.styles.includes('italic')) text = `*${text}*`;
      out += text;
    }
  }
  return out;
}

/** Plain text of a rich text array (Notion's own concatenation rule). */
export function notionPlainText(richText: readonly NotionRichText[]): string {
  return plainTextOf(notionRichTextToSpans(richText));
}
