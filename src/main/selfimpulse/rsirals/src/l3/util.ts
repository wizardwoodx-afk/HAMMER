// L3 shared utilities: JSONL serialization, sha256 artifact checksums,
// text shingling helpers shared by curation + skill-kd.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

export function sha256Hex(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** Serialize records as JSONL (one JSON object per line). */
export function toJsonl(records: readonly unknown[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n') + (records.length > 0 ? '\n' : '');
}

/** Parse JSONL text, skipping blank lines; throws on malformed lines. */
export function fromJsonl<T>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    out.push(JSON.parse(trimmed) as T);
  }
  return out;
}

export function writeJsonlSync(path: string, records: readonly unknown[]): { bytes: number; sha256: string } {
  const content = toJsonl(records);
  writeFileSync(path, content, 'utf8');
  return { bytes: Buffer.byteLength(content, 'utf8'), sha256: sha256Hex(content) };
}

/** Lowercase word shingles of size n (for minhash / dedupe). */
export function wordShingles(text: string, n = 3): string[] {
  const words = text.toLowerCase().replace(/\s+/g, ' ').trim().split(' ').filter((w) => w.length > 0);
  if (words.length < n) return words.length > 0 ? [words.join(' ')] : [];
  const out: string[] = [];
  for (let i = 0; i <= words.length - n; i++) out.push(words.slice(i, i + n).join(' '));
  return out;
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

/** Render a prompt template: replaces {task}, {history}, {scratchpad}, {role}. */
export function renderTemplate(
  template: string,
  vars: { task?: string; history?: string; scratchpad?: string; role?: string },
): string {
  return template
    .replaceAll('{task}', vars.task ?? '')
    .replaceAll('{history}', vars.history ?? '')
    .replaceAll('{scratchpad}', vars.scratchpad ?? '')
    .replaceAll('{role}', vars.role ?? '');
}

export function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : text.slice(0, maxChars - 1) + '…';
}
