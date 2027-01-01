/**
 * Atlassian Document Format ↔ Markdown converter (enterprise jira): a real,
 * dependency-free bidirectional converter. markdownToAdf parses CommonMark
 * subsets (headings, paragraphs, bullet/ordered lists, blockquotes, fenced
 * code, rules, inline strong/em/code/strike/link/hard breaks) into ADF
 * documents; adfToMarkdown renders the ADF node tree back into markdown.
 * Used for every Jira Cloud issue/description/comment payload — the v3 REST
 * API speaks ADF natively while the normalized envelope speaks markdown.
 */

/* ------------------------------------------------------------------ */
/* ADF node model (the subset the connector produces + consumes)        */
/* ------------------------------------------------------------------ */

/** ADF text mark. */
export interface AdfMark {
  type: 'strong' | 'em' | 'code' | 'strike' | 'link' | 'underline' | 'textColor';
  attrs?: Record<string, unknown>;
}

/** ADF inline node (text or hardBreak). */
export interface AdfInline {
  type: 'text' | 'hardBreak' | 'inlineCard';
  text?: string;
  marks?: AdfMark[];
  attrs?: Record<string, unknown>;
}

/** ADF block-level node. */
export interface AdfBlock {
  type: 'paragraph' | 'heading' | 'codeBlock' | 'bulletList' | 'orderedList' | 'listItem' | 'blockquote' | 'rule' | 'mediaSingle';
  attrs?: Record<string, unknown>;
  content?: AdfBlock[] | AdfInline[];
}

/** A full ADF document. */
export interface AdfDocument {
  type: 'doc';
  version: 1;
  content: AdfBlock[];
}

/** Checks: is this ADF node inline (text/hardBreak) vs block. */
function isInline(node: AdfBlock | AdfInline): node is AdfInline {
  return node.type === 'text' || node.type === 'hardBreak' || node.type === 'inlineCard';
}

/* ------------------------------------------------------------------ */
/* Markdown → ADF                                                      */
/* ------------------------------------------------------------------ */

/** Inline token kinds produced by the mini-markdown tokenizer. */
type MdToken =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; text: string }
  | { kind: 'em'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strike'; text: string }
  | { kind: 'link'; text: string; href: string }
  | { kind: 'break' };

/**
 * Tokenize one markdown line into inline tokens (greedy, left-to-right,
 * backtick code spans take precedence so `**` inside code stays literal).
 */
export function tokenizeInline(line: string): MdToken[] {
  const tokens: MdToken[] = [];
  let rest = line;
  while (rest.length > 0) {
    // code span first (protects markup inside)
    const code = /^`([^`]+)`/.exec(rest);
    if (code !== null) {
      tokens.push({ kind: 'code', text: code[1]! });
      rest = rest.slice(code[0].length);
      continue;
    }
    // hard break (two trailing spaces + newline handled by caller; "  |" form)
    const brk = /^ {2}\n|^\\n/.exec(rest);
    if (brk !== null) {
      tokens.push({ kind: 'break' });
      rest = rest.slice(brk[0].length);
      continue;
    }
    // link [text](href)
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(rest);
    if (link !== null) {
      tokens.push({ kind: 'link', text: link[1]!, href: link[2]! });
      rest = rest.slice(link[0].length);
      continue;
    }
    // bold **x** (before em: longer delimiter wins)
    const bold = /^\*\*([^*]+)\*\*/.exec(rest);
    if (bold !== null) {
      tokens.push({ kind: 'strong', text: bold[1]! });
      rest = rest.slice(bold[0].length);
      continue;
    }
    // italic *x*
    const em = /^\*([^*\s][^*]*)\*/.exec(rest);
    if (em !== null) {
      tokens.push({ kind: 'em', text: em[1]! });
      rest = rest.slice(em[0].length);
      continue;
    }
    // strike ~~x~~
    const strike = /^~~([^~]+)~~/.exec(rest);
    if (strike !== null) {
      tokens.push({ kind: 'strike', text: strike[1]! });
      rest = rest.slice(strike[0].length);
      continue;
    }
    // plain text up to the next special character
    const next = /[`*~[]|\\n/.exec(rest);
    if (next === null || next.index === undefined || next.index !== 0) {
      const upto = next !== null ? next.index : rest.length;
      if (upto <= 0) {
        // one literal character that did not match a pattern
        tokens.push({ kind: 'text', text: rest[0]! });
        rest = rest.slice(1);
        continue;
      }
      tokens.push({ kind: 'text', text: rest.slice(0, upto) });
      rest = rest.slice(upto);
      continue;
    }
    // leading special char that didn't match a pattern → literal
    tokens.push({ kind: 'text', text: rest[0]! });
    rest = rest.slice(1);
  }
  return tokens;
}

