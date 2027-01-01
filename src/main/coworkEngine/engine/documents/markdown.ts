// ============================================================================
// DOCUMENT PIPELINE — markdown analysis toolkit (toc, tables, footnotes,
// stats, line diff)
// ----------------------------------------------------------------------------
// The structural half of the document compiler: everything the pipeline needs
// to KNOW about a markdown document (as opposed to render it, which lives in
// compiler.ts). Pure functions, zero dependencies, no I/O:
//
//   * toc / renderTocTree   — ATX heading extraction with standard
//                             anchors (dedupe -1 -2 suffixes) and a nested
//                             markdown-list TOC renderer;
//   * extractTables / renderTable — GFM pipe tables in and back out, with
//                             alignment round-tripping and \| escaping;
//   * extractFootnotes      — [^n] refs kept inline, definitions hoisted into
//                             an appended footnote section;
//   * stats                 — real counts (words, headings, tables, fenced
//                             code blocks, links) and reading minutes;
//   * diffSummary           — LCS line diff (DP, capped at 2,000 lines per
//                             side) with changed-section detection via the
//                             nearest preceding heading.
//
// Every scanner honors fenced code blocks — a '#' inside ``` is not a heading
// and a '|' line inside ``` is not a table row.
// ============================================================================

// ---------------------------------------------------------------------------
// Shared types
// ---------------------------------------------------------------------------

/** Column alignment captured from a GFM delimiter row. */
export type Align = 'left' | 'center' | 'right' | 'none';

export interface TocEntry {
  /** Heading level 1-6. */
  readonly level: number;
  readonly text: string;
  /** standard anchor, unique within the document. */
  readonly anchor: string;
  /** 1-based line number of the heading. */
  readonly line: number;
}

export interface TableBlock {
  readonly headers: ReadonlyArray<string>;
  readonly aligns: ReadonlyArray<Align>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
  /** 1-based line number of the header row. */
  readonly line: number;
}

export interface FootnoteDef {
  readonly label: string;
  readonly text: string;
  /** 1-based line number of the original definition. */
  readonly line: number;
}

export interface MarkdownStats {
  readonly words: number;
  readonly headings: number;
  readonly tables: number;
  readonly codeBlocks: number;
  readonly links: number;
  readonly readingMinutes: number;
}

export interface DiffSummary {
  readonly addedLines: number;
  readonly removedLines: number;
  /** Nearest-preceding-heading names for each changed hunk (deduped). */
  readonly changedSections: string[];
}

// ---------------------------------------------------------------------------
// Line utilities
// ---------------------------------------------------------------------------

const FENCE_RE = /^\s{0,3}(```|~~~)/;

/** Split into lines (LF or CRLF); a trailing newline does not add a line. */
export function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/**
 * Iterate line indices outside fenced code blocks. The callback receives each
 * index; fence boundaries are detected by ``` / ~~~ openers (closing fences
 * flip state back). Returns whatever the visitor accumulated.
 */
function scanOutsideFences<T>(lines: ReadonlyArray<string>, visit: (index: number, line: string) => T[]): T[] {
  const out: T[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) break;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    out.push(...visit(i, line));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Heading slugs & TOC
// ---------------------------------------------------------------------------

/**
 * standard heading slug: lowercase, strip punctuation (word chars,
 * spaces and hyphens survive), spaces to hyphens. Pure — dedupe suffixes are
 * applied by toc() which knows the document context.
 */
export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\w\- ]/g, '')
    .replace(/ /g, '-');
}

const ATX_HEADING_RE = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*[ \t]*$/;

/** Extract the ATX heading structure up to `maxDepth` (inclusive). */
function tocEntries(md: string, maxDepth: number): TocEntry[] {
  const lines = splitLines(md);
  const seen = new Map<string, number>();
  return scanOutsideFences<TocEntry>(lines, (index, line) => {
    const match = ATX_HEADING_RE.exec(line);
    if (match === null) return [];
    const level = match[1]?.length ?? 0;
    const text = (match[2] ?? '').trim();
    if (level < 1 || level > maxDepth || text.length === 0) return [];
    // Dedupe: the second "Metrics" becomes "metrics-1" (duplicate numbering).
    const base = slugifyHeading(text);
    const seenCount = seen.get(base) ?? 0;
    seen.set(base, seenCount + 1);
    const anchor = seenCount === 0 ? base : `${base}-${seenCount}`;
    return [{ level, text, anchor, line: index + 1 }];
  });
}

