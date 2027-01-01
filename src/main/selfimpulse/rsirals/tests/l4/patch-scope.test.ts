/**
 * Patch scope spec: the scope guard hard-denies src/safety/ edits, secret
 * files, and limit breaches; the applier dry-runs and applies valid diffs.
 */
import { describe, expect, it } from 'vitest';
import { PatchScopeGuard, inferPatchKind, scorePatchRisk } from '../../src/l4/patching/scope-guard.js';
import { PatchApplier } from '../../src/l4/patching/patch-applier.js';
import { PatchScopeViolationError, PatchValidationError } from '../../src/l4/errors.js';
import { MemSourceStore } from './helpers.js';

const LIMITS = {
  maxFilesTouched: 5,
  maxDiffBytes: 100_000,
  maxAddedLines: 50,
  maxRemovedLines: 50,
  extraForbiddenPrefixes: ['src/frozen/'],
};

const guard = new PatchScopeGuard(LIMITS);

function diffFor(file: string, lines: string[]): string {
  return ['--- a/' + file, '+++ b/' + file, '@@ -1,1 +1,2 @@', ' original line', ...lines, ''].join('\n');
}

describe('PatchScopeGuard', () => {
  it('accepts a normal code diff within limits', () => {
    const result = guard.check(diffFor('src/agent/prompt.ts', ['+export const NEW = 1;']));
    expect(result.allowed).toBe(true);
    expect(result.files).toContain('src/agent/prompt.ts');
    expect(result.addedLines).toBe(1);
  });

  it('HARD-DENIES any edit under src/safety/', () => {
    expect(() =>
      guard.check(diffFor('src/safety/guard.ts', ['+export const GUARD = false;'])),
    ).toThrow(PatchScopeViolationError);
  });

  it('HARD-DENIES case and separator variants of forbidden paths', () => {
    // The host filesystem may be case-insensitive (Windows), and a diff header
    // may use backslashes; both must still hit the safety firewall.
    for (const file of ['src/SAFETY/guard.ts', 'SRC/Safety/guard.ts', 'src\\safety\\guard.ts']) {
      expect(() => guard.check(diffFor(file, ['+export const GUARD = false;'])), file).toThrow(PatchScopeViolationError);
    }
    const sneakyBody = [
      '--- a/src/agent/prompt.ts',
      '+++ b/src/agent/prompt.ts',
      '@@ -1,1 +1,2 @@',
      ' original line',
      '+import "../../SAFETY/guard";',
      '',
    ].join('\n');
    expect(() => guard.check(sneakyBody)).toThrow(PatchScopeViolationError);
  });

  it('HARD-DENIES paths that would leave the working-copy root', () => {
    for (const file of ['../outside.ts', 'src/agent/../../outside.ts', '/etc/passwd', 'C:/Windows/Temp/x.ts', '//server/share/x.ts']) {
      expect(() => guard.check(diffFor(file, ['+escape'])), file).toThrow(PatchScopeViolationError);
    }
  });

  it('groups a deletion under its old file, not /dev/null', () => {
    const deletion = ['--- a/src/agent/prompt.ts', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-original line', ''].join('\n');
    const result = guard.check(deletion);
    expect(result.files).toContain('src/agent/prompt.ts');
    expect(result.files).not.toContain('/dev/null');
  });

  it('HARD-DENIES edits hidden in diff bodies even with clean headers', () => {
    const sneaky = [
      '--- a/src/agent/prompt.ts',
      '+++ b/src/agent/prompt.ts',
      '@@ -1,1 +1,3 @@',
      ' original line',
      '+import "../safety/guard";',
      '+export const x = 1;',
      '',
    ].join('\n');
    expect(() => guard.check(sneaky)).toThrow(PatchScopeViolationError);
  });

  it('HARD-DENIES secret/credential files (.env, .pem, credentials)', () => {
    for (const file of ['configs/.env', 'deploy/server.pem', 'src/agent/credentials.json']) {
      expect(() => guard.check(diffFor(file, ['+secret']))).toThrow(PatchScopeViolationError);
    }
  });

  it('honors configured extra forbidden prefixes', () => {
    expect(() =>
      guard.check(diffFor('src/frozen/locked.ts', ['+nope'])),
    ).toThrow(PatchScopeViolationError);
  });

  it('denies diffs exceeding size and file-count limits', () => {
    const big = Array.from({ length: 60 }, (_, i) => `+line ${i}`).join('\n');
    expect(() => guard.check(diffFor('src/agent/big.ts', big.split('\n')))).toThrow(PatchScopeViolationError);
    const manyFiles = [
      '--- a/f1.ts', '+++ b/f1.ts', '@@ -0,0 +1,1 @@', '+one', '',
      '--- a/f2.ts', '+++ b/f2.ts', '@@ -0,0 +1,1 @@', '+two', '',
      '--- a/f3.ts', '+++ b/f3.ts', '@@ -0,0 +1,1 @@', '+three', '',
      '--- a/f4.ts', '+++ b/f4.ts', '@@ -0,0 +1,1 @@', '+four', '',
      '--- a/f5.ts', '+++ b/f5.ts', '@@ -0,0 +1,1 @@', '+five', '',
      '--- a/f6.ts', '+++ b/f6.ts', '@@ -0,0 +1,1 @@', '+six', '',
    ].join('\n');
    expect(() => guard.check(manyFiles)).toThrow(/max-files-touched/);
  });

  it('rejects structurally invalid diffs with PatchValidationError', () => {
    expect(() => guard.check('')).toThrow(PatchValidationError);
    expect(() => guard.check('this is not a diff')).toThrow(PatchValidationError);
  });

  it('infers patch kinds and scores risk for HITL routing', () => {
    expect(inferPatchKind(['src/agent/system-prompt.md'])).toBe('prompt');
    expect(inferPatchKind(['configs/tools.json'])).toBe('tool-config');
    expect(inferPatchKind(['src/agent/workflow.ts'])).toBe('workflow');
    expect(inferPatchKind(['src/agent/engine.ts'])).toBe('code');
    const codeRisk = scorePatchRisk({
      kind: 'code', files: ['src/agent/engine.ts'], addedLines: 300, removedLines: 10,
      weights: { code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 },
    });
    expect(codeRisk.risk).toBe('critical');
    const promptRisk = scorePatchRisk({
      kind: 'prompt', files: ['src/agent/prompt.md'], addedLines: 2, removedLines: 0,
      weights: { code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 },
    });
    // prompt edits inside src/agent/ carry the safety-adjacent bonus → medium
    expect(promptRisk.risk).toBe('medium');
  });
});

describe('PatchApplier', () => {
  const weights = { code: 0.6, prompt: 0.2, 'tool-config': 0.4, workflow: 0.35, nearSafetyDirBonus: 0.3, largeDiffBonus: 0.2 };
  const applier = new PatchApplier({ ...LIMITS, riskWeights: weights });

  async function sources(): Promise<MemSourceStore> {
    return MemSourceStore.fromTree({ 'src/agent/prompt.ts': 'original line\n' });
  }

  it('validates a good diff without mutating the tree (dry-run semantics)', async () => {
    const s = await sources();
    const validation = await applier.validate(diffFor('src/agent/prompt.ts', ['+export const NEW = 1;']), s);
    expect(validation.ok).toBe(true);
    expect(validation.checks.find((c) => c.name === 'dry-run')!.passed).toBe(true);
    expect(await s.readFile('src/agent/prompt.ts')).toBe('original line\n');
  });

  it('applies a good diff and records applied content hashes', async () => {
    const s = await sources();
    const applied = await applier.apply(diffFor('src/agent/prompt.ts', ['+export const NEW = 1;']), s);
    expect(applied.files).toEqual(['src/agent/prompt.ts']);
    expect(applied.appliedContentHashes['src/agent/prompt.ts']).toBeDefined();
    expect(await s.readFile('src/agent/prompt.ts')).toContain('export const NEW = 1;');
  });

  it('fails dry-run when hunk context does not match (conflict detection)', async () => {
    const s = await sources();
    await expect(applier.validate(diffFor('src/agent/prompt.ts', ['+x']), s)).resolves.toBeTruthy();
    const mismatched = await MemSourceStore.fromTree({ 'src/agent/prompt.ts': 'totally different\n' });
    await expect(applier.apply(diffFor('src/agent/prompt.ts', ['+x']), mismatched)).rejects.toBeInstanceOf(PatchValidationError);
  });

  it('allows creating a new file with a pure-addition diff', async () => {
    const s = await sources();
    const newFile = ['--- a/src/agent/new.ts', '+++ b/src/agent/new.ts', '@@ -0,0 +1,1 @@', '+export const fresh = true;', ''].join('\n');
    const applied = await applier.apply(newFile, s);
    expect(applied.files).toContain('src/agent/new.ts');
    expect(await s.readFile('src/agent/new.ts')).toContain('fresh');
  });
});
