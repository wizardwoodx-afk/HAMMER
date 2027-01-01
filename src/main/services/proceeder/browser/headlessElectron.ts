/**
 * ElectronHiddenBrowser — Tier 1 (headless) behind {@link HeadlessBrowserPort}.
 *
 * `open(url)` creates a hidden sandboxed `BrowserWindow`
 * (`show:false`, `sandbox:true`, `contextIsolation:true`, `offscreen:true`),
 * loads the page with a bounded timeout, extracts a {@link BrowserSnapshot}
 * with our own injected script, and destroys the window in a `finally`
 * (success or failure). `batch(actions)` (the optional batch mixin)
 * re-loads the last opened URL in a fresh hidden window, runs the acts
 * sequentially through the same injected act scripts, returns the
 * final snapshot, and likewise destroys its window in a `finally`.
 * The gated BrowserService classifies before anything here runs.
 *
 * Electron is loaded by dynamic import inside `open`, so importing this
 * module in plain Node (unit tests) touches nothing. When the Electron
 * module is unavailable or has no `BrowserWindow` (plain Node), `open`
 * throws a typed `ProceedError('browser/unavailable', …)`.
 *
 * `search` delegates to the keyless cascade in `searchProviders.ts`.
 *
 * The injected snapshot/act scripts and the raw-to-public snapshot
 * conversion are exported so the headed host (`shell/main/browserHost.ts`)
 * reuses exactly the same extraction logic.
 */
import { ProceedError } from '@shared/proceeder/core'
import {
  BROWSER_MAX_BATCH_ACTIONS,
  type BrowserActAction,
  type BrowserActKind,
  type BrowserActRequest,
  type BrowserElement,
  type BrowserSearchRequest,
  type BrowserSearchResultPage,
  type BrowserSnapshot,
  type HeadlessBrowserPort
} from '@shared/proceeder/browser'
import { KeylessSearchCascade, type SearchProvidersDeps } from './searchProviders'

export const DEFAULT_HEADLESS_LOAD_TIMEOUT_MS = 20_000
export const MAX_SNAPSHOT_TEXT_CHARS = 20_000
export const MAX_SNAPSHOT_ELEMENTS = 200

/* ------------------------------------------------------------------ */
/* Injected page scripts (our own code, run via executeJavaScript)    */
/* ------------------------------------------------------------------ */

/**
 * Snapshot extraction script. Returns
 * `{ url, title, text, elements: [{ ref, role, name, selector }] }`
 * where `selector` is a CSS path back to the element. Interactive
 * elements get refs `e0…` in document order and a `data-pw-ref`
 * attribute; the main process keeps the ref->selector map in memory and
 * strips `selector` from the public snapshot.
 */
