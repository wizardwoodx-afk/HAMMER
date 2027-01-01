/**
 * Skill body diffing for the SAGE Update operation: line-based diff between
 * versions, changelog synthesis, and a similarity gate that blocks trivial
 * or cosmetic updates from bumping versions.
 */
import { tokenize } from '../utils.js';

export interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
  /** Line number in the old (removed) or new (added) body. */
  lineNo: number;
}

export interface SkillDiff {
  added: number;
  removed: number;
  /** Token-level Jaccard similarity between old and new bodies. */
  similarity: number;
  lines: DiffLine[];
}

/**
 * LCS-based line diff between two skill bodies. O(n*m) is fine for skill
 * bodies (<< 100k chars).
 */
export function diffBodies(oldBody: string, newBody: string): SkillDiff {
  const a = oldBody.split('\n');
  const b = newBody.split('\n');
  const lcs = lcsTable(a, b);
  const lines: DiffLine[] = [];
  let added = 0;
  let removed = 0;
  let i = a.length;
  let j = b.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && a[i - 1] === b[j - 1]) {
      lines.push({ type: 'same', text: a[i - 1], lineNo: i - 1 });
      i--;
      j--;
    } else if (j > 0 && (i === 0 || lcs[i][j - 1] >= lcs[i - 1][j])) {
      lines.push({ type: 'added', text: b[j - 1], lineNo: j - 1 });
      added++;
      j--;
    } else {
      lines.push({ type: 'removed', text: a[i - 1], lineNo: i - 1 });
      removed++;
      i--;
    }
  }
  lines.reverse();
  return { added, removed, similarity: bodySimilarity(oldBody, newBody), lines };
}

function lcsTable(a: string[], b: string[]): number[][] {
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      table[i][j] = a[i - 1] === b[j - 1] ? table[i - 1][j - 1] + 1 : Math.max(table[i - 1][j], table[i][j - 1]);
    }
  }
  return table;
}

/** Token-level Jaccard similarity between two bodies. */
export function bodySimilarity(a: string, b: string): number {
  const sa = new Set(tokenize(a));
  const sb = new Set(tokenize(b));
  if (sa.size === 0 && sb.size === 0) return 1;
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) if (sb.has(t)) inter++;
  return inter / (sa.size + sb.size - inter);
}

/** Render a unified-diff-style changelog body from a diff. */
export function renderDiff(diff: SkillDiff, maxLines = 20): string {
  const out: string[] = [];
  for (const line of diff.lines) {
    if (line.type === 'same') continue;
    out.push(`${line.type === 'added' ? '+' : '-'} ${line.text.trim()}`);
    if (out.length >= maxLines) break;
  }
  return out.join('\n');
}

/**
 * Auto-changelog synthesis from a diff: names the main change categories
 * (trigger/procedure/revision-notes edits, additions, removals).
 */
export function synthesizeChangelog(oldBody: string, newBody: string): string {
  const diff = diffBodies(oldBody, newBody);
  if (diff.added === 0 && diff.removed === 0) return 'no textual changes';
  const parts: string[] = [];
  if (diff.added > 0) parts.push(`+${diff.added} lines`);
  if (diff.removed > 0) parts.push(`-${diff.removed} lines`);
  const addedText = diff.lines.filter((l) => l.type === 'added').map((l) => l.text.toLowerCase()).join(' ');
  const removedText = diff.lines.filter((l) => l.type === 'removed').map((l) => l.text.toLowerCase()).join(' ');
  if (addedText.includes('caution')) parts.push('added failure caution');
  if (addedText.includes('revision notes')) parts.push('added revision notes');
  if (removedText.includes('trigger') || addedText.includes('trigger')) parts.push('trigger adjusted');
  if (diff.removed > diff.added * 2) parts.push('procedure simplified');
  return `${parts.join(', ')} (similarity ${diff.similarity.toFixed(2)})`;
}

/**
 * Update gate: blocks version bumps for trivially different bodies.
 * A revision is 'substantive' when similarity is below the ceiling AND the
 * diff is non-empty.
 */
export function isSubstantiveRevision(oldBody: string, newBody: string, similarityCeiling = 0.97): boolean {
  const diff = diffBodies(oldBody, newBody);
  if (diff.added === 0 && diff.removed === 0) return false;
  return diff.similarity < similarityCeiling;
}

/** Summarize version history drift: how much a skill changed across versions. */
export function versionDrift(bodies: string[]): number {
  if (bodies.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < bodies.length; i++) {
    total += 1 - bodySimilarity(bodies[i - 1], bodies[i]);
  }
  return total / (bodies.length - 1);
}