/** Render tokens → ADF inline nodes. */
function tokensToInline(tokens: readonly MdToken[]): AdfInline[] {
  const out: AdfInline[] = [];
  for (const token of tokens) {
    switch (token.kind) {
      case 'break':
        out.push({ type: 'hardBreak' });
        break;
      case 'code':
        out.push({ type: 'text', text: token.text, marks: [{ type: 'code' }] });
        break;
      case 'strong':
        out.push({ type: 'text', text: token.text, marks: [{ type: 'strong' }] });
        break;
      case 'em':
        out.push({ type: 'text', text: token.text, marks: [{ type: 'em' }] });
        break;
      case 'strike':
        out.push({ type: 'text', text: token.text, marks: [{ type: 'strike' }] });
        break;
      case 'link':
        out.push({ type: 'text', text: token.text, marks: [{ type: 'link', attrs: { href: token.href } }] });
        break;
      case 'text':
        if (token.text.length > 0) out.push({ type: 'text', text: token.text });
        break;
    }
  }
  return out;
}

/** One parsed markdown block. */
interface MdBlock {
  kind: 'paragraph' | 'heading' | 'code' | 'bulletList' | 'orderedList' | 'blockquote' | 'rule';
  level?: number;
  language?: string;
  lines: string[];
  /** Nested blocks for blockquotes. */
  children?: MdBlock[];
}

/** Split raw markdown into structural blocks (lists group consecutive items). */
function parseBlocks(markdown: string): MdBlock[] {
  const lines = markdown.split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim().length === 0) {
      i++;
      continue;
    }
    // fenced code block
    const fence = /^```(\w*)\s*$/.exec(line.trim());
    if (fence !== null) {
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i]!.trim() !== '```') {
        body.push(lines[i]!);
        i++;
      }
      i++; // closing fence
      blocks.push({ kind: 'code', language: fence[1] ?? '', lines: body });
      continue;
    }
    // rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push({ kind: 'rule', lines: [] });
      i++;
      continue;
    }
    // heading
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push({ kind: 'heading', level: heading[1]!.length, lines: [heading[2]!] });
      i++;
      continue;
    }
    // blockquote (consume consecutive '>' lines)
    if (line.trimStart().startsWith('>')) {
      const quoted: string[] = [];
      while (i < lines.length && lines[i]!.trimStart().startsWith('>')) {
        quoted.push(lines[i]!.trimStart().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ kind: 'blockquote', lines: [], children: parseBlocks(quoted.join('\n')) });
      continue;
    }
    // bullet list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ kind: 'bulletList', lines: items });
      continue;
    }
    // ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push({ kind: 'orderedList', lines: items });
      continue;
    }
    // paragraph (consume until blank line or block start)
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim().length > 0 &&
      !/^(#{1,6})\s/.test(lines[i]!) &&
      !/^\s*[-*+]\s+/.test(lines[i]!) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]!) &&
      !lines[i]!.trimStart().startsWith('>') &&
      lines[i]!.trim() !== '```' &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i]!.trim())
    ) {
      para.push(lines[i]!);
      i++;
    }
    if (para.length === 0) {
      i++;
      continue;
    }
    blocks.push({ kind: 'paragraph', lines: para });
  }
  return blocks;
}

/** Render one parsed block into an ADF node. */
function blockToAdf(block: MdBlock): AdfBlock {
  switch (block.kind) {
    case 'heading':
      return { type: 'heading', attrs: { level: block.level ?? 1 }, content: tokensToInline(tokenizeInline(block.lines.join(' ') || (block.lines[0] ?? ''))) };
    case 'code':
      return {
        type: 'codeBlock',
        attrs: block.language !== undefined && block.language.length > 0 ? { language: block.language } : {},
        content: block.lines.length > 0 ? [{ type: 'text', text: block.lines.join('\n') }] : [],
      };
    case 'rule':
      return { type: 'rule' };
    case 'blockquote':
      return { type: 'blockquote', content: block.children!.map(blockToAdf) };
    case 'bulletList':
      return { type: 'bulletList', content: block.lines.map((item) => ({ type: 'listItem', content: [{ type: 'paragraph', content: tokensToInline(tokenizeInline(item)) }] })) };
    case 'orderedList':
      return { type: 'orderedList', attrs: { order: 1 }, content: block.lines.map((item) => ({ type: 'listItem', content: [{ type: 'paragraph', content: tokensToInline(tokenizeInline(item)) }] })) };
    case 'paragraph':
    default:
      return { type: 'paragraph', content: tokensToInline(tokenizeInline(block.lines.join('\n'))) };
  }
}

/** Convert markdown text into an ADF document. */
export function markdownToAdf(markdown: string): AdfDocument {
  const blocks = parseBlocks(markdown);
  if (blocks.length === 0) {
    return { type: 'doc', version: 1, content: [] };
  }
  return { type: 'doc', version: 1, content: blocks.map(blockToAdf) };
}

/* ------------------------------------------------------------------ */
/* ADF → Markdown                                                      */
/* ------------------------------------------------------------------ */