/** Render TOC entries as a nested markdown bullet list with anchor links. */
function renderTocTreeImpl(entries: ReadonlyArray<TocEntry>): string {
  if (entries.length === 0) return '';
  // Indent relative to the shallowest heading actually present so a document
  // that starts at ## does not get a phantom blank level.
  const minLevel = Math.min(...entries.map((entry) => entry.level));
  const lines: string[] = [];
  for (const entry of entries) {
    const depth = Math.max(0, entry.level - minLevel);
    lines.push(`${'  '.repeat(depth)}- [${entry.text}](#${entry.anchor})`);
  }
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// GFM pipe tables
// ---------------------------------------------------------------------------

/** Split one table row into trimmed cells, honoring \| escapes. */
export function splitTableRow(line: string): string[] {
  let body = line.trim();
  if (body.startsWith('|')) body = body.slice(1);
  // A trailing escaped pipe (\|) is content, not a delimiter.
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch === '\\' && body[i + 1] === '|') {
      current += '|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** Escape a cell for round-trip rendering (pipes and newlines). */
function escapeCell(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/**
 * Parse a GFM delimiter row (| :--- | ---: | ). Returns the per-column
 * alignments, or null when the line is not a delimiter row. Cell count must
 * match the header for the caller to accept it as a table.
 */
export function parseAlignmentRow(line: string): Align[] | null {
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: Align[] = [];
  for (const cell of cells) {
    if (!/^:?-+:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) aligns.push('center');
    else if (right) aligns.push('right');
    else if (left) aligns.push('left');
    else aligns.push('none');
  }
  return aligns;
}

/** Extract every GFM pipe table (header + delimiter + body rows). */
function extractTablesImpl(md: string): TableBlock[] {
  const lines = splitLines(md);
  const blocks: TableBlock[] = [];
  let i = 0;
  let inFence = false;
  while (i < lines.length) {
    const line = lines[i];
    if (line === undefined) break;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      i += 1;
      continue;
    }
    if (inFence || !line.includes('|')) {
      i += 1;
      continue;
    }
    const next = lines[i + 1];
    const aligns = next !== undefined ? parseAlignmentRow(next) : null;
    const headers = splitTableRow(line);
    if (aligns === null || aligns.length !== headers.length) {
      i += 1;
      continue;
    }
    // Consume body rows: any pipe-bearing line until a blank, a fence, a
    // heading or a non-table line ends the block.
    const rows: string[][] = [];
    let j = i + 2;
    while (j < lines.length) {
      const candidate = lines[j];
      if (
        candidate === undefined ||
        candidate.trim() === '' ||
        !candidate.includes('|') ||
        FENCE_RE.test(candidate) ||
        ATX_HEADING_RE.test(candidate)
      ) {
        break;
      }
      const cells = splitTableRow(candidate);
      // Pad short rows, truncate long ones — the header defines the arity.
      const normalized = headers.map((_, col) => cells[col] ?? '');
      rows.push(normalized);
      j += 1;
    }
    blocks.push({ headers, aligns, rows, line: i + 1 });
    i = j;
  }
  return blocks;
}

/** Alignment marker for one column at the given rendered width. */
function alignmentMarker(align: Align, width: number): string {
  const dashes = '-'.repeat(Math.max(3, width));
  switch (align) {
    case 'left':
      return `:${dashes.slice(1)}`.padEnd(Math.max(3, width), '-');
    case 'right':
      return `${dashes.slice(1)}:`.padStart(Math.max(3, width), '-');
    case 'center': {
      const inner = Math.max(3, width) - 2;
      return `:${'-'.repeat(inner)}:`;
    }
    default:
      return dashes;
  }
}

/** Render a TableBlock back to GFM (round-trips extractTables output). */
function renderTableImpl(block: TableBlock): string {
  const headers = [...block.headers];
  const rows = block.rows.map((row) => [...row]);
  // Pad every row to header arity so rendering is shape-stable.
  const normalized = rows.map((row) => headers.map((_, col) => row[col] ?? ''));
  const widths = headers.map((header, col) => {
    const cells = [header, ...normalized.map((row) => row[col] ?? '')];
    return Math.max(3, ...cells.map((cell) => cell.length));
  });
  const renderRow = (cells: ReadonlyArray<string>): string =>
    `| ${cells.map((cell, col) => escapeCell(cell).padEnd(widths[col] ?? 3, ' ')).join(' | ')} |`;
  const lines: string[] = [
    renderRow(headers),
    `| ${block.aligns.map((align, col) => alignmentMarker(align, widths[col] ?? 3)).join(' | ')} |`,
    ...normalized.map(renderRow),
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Footnotes
// ---------------------------------------------------------------------------

const FOOTNOTE_DEF_RE = /^\s{0,3}\[\^([^\]\s]+)\]:\s*(.*)$/;

/**
 * Split footnote definitions out of the body, then append a normalized
 * footnote section. Inline [^n] references are left untouched in the body.
 */
function extractFootnotesImpl(md: string): { body: string; footnotes: FootnoteDef[] } {
  const lines = splitLines(md);
  const footnotes: FootnoteDef[] = [];
  const bodyLines: string[] = [];
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) break;
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      bodyLines.push(line);
      continue;
    }
    if (inFence) {
      bodyLines.push(line);
      continue;
    }
    const match = FOOTNOTE_DEF_RE.exec(line);
    if (match !== null && match[1] !== undefined) {
      footnotes.push({ label: match[1], text: (match[2] ?? '').trim(), line: i + 1 });
      continue;
    }
    bodyLines.push(line);
  }
  let body = bodyLines.join('\n');
  if (footnotes.length > 0) {
    // Removing definition lines can leave doubled blank lines behind.
    body = body.replace(/\n{3,}/g, '\n\n');
    const section = footnotes.map((footnote) => `[^${footnote.label}]: ${footnote.text}`).join('\n');
    body = `${body.replace(/\s*$/, '')}\n\n---\n\n${section}\n`;
  }
  return { body, footnotes };
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

/** Inline link pattern; excludes images by rejecting a leading '!'. */
const LINK_RE = /(?<!!)\[[^\]\n]*\]\([^)\n]+\)/g;

