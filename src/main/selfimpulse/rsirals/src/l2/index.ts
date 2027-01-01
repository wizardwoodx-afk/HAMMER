/**
 * RSIRALS L2 — SAGE-style RL layer barrel (rollouts, rewards, GRPO advantages,
 * trainer, replay, curriculum). Importable standalone per CONVENTIONS.md.
 */
export * from './types.js';
export * from './errors.js';
export * from './schemas.js';
export * from './rollouts/index.js';
export * from './rewards/index.js';
export * from './advantage/index.js';
export * from './trainer/index.js';
export * from './replay/index.js';
export * from './curriculum/index.js';
export * from './metrics/statistics.js';
