/**
 * @cowork/engine — skillforge: bounded configuration and shared constants.
 *
 * All tunables live here with conservative defaults. `resolveSkillForgeConfig`
 * clamps every override so a bad value cannot disable a guard. The same
 * discipline applies to regex patterns and reserved names.
 */

/** All tunables for the skillforge subsystem. */
export interface SkillForgeConfig {
  readonly maxSections: number;
  readonly maxSectionChars: number;
  readonly maxBodyChars: number;
  readonly maxTests: number;
  readonly maxParams: number;
  readonly maxParamDepth: number;
  readonly maxTags: number;
  readonly maxDescriptionChars: number;
  readonly searchWeights: Readonly<{ name: number; tags: number; description: number; body: number }>;
  readonly searchTagBonus: number;
  readonly searchUsageBonus: number;
  readonly searchRecencyDays: number;
  readonly searchRecencyBonus: number;
  readonly searchMaxHits: number;
  readonly latencyEwmaAlpha: number;
  readonly latencySampleCap: number;
  readonly metricsWindowDays: number;
  readonly lintMaxMessageChars: number;
  readonly maxLineageDepth: number;
  readonly maxBundlePayloadChars: number;
}

/** Frozen production defaults. */
export const DEFAULT_SKILLFORGE_CONFIG: Readonly<SkillForgeConfig> = Object.freeze({
  maxSections: 24,
  maxSectionChars: 8_000,
  maxBodyChars: 48_000,
  maxTests: 16,
  maxParams: 24,
  maxParamDepth: 4,
  maxTags: 12,
  maxDescriptionChars: 1_200,
  searchWeights: Object.freeze({ name: 3, tags: 2.5, description: 1.5, body: 1 }),
  searchTagBonus: 1.25,
  searchUsageBonus: 0.35,
  searchRecencyDays: 30,
  searchRecencyBonus: 0.4,
  searchMaxHits: 25,
  latencyEwmaAlpha: 0.2,
  latencySampleCap: 200,
  metricsWindowDays: 30,
  lintMaxMessageChars: 240,
  maxLineageDepth: 8,
  maxBundlePayloadChars: 2_000_000,
});

/** Milliseconds per day. */
export const MS_PER_DAY = 86_400_000;

/** Skill slug grammar: lowercase kebab-case, starts with a letter, 2–64 chars. */
export const SKILL_NAME_PATTERN = /^[a-z][a-z0-9](?:[a-z0-9-]{0,62})$/;

/** Strict semver pattern. */
export const SEMVER_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** Reserved skill names that would collide with framework concepts. */
export const RESERVED_SKILL_NAMES: readonly string[] = Object.freeze([
  "compose",
  "new",
  "self",
  "null",
  "undefined",
  "skillforge",
]);

/** Body size at which the linter starts warning about reviewer fatigue. */
export const BODY_SOFT_WARN_CHARS = 20_000;

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

/**
 * Merge partial overrides over the defaults with per-field clamping. The
 * config surface is closed: typos and bad values fall back to safe defaults.
 */
export function resolveSkillForgeConfig(partial?: Partial<SkillForgeConfig>): SkillForgeConfig {
  const base = DEFAULT_SKILLFORGE_CONFIG;
  if (partial === undefined) return { ...base };
  const weights = partial.searchWeights ?? base.searchWeights;
  const pick = (value: number | undefined, min: number, max: number, fallback: number): number =>
    Math.round(clamp(value, min, max, fallback));
  return {
    maxSections: pick(partial.maxSections, 4, 64, base.maxSections),
    maxSectionChars: pick(partial.maxSectionChars, 1_000, 64_000, base.maxSectionChars),
    maxBodyChars: pick(partial.maxBodyChars, 2_000, 256_000, base.maxBodyChars),
    maxTests: pick(partial.maxTests, 1, 64, base.maxTests),
    maxParams: pick(partial.maxParams, 1, 64, base.maxParams),
    maxParamDepth: pick(partial.maxParamDepth, 1, 8, base.maxParamDepth),
    maxTags: pick(partial.maxTags, 1, 32, base.maxTags),
    maxDescriptionChars: pick(partial.maxDescriptionChars, 80, 4_000, base.maxDescriptionChars),
    searchWeights: Object.freeze({
      name: clamp(weights.name, 1, 6, base.searchWeights.name),
      tags: clamp(weights.tags, 1, 6, base.searchWeights.tags),
      description: clamp(weights.description, 0.5, 4, base.searchWeights.description),
      body: clamp(weights.body, 0.25, 3, base.searchWeights.body),
    }),
    searchTagBonus: clamp(partial.searchTagBonus, 0, 3, base.searchTagBonus),
    searchUsageBonus: clamp(partial.searchUsageBonus, 0, 2, base.searchUsageBonus),
    searchRecencyDays: pick(partial.searchRecencyDays, 1, 365, base.searchRecencyDays),
    searchRecencyBonus: clamp(partial.searchRecencyBonus, 0, 2, base.searchRecencyBonus),
    searchMaxHits: pick(partial.searchMaxHits, 5, 100, base.searchMaxHits),
    latencyEwmaAlpha: clamp(partial.latencyEwmaAlpha, 0.05, 1, base.latencyEwmaAlpha),
    latencySampleCap: pick(partial.latencySampleCap, 20, 2_000, base.latencySampleCap),
    metricsWindowDays: pick(partial.metricsWindowDays, 1, 365, base.metricsWindowDays),
    lintMaxMessageChars: pick(partial.lintMaxMessageChars, 80, 1_000, base.lintMaxMessageChars),
    maxLineageDepth: pick(partial.maxLineageDepth, 1, 32, base.maxLineageDepth),
    maxBundlePayloadChars: pick(partial.maxBundlePayloadChars, 1_000, 20_000_000, base.maxBundlePayloadChars),
  };
}
