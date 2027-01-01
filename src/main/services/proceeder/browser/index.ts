/**
 * Proceeder browser barrel — two tiers behind one gated surface.
 *
 * Importing this module touches no Electron and no network: Electron is
 * loaded dynamically inside `ElectronHiddenBrowser.open`, and search
 * providers only fetch when called.
 */
export {
  KeylessSearchCascade,
  createKeylessSearchProvider,
  searchWithCascade,
  parseSearchHtml,
  parseDuckDuckGoHtml,
  parseBingHtml,
  parseBraveHtml,
  parseGenericAnchors,
  normalizeResultUrl,
  decodeHtmlEntities,
  htmlToText,
  clampMaxResults,
  SEARCH_PROVIDER_IDS,
  DEFAULT_SEARCH_TIMEOUT_MS,
  DEFAULT_SEARCH_MAX_RESULTS,
  MAX_SEARCH_RESULTS,
  type SearchProviderId,
  type SearchProvidersDeps
} from './searchProviders'

export {
  ElectronHiddenBrowser,
  loadElectronModule,
  buildSnapshotScript,
  buildActScript,
  BROWSER_SNAPSHOT_SCRIPT,
  snapshotFromRaw,
  assertHttpUrl,
  isRecord,
  DEFAULT_HEADLESS_LOAD_TIMEOUT_MS,
  MAX_SNAPSHOT_TEXT_CHARS,
  MAX_SNAPSHOT_ELEMENTS,
  type ElectronHiddenBrowserDeps,
  type ElectronLoader,
  type RawBrowserSnapshot
} from './headlessElectron'

export {
  BrowserService,
  denyAllBrowserConfirmer,
  isLoginWall,
  isPasswordishElement,
  BROWSER_PASSWORD_ELEMENT_RE,
  BROWSER_PAY_ELEMENT_RE,
  BROWSER_SEND_ELEMENT_RE,
  type BrowserServiceDeps,
  type BrowserOpenOptions
} from './browserService'

export {
  BROWSER_MAX_BATCH_ACTIONS,
  DEFAULT_HEADED_PARTITION,
  headedPartitionForVault,
  sanitizeVaultSlug,
  type BrowserActAction,
  type BrowserActKind,
  type BrowserAuthVerifyPort,
  type BrowserBatchPort
} from '@shared/proceeder/browser'

/* Test doubles (fakeBrowser.ts) are intentionally NOT re-exported from the
   production barrel; suites import the test-only module directly. */
