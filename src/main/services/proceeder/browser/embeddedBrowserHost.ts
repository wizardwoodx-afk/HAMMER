/**
 * Headed browser host for Proceeder, backed by SelfImpulse's in-built browser.
 *
 * The standalone module shipped its own visible BrowserWindow; here the
 * headed tier is the same browser the person already uses: one dedicated
 * scope on {@link browserService} (egress-guarded, permission-denied,
 * channel-assigned sessions), navigated and read through the exact
 * snapshot/act scripts the headless tier uses. The person can always take
 * the window over directly — that is the login handoff path.
 *
 * Importing this module touches no Electron: the browser service resolves
 * its window only inside its methods (lazy-root law of the surrounding
 * service).
 */
import type {
  BrowserActRequest,
  BrowserSnapshot,
  HeadedBrowserHostPort
} from '@shared/proceeder/browser'
import { browserService } from '../../browser'
import {
  assertHttpUrl,
  buildActScript,
  buildSnapshotScript,
  snapshotFromRaw
} from './headlessElectron'

/** One dedicated scope keeps Proceeder's page out of the person's task tabs. */
export const PROCEEDER_BROWSER_SCOPE = 'proceeder-headed'

export class EmbeddedBrowserHost implements HeadedBrowserHostPort {
  /** Ref -> CSS selector from the most recent snapshot (in-memory only). */
  private readonly selectors = new Map<string, string>()

  constructor(private readonly scope: string = PROCEEDER_BROWSER_SCOPE) {}

  async open(url: string): Promise<BrowserSnapshot> {
    await browserService.open(this.scope, assertHttpUrl(url))
    browserService.show(this.scope)
    return this.snapshot()
  }

  async snapshot(): Promise<BrowserSnapshot> {
    const raw = await browserService.evaluate<unknown>(this.scope, buildSnapshotScript())
    this.selectors.clear()
    return snapshotFromRaw(raw, this.selectors)
  }

  async act(req: BrowserActRequest): Promise<BrowserSnapshot> {
    const selector = req.ref ? this.selectors.get(req.ref) : undefined
    const outcome = await browserService.evaluate<unknown>(
      this.scope,
      buildActScript({
        action: req.action ?? 'click',
        ...(req.ref ? { ref: req.ref } : {}),
        ...(selector ? { selector } : {}),
        ...(req.value !== undefined ? { value: req.value } : {}),
        ...(req.key !== undefined ? { key: req.key } : {})
      })
    )
    const result = outcome as { ok?: boolean; error?: string } | null
    if (!result || result.ok !== true) {
      throw new Error(
        `Browser act could not find its element${req.ref ? ` (${req.ref})` : ''}: ${result?.error ?? 'unknown error'}. Re-snapshot the page.`
      )
    }
    return this.snapshot()
  }

  async close(): Promise<void> {
    browserService.dispose(this.scope)
  }

  /**
   * Auth probe: is `marker` (case-sensitive) present in the current page
   * text? Fail-closed: an empty marker or a read error answers false.
   */
  async verifyAuth(marker: string): Promise<boolean> {
    if (!marker) return false
    try {
      const snapshot = await this.snapshot()
      return snapshot.text.includes(marker)
    } catch {
      return false
    }
  }
}
