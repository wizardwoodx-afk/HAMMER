/**
 * Public surface of the browser page-model engine.
 */

export type { Result } from './types'
export { err, ok } from './types'

export type {
  SiteInteractive,
  PageFieldSpec,
  FormOutcomeSpec,
  FormActionSpec,
  SyntheticPage,
  ResolvedPage,
  ConsequentialActionSpec,
  SitePageIndexEntry,
  InstructionHint,
  DynamicPageResolver,
  SiteCatalog,
  MutableSiteCatalog,
} from './sites'
export {
  axNode,
  axInteractive,
  tableAx,
  pageAx,
  fingerprintFor,
  finishPage,
  findConsequentialAction,
  resolveHintSelector,
  blankPage,
  notFoundPage,
  createSiteCatalog,
  EMPTY_SITE_CATALOG,
  resolveUrl,
} from './sites'

export type { StoredPageModel, FlattenedInteractive } from './page-model'
export {
  buildStoredPageModel,
  serializeStoredPageModel,
  deserializeStoredPageModel,
  flattenInteractive,
  countInteractive,
  axSummary,
  selectorProbe,
  probeStoredPageModel,
} from './page-model'

export type {
  CacheEntry,
  CacheRow,
  CacheWriteInput,
  CachePatch,
  ActionCacheStore,
  MissOutcome,
  ValidateOutcome,
  CacheListRow,
} from './action-cache'
export {
  urlPatternFor,
  hashInstruction,
  toEntry,
  createMemoryActionCacheStore,
  lookup,
  recordHit,
  recordMiss,
  store,
  validate,
  listCache,
  invalidateCacheEntry,
} from './action-cache'

export type {
  FormVerb,
  FillOutcome,
  CartLineView,
  DispatchRecordView,
  FormSubmitOutcome,
  FormSession,
  FormResolution,
  FormFieldView,
  FormActionView,
  FormStateView,
  FormDescriptor,
} from './forms'
export {
  clearFormState,
  formFieldForPage,
  formActionForSelector,
  parseFormVerb,
  fillFieldOnPage,
  fillField,
  submitFormOnPage,
  getFormState,
  describeForm,
} from './forms'

export type {
  ChainStep,
  ChainStepResult,
  ChainTrace,
  ChainSessionState,
  ChainStepExecution,
  ChainRunner,
  PlannedStep,
  ChainPlan,
  PlannedChainResult,
} from './chains'
export {
  MAX_CHAIN_STEPS,
  executeChain,
  goalTokens,
  indexScore,
  rankIndex,
  planChain,
  runPlannedChain,
} from './chains'
