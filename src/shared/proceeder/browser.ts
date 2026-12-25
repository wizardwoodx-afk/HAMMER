/**
 * Proceeder browser contracts — one surface, two tiers.
 *
 * Tier 1 (headless, agent-only): {@link HeadlessBrowserPort} searches the
 * web through keyless HTML providers and opens pages in a hidden,
 * sandboxed window. It never logs in and never submits anything.
 *
 * Tier 2 (headed, human-visible): {@link HeadedBrowserHostPort} drives the
 * real visible browser window the user can see and take over. Interactive
 * work (login, checkout, anything behind a sign-in wall) happens there —
 * by the human, in the visible window. The agent never types a password:
 * a fill/click aimed at a password-ish element is blocked as a handoff.
 *
 * Nothing here imports `electron`, `node:*`, or React, so the same types
 * serve the standalone shell, the SelfImpulse desktop app, and tests.
 * Snapshots and events are secret-free by construction: element names are
 * visible labels only, and act events never carry the filled value.
 */

export type BrowserTier = 'headless' | 'headed'

export interface BrowserSearchRequest {
  query: string
  /** Result ceiling; providers clamp to 1..20. Default 8. */
  maxResults?: number
  signal?: AbortSignal
}

export interface BrowserSearchResult {
  title: string
  url: string
  snippet: string
  /** Provider that produced the result, e.g. `duckduckgo`. */
  provider?: string
}

export interface BrowserSearchResultPage {
  query: string
  results: BrowserSearchResult[]
  /** Provider that produced this page, e.g. `bing`. */
  provider?: string
}

/** Short alias for {@link BrowserSearchResultPage}. */
export type BrowserResultPage = BrowserSearchResultPage

/** One interactive element from a page snapshot, addressed by `ref` (`e0`, `e1`, …). */
export interface BrowserElement {
  ref: string
  /** Implicit or explicit ARIA role: `link`, `button`, `textbox`, `searchbox`, … */
  role: string
  /** Visible/accessible name (label text, placeholder, value, …). Empty when unlabeled. */
  name: string
}

export interface BrowserSnapshot {
  url: string
  title: string
  /** Trimmed `innerText` of the page (bounded length). */
  text: string
  elements: BrowserElement[]
}

/** The act kinds a single (or batched) browser act can perform. */
export type BrowserActKind = 'click' | 'fill' | 'submit' | 'press'

/**
 * One entry in a batch act (see {@link BrowserActRequest.actions}).
 * `ref` addresses an element from the current snapshot; `value` is the
 * fill text (required for `fill`, never echoed into events/status);
 * `key` is the key name for `press` (e.g. `Enter`, `Escape`, `a`).
 */
export interface BrowserActAction {
  action: BrowserActKind
  /** Element ref from the current snapshot (`e0`, …). Required for click/fill. */
  ref?: string
  /** Text to fill; required for `fill`, never echoed into events or status. */
  value?: string
  /** Key name to press; required for `press` (e.g. `Enter`). */
  key?: string
}

export interface BrowserActRequest {
  /** Element ref from the current snapshot (`e0`, …). Required for click/fill. */
  ref?: string
  /**
   * Single-act kind. Optional only so a batch-only request can omit the
   * top-level fields entirely; when `actions` is present the top-level
   * `action`/`ref`/`value`/`key` are ignored and each batch entry is
   * classified and executed instead.
   */
  action?: BrowserActKind
  /** Text to fill; required for `fill`, never echoed into events or status. */
  value?: string
  /** Key name to press; required for `press`. */
  key?: string
  /**
   * Batch acts, executed in order as one gated unit: every entry is
   * classified before anything runs (a password-ish target anywhere
   * blocks the whole batch as a handoff; a submit/pay-ish target
   * anywhere needs one confirmation for the whole batch). When present,
   * the top-level `action`/`ref`/`value`/`key` are ignored. Callers
   * should keep batches to 20 entries or fewer (the tool schema and
   * the service both cap at 20).
   */
  actions?: BrowserActAction[]
}

/**
 * Optional batch-execution mixin. Ports that can run a whole batch in
 * one host call implement `batch`; ports without it keep working — the
 * service falls back to sequential single `act` calls (honestly
 * labelled `sequential-fallback` in its events).
 */
