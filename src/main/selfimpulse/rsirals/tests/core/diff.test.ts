/** Tests for the unified diff engine: differ, parser, renderer, applicator. */
import { describe, expect, it } from 'vitest';
import { diffLines, parseDiff, renderDiff, applyDiff, applyDiffText } from '../../src/core/utils/diff.js';

const SAMPLE = [
  'function add(a, b) {',
  '  return a + b;',
  '}',
  '',
  'function sub(a, b) {',
  '  return a - b;',
  '}',
].join('\n');

describe('diffLines', () => {
  it('produces no hunks for identical text', () => {
    expect(diffLines(SAMPLE, SAMPLE)).toEqual([]);
  });

  it('produces a hunk with +/- lines for an edit', () => {
    const modified = SAMPLE.replace('return a + b;', 'return a + b + 1;');
    const hunks = diffLines(SAMPLE, modified);
    expect(hunks).toHaveLength(1);
    const flat = hunks[0]!.lines.join('\n');
    expect(flat).toContain('-  return a + b;');
    expect(flat).toContain('+  return a + b + 1;');
  });

  it('round-trips: apply(diff(a,b)) === b', () => {
    const modified = SAMPLE.replace('function sub', 'function subtract').replace('a - b', 'a - b - 0');
    const text = renderDiff({ hunks: diffLines(SAMPLE, modified) });
    expect(applyDiffText(SAMPLE, text)).toBe(modified);
  });

  it('handles pure insertions at the top', () => {
    const hunks = diffLines('line1\nline2', 'line0\nline1\nline2');
    const applied = applyDiff('line1\nline2', { hunks });
    expect(applied).toBe('line0\nline1\nline2');
  });

  it('handles deletions', () => {
    const hunks = diffLines('a\nb\nc\nd', 'a\nd');
    const applied = applyDiff('a\nb\nc\nd', { hunks });
    expect(applied).toBe('a\nd');
  });
});

describe('parseDiff/renderDiff', () => {
  it('parses file headers and hunk headers', () => {
    const text = [
      '--- a/foo.ts',
      '+++ b/foo.ts',
      '@@ -1,3 +1,3 @@',
      ' ctx',
      '-old',
      '+new',
      ' ctx2',
    ].join('\n');
    const d = parseDiff(text);
    expect(d.oldFile).toBe('a/foo.ts');
    expect(d.newFile).toBe('b/foo.ts');
    expect(d.hunks).toHaveLength(1);
    expect(d.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3 });
    expect(d.hunks[0]!.lines).toEqual([' ctx', '-old', '+new', ' ctx2']);
    expect(renderDiff(d)).toBe(text + '\n');
  });

  it('parses hunk headers without counts', () => {
    const d = parseDiff('@@ -1 +1 @@\n-a\n+b');
    expect(d.hunks[0]).toMatchObject({ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1 });
  });

  it('ignores noise before first hunk', () => {
    const d = parseDiff('diff --git a/x b/x\nindex 123..456 100644\n@@ -1,1 +1,1 @@\n-a\n+b');
    expect(d.hunks).toHaveLength(1);
  });

  it('throws on a stray line inside a hunk', () => {
    expect(() => parseDiff('@@ -1,1 +1,1 @@\ngarbage')).toThrow(/unexpected line/);
  });
});

describe('applyDiff', () => {
  it('applies a well-formed diff', () => {
    const text = '@@ -1,2 +1,2 @@\n-hello\n+hi\n world';
    expect(applyDiffText('hello\nworld', text)).toBe('hi\nworld');
  });

  it('applies hunks with line-number drift via context search', () => {
    // declared position is off by 3 lines
    const text = '@@ -1,2 +1,2 @@\n-target\n+replaced\n filler';
    const source = 'x1\nx2\nx3\ntarget\nfiller';
    expect(applyDiffText(source, text)).toBe('x1\nx2\nx3\nreplaced\nfiller');
  });

  it('throws when context cannot be found', () => {
    const text = '@@ -1,2 +1,2 @@\n-missing\n+nope\n context';
    expect(() => applyDiffText('a\nb\nc', text)).toThrow(/failed to apply/);
  });

  it('applies multiple hunks in order', () => {
    const source = 'one\ntwo\nthree\nfour\nfive';
    const d = {
      hunks: [
        { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ['-one', '+ONE'] },
        { oldStart: 5, oldLines: 1, newStart: 5, newLines: 1, lines: ['-five', '+FIVE'] },
      ],
    };
    expect(applyDiff(source, d)).toBe('ONE\ntwo\nthree\nfour\nFIVE');
  });

  it('inserts lines at declared positions', () => {
    const d = { hunks: [{ oldStart: 2, oldLines: 0, newStart: 2, newLines: 1, lines: ['+inserted'] }] };
    expect(applyDiff('a\nb', d)).toBe('a\ninserted\nb');
  });

  it('preserves trailing newline semantics', () => {
    expect(applyDiffText('a\nb\n', '@@ -1,1 +1,1 @@\n-a\n+A')).toBe('A\nb\n');
    expect(applyDiffText('a\nb', '@@ -1,1 +1,1 @@\n-a\n+A')).toBe('A\nb');
  });
});
