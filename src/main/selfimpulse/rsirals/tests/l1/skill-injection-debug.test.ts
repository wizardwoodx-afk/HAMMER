/**
 * Tests for skill injection (prompt conditioning) and retrieval explanations.
 */
import { describe, it, expect } from 'vitest';
import { SkillEntrySchema, type SkillEntry } from '../../src/l1/schemas/skill.js';
import { SkillInjector, planSectionBudget } from '../../src/l1/skill-library/skill-injection.js';
import { explainRetrieval, renderExplanation } from '../../src/l1/skill-library/retrieval-debug.js';
import { nowIso } from '../../src/l1/utils.js';

let n = 0;
function makeSkill(overrides: {
  id?: string;
  name?: string;
  trigger?: string;
  body?: string;
  status?: SkillEntry['status'];
  taskType?: string;
  embedding?: number[];
  isMeta?: boolean;
  tags?: string[];
  applications?: number;
  successes?: number;
} = {}): SkillEntry {
  n++;
  const parsed = SkillEntrySchema.safeParse({
    id: overrides.id ?? `skx_${n}`,
    metadata: {
      name: overrides.name ?? `inject-skill-${n}`,
      description: 'A skill for injection tests with a sufficient description.',
      trigger: overrides.trigger ?? 'when deploying a service',
      taskType: overrides.taskType,
      isMeta: overrides.isMeta ?? false,
      tags: overrides.tags ?? [],
    },
    status: overrides.status ?? 'active',
    versions: [
      {
        version: 1,
        body: overrides.body ?? 'Step 1: check the deployment health endpoint. Step 2: roll forward gradually while watching error rates.',
        createdAt: nowIso(),
        digest: 'aaaaaaaaaaaa',
        changelog: '',
      },
    ],
    embedding: overrides.embedding ?? [],
    usage: {
      retrievals: 2,
      applications: overrides.applications ?? 0,
      successes: overrides.successes ?? 0,
      failures: 0,
    },
    createdAt: nowIso(),
    updatedAt: nowIso(),
  });
  if (!parsed.success) throw new Error(parsed.error.message);
  return parsed.data;
}

describe('SkillInjector', () => {
  it('renders skills into a budgeted section with metadata', () => {
    const injector = new SkillInjector({ tokenBudget: 1000, perSkillTokens: 200 });
    const skills = [
      makeSkill({ name: 'canary-rollout', body: 'Step 1: verify health. Step 2: shift 10% traffic. Step 3: promote.' }),
      makeSkill({ name: 'rollback-drill', body: 'Step 1: snapshot state. Step 2: restore and verify checksums.' }),
    ];
    const result = injector.inject(skills, 'deploy the payments api');
    expect(result.injected).toHaveLength(2);
    expect(result.skipped).toEqual([]);
    expect(result.prompt).toContain('## Applicable skills');
    expect(result.prompt).toContain('canary-rollout (v1)');
    expect(result.prompt).toContain('trigger: when deploying a service');
    expect(result.prompt).toContain('Context: deploy the payments api');
    expect(result.injected[0].truncated).toBe(false);
    expect(result.totalTokens).toBeLessThanOrEqual(1000);
  });

  it('truncates long bodies to the per-skill budget', () => {
    const injector = new SkillInjector({ perSkillTokens: 20, tokenBudget: 500 });
    const long = Array.from({ length: 60 }, (_, i) => `Step ${i}: do subtask ${i} with detail`).join(' ');
    const result = injector.inject([makeSkill({ body: long })]);
    expect(result.injected[0].truncated).toBe(true);
    expect(result.prompt).toContain('…truncated]');
    expect(result.injected[0].tokens).toBeLessThanOrEqual(45); // body ≤ 20 + label/trigger overhead
  });

  it('drops skills that exceed the total budget and reports why', () => {
    const injector = new SkillInjector({ tokenBudget: 60, perSkillTokens: 30 });
    const skills = [
      makeSkill({ name: 'fits' }),
      makeSkill({ name: 'does-not-fit', body: 'This body is deliberately long. '.repeat(30) }),
    ];
    const result = injector.inject(skills);
    expect(result.injected).toHaveLength(1);
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0].reason).toContain('budget');
  });

  it('dedupes identical procedures and enforces maxSkills', () => {
    const injector = new SkillInjector({ maxSkills: 2, tokenBudget: 2000 });
    const body = 'Step 1: identical procedure start. Step 2: identical procedure end.';
    const result = injector.inject([
      makeSkill({ name: 'first', body }),
      makeSkill({ name: 'second', body }),
      makeSkill({ name: 'third', body: 'Different opening: always dry-run deletes before executing them.' }),
      makeSkill({ name: 'fourth', body: 'Yet another distinct procedure with its own steps listed.' }),
    ]);
    expect(result.injected).toHaveLength(2);
    expect(result.skipped.some((s) => s.reason.includes('duplicate procedure'))).toBe(true);
    expect(result.skipped.some((s) => s.reason.includes('max-skills'))).toBe(true);
  });

  it('supports numbered style and returns empty prompt with no skills', () => {
    const numbered = new SkillInjector({ style: 'numbered', tokenBudget: 400 });
    const result = numbered.inject([makeSkill(), makeSkill()]);
    expect(result.prompt).toMatch(/1\. ###/);
    const empty = new SkillInjector().inject([]);
    expect(empty.prompt).toBe('');
    expect(empty.injected).toHaveLength(0);
  });
});