export interface BrowserBatchPort {
  batch?(actions: BrowserActAction[]): Promise<BrowserSnapshot>
}

/**
 * Optional auth-probe mixin for the headed tier: `verifyAuth(marker)`
 * answers whether the current page text contains `marker`
 * (case-sensitive substring; an empty marker is never proof).
 */
export interface BrowserAuthVerifyPort {
  verifyAuth?(marker: string): Promise<boolean>
}

/** Maximum entries in one batch act (tool schema + service both enforce). */
export const BROWSER_MAX_BATCH_ACTIONS = 20

/**
 * Default persistent partition for the headed (visible) browser window.
 * Persistent (`persist:`) so cookies/storage survive restarts — that is
 * what keeps a human's sign-in alive across launches.
 */
export const DEFAULT_HEADED_PARTITION = 'persist:proceeder-headed'

/**
 * Sanitize a vault name into a partition-safe slug: lowercase
 * alphanumerics joined by single dashes, no path separators or dots
 * (`'../evil'` → `'evil'`, `'My Vault!'` → `'my-vault'`). An empty or
 * all-symbol name falls back to `'default'`.
 */
export function sanitizeVaultSlug(vault: string): string {
  const slug = String(vault ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '')
  return slug || 'default'
}

/**
 * Persistent headed-browser partition for a vault, e.g.
 * `'personal'` → `'persist:proceeder-headed-personal'`. Each vault
 * gets its own cookie/storage partition so sign-ins never bleed across
 * vaults.
 */
export function headedPartitionForVault(vault: 'personal' | 'work' | string): string {
  return `persist:proceeder-headed-${sanitizeVaultSlug(vault)}`
}

/**
 * Tier 1 — headless, agent-only. Search and read pages; never logs in,
 * never submits. Implementations: `ElectronHiddenBrowser` (standalone
 * shell) and the keyless provider cascade behind its `search`.
 */
export interface HeadlessBrowserPort extends BrowserBatchPort {
  search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage>
  open(url: string, opts?: { signal?: AbortSignal; timeoutMs?: number }): Promise<BrowserSnapshot>
}

/**
 * Tier 2 — the real visible browser window. `open` navigates the single
 * headed window and returns its snapshot; `act` performs one classified
 * interaction and returns the post-action snapshot. The user can always
 * take over the window directly (that is the login handoff path).
 */
export interface HeadedBrowserHostPort extends BrowserBatchPort, BrowserAuthVerifyPort {
  open(url: string): Promise<BrowserSnapshot>
  snapshot(): Promise<BrowserSnapshot>
  act(req: BrowserActRequest): Promise<BrowserSnapshot>
  close(): Promise<void>
}

/**
 * Secret-free browser lifecycle events (no fill values, no page text).
 * Carried over the `proceeder:event` channel when the host wires one.
 */
export type BrowserTierEvent =
  | { type: 'search'; tier: BrowserTier; provider?: string; query: string; results: number }
  | { type: 'open'; tier: BrowserTier; url: string }
  | { type: 'snapshot'; tier: BrowserTier; url: string }
  | {
      type: 'act'
      tier: BrowserTier
      action: BrowserActKind
      ref?: string
      /**
       * For batch execution: `mode: 'batch'` marks the single summary
       * act event for a host-executed batch; `mode: 'sequential-fallback'`
       * marks each per-action act event when the service ran the batch
       * as sequential single acts because the host has no `batch`.
       */
      mode?: 'single' | 'batch' | 'sequential-fallback'
      /** Number of actions in the batch this event belongs to. */
      count?: number
    }
  | {
      type: 'batch'
      tier: BrowserTier
      /** Action kinds in execution order (secret-free; never fill values). */
      actions: BrowserActKind[]
      count: number
      mode: 'batch' | 'sequential-fallback'
    }
  | { type: 'blocked'; action: BrowserActKind; ref?: string; reason: string }
  | { type: 'handoff'; url: string; reason: string }
  | { type: 'closed'; tier: BrowserTier }

export interface BrowserCounts {
  searches: number
  opens: number
  acts: number
}
