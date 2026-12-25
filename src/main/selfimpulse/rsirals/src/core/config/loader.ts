/**
 * Typed config loader: defaults file → environment → CLI, validated by the
 * root Zod schema, with migration-safe handling of older schema versions.
 */
import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { ConfigError } from '../errors/index.js';
import { parseJsonAs, parseJson } from '../utils/json.js';
import { RsiralsConfigSchema, type RsiralsConfig } from './schema.js';
import { DEFAULT_CONFIG_FILE_TEMPLATE } from './defaults.js';
import { envToPatch, cliToPatch, mergeLayer, type LayerProvenance } from './merge.js';
import { parseFlags, type FeatureFlags } from './flags.js';

export interface LoadConfigOptions {
  /** Path to defaults JSON file (skipped if undefined). */
  filePath?: string;
  /** Raw file contents override (tests). */
  fileContents?: string;
  /** Environment map (defaults to process.env-like input). */
  env?: Record<string, string | undefined>;
  /** CLI key=value overrides. */
  cli?: readonly string[];
  /** Env var prefix (default RSIRALS_). */
  envPrefix?: string;
  /** Feature flag overrides applied after validation. */
  flags?: Record<string, unknown>;
  /** Working directory used to resolve relative file paths. */
  cwd?: string;
}

export interface LoadedConfig {
  config: RsiralsConfig;
  flags: FeatureFlags;
  /** Provenance per layer, oldest first. */
  provenance: LayerProvenance[];
}

/**
 * Load, layer, migrate and validate configuration.
 * Order of precedence (lowest → highest): defaults file → env → CLI.
 * @throws ConfigError on schema violations or unsupported schema versions.
 */
export function loadConfig(opts: LoadConfigOptions = {}): LoadedConfig {
  const trail: LayerProvenance[] = [];

  // Layer 1: defaults file
  const base: Record<string, unknown> = parseJsonAs(DEFAULT_CONFIG_FILE_TEMPLATE, z.record(z.string(), z.unknown())) as Record<string, unknown>;
  let filePatch: Record<string, unknown> | undefined;
  if (opts.fileContents !== undefined) {
    filePatch = parseJson(opts.fileContents) as Record<string, unknown>;
  } else if (opts.filePath !== undefined) {
    const path = opts.cwd !== undefined && !opts.filePath.startsWith('/') ? `${opts.cwd}/${opts.filePath}` : opts.filePath;
    let contents: string;
    try {
      contents = readFileSync(path, 'utf8');
    } catch (e) {
      throw new ConfigError(`cannot read config file ${path}: ${e instanceof Error ? e.message : String(e)}`, { path });
    }
    filePatch = parseJson(contents) as Record<string, unknown>;
  }
  let merged = mergeLayer(base, filePatch, { source: 'file', keys: [], origin: opts.filePath }, trail);

  // Migration: transform older schemaVersion payloads into current shape
  merged = migrate(merged);

  // Layer 2: environment
  const env = opts.env ?? processEnvSnapshot();
  const envPatch = envToPatch(env, opts.envPrefix ?? 'RSIRALS_');
  merged = mergeLayer(merged, envPatch, { source: 'env', keys: [], origin: opts.envPrefix ?? 'RSIRALS_' }, trail);

  // Layer 3: CLI
  if (opts.cli !== undefined && opts.cli.length > 0) {
    const cliPatch = cliToPatch(opts.cli);
    merged = mergeLayer(merged, cliPatch, { source: 'cli', keys: [], origin: opts.cli.join(' ') }, trail);
  }

  // Validate everything at once; errors cite layer data via provenance
  const result = RsiralsConfigSchema.safeParse(merged);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new ConfigError(`config validation failed: ${issues.join('; ')}`, {
      issues,
      provenance: trail,
    });
  }
  const config = result.data;

  // Feature flags: parsed from the 'flags' key if present in the file, else overrides
  let flags: FeatureFlags;
  const flagsRaw = (merged as Record<string, unknown>).flags ?? opts.flags ?? {};
  try {
    flags = parseFlags(flagsRaw);
  } catch (e) {
    throw new ConfigError(`feature flags invalid: ${e instanceof Error ? e.message : String(e)}`, { flagsRaw });
  }

  return { config, flags, provenance: trail };
}

/** Snapshot process.env as a plain object (test injection point). */
function processEnvSnapshot(): Record<string, string | undefined> {
  if (typeof process === 'undefined' || !process.env) return {};
  return { ...process.env };
}

/**
 * Migrate older config payloads to the current schema. Currently supports
 * schemaVersion 1 only; unknown or missing versions are passed through and
 * validated (missing version picks up the schema default).
 */
function migrate(payload: Record<string, unknown>): Record<string, unknown> {
  const version = payload.schemaVersion;
  if (version === undefined || version === 1) return payload;
  // future: 2 -> 1 downgrade-safe transforms would live here
  throw new ConfigError(`unsupported config schemaVersion: ${String(version)}`, { found: version, supported: 1 });
}

/** Resolve a model client config by id; throws ConfigError when absent. */
export function requireModel(config: RsiralsConfig, id: string): RsiralsConfig['models'][number] {
  const m = config.models.find((c) => c.id === id);
  if (!m) {
    throw new ConfigError(`model client '${id}' not configured`, {
      available: config.models.map((c) => c.id),
    });
  }
  return m;
}
