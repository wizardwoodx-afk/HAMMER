// ============================================================================
// DOCUMENT PIPELINE — report compiler (bind → render → narrate → compile)
// ----------------------------------------------------------------------------
// The orchestrator that turns (template + data) into compiled document text.
// Pipeline stages:
//
//   1. zod-validate the input (external boundary — nothing unparsed enters);
//   2. resolve the template slug in the registry → DOCUMENT_TEMPLATE_NOT_FOUND;
//   3. check requiredPaths against the data → DOCUMENT_DATA_INVALID with the
//      missing list (fail fast, before any LLM spend);
//   4. synthesize narrative sections through an injected completer (synthesizer
//      role, 700 max tokens, 3000-char data context) — failures degrade to
//      '[narrative unavailable]' plus a warning, never a dead compile;
//   5. renderTemplate with the template engine (warnings collected);
//   6. post-process: inject a Contents block after the first heading, append
//      the generated-at footer;
//   7. convert for the requested format — markdown stays markdown, html goes
//      through the real converter below, text through the plain projection.
//
// The markdown→html and markdown→text converters live here (not in
// markdown.ts) deliberately: markdown.ts is the ANALYSIS toolkit; conversion
// is a compiler concern.
// ============================================================================

import { z } from 'zod';
import type { CompleteInput, CompleteResult } from '../llm';
import {
  DOCUMENT_OUTPUT_FORMATS,
  type DocumentOutputFormat,
} from '../shared/domainConstants';
import { domainError, err, ok, type Result } from './types';
import {
  renderTemplateDetailed,
  resolveDataPath,
} from './template-engine';
import { markdown, splitLines, parseAlignmentRow, splitTableRow } from './markdown';
import { documentTemplateSlugs, findDocumentTemplate } from './templates';

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface NarrativeSection {
  /** Root-level data key the synthesized text is injected under. */
  readonly placeholder: string;
  /** Instruction for the synthesizer model. */
  readonly prompt: string;
}

export interface CompileInput {
  readonly workspaceId: string;
  readonly templateSlug: string;
  readonly title: string;
  readonly data: Record<string, unknown>;
  readonly format?: DocumentOutputFormat;
  readonly narrativeSections?: ReadonlyArray<NarrativeSection>;
}

export interface CompileOutput {
  /** Local correlation id for this compile; no persistence is involved. */
  readonly jobId: string;
  /** The compiled document in the requested format. */
  readonly output: string;
  readonly format: DocumentOutputFormat;
  /** Non-fatal render warnings (missing optional paths, degraded narratives). */
  readonly warnings: string[];
}

/** Routed completion facade consumed by narrative synthesis. */
export type NarrativeCompleter = (input: CompleteInput) => Promise<Result<CompleteResult>>;

/** Optional collaborators for a compile. Without a completer, narratives degrade. */
export interface CompileDeps {
  readonly complete?: NarrativeCompleter;
}

// ---------------------------------------------------------------------------
// Input validation (zod — the external boundary)
// ---------------------------------------------------------------------------

const MAX_DATA_JSON_CHARS = 256 * 1024;
const MAX_NARRATIVE_SECTIONS = 6;
const NARRATIVE_CONTEXT_CHARS = 3_000;
const NARRATIVE_MAX_TOKENS = 700;
const NARRATIVE_TEMPERATURE = 0.4;
const NARRATIVE_FALLBACK = '[narrative unavailable]';

const narrativeSectionSchema = z
  .object({
    placeholder: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z_$][A-Za-z0-9_$-]*$/, 'placeholder must be a plain identifier key'),
    prompt: z.string().min(1).max(2_000),
  })
  .strict();

const compileInputSchema = z
  .object({
    workspaceId: z.string().min(1).max(64),
    templateSlug: z.string().min(1).max(64),
    title: z.string().min(1).max(200),
    data: z.record(z.string(), z.unknown()),
    format: z.enum(DOCUMENT_OUTPUT_FORMATS).optional(),
    narrativeSections: z.array(narrativeSectionSchema).max(MAX_NARRATIVE_SECTIONS).optional(),
  })
  .strict();

function zodFailure(error: z.ZodError): Result<never> {
  const first = error.issues[0];
  const path = first !== undefined && first.path.length > 0 ? first.path.join('.') : '(root)';
  return err(
    domainError('INVALID_INPUT', `invalid compile input: ${first?.message ?? 'unknown issue'}`, {
      details: { path },
    }),
  );
}

