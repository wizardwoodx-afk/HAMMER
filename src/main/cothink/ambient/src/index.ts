/** Ambient capture and auto-ingest: permission gates, extraction, dedup, and day delete. */

export * from './types.js';
export { AmbientFabric } from './fabric.js';
export type { AmbientFabricOptions } from './fabric.js';
export {
  SURFACE_PERMISSIONS,
  SURFACE_SIGNALS,
  SURFACE_SHAPES,
  SURFACE_DAY_DELETE,
  SURFACE_EXAMPLES,
  AMBIENT_EXTRACTORS,
  EXTRACTOR_SURFACES,
  EXTRACTOR_RULES,
  EXTRACTOR_EXAMPLES,
} from './defaults.js';