export const BROWSER_SNAPSHOT_SCRIPT = `(() => {
  const MAX_TEXT = ${MAX_SNAPSHOT_TEXT_CHARS};
  const MAX_ELEMENTS = ${MAX_SNAPSHOT_ELEMENTS};
  const clean = (value) => String(value == null ? '' : value).replace(/\\s+/g, ' ').trim();
  const cssPath = (el) => {
    if (el.id) return el.tagName.toLowerCase() + '#' + CSS.escape(el.id);
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node.tagName.toLowerCase() !== 'body') {
      let segment = node.tagName.toLowerCase();
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
        if (siblings.length > 1) segment += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(segment);
      node = parent;
    }
    return parts.join(' > ');
  };
  const roleFor = (el) => {
    const explicit = clean(el.getAttribute('role'));
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      const type = clean(el.getAttribute('type')).toLowerCase() || 'text';
      if (type === 'button' || type === 'submit' || type === 'reset' || type === 'image') return 'button';
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'search') return 'searchbox';
      if (type === 'password') return 'textbox';
      return 'textbox';
    }
    return 'element';
  };
  const isSecretField = (el) => {
    const type = clean(el.getAttribute('type')).toLowerCase();
    if (type === 'password') return true;
    const autocomplete = clean(el.getAttribute('autocomplete')).toLowerCase();
    if (autocomplete.indexOf('password') >= 0 || autocomplete.indexOf('one-time-code') >= 0) return true;
    const hint = [el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label')]
      .map(clean).join(' ').toLowerCase();
    return /password|passcode|one[ -]?time|verification code|\\botp\\b|\\b2fa\\b/.test(hint);
  };
  const nameFor = (el) => {
    const labelledBy = clean(el.getAttribute('aria-labelledby'));
    // A secret field's value is never read: it would put a password into the
    // snapshot text handed to the model.
    const secret = isSecretField(el);
    const parts = [
      clean(el.getAttribute('aria-label')),
      labelledBy ? clean(labelledBy.split(/\\s+/).map((id) => { const t = document.getElementById(id); return t ? clean(t.textContent) : ''; }).join(' ')) : '',
      secret ? '' : clean(el.value),
      clean(el.getAttribute('placeholder')),
      clean(el.textContent),
      clean(el.getAttribute('title')),
      clean(el.getAttribute('name')),
      clean(el.id)
    ].filter(Boolean);
    let name = parts.length ? clean(parts[0]) : '';
    const type = clean(el.getAttribute('type')).toLowerCase();
    // Prefix secret fields so the service's password-ish classifier always
    // sees them, whatever their innocuous label says.
    if (secret) name = ('password ' + name).trim();
    else if (!name && type === 'password') name = 'password';
    return name.slice(0, 200);
  };
  const isInteractive = (el) => {
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && clean(el.getAttribute('type')).toLowerCase() === 'hidden') return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    if (tag === 'a' && el.hasAttribute('href')) return true;
    if (tag === 'button' || tag === 'select' || tag === 'textarea') return true;
    if (tag === 'input') return true;
    const role = clean(el.getAttribute('role')).toLowerCase();
    if (['button', 'link', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'menuitem', 'tab', 'switch'].includes(role)) return true;
    return el.hasAttribute('tabindex');
  };
  const bodyText = clean(document.body ? document.body.innerText : '');
  const elements = [];
  const all = document.querySelectorAll('a[href], button, input, select, textarea, [role], [tabindex]');
  let counter = 0;
  for (const el of all) {
    if (elements.length >= MAX_ELEMENTS) break;
    if (!isInteractive(el)) continue;
    const ref = 'e' + counter;
    counter += 1;
    try { el.setAttribute('data-pw-ref', ref); } catch (e) { /* read-only DOM: selector map still applies */ }
    elements.push({ ref, role: roleFor(el), name: nameFor(el), selector: cssPath(el) });
  }
  return {
    url: window.location.href,
    title: clean(document.title),
    text: bodyText.slice(0, MAX_TEXT),
    elements
  };
})()`

export function buildSnapshotScript(): string {
  return BROWSER_SNAPSHOT_SCRIPT
}

/**
 * Build the act script for one element. Locates the element by its
 * in-memory CSS selector first, then by the `data-pw-ref` attribute the
 * snapshot script stamped on it. `fill` uses the native value setter so
 * framework-controlled inputs observe the change, then dispatches
 * `input`/`change`. `submit` prefers the element's own form
 * (`requestSubmit`), falling back to clicking the element.
 */
export function buildActScript(input: {
  ref?: string
  selector?: string
  action: BrowserActKind
  value?: string
  key?: string
}): string {
  const refJson = JSON.stringify(input.ref ?? '')
  const selectorJson = JSON.stringify(input.selector ?? '')
  const actionJson = JSON.stringify(input.action)
  const valueJson = JSON.stringify(input.value ?? '')
  const keyJson = JSON.stringify(input.key ?? '')
  return `(() => {
  const ref = ${refJson};
  const selector = ${selectorJson};
  const action = ${actionJson};
  const value = ${valueJson};
  const key = ${keyJson};
  let el = null;
  if (selector) { try { el = document.querySelector(selector); } catch (e) { el = null; } }
  if (!el && ref) el = document.querySelector('[data-pw-ref="' + ref.replace(/"/g, '') + '"]');
  if (!el && action === 'press') el = document.activeElement || document.body;
  if (!el) return { ok: false, error: 'element not found' };
  try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* offscreen window: scroll is best-effort */ }
  if (action === 'click') {
    el.focus();
    el.click();
    return { ok: true };
  }
  if (action === 'fill') {
    el.focus();
    const isTextArea = el instanceof HTMLTextAreaElement;
    const isInput = el instanceof HTMLInputElement;
    const proto = isTextArea ? HTMLTextAreaElement.prototype : isInput ? HTMLInputElement.prototype : null;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && descriptor.set) { descriptor.set.call(el, value); }
    else if (isInput || isTextArea) { el.value = value; }
    else if (el.isContentEditable || el.getAttribute('contenteditable') !== null) { el.textContent = value; }
    else { el.value = value; }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }
  if (action === 'submit') {
    const form = el.form || (el.closest ? el.closest('form') : null);
    if (form) {
      // requestSubmit validates that the element can be a submitter and throws
      // otherwise (e.g. a text input ref): fall back instead of failing the act.
      if (typeof form.requestSubmit === 'function') {
        try { form.requestSubmit(el); return { ok: true }; } catch (e) { /* fall through */ }
      }
      form.submit();
      return { ok: true };
    }
    el.click();
    return { ok: true };
  }
  if (action === 'press') {
    if (!key) return { ok: false, error: 'press requires a key' };
    try { el.focus(); } catch (e) { /* best-effort */ }
    const opts = { key: key, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
    return { ok: true };
  }
  return { ok: false, error: 'unknown action' };
})()`
}