// ---------------------------------------------------------------------------
// Markdown → HTML (a real block/inline converter)
// ---------------------------------------------------------------------------
// Discipline: text content is HTML-escaped FIRST, then inline markup is
// applied to the escaped text; code-span contents are extracted before
// escaping and restored escaped, so nothing inside backticks can ever become
// markup. URLs are scheme-checked (http/https/mailto/relative) — a
// javascript: href in document data must not survive into the artifact.

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHref(url: string): string {
  const trimmed = url.trim();
  if (/^(https?:\/\/|mailto:|\/|#)/i.test(trimmed)) return escapeHtml(trimmed);
  return '#'; // unresolvable/unsafe scheme — keep the link text, drop the target
}

interface CodeSpan {
  readonly raw: string;
}

/**
 * Inline pass: escapes, then images, links, bold, italic and strikethrough
 * (longest markers first so ** is not eaten by *). Code spans are restored
 * LAST — their content must never be re-processed as markup.
 */
function renderInlineHtml(rawText: string, codeSpans: ReadonlyArray<CodeSpan>): string {
  let text = escapeHtml(rawText);
  text = text.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (_match, alt: string, url: string) => {
    return `<img src="${safeHref(url)}" alt="${escapeHtml(alt)}" />`;
  });
  text = text.replace(/\[([^\]\n]*)\]\(([^)\n]+)\)/g, (_match, label: string, url: string) => {
    return `<a href="${safeHref(url)}">${label}</a>`;
  });
  text = text.replace(/\*\*([^*\n][^*]*?)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  for (let i = 0; i < codeSpans.length; i += 1) {
    const placeholder = `\uE000${i}\uE000`;
    text = text.split(placeholder).join(`<code>${escapeHtml(codeSpans[i]?.raw ?? '')}</code>`);
  }
  return text;
}

