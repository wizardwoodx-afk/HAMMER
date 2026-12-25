/**
 * src/training barrel: dataset taxonomy schemas, generation engine
 * (seeded RNG → templates → variant expansion → registry), validation
 * pipeline with quarantine, statistics, curriculum grouping, exports
 * (SFT/DPO/chat/HF-splits/manifest/reader), the content-module port, the
 * dataset-root resolver (env/config, canonical corpus stays out of the repo)
 * and the end-to-end build pipeline. Importable standalone; fully offline.
 */
export * from './errors.js';
export * from './schema.js';
export * from './json.js';
export * from './module.js';
export * from './curriculum.js';
export * from './dataset-root.js';
export * from './pipeline.js';
export * from './generator/index.js';
export * from './validation/index.js';
export * from './stats/index.js';
export * from './export/index.js';