function statsImpl(md: string): MarkdownStats {
  const lines = splitLines(md);

  let words = 0;
  let headings = 0;
  let codeBlocks = 0;
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      if (inFence) codeBlocks += 1; // a closing fence completes a block
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = ATX_HEADING_RE.exec(line);
    if (match !== null && (match[2] ?? '').trim().length > 0) headings += 1;
    const trimmed = line.trim();
    if (trimmed.length > 0) {
      words += trimmed.split(/\s+/).filter((token) => token.length > 0).length;
    }
  }
  if (inFence) {
    // An unclosed fence still swallows the rest — count it as one block.
    codeBlocks += 1;
  }

  const links = [...md.matchAll(LINK_RE)].length;
  const tables = extractTablesImpl(md).length;
  // 220 wpm sits mid-range for technical prose; one minute floor when any
  // words exist so a short doc does not claim zero reading time.
  const readingMinutes = words === 0 ? 0 : Math.max(1, Math.round(words / 220));
  return { words, headings, tables, codeBlocks, links, readingMinutes };
}

// ---------------------------------------------------------------------------
// Line diff (DP LCS, capped)
// ---------------------------------------------------------------------------

/** Per-side line cap; beyond this the diff truncates with an explicit note. */
const DIFF_MAX_LINES = 2_000;

type DiffOp = { readonly type: 'same' | 'del' | 'add'; readonly a: number; readonly b: number };

/** Longest-common-subsequence edit script via bottom-up DP. */
function lcsOps(a: ReadonlyArray<string>, b: ReadonlyArray<string>): DiffOp[] {
  const n = a.length;
  const m = b.length;
  // (n+1) x (m+1) table in a single flat Uint32Array (~16MB at the cap).
  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * width + j] =
        a[i] === b[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }
  const ops: DiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: 'same', a: i, b: j });
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ type: 'del', a: i, b: j });
      i += 1;
    } else {
      ops.push({ type: 'add', a: i, b: j });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: 'del', a: i, b: j });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: 'add', a: i, b: j });
    j += 1;
  }
  return ops;
}

