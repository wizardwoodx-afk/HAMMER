/**
 * Tests for the L1 config schema (validation, merge, engine conversion) and the
 * improvement reporter (window math, schema validation, markdown rendering).
 */
import { describe, it, expect } from 'vitest';
import { parseL1Config, resolveL1Config, toEngineConfig, serializeL1Config } from '../../src/l1/l1-config.js';
import { buildImprovementReport, renderReportMarkdown, renderReportLine } from '../../src/l1/l1-reports.js';
import { SkillEntrySchema } from '../../src/l1/schemas/skill.js';
import { makeEpisode } from './fakes.js';
import { nowIso } from '../../src/l1/utils.js';

describe('L1 config', () => {
  it('resolves defaults for an empty input', () => {
    const cfg = resolveL1Config();
    expect(cfg.offline).toBe(false);
    expect(cfg.scheduler.schedules).toHaveLength(2);
    expect(cfg.savePolicy.maxSavesPerEpisode).toBe(5);
    expect(cfg.edge.minRolloutGain).toBeCloseTo(0.05, 5);
    expect(cfg.metaSkills.enabled).toBe(false);
    expect(cfg.workingMemoryTokens).toBeGreaterThan(0);
  });

  it('deep-merges partial user overrides field-by-field', () => {
    const cfg = resolveL1Config({
      edge: { minRolloutGain: 0.2 },
      savePolicy: { requirePositiveEvidence: true },
      scheduler: { schedules: [{ kind: 'every-episodes', count: 3 }], errorBreakerLimit: 2 },
      metaSkills: { enabled: true, maxMetaSkills: 4 },
    });
    expect(cfg.edge.minRolloutGain).toBeCloseTo(0.2, 5);
    expect(cfg.edge.staleEpochs).toBe(30); // untouched default survives
    expect(cfg.savePolicy.requirePositiveEvidence).toBe(true);
    expect(cfg.savePolicy.maxBodyLength).toBe(20_000);
    expect(cfg.scheduler.schedules).toEqual([{ kind: 'every-episodes', count: 3 }]);
    expect(cfg.scheduler.errorBreakerLimit).toBe(2);
    expect(cfg.metaSkills.maxMetaSkills).toBe(4);
  });

  it('rejects invalid values with descriptive errors', () => {
    expect(() => parseL1Config({ compactionThreshold: -5 })).toThrow(/compactionThreshold/);
    expect(() => parseL1Config({ edge: { minRolloutGain: 12 } })).toThrow(/minRolloutGain/);
    expect(() => parseL1Config({ scheduler: { schedules: [{ kind: 'bogus' }] } })).toThrow(/invalid L1 config/);
  });

  it('converts to engine inputs and serializes', () => {
    const cfg = resolveL1Config({ metaSkills: { enabled: true } });
    const engine = toEngineConfig(cfg);
    expect(engine.metaSkills.enabled).toBe(true);
    expect(engine.consolidationEvery).toBe(25);
    const round = parseL1Config(JSON.parse(serializeL1Config(cfg)));
    expect(round).toEqual(cfg);
  });
});

describe('ImprovementReporter', () => {
  function skillEntry(): import('../../src/l1/schemas/skill.js').SkillEntry {
    const parsed = SkillEntrySchema.safeParse({
      id: 'sk_report',
      metadata: { name: 'report-skill', description: 'A skill for report tests with a good description.', trigger: 'when reporting improvement cycles', tags: [] },
      versions: [{ version: 1, body: 'Do the report procedure.', createdAt: nowIso(), digest: 'abcd1234abcd', changelog: '' }],
      usage: { retrievals: 4, applications: 3, successes: 3, failures: 0, meanRolloutGain: 0.2, decayedSuccessRate: 1 },
      createdAt: nowIso(),
      updatedAt: nowIso(),
    });
    if (!parsed.success) throw new Error(parsed.error.message);
    return parsed.data;
  }

  it('computes the window math correctly', () => {
    const episodes = [
      ...Array.from({ length: 5 }, () => makeEpisode({ outcome: 'failure', reward: 0 })),
      ...Array.from({ length: 5 }, () => makeEpisode({ outcome: 'success', reward: 1 })),
    ];
    const report = buildImprovementReport({
      episodes,
      skills: [],
      skillIdsCreated: ['sk1', 'sk2'],
      skillIdsDeprecated: ['sk9'],
      lessonsInWindow: 4,
      windowStart: '2026-01-01T00:00:00.000Z',
      costModel: { inputCostPerK: 1, outputCostPerK: 2, cachedInputCostPerK: 0, cachedInputFraction: 0 },
    });
    expect(report.episodes).toBe(10);
    expect(report.successRate).toBeCloseTo(0.5, 3);
    expect(report.baselineSuccessRate).toBe(0); // first half all failures
    expect(report.deltaSuccess).toBeGreaterThan(0.9);
    expect(report.skillsCreated).toBe(2);
    expect(report.skillsDeprecated).toBe(1);
    expect(report.lessonsLearned).toBe(4);
    expect(report.meanTokensPerEpisode).toBe(100); // per-step tokens (50 in + 50 out)
    expect(report.topFailureTaskTypes[0].count).toBe(5);
  });

  it('handles empty windows without throwing', () => {
    const report = buildImprovementReport({
      episodes: [],
      skills: [],
      skillIdsCreated: [],
      skillIdsDeprecated: [],
      lessonsInWindow: 0,
      windowStart: nowIso(),
    });
    expect(report.episodes).toBe(0);
    expect(report.deltaSuccess).toBe(0);
  });

  it('renders markdown with self-model and skills sections', () => {
    const episodes = [
      ...Array.from({ length: 4 }, () => makeEpisode({ outcome: 'failure', reward: 0, taskType: 'deploy' })),
      ...Array.from({ length: 4 }, () => makeEpisode({ outcome: 'success', reward: 1, taskType: 'deploy' })),
    ];
    const report = buildImprovementReport({
      episodes,
      skills: [skillEntry()],
      skillIdsCreated: ['sk_report'],
      skillIdsDeprecated: [],
      lessonsInWindow: 2,
      windowStart: '2026-02-01T00:00:00.000Z',
    });
    const md = renderReportMarkdown(
      report,
      {
        generatedAt: nowIso(),
        competencies: [
          { taskType: 'deploy', emaSuccess: 0.6, episodesSeen: 8, meanReward: 0.5, meanDurationMs: 1200, currentFailureStreak: 0, updatedAt: nowIso() },
        ],
        overallSuccess: 0.6,
        regressing: [],
        underobserved: ['new-type'],
      },
      [skillEntry()],
    );
    expect(md).toContain('# L1 Improvement Report');
    expect(md).toContain('success rate');
    expect(md).toContain('Self-model');
    expect(md).toContain('underobserved: new-type');
    expect(md).toContain('report-skill');
    const line = renderReportLine(report);
    expect(line).toContain('episodes=8');
    expect(line).toContain('skills+1');
    expect(line).toContain('delta=+');
  });
});
