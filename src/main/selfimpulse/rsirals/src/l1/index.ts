/**
 * Top-level barrel for the RSIRALS L1 layer (Reflect / Memory / Skill Library).
 *
 * NOTE — assumed shared exports from `../core` used across this module:
 *   Types:   Episode, EpisodeId, Trajectory, Step, Skill, SkillId,
 *            SkillLibraryEntry, ReflectionRecord, ExperienceRecord
 *   Infra:   EventBus (emit/on), ModelClient (complete(req, signal) ->
 *            Result<{text, tokensIn?, tokensOut?}, Error>), EmbeddingProvider
 *            (embed(texts, signal) -> Result<number[][], Error>), Logger,
 *            createLogger, RsiralsError, Result, ok, err
 * The L1 layer re-exports nothing from core here to avoid duplication; import
 * shared types directly from the core module.
 */
export * from './errors.js';
export * from './utils.js';
export * from './schemas/episode.js';
export * from './schemas/reflection.js';
export * from './schemas/skill.js';
export * from './schemas/memory.js';
export * from './schemas/analysis.js';
export * from './episodes/index.js';
export * from './reflection/index.js';
export * from './skill-library/index.js';
export * from './memory/index.js';
export * from './l1-engine.js';
export * from './l1-telemetry.js';
export * from './l1-loop.js';
export * from './l1-config.js';
export * from './l1-reports.js';