/** Nearest preceding heading text for every line of `a` (fences honored). */
function headingMap(lines: ReadonlyArray<string>): string[] {
  const headings: string[] = [];
  let current = '(preamble)';
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence;
      headings.push(current);
      continue;
    }
    if (!inFence) {
      const match = ATX_HEADING_RE.exec(line);
      if (match !== null && (match[2] ?? '').trim().length > 0) {
        current = (match[2] as string).trim();
      }
    }
    headings.push(current);
  }
  return headings;
}

/**
 * Summarize a line-level diff: counts plus the sections (nearest preceding
 * headings in `a`) that contain changes. Inputs beyond DIFF_MAX_LINES per
 * side are truncated and the summary carries an explicit note.
 */
function diffSummaryImpl(a: string, b: string): DiffSummary {
  const linesA = splitLines(a);
  const linesB = splitLines(b);
  const truncated = linesA.length > DIFF_MAX_LINES || linesB.length > DIFF_MAX_LINES;
  const cappedA = linesA.slice(0, DIFF_MAX_LINES);
  const cappedB = linesB.slice(0, DIFF_MAX_LINES);

  const ops = lcsOps(cappedA, cappedB);
  const headingsA = headingMap(cappedA);

  let addedLines = 0;
  let removedLines = 0;
  const sections: string[] = [];
  let index = 0;
  while (index < ops.length) {
    const op = ops[index];
    if (op === undefined || op.type === 'same') {
      index += 1;
      continue;
    }
    // One hunk = a maximal run of consecutive del/add ops.
    let end = index;
    while (end < ops.length && ops[end]?.type !== 'same') end += 1;
    let hunkAdded = 0;
    let hunkRemoved = 0;
    let sectionAnchor = -1;
    for (let k = index; k < end; k += 1) {
      const step = ops[k];
      if (step === undefined) continue;
      if (step.type === 'add') {
        hunkAdded += 1;
        if (sectionAnchor === -1) sectionAnchor = Math.max(0, step.a - 1);
      } else {
        hunkRemoved += 1;
        if (sectionAnchor === -1) sectionAnchor = step.a;
      }
    }
    addedLines += hunkAdded;
    removedLines += hunkRemoved;
    const section = headingsA[Math.min(sectionAnchor, headingsA.length - 1)] ?? '(preamble)';
    if (!sections.includes(section)) sections.push(section);
    index = end;
  }

  if (truncated) {
    const note = `(diff truncated at ${DIFF_MAX_LINES} lines per side)`;
    if (!sections.includes(note)) sections.push(note);
  }
  return { addedLines, removedLines, changedSections: sections };
}

// ---------------------------------------------------------------------------
// Public surface (frozen object — one import, everything namespaced)
// ---------------------------------------------------------------------------

export const markdown = {
  /** ATX heading TOC entries up to maxDepth (default 3). */
  toc(md: string, maxDepth = 3): TocEntry[] {
    return tocEntries(md, Math.max(1, Math.min(6, maxDepth)));
  },
  /** Nested markdown-list rendering of TOC entries. */
  renderTocTree(entries: ReadonlyArray<TocEntry>): string {
    return renderTocTreeImpl(entries);
  },
  /** Every GFM pipe table with alignment capture. */
  extractTables(md: string): TableBlock[] {
    return extractTablesImpl(md);
  },
  /** Round-trip a TableBlock back to GFM. */
  renderTable(block: TableBlock): string {
    return renderTableImpl(block);
  },
  /** Hoist footnote definitions into an appended section. */
  extractFootnotes(md: string): { body: string; footnotes: FootnoteDef[] } {
    return extractFootnotesImpl(md);
  },
  /** Real content statistics. */
  stats(md: string): MarkdownStats {
    return statsImpl(md);
  },
  /** LCS line-diff summary with changed-section detection. */
  diffSummary(a: string, b: string): DiffSummary {
    return diffSummaryImpl(a, b);
  },
  /** Pure standard heading slugifier. */
  slugifyHeading,
} as const;