/** Render an inline node list into markdown text. */
function inlineToMarkdown(inlines: readonly AdfInline[]): string {
  let out = '';
  for (const node of inlines) {
    if (node.type === 'hardBreak') {
      out += '\n';
      continue;
    }
    if (node.type === 'inlineCard') {
      const url = typeof node.attrs?.['url'] === 'string' ? (node.attrs['url'] as string) : '';
      out += url;
      continue;
    }
    const text = node.text ?? '';
    const marks = node.marks ?? [];
    if (marks.some((m) => m.type === 'code')) {
      out += `\`${text}\``;
      continue;
    }
    let rendered = text;
    if (marks.some((m) => m.type === 'strong')) rendered = `**${rendered}**`;
    if (marks.some((m) => m.type === 'em')) rendered = `*${rendered}*`;
    if (marks.some((m) => m.type === 'strike')) rendered = `~~${rendered}~~`;
    const link = marks.find((m) => m.type === 'link');
    if (link !== undefined && typeof link.attrs?.['href'] === 'string') {
      rendered = `[${rendered}](${link.attrs['href'] as string})`;
    }
    out += rendered;
  }
  return out;
}

/** Render one ADF block into markdown lines. */
function adfBlockToMarkdown(block: AdfBlock, indent = ''): string[] {
  switch (block.type) {
    case 'heading': {
      const level = typeof block.attrs?.['level'] === 'number' ? (block.attrs['level'] as number) : 1;
      const text = inlineToMarkdown((block.content ?? []) as AdfInline[]);
      return [`${'#'.repeat(Math.min(6, Math.max(1, level)))} ${text}`];
    }
    case 'codeBlock': {
      const language = typeof block.attrs?.['language'] === 'string' ? (block.attrs['language'] as string) : '';
      const body = (block.content ?? []).map((n) => (n.type === 'text' ? (n.text ?? '') : '')).join('\n');
      return ['```' + language, body, '```'];
    }
    case 'rule':
      return ['---'];
    case 'blockquote':
      return ((block.content ?? []) as AdfBlock[]).flatMap((child) => adfBlockToMarkdown(child)).map((l) => `${indent}> ${l}`);
    case 'bulletList':
      return ((block.content ?? []) as AdfBlock[]).map((item) => {
        const first = (item.content ?? []) as AdfBlock[];
        const rendered = first.map((p) => inlineToMarkdown((p.content ?? []) as AdfInline[]));
        return `${indent}- ${rendered.join(' ')}`;
      });
    case 'orderedList':
      return ((block.content ?? []) as AdfBlock[]).map((item, index) => {
        const first = (item.content ?? []) as AdfBlock[];
        const rendered = first.map((p) => inlineToMarkdown((p.content ?? []) as AdfInline[]));
        return `${indent}${index + 1}. ${rendered.join(' ')}`;
      });
    case 'listItem':
      return ((block.content ?? []) as AdfBlock[]).flatMap((child) => adfBlockToMarkdown(child, indent));
    case 'mediaSingle':
      return [`${indent}[attachment]`];
    case 'paragraph':
    default: {
      const text = inlineToMarkdown((block.content ?? []) as AdfInline[]);
      return text.length === 0 ? [] : [`${indent}${text}`];
    }
  }
}

/** Convert an ADF document back into markdown. */
export function adfToMarkdown(doc: AdfDocument): string {
  const lines = (doc.content ?? []).flatMap((block) => adfBlockToMarkdown(block));
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/* Round-trip helper                                                   */
/* ------------------------------------------------------------------ */

/** markdown → ADF → markdown (idempotence check for tests + normalization). */
export function roundTripMarkdown(markdown: string): string {
  return adfToMarkdown(markdownToAdf(markdown));
}

/** Build an ADF doc from plain text (single paragraph, hardBreak splits). */
export function plainTextToAdf(text: string): AdfDocument {
  const paragraphs = text.split(/\n{2,}/);
  return {
    type: 'doc',
    version: 1,
    content: paragraphs
      .filter((p) => p.length > 0)
      .map((p) => ({
        type: 'paragraph',
        content: p.split('\n').flatMap((line, i) => (i > 0 ? [{ type: 'hardBreak' } as AdfInline] : []).concat([{ type: 'text', text: line }])),
      })),
  };
}

/** Extract the plain text of an ADF doc (labels, summaries, plain views). */
export function adfPlainText(doc: AdfDocument): string {
  const walk = (node: AdfBlock | AdfInline): string => {
    if (isInline(node)) return node.type === 'text' ? (node.text ?? '') : ' ';
    let out = '';
    for (const child of (node.content ?? []) as Array<AdfBlock | AdfInline>) {
      const part = walk(child);
      if (node.type === 'paragraph' || node.type === 'heading') out += part;
      else out += `${part}\n`;
    }
    return out;
  };
  return doc.content.map((block) => walk(block).trim()).filter(Boolean).join('\n');
}