/** Extract `code` spans before any other inline processing. */
function extractCodeSpans(text: string): { text: string; codeSpans: CodeSpan[] } {
  const codeSpans: CodeSpan[] = [];
  let index = 0;
  const stripped = text.replace(/`+([^`]*?)`+/g, (_match, body: string) => {
    codeSpans.push({ raw: body });
    const placeholder = `\uE000${index}\uE000`;
    index += 1;
    return placeholder;
  });
  return { text: stripped, codeSpans };
}

const ATX_RE = /^(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/;
const HR_RE = /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LIST_ITEM_RE = /^( {0,6})([-*+]|\d{1,9}\.)[ \t]+(.*$)/;
const QUOTE_RE = /^ {0,3}>[ \t]?(.*)$/;

interface ListEntry {
  readonly level: number;
  readonly ordered: boolean;
  readonly text: string;
}

/** Render a run of consecutive list lines into (two-level) ul/ol HTML. */
function renderListHtml(
  entries: ReadonlyArray<ListEntry>,
  codeSpansByLine: ReadonlyArray<readonly CodeSpan[]>,
): string {
  const out: string[] = [];
  // Stack of open lists; each tracks its tag and whether an <li> is open.
  const stack: Array<{ tag: 'ul' | 'ol'; liOpen: boolean }> = [];
  entries.forEach((entry, index) => {
    const wanted: 'ul' | 'ol' = entry.ordered ? 'ol' : 'ul';
    const level = Math.min(entry.level, 2); // two levels are plenty for reports
    // Close deeper lists, and same-level lists of the wrong type.
    while (
      stack.length > level ||
      (stack.length === level && stack[stack.length - 1]?.tag !== wanted)
    ) {
      const top = stack.pop();
      if (top === undefined) break;
      if (top.liOpen) out.push('</li>');
      out.push(`</${top.tag}>`);
    }
    // Open lists up to this entry's level — a nested list lives INSIDE the
    // parent's still-open <li>, so the parent li is NOT closed here.
    const openedNested = stack.length < level;
    while (stack.length < level) {
      out.push(`<${wanted}>`);
      stack.push({ tag: wanted, liOpen: false });
    }
    if (!openedNested && stack[stack.length - 1]?.liOpen === true) out.push('</li>');
    out.push(`<li>${renderInlineHtml(entry.text, codeSpansByLine[index] ?? [])}`);
    const top = stack[stack.length - 1];
    if (top !== undefined) top.liOpen = true;
  });
  while (stack.length > 0) {
    const top = stack.pop();
    if (top === undefined) break;
    if (top.liOpen) out.push('</li>');
    out.push(`</${top.tag}>`);
  }
  return out.join('');
}

function renderTableHtml(header: string, aligns: ReadonlyArray<string>, rows: ReadonlyArray<string>): string {
  const headers = splitTableRow(header);
  const html: string[] = ['<table>', '<thead><tr>'];
  headers.forEach((cell, index) => {
    const align = aligns[index];
    const style = align === 'left' || align === 'center' || align === 'right' ? ` style="text-align: ${align}"` : '';
    html.push(`<th${style}>${renderInlineHtml(cell, [])}</th>`);
  });
  html.push('</tr></thead>');
  if (rows.length > 0) {
    html.push('<tbody>');
    for (const row of rows) {
      const cells = splitTableRow(row);
      html.push('<tr>');
      headers.forEach((_header, index) => {
        const align = aligns[index];
        const style =
          align === 'left' || align === 'center' || align === 'right' ? ` style="text-align: ${align}"` : '';
        html.push(`<td${style}>${renderInlineHtml(cells[index] ?? '', [])}</td>`);
      });
      html.push('</tr>');
    }
    html.push('</tbody>');
  }
  html.push('</table>');
  return html.join('');
}

function markdownToHtmlBlocks(lines: ReadonlyArray<string>, depth: number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;

    // Fenced code block.
    const fence = /^\s{0,3}```\s*(\S*)\s*$/.exec(line);
    if (fence !== null) {
      const lang = fence[1] ?? '';
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s{0,3}```\s*$/.test(lines[i] ?? '')) {
        body.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // closing fence (or EOF for an unclosed block)
      const cls = lang.length > 0 ? ` class="language-${escapeHtml(lang)}"` : '';
      out.push(`<pre><code${cls}>${escapeHtml(body.join('\n'))}</code></pre>`);
      continue;
    }

    // GFM table: header line + alignment row.
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && parseAlignmentRow(next) !== null) {
      const aligns = parseAlignmentRow(next) ?? [];
      const rows: string[] = [];
      let j = i + 2;
      while (j < lines.length) {
        const candidate = lines[j];
        if (candidate === undefined || candidate.trim() === '' || !candidate.includes('|')) break;
        rows.push(candidate);
        j += 1;
      }
      out.push(renderTableHtml(line, aligns, rows));
      i = j;
      continue;
    }

    // ATX heading (with a slug anchor so injected TOCs link correctly).
    const heading = ATX_RE.exec(line);
    if (heading !== null && (heading[2] ?? '').trim().length > 0) {
      const level = heading[1]?.length ?? 1;
      const text = (heading[2] ?? '').trim();
      const anchor = markdown.slugifyHeading(text);
      out.push(`<h${level} id="${anchor}">${renderInlineHtml(text, [])}</h${level}>`);
      i += 1;
      continue;
    }

    // Horizontal rule.
    if (HR_RE.test(line)) {
      out.push('<hr />');
      i += 1;
      continue;
    }

    // Blockquote (one recursive level — deeper nesting collapses flat).
    if (QUOTE_RE.test(line)) {
      const inner: string[] = [];
      while (i < lines.length) {
        const match = QUOTE_RE.exec(lines[i] ?? '');
        if (match === null) break;
        inner.push(match[1] ?? '');
        i += 1;
      }
      const rendered =
        depth < 2 ? markdownToHtmlBlocks(inner, depth + 1).join('\n') : escapeHtml(inner.join('\n'));
      out.push(`<blockquote>\n${rendered}\n</blockquote>`);
      continue;
    }

    // List block.
    if (LIST_ITEM_RE.test(line)) {
      const entries: ListEntry[] = [];
      const codeSpansByLine: Array<readonly CodeSpan[]> = [];
      while (i < lines.length) {
        const match = LIST_ITEM_RE.exec(lines[i] ?? '');
        if (match === null) break;
        const indent = match[1]?.length ?? 0;
        const marker = match[2] ?? '-';
        const extracted = extractCodeSpans(match[3] ?? '');
        entries.push({
          level: indent >= 2 ? 2 : 1,
          ordered: /^\d/.test(marker),
          text: extracted.text,
        });
        codeSpansByLine.push(extracted.codeSpans);
        i += 1;
      }
      out.push(renderListHtml(entries, codeSpansByLine));
      continue;
    }

    // Blank line.
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Paragraph: consecutive non-blank, non-block lines joined with spaces.
    // Inline rendering is per line — code spans and links are line-local, so
    // per-line placeholder indices can never collide across the join.
    const para: string[] = [];
    const paraCode: Array<readonly CodeSpan[]> = [];
    while (i < lines.length) {
      const candidate = lines[i];
      if (
        candidate === undefined ||
        candidate.trim() === '' ||
        /^\s{0,3}```/.test(candidate) ||
        ATX_RE.test(candidate) ||
        HR_RE.test(candidate) ||
        QUOTE_RE.test(candidate) ||
        LIST_ITEM_RE.test(candidate)
      ) {
        break;
      }
      const extracted = extractCodeSpans(candidate);
      para.push(extracted.text);
      paraCode.push(extracted.codeSpans);
      i += 1;
    }
    const parts = para.map((text, index) => renderInlineHtml(text, paraCode[index] ?? []));
    out.push(`<p>${parts.join(' ')}</p>`);
  }
  return out;
}

