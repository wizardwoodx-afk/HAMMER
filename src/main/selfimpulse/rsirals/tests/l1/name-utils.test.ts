/**
 * Tests for skill-name utilities: slug normalization, unique assignment,
 * markdown filenames and lookup keys.
 */
import { describe, it, expect } from 'vitest';
import { slugifyName, assignUniqueName, skillFileName, nameKey } from '../../src/l1/skill-library/name-utils.js';

describe('slugifyName', () => {
  it('normalizes titles into schema-valid slugs', () => {
    expect(slugifyName('Retry HTTP with Backoff!')).toBe('retry-http-backoff'); // stopword 'with' is stripped
    expect(slugifyName('  Deploy_Staging/Canary  ')).toBe('deploy-staging-canary');
    expect(slugifyName('Fix the flaky, flaky login test (again)')).toBe('fix-flaky-flaky-login-test-again');
    expect(slugifyName('x')).toBe('unnamed-skill'); // tokens ≤1 char are stripped
  });

  it('respects the max length on word boundaries', () => {
    const slug = slugifyName('a very long skill name about deploying many microservices reliably', 24);
    expect(slug.length).toBeLessThanOrEqual(24);
    expect(slug.endsWith('-')).toBe(false);
    expect(slug).toMatch(/^[a-z0-9][a-z0-9-]*$/);
  });

  it('never returns an empty slug', () => {
    expect(slugifyName('!!! ***')).toBe('unnamed-skill');
    expect(slugifyName('')).toBe('unnamed-skill');
  });
});

describe('assignUniqueName', () => {
  it('returns the slug when free', () => {
    expect(assignUniqueName('Canary Rollout', new Set())).toBe('canary-rollout');
  });

  it('resolves collisions with numeric suffixes', () => {
    const taken = new Set(['canary-rollout', 'canary-rollout-2', 'canary-rollout-3']);
    expect(assignUniqueName('canary rollout', taken)).toBe('canary-rollout-4');
  });

  it('supports predicate-based existence checks', () => {
    const exists = (name: string): boolean => name === 'deploy-service';
    expect(assignUniqueName('deploy service', exists)).toBe('deploy-service-2');
    expect(assignUniqueName('other service', exists)).toBe('other-service');
  });

  it('truncates the base so suffixed names stay within limits', () => {
    const name = assignUniqueName('extraordinarily long descriptive skill title for regression testing purposes', new Set(['x']));
    expect(name.length).toBeLessThanOrEqual(80);
  });
});

describe('export helpers', () => {
  it('builds stable filenames and lookup keys', () => {
    expect(skillFileName('Canary Rollout', 3)).toBe('canary-rollout-v3.md');
    expect(nameKey('Deploy_Staging!')).toBe('deploy-staging');
    expect(nameKey('deploy staging')).toBe(nameKey('Deploy_Staging!'));
  });
});
