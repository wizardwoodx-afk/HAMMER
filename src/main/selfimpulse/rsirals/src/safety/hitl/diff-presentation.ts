/**
 * Diff presentation for L4 patches: converts unified diffs into a
 * human-reviewable structure (files, hunks, added/removed lines, risk flags
 * on sensitive lines), renders plain-text and compact markdown views for the
 * approval UI. Never renders more than `maxLines` (tail-truncated with a
 * marker) so a giant diff can't DoS a reviewer.
 */
export interface DiffLine {
  type: 'context' | 'added' | 'removed' | 'hunk' | 'meta';
  text: string;
  /** Line number in the new file (added/context only). */
  newLine?: number;
  /** Line number in the old file (removed/context only). */
  oldLine?: number;
  /** Why this line was flagged for attention. */
  flags: string[];
}

export interface DiffFile {
  path: string;
  hunks: DiffLine[][];
  added: number;
  removed: number;
  truncated: boolean;
}

export interface DiffPresentation {
  files: DiffFile[];
  totalAdded: number;
  totalRemoved: number;
  flagged: number;
  /** Plain-text rendering for terminal/CLI review. */
  text: string;
  /** Compact markdown for chat-based approval. */
  markdown: string;
}

const FLAG_PATTERNS: ReadonlyArray<{ re: RegExp; flag: string }> = [
  { re: /(?:password|secret|token|api[_-]?key)\s*[:=]/i, flag: 'possible-secret' },
  { re: /eval\(|new\s+Function\(/, flag: 'dynamic-eval' },
  { re: /child_process|execSync|spawnSync/, flag: 'process-spawn' },
  { re: /fs\.(?:unlink|rm|rmdir)/, flag: 'file-deletion' },
  { re: /disable|skip.*(?:test|safety|guard)/i, flag: 'guard-weakening' },
  { re: /http:\/\//, flag: 'insecure-url' },
];

/** Flag risky added lines. */
function flagLine(text: string): string[] {
  return FLAG_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.flag);
}

/** Parse a unified diff into per-file hunks. */
export function parseDiff(diff: string, maxLines = 2000): DiffPresentation {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let hunk: DiffLine[] | null = null;
  let newLine = 0;
  let oldLine = 0;
  let rendered = 0;
  let truncated = false;
  let totalAdded = 0;
  let totalRemoved = 0;
  let flagged = 0;

  const lines = diff.split('\n');
  for (const line of lines) {
    if (line.startsWith('--- ')) {
      continue;
    }
    if (line.startsWith('+++ ')) {
      const path = line.slice(4).replace(/^b\//, '');
      current = { path, hunks: [], added: 0, removed: 0, truncated: false };
      files.push(current);
      hunk = null;
      continue;
    }
    if (line.startsWith('@@')) {
      const m = line.match(/@@\s*-\d+(?:,\d+)?\s*\+(\d+)(?:,\d+)?\s*@@/);
      newLine = m ? parseInt(m[1]!, 10) : 1;
      oldLine = (() => {
        const mm = line.match(/@@\s*-(\d+)/);
        return mm ? parseInt(mm[1]!, 10) : 1;
      })();
      hunk = [{ type: 'hunk', text: line, flags: [] }];
      current?.hunks.push(hunk);
      continue;
    }
    if (!current || !hunk) continue;
    if (rendered >= maxLines) {
      truncated = true;
      current.truncated = true;
      continue;
    }
    if (line.startsWith('+')) {
      const flags = flagLine(line.slice(1));
      hunk.push({ type: 'added', text: line.slice(1), newLine: newLine++, flags });
      current.added++;
      totalAdded++;
      flagged += flags.length;
      rendered++;
    } else if (line.startsWith('-')) {
      hunk.push({ type: 'removed', text: line.slice(1), oldLine: oldLine++, flags: [] });
      current.removed++;
      totalRemoved++;
      rendered++;
    } else if (line.startsWith(' ')) {
      hunk.push({ type: 'context', text: line.slice(1), newLine: newLine++, oldLine: oldLine++, flags: [] });
      rendered++;
    }
    // ignore '\ No newline at end of file' and unknown lines
  }

  return {
    files,
    totalAdded,
    totalRemoved,
    flagged,
    text: renderText({ files, totalAdded, totalRemoved, flagged } as DiffPresentation, truncated),
    markdown: renderMarkdown({ files, totalAdded, totalRemoved, flagged } as DiffPresentation),
  };
}

function renderText(p: Pick<DiffPresentation, 'files' | 'totalAdded' | 'totalRemoved' | 'flagged'>, truncated: boolean): string {
  const out: string[] = [];
  out.push(`Files changed: ${p.files.length}  (+${p.totalAdded} / -${p.totalRemoved})  flagged lines: ${p.flagged}${truncated ? '  [TRUNCATED]' : ''}`);
  for (const f of p.files) {
    out.push('');
    out.push(`=== ${f.path} (+${f.added} / -${f.removed})${f.truncated ? ' [TRUNCATED]' : ''} ===`);
    for (const hunk of f.hunks) {
      for (const l of hunk) {
        const marker = l.type === 'added' ? '+' : l.type === 'removed' ? '-' : l.type === 'hunk' ? '@' : ' ';
        const flagTag = l.flags.length > 0 ? `  [${l.flags.join(',')}]` : '';
        out.push(`${marker} ${l.text}${flagTag}`);
      }
    }
  }
  return out.join('\n');
}

function renderMarkdown(p: Pick<DiffPresentation, 'files' | 'totalAdded' | 'totalRemoved' | 'flagged'>): string {
  const parts: string[] = [`**Diff summary:** ${p.files.length} file(s), +${p.totalAdded}/-${p.totalRemoved}, ${p.flagged} flagged line(s).`, ''];
  for (const f of p.files) {
    parts.push(`### \`${f.path}\` (+${f.added}/-${f.removed})`);
    parts.push('```diff');
    for (const hunk of f.hunks) {
      for (const l of hunk) {
        const marker = l.type === 'added' ? '+' : l.type === 'removed' ? '-' : ' ';
        parts.push(`${marker} ${l.text}`);
      }
    }
    parts.push('```');
    const fileFlags = f.hunks.flat().filter((l) => l.flags.length > 0);
    if (fileFlags.length > 0) {
      parts.push(`> ⚠️ flags: ${[...new Set(fileFlags.flatMap((l) => l.flags))].join(', ')} (lines ${fileFlags.map((l) => l.newLine ?? l.oldLine).join(', ')})`);
    }
    parts.push('');
  }
  return parts.join('\n');
}

/** Summary string used in approval subject lines. */
export function diffSummaryLine(p: DiffPresentation): string {
  const paths = p.files.map((f) => f.path).join(', ');
  const truncatedPaths = paths.length > 160 ? paths.slice(0, 157) + '...' : paths;
  return `${p.files.length} file(s) +${p.totalAdded}/-${p.totalRemoved}, ${p.flagged} flagged: ${truncatedPaths}`;
}