/** Convert compiled markdown to a standalone HTML fragment. */
export function markdownToHtml(md: string): string {
  return markdownToHtmlBlocks(splitLines(md), 0).join('\n');
}

// ---------------------------------------------------------------------------
// Markdown → plain text
// ---------------------------------------------------------------------------

function unescapeEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Strip inline markers from one line of markdown. */
function inlineToText(text: string): string {
  let out = text;
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1'); // image -> alt text
  out = out.replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1 ($2)'); // link -> text (url)
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1$2');
  out = out.replace(/~~([^~]+)~~/g, '$1');
  out = out.replace(/`([^`]+)`/g, '$1');
  return unescapeEntities(out);
}

/**
 * Plain-text projection: structure survives (headings, list markers, tables,
 * code content), decoration does not. Entities from the escaping pass are
 * unescaped so readers see real characters, not &amp; soup.
 */
export function markdownToText(md: string): string {
  const lines = splitLines(md);
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s{0,3}```/.test(line)) {
      inFence = !inFence;
      continue; // fence markers themselves are decoration
    }
    if (inFence) {
      out.push(line); // code content verbatim
      continue;
    }
    const heading = ATX_RE.exec(line);
    if (heading !== null && (heading[2] ?? '').trim().length > 0) {
      out.push(inlineToText((heading[2] ?? '').trim()).toUpperCase());
      out.push('');
      continue;
    }
    if (HR_RE.test(line)) {
      out.push('----------------------------------------------------------------');
      continue;
    }
    const quote = QUOTE_RE.exec(line);
    if (quote !== null) {
      out.push(`  > ${inlineToText(quote[1] ?? '')}`);
      continue;
    }
    if (line.includes('|')) {
      out.push(inlineToText(line)); // tables stay tabular in text form
      continue;
    }
    out.push(inlineToText(line));
  }
  // Collapse >2 consecutive blank lines introduced by structural stripping.
  return out.join('\n').replace(/\n{3,}/g, '\n\n');
}

// ---------------------------------------------------------------------------
// Narrative synthesis (injected completer, synthesizer role)
// ---------------------------------------------------------------------------

/**
 * Generate one narrative section. Data context is capped at 3000 characters:
 * enough for the numbers a narrative needs, small enough that a large
 * dataset cannot turn every section into a token firehose.
 */
async function synthesizeNarrative(
  section: NarrativeSection,
  data: Record<string, unknown>,
  complete: NarrativeCompleter | undefined,
): Promise<Result<string>> {
  let context: string;
  try {
    context = JSON.stringify(data) ?? '{}';
  } catch {
    context = '{}';
  }
  if (context.length > NARRATIVE_CONTEXT_CHARS) {
    context = `${context.slice(0, NARRATIVE_CONTEXT_CHARS)}…`;
  }
  if (complete === undefined) {
    return err(
      domainError('MODEL_UNAVAILABLE', 'no completion transport is wired for narrative synthesis', {
        retryable: true,
      }),
    );
  }
  const completion = await complete({
    messages: [
      {
        role: 'system',
        content:
          'You write narrative sections inside a document compilation pipeline. Produce clean markdown prose for a business document: no headings, no preamble, 2-4 paragraphs. Ground every claim in the supplied document data; if the data is silent on something, say so instead of inventing figures.',
      },
      {
        role: 'user',
        content: `${section.prompt}\n\n--- document data (JSON, possibly truncated) ---\n${context}`,
      },
    ],
    role: 'synthesizer',
    maxTokens: NARRATIVE_MAX_TOKENS,
    temperature: NARRATIVE_TEMPERATURE,
  });
  if (!completion.ok) return err(completion.error);
  const text = completion.value.content.trim();
  if (text.length === 0) {
    return err(
      domainError('MODEL_UNAVAILABLE', 'narrative synthesis returned empty content', {
        retryable: true,
      }),
    );
  }
  return ok(text);
}