describe('planSectionBudget', () => {
  it('splits by weights and preserves the total', () => {
    const b = planSectionBudget(1000);
    expect(b.skills).toBe(500);
    expect(b.experiences).toBe(300);
    expect(b.memories).toBe(200);
    const noSkills = planSectionBudget(1000, {}, false);
    expect(noSkills.skills).toBe(0);
    expect(noSkills.experiences + noSkills.memories).toBe(1000);
    const custom = planSectionBudget(900, { skills: 0.2, experiences: 0.6, memories: 0.2 });
    expect(custom.skills).toBe(180);
    expect(custom.experiences).toBeGreaterThan(custom.memories);
  });
});

describe('explainRetrieval', () => {
  const library = [
    makeSkill({ id: 'a', name: 'alpha', taskType: 'deploy', embedding: [1, 0], applications: 4, successes: 4 }),
    makeSkill({ id: 'b', name: 'beta', embedding: [0, 1], status: 'deprecated' }),
    makeSkill({ id: 'c', name: 'gamma', isMeta: true }),
    makeSkill({ id: 'd', name: 'delta', tags: ['http'], embedding: [0.7, 0.7] }),
    makeSkill({ id: 'e', name: 'epsilon', applications: 0, successes: 0 }),
  ];

  it('explains scoring and filter exclusions', () => {
    const explanation = explainRetrieval(
      { text: 'deploy the service safely', taskType: 'deploy', limit: 3, minSuccessRate: 0, includeDeprecated: false, includeMeta: false, semanticWeight: 0.7 },
      library,
      ['a', 'd'],
      [1, 0],
    );
    expect(explanation.scanned).toBe(5);
    expect(explanation.returned).toBe(2);
    const alpha = explanation.contributions.find((c) => c.skillId === 'a')!;
    expect(alpha.eligible).toBe(true);
    expect(alpha.taskTypeBoost).toBeCloseTo(1.1, 5);
    expect(alpha.semanticScore).toBeCloseTo(1, 3);
    expect(alpha.successRate).toBe(1);
    const beta = explanation.contributions.find((c) => c.skillId === 'b')!;
    expect(beta.eligible).toBe(false);
    expect(beta.excludedBy).toContain('deprecated');
    const gamma = explanation.contributions.find((c) => c.skillId === 'c')!;
    expect(gamma.excludedBy).toContain('meta');
    expect(explanation.contributions[0].finalScore).toBeGreaterThanOrEqual(
      explanation.contributions[explanation.contributions.length - 1].finalScore,
    );
    expect(explanation.meanBodyTokens).toBeGreaterThan(0);
  });

  it('applies minSuccessRate and tag filters', () => {
    const withRate = explainRetrieval(
      { text: 'deploy the service safely', taskType: 'deploy', limit: 5, minSuccessRate: 0.9, includeDeprecated: true, includeMeta: true, semanticWeight: 0.7 },
      library,
      ['a'],
      [1, 0],
    );
    const beta = withRate.contributions.find((c) => c.skillId === 'b')!;
    expect(beta.eligible).toBe(true); // minSuccessRate only gates 'active' skills
    const epsilon = withRate.contributions.find((c) => c.skillId === 'e')!;
    expect(epsilon.eligible).toBe(false); // active with successRate 0 < 0.9
    expect(epsilon.excludedBy).toContain('successRate');
    const withTags = explainRetrieval(
      { text: 'http request handling', limit: 5, minSuccessRate: 0, includeDeprecated: true, includeMeta: true, semanticWeight: 0.7, tags: ['http'] },
      library,
      [],
      null,
    );
    expect(withTags.contributions.find((c) => c.skillId === 'd')!.eligible).toBe(true);
    expect(withTags.contributions.find((c) => c.skillId === 'a')!.excludedBy).toContain('tags');
  });

  it('renders a debug string', () => {
    const explanation = explainRetrieval(
      { text: 'deploy safely', taskType: 'deploy', limit: 2, minSuccessRate: 0, includeDeprecated: false, includeMeta: false, semanticWeight: 0.7 },
      library,
      ['a'],
      [1, 0],
    );
    const text = renderExplanation(explanation);
    expect(text).toContain('retrieval: scanned=5');
    expect(text).toContain('alpha final=');
    expect(text).toContain('excluded-by');
  });
});