/* ------------------------------------------------------------------ */
/* Raw snapshot handling                                               */
/* ------------------------------------------------------------------ */

/** Raw page-side snapshot: public fields plus the internal CSS selector. */
export interface RawBrowserSnapshot {
  url: string
  title: string
  text: string
  elements: Array<BrowserElement & { selector?: string }>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Convert a raw extraction result into a public {@link BrowserSnapshot},
 * recording ref->selector pairs into `selectorMap` and dropping the
 * selectors from the returned elements.
 */
export function snapshotFromRaw(raw: unknown, selectorMap?: Map<string, string>): BrowserSnapshot {
  if (!isRecord(raw)) {
    throw new ProceedError('browser', 'Browser page returned an unreadable snapshot.')
  }
  const url = typeof raw.url === 'string' ? raw.url : ''
  const title = typeof raw.title === 'string' ? raw.title : ''
  const text = typeof raw.text === 'string' ? raw.text.slice(0, MAX_SNAPSHOT_TEXT_CHARS) : ''
  const rawElements = Array.isArray(raw.elements) ? raw.elements : []
  const elements: BrowserElement[] = []
  for (const entry of rawElements) {
    if (!isRecord(entry)) continue
    const ref = typeof entry.ref === 'string' ? entry.ref : ''
    if (!ref) continue
    const selector = typeof entry.selector === 'string' ? entry.selector : ''
    if (selectorMap && selector) selectorMap.set(ref, selector)
    elements.push({
      ref,
      role: typeof entry.role === 'string' && entry.role ? entry.role : 'element',
      name: typeof entry.name === 'string' ? entry.name.slice(0, 200) : ''
    })
    if (elements.length >= MAX_SNAPSHOT_ELEMENTS) break
  }
  return { url, title, text, elements }
}

export function assertHttpUrl(url: string, what = 'URL'): string {
  const trimmed = typeof url === 'string' ? url.trim() : ''
  if (!trimmed) {
    throw new ProceedError('browser/invalid-request', `${what} is required.`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new ProceedError('browser/invalid-request', `${what} is not a valid URL: "${trimmed.slice(0, 200)}".`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ProceedError(
      'browser/invalid-request',
      `${what} must be http or https, got "${parsed.protocol}".`
    )
  }
  return parsed.toString()
}

/* ------------------------------------------------------------------ */
/* Electron loading (dynamic, guarded)                                 */
/* ------------------------------------------------------------------ */

interface ElectronLike {
  BrowserWindow?: unknown
  default?: { BrowserWindow?: unknown }
}

export type ElectronLoader = () => Promise<ElectronLike>

export async function loadElectronModule(): Promise<ElectronLike> {
  // Dynamic import: importing this file in plain Node must not touch
  // Electron. Under plain Node the `electron` package resolves to a
  // binary path string with no BrowserWindow, which callers treat as
  // unavailable.
  const mod = (await import('electron')) as unknown as ElectronLike & string
  return typeof mod === 'object' && mod !== null ? mod : {}
}

function pickBrowserWindow(mod: ElectronLike): unknown {
  if (typeof mod.BrowserWindow === 'function') return mod.BrowserWindow
  const fallback = mod.default?.BrowserWindow
  return typeof fallback === 'function' ? fallback : null
}

/* ------------------------------------------------------------------ */
/* Hidden browser                                                      */
/* ------------------------------------------------------------------ */

export interface ElectronHiddenBrowserDeps {
  searchProvider?: { search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> }
  searchDeps?: SearchProvidersDeps
  /** Page-load timeout in ms. Default 20000. */
  loadTimeoutMs?: number
  /** Injectable Electron loader (tests); defaults to dynamic import. */
  electronLoader?: ElectronLoader
}

/** Minimal structural view of the Electron BrowserWindow we use. */
interface HiddenWindowLike {
  loadURL(url: string): Promise<unknown>
  webContents: { executeJavaScript(code: string): Promise<unknown> }
  isDestroyed(): boolean
  destroy(): void
  close(): void
}

function destroyWindow(win: HiddenWindowLike): void {
  try {
    if (typeof win.isDestroyed === 'function' && win.isDestroyed()) return
  } catch {
    /* fall through to destroy */
  }
  try {
    win.destroy()
  } catch {
    try {
      win.close()
    } catch {
      /* already gone */
    }
  }
}

async function loadWithTimeout(
  win: HiddenWindowLike,
  url: string,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new ProceedError('browser', `Timed out after ${timeoutMs}ms loading ${url}.`))
    }, timeoutMs)
  })
  try {
    await Promise.race([win.loadURL(url), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

type BrowserWindowCtor = new (options: Record<string, unknown>) => HiddenWindowLike

export class ElectronHiddenBrowser implements HeadlessBrowserPort {
  private readonly searchProvider: { search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> }
  private readonly loadTimeoutMs: number
  private readonly electronLoader: ElectronLoader
  /** Ref -> CSS selector from the most recent snapshot (in-memory only). */
  readonly selectorMap = new Map<string, string>()
  /** Last URL opened headlessly; `batch()` re-loads it in a fresh hidden window. */
  private lastOpenedUrl: string | null = null

  constructor(deps: ElectronHiddenBrowserDeps = {}) {
    this.searchProvider =
      deps.searchProvider ?? new KeylessSearchCascade(deps.searchDeps ?? {})
    this.loadTimeoutMs = deps.loadTimeoutMs ?? DEFAULT_HEADLESS_LOAD_TIMEOUT_MS
    this.electronLoader = deps.electronLoader ?? loadElectronModule
  }

  async search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    return this.searchProvider.search(req)
  }

  private async loadBrowserWindowCtor(): Promise<BrowserWindowCtor> {
    let electronMod: ElectronLike
    try {
      electronMod = await this.electronLoader()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new ProceedError(
        'browser/unavailable',
        `Electron is unavailable for the headless browser (${detail.slice(0, 200)}). Run inside the Electron shell to use Tier 1 page opens.`
      )
    }
    const BrowserWindowCtor = pickBrowserWindow(electronMod) as BrowserWindowCtor | null
    if (!BrowserWindowCtor) {
      throw new ProceedError(
        'browser/unavailable',
        'Electron is unavailable for the headless browser (no BrowserWindow in this runtime). Run inside the Electron shell to use Tier 1 page opens.'
      )
    }
    return BrowserWindowCtor
  }

  private createHiddenWindow(BrowserWindowCtor: BrowserWindowCtor): HiddenWindowLike {
    const win = new BrowserWindowCtor({
      show: false,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        offscreen: true
      }
    }) as HiddenWindowLike
    // Shape-check the instance: some environments (plain Node electron
    // shim, global test mocks) provide a BrowserWindow-shaped stub with
    // no working loadURL/executeJavaScript. That is "unavailable", not a
    // page-load failure — classify it as such instead of failing loads.
    const usable =
      win &&
      typeof win.loadURL === 'function' &&
      typeof win.webContents?.executeJavaScript === 'function'
    if (!usable) {
      try {
        win.destroy()
      } catch {
        /* stub may not implement destroy either */
      }
      throw new ProceedError(
        'browser/unavailable',
        'Electron BrowserWindow is present but unusable in this runtime (no loadURL/executeJavaScript). Run inside the Electron shell to use Tier 1 page opens.'
      )
    }
    return win
  }

  private async snapshotWindow(win: HiddenWindowLike, urlForErrors: string): Promise<BrowserSnapshot> {
    let raw: unknown
    try {
      raw = await win.webContents.executeJavaScript(buildSnapshotScript())
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new ProceedError('browser', `Failed to read ${urlForErrors}: ${detail.slice(0, 300)}`)
    }
    this.selectorMap.clear()
    return snapshotFromRaw(raw, this.selectorMap)
  }

  private async loadPage(
    win: HiddenWindowLike,
    target: string,
    timeoutMs?: number
  ): Promise<void> {
    try {
      await loadWithTimeout(win, target, timeoutMs ?? this.loadTimeoutMs)
    } catch (error) {
      if (error instanceof ProceedError) throw error
      const detail = error instanceof Error ? error.message : String(error)
      throw new ProceedError('browser', `Failed to load ${target}: ${detail.slice(0, 300)}`)
    }
  }

  async open(
    url: string,
    opts?: { signal?: AbortSignal; timeoutMs?: number }
  ): Promise<BrowserSnapshot> {
    const target = assertHttpUrl(url)
    if (opts?.signal?.aborted) {
      throw new ProceedError('browser', 'Browser open aborted.')
    }
    const BrowserWindowCtor = await this.loadBrowserWindowCtor()
    this.selectorMap.clear()
    const win = this.createHiddenWindow(BrowserWindowCtor)
    try {
      await this.loadPage(win, target, opts?.timeoutMs)
      this.lastOpenedUrl = target
      if (opts?.signal?.aborted) {
        throw new ProceedError('browser', 'Browser open aborted.')
      }
      return await this.snapshotWindow(win, target)
    } finally {
      destroyWindow(win)
    }
  }

  /**
   * Run a batch of acts sequentially in a fresh hidden window loaded
   * with `opts.url` (or the last URL passed to {@link open}), returning
   * the final snapshot. The window is destroyed in a `finally`, exactly
   * as `open` does. Refs are resolved through the selector map rebuilt
   * by a snapshot after load and refreshed after every act, so an act
   * that navigates re-addresses the new page.
   */
  async batch(
    actions: BrowserActAction[],
    opts?: { url?: string; timeoutMs?: number }
  ): Promise<BrowserSnapshot> {
    if (!Array.isArray(actions) || actions.length === 0) {
      throw new ProceedError('browser/invalid-request', 'Browser batch requires a non-empty actions array.')
    }
    if (actions.length > BROWSER_MAX_BATCH_ACTIONS) {
      throw new ProceedError(
        'browser/invalid-request',
        `Browser batch is capped at ${BROWSER_MAX_BATCH_ACTIONS} actions, got ${actions.length}.`
      )
    }
    const target = assertHttpUrl(opts?.url ?? this.lastOpenedUrl ?? '', 'Batch URL')
    const BrowserWindowCtor = await this.loadBrowserWindowCtor()
    this.selectorMap.clear()
    const win = this.createHiddenWindow(BrowserWindowCtor)
    try {
      await this.loadPage(win, target, opts?.timeoutMs)
      this.lastOpenedUrl = target
      let snapshot = await this.snapshotWindow(win, target)
      for (const act of actions) {
        const selector = act.ref ? this.selectorMap.get(act.ref) : undefined
        let outcome: unknown
        try {
          outcome = await win.webContents.executeJavaScript(
            buildActScript({
              action: act.action,
              ...(act.ref ? { ref: act.ref } : {}),
              ...(selector ? { selector } : {}),
              ...(act.value !== undefined ? { value: act.value } : {}),
              ...(act.key !== undefined ? { key: act.key } : {})
            })
          )
        } catch (error) {
          const detail = error instanceof Error ? error.message : String(error)
          throw new ProceedError('browser', `Headless batch act failed: ${detail.slice(0, 300)}`)
        }
        const result = outcome as { ok?: boolean; error?: string } | null
        if (!result || result.ok !== true) {
          throw new ProceedError(
            'browser/invalid-request',
            `Browser batch act could not find its element${act.ref ? ` (${act.ref})` : ''}: ${result?.error ?? 'unknown error'}. Re-snapshot the page.`
          )
        }
        // Refresh refs after each act (an act may have navigated).
        snapshot = await this.snapshotWindow(win, target)
      }
      return snapshot
    } finally {
      destroyWindow(win)
    }
  }
}

/** Re-exported for the headed host's act calls. */
export type { BrowserActRequest }
