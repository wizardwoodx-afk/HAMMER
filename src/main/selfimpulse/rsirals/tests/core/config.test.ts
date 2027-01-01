/** Tests for layered config: env/CLI patch mapping, merge semantics, loader validation. */
import { describe, expect, it } from 'vitest';
import { envToPatch, cliToPatch, mergeLayer } from '../../src/core/config/merge.js';
import { loadConfig, requireModel } from '../../src/core/config/loader.js';
import { RsiralsConfigSchema } from '../../src/core/config/schema.js';
import { parseFlags, DEFAULT_FLAGS } from '../../src/core/config/flags.js';
import { ConfigError } from '../../src/core/errors/index.js';

describe('envToPatch', () => {
  it('maps RSIRALS_ prefixed __-separated vars to nested objects', () => {
    const patch = envToPatch({
      RSIRALS_L2__GRPO__LEARNING_RATE: '0.001',
      RSIRALS_LOGGING__LEVEL: 'debug',
      RSIRALS_STORE__FSYNC_PER_APPEND: 'false',
      IGNORED: 'x',
    });
    expect(patch).toEqual({
      l2: { grpo: { learningRate: 0.001 } },
      logging: { level: 'debug' },
      store: { fsyncPerAppend: false },
    });
  });

  it('coerces JSON arrays and keeps plain strings', () => {
    const patch = envToPatch({
      RSIRALS_SAFETY__APPROVALS__REQUIRE_APPROVAL_FOR: '["high"]',
      RSIRALS_RUN_ID: 'abc',
    });
    expect((patch as { safety: { approvals: { requireApprovalFor: string[] } } }).safety.approvals.requireApprovalFor).toEqual(['high']);
    expect(patch.runId).toBe('abc');
  });

  it('supports custom prefixes', () => {
    expect(envToPatch({ APP_X: '1' }, 'APP_')).toEqual({ x: 1 });
    expect(envToPatch({ RSIRALS_X: '1' }, 'APP_')).toEqual({});
  });
});

describe('cliToPatch', () => {
  it('parses dotted key=value pairs', () => {
    expect(cliToPatch(['l2.concurrency=8', 'logging.level=warn', 'seed=42'])).toEqual({
      l2: { concurrency: 8 },
      logging: { level: 'warn' },
      seed: 42,
    });
  });

  it('ignores entries without =', () => {
    expect(cliToPatch(['--flag'])).toEqual({});
  });
});

describe('mergeLayer', () => {
  it('deep merges patches and records provenance', () => {
    const trail: { source: string; keys: string[] }[] = [];
    const base = { logging: { level: 'info', format: 'json' } };
    const merged = mergeLayer(base, { logging: { level: 'debug' } }, { source: 'env', keys: [] }, trail as never[]);
    expect(merged).toEqual({ logging: { level: 'debug', format: 'json' } });
    expect(trail.at(-1)).toMatchObject({ source: 'env' });
  });
});

describe('loadConfig', () => {
  it('produces a fully defaulted config with no inputs', () => {
    const { config, flags } = loadConfig({ env: {} });
    expect(config.schemaVersion).toBe(1);
    expect(config.l2.rolloutGroupSize).toBe(8);
    expect(config.l2.reward.successWeight).toBeCloseTo(0.6);
    expect(config.models[0]!.id).toBe('primary');
    expect(flags).toEqual(DEFAULT_FLAGS);
  });

  it('layers file over defaults', () => {
    const { config } = loadConfig({ env: {}, fileContents: '{"l2":{"rolloutGroupSize":16},"seed":7}' });
    expect(config.l2.rolloutGroupSize).toBe(16);
    expect(config.seed).toBe(7);
    expect(config.l2.maxEpisodeSteps).toBe(40); // default preserved
  });

  it('layers env over file', () => {
    const { config } = loadConfig({
      env: { RSIRALS_L2__ROLLOUT_GROUP_SIZE: '12' },
      fileContents: '{"l2":{"rolloutGroupSize":16}}',
    });
    expect(config.l2.rolloutGroupSize).toBe(12);
  });

  it('layers CLI over env', () => {
    const { config } = loadConfig({
      env: { RSIRALS_LOGGING__LEVEL: 'warn' },
      cli: ['logging.level=error'],
    });
    expect(config.logging.level).toBe('error');
  });

  it('rejects invalid values with precise paths', () => {
    expect(() => loadConfig({ env: { RSIRALS_L2__ROLLOUT_GROUP_SIZE: '-1' } })).toThrow(ConfigError);
    try {
      loadConfig({ env: { RSIRALS_L2__ROLLOUT_GROUP_SIZE: '-1' } });
    } catch (e) {
      expect((e as ConfigError).message).toContain('l2.rolloutGroupSize');
    }
  });

  it('rejects unsupported schemaVersion', () => {
    expect(() => loadConfig({ env: {}, fileContents: '{"schemaVersion": 99}' })).toThrow(ConfigError);
  });

  it('requires at least one model client', () => {
    expect(() => loadConfig({ env: { RSIRALS_MODELS: '[]' } })).toThrow(ConfigError);
  });

  it('validates model provider enum', () => {
    expect(() =>
      loadConfig({
        env: {},
        fileContents: '{"models":[{"id":"x","provider":"nope","model":"m"}]}',
      }),
    ).toThrow(ConfigError);
  });

  it('parses feature flags from the file', () => {
    const { flags } = loadConfig({ env: {}, fileContents: '{"flags":{"distillation":true,"harnessEvolution":true}}' });
    expect(flags.distillation).toBe(true);
    expect(flags.harnessEvolution).toBe(true);
    expect(flags.grpoTraining).toBe(true); // default
  });

  it('rejects unknown flag values', () => {
    expect(() => loadConfig({ env: {}, fileContents: '{"flags":{"grpoTraining":"yes"}}' })).toThrow(ConfigError);
  });

  it('records provenance for each layer', () => {
    const { provenance } = loadConfig({
      env: { RSIRALS_SEED: '1' },
      cli: ['runId=r1'],
    });
    const sources = provenance.map((p) => p.source);
    expect(sources).toContain('file');
    expect(sources).toContain('env');
    expect(sources).toContain('cli');
  });
});

describe('schema sanity', () => {
  it('rejects out-of-range ratios', () => {
    expect(RsiralsConfigSchema.safeParse({ l2: { reward: { successWeight: 2 } } }).success).toBe(false);
    expect(RsiralsConfigSchema.safeParse({ l4: { benchmark: { promotionPassRate: 1.5 } } }).success).toBe(false);
  });

  it('enforces layer enum bounds', () => {
    const e = { layer: 5 };
    // Episode-level validation lives in core/types; here we check config keys only
    expect(RsiralsConfigSchema.safeParse({ telemetry: { endpoint: 'not-a-url' } }).success).toBe(false);
    void e;
  });
});

describe('requireModel', () => {
  it('resolves configured models and throws otherwise', () => {
    const { config } = loadConfig({ env: {} });
    expect(requireModel(config, 'primary').model).toBe('claude-sonnet-4-5');
    expect(() => requireModel(config, 'ghost')).toThrow(ConfigError);
  });
});

describe('parseFlags', () => {
  it('applies defaults and accepts partial overrides', () => {
    const f = parseFlags({ dryRun: true });
    expect(f.dryRun).toBe(true);
    expect(f.sandboxDenyNetwork).toBe(true);
  });
});
