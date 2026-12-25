/**
 * Exports the in-built browser facade, every family registry, and the shared
 * types the runtime and the console consume.
 */

export { LensEngine, LENS_VERSION } from './engine';
export type { LensEngineOptions } from './engine';

export * from './session/registry';
export * from './pages/registry';
export * from './reader/registry';
export * from './gather/registry';
export * from './watch/registry';
export * from './safebrowse/registry';
export * from './downloads/registry';
export * from './bookmarks/registry';
export * from './bridge/registry';
export * from './expanded/registry';

export * as LensTypes from './types';

export type {
  LensPort,
  LensState,
  LensSession,
  LensTab,
  LensPage,
  LensFetchResult,
  LensWatchTarget,
  PageDiff,
  LensDownloadRecord,
  LensBookmarkRecord,
  LensCounters,
  UrlVerdictValue,
} from './types';