// ---------------------------------------------------------------------------
// Post-processing (TOC injection + generated-at footer)
// ---------------------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Human UTC date for the footer (kept local: template-engine's is private). */
function utcDateText(date: Date): string {
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

/**
 * Inject a Contents block after the first heading. Only when the document
 * has at least two TOC-able headings — a one-section digest with a TOC is
 * noise, not navigation.
 */
function injectToc(md: string): string {
  const entries = markdown.toc(md, 3);
  if (entries.length < 2) return md;
  const firstHeadingLine = (entries[0]?.line ?? 1) - 1;
  const lines = splitLines(md);
  const tree = markdown.renderTocTree(entries);
  const block = ['', '## Contents', '', tree, ''];
  const before = lines.slice(0, firstHeadingLine + 1);
  let after = lines.slice(firstHeadingLine + 1);
  // The heading line is normally followed by a blank line; avoid doubling it.
  if (after.length > 0 && (after[0] ?? '').trim() === '') after = after.slice(1);
  return [...before, ...block, ...after].join('\n');
}

function appendFooter(md: string, templateSlug: string, format: DocumentOutputFormat): string {
  const now = new Date();
  const stamp = `_${utcDateText(now)} at ${now.toISOString().slice(11, 16)} UTC · template \`${templateSlug}\` · format ${format}_`;
  return `${md.replace(/\s*$/, '')}\n\n${stamp}\n`;
}

// ---------------------------------------------------------------------------
// Compile correlation id
// ---------------------------------------------------------------------------

let jobSequence = 0;

/** Generate a local id used only to correlate a compile result with its output. */
function nextJobId(): string {
  jobSequence += 1;
  return `docjob-${jobSequence}`;
}

// ---------------------------------------------------------------------------
// compiler.compile
// ---------------------------------------------------------------------------

async function compile(input: CompileInput, deps: CompileDeps = {}): Promise<Result<CompileOutput>> {
  const parsed = compileInputSchema.safeParse(input);
  if (!parsed.success) return zodFailure(parsed.error);

  const { templateSlug, title, data } = parsed.data;
  const format: DocumentOutputFormat = parsed.data.format ?? 'markdown';
  const narrativeSections = parsed.data.narrativeSections ?? [];

  const template = findDocumentTemplate(templateSlug);
  if (template === null) {
    return err(
      domainError('DOCUMENT_TEMPLATE_NOT_FOUND', `unknown template slug '${templateSlug}'`, {
        details: { available: documentTemplateSlugs().join(', ') },
      }),
    );
  }

  let dataJson: string;
  try {
    dataJson = JSON.stringify(data) ?? '{}';
  } catch (thrown) {
    return err(
      domainError('INVALID_INPUT', `data must be JSON-serializable (${thrown instanceof Error ? thrown.message : String(thrown)})`),
    );
  }
  if (dataJson.length > MAX_DATA_JSON_CHARS) {
    return err(
      domainError('INVALID_INPUT', `data payload exceeds ${MAX_DATA_JSON_CHARS} characters`, {
        details: { chars: dataJson.length },
      }),
    );
  }

  const jobId = nextJobId();

  // Required bindings — reject before any LLM spend.
  const missing = template.requiredPaths.filter((path) => !resolveDataPath(data, path).found);
  if (missing.length > 0) {
    return err(
      domainError('DOCUMENT_DATA_INVALID', `missing required data binding(s): ${missing.join(', ')}`, {
        details: { missing: missing.join(','), count: missing.length },
      }),
    );
  }

  // Narrative synthesis — degrade, never fail the compile.
  const boundData: Record<string, unknown> = { title, ...data };
  const warnings: string[] = [];
  for (const section of narrativeSections) {
    const narrative = await synthesizeNarrative(section, boundData, deps.complete);
    if (narrative.ok) {
      boundData[section.placeholder] = narrative.value;
    } else {
      boundData[section.placeholder] = NARRATIVE_FALLBACK;
      warnings.push(`narrative '${section.placeholder}' degraded: ${narrative.error.message}`);
    }
  }

  const rendered = renderTemplateDetailed(template.body, boundData);
  if (!rendered.ok) return rendered;
  for (const warning of rendered.value.warnings) {
    warnings.push(`${warning.message} (line ${warning.line})`);
  }

  const finalMarkdown = appendFooter(injectToc(rendered.value.output), templateSlug, format);
  const output =
    format === 'html' ? markdownToHtml(finalMarkdown) : format === 'text' ? markdownToText(finalMarkdown) : finalMarkdown;

  return ok({ jobId, output, format, warnings: warnings.slice(0, 50) });
}

// ---------------------------------------------------------------------------
// Public surface
// ---------------------------------------------------------------------------

export const compiler = { compile, markdownToHtml, markdownToText } as const;
