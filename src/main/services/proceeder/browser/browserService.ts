/**
 * BrowserService — the one gated surface over the two browser tiers.
 *
 * Routing:
 *  - `search(req)` always goes to the headless tier (never the headed
 *    window, agent-only, no login, no submit).
 *  - `open(url, { interactive: false })` reads through the headless tier.
 *  - `open(url, { interactive: true })` navigates the real headed window
 *    and returns its snapshot; a page that looks like a login wall emits
 *    a `handoff` event — the human signs in in the visible window.
 *
 * `act(req)` (headed tier only) is classified before anything happens,
 * in engine order:
 *  1. Blocker (human takeover / kill switch) non-null => refuse. Reads
 *     (`search`, `open`, `snapshot`) stay allowed under a blocker.
 *  2. No headed host wired => typed `browser/unavailable`.
 *  3. Any act on a password-ish element (name matches
 *     password/passcode/otp/2fa/…) => BLOCKED as a handoff
 *     (`browser/handoff-required`). The agent never types passwords,
 *     even if a confirmer would approve.
 *  4. `submit` action, or a send/pay-ish element (send/submit/post/
 *     publish/pay/payment/checkout/purchase/buy/order/book) => the
 *     confirmer decides (`kind: 'pay'` for pay-ish, else `'send'`);
 *     deny or confirmer failure => blocked error, nothing actuated.
 *  5. Otherwise the act runs on the headed host and the post-action
 *     snapshot is returned.
 *
 * Batch acts (`req.actions`, 1..20 entries; top-level fields ignored)
 * are classified as ONE unit with the same gate order: the blocker is
 * checked first, then EVERY entry is classified before anything runs —
 * a password-ish target anywhere blocks the whole batch as a handoff
 * with zero execution, and a submit/pay-ish target anywhere needs a
 * single confirmation for the whole batch (summary lists the action
 * count + kinds, secret-free; deny => blocked, zero execution). An
 * approved batch runs via the host's optional `batch()` when present,
 * else as sequential single `act` calls on the host (honestly labelled
 * `sequential-fallback` in the batch/act events). Each executed entry
 * counts as one act in {@link BrowserCounts}.
 *
 * Events are secret-free: act events carry action + ref only, never the
 * filled value. Counts track completed operations only.
 */
import {
  ProceedError,
  type BlockerPort,
  type ConfirmerPort
} from '@shared/proceeder/core'
import {
  BROWSER_MAX_BATCH_ACTIONS,
  type BrowserActAction,
  type BrowserActKind,
  type BrowserActRequest,
  type BrowserCounts,
  type BrowserElement,
  type BrowserSearchRequest,
  type BrowserSearchResultPage,
  type BrowserSnapshot,
  type BrowserTierEvent,
  type HeadedBrowserHostPort,
  type HeadlessBrowserPort
} from '@shared/proceeder/browser'
import { assertHttpUrl } from './headlessElectron'

export const BROWSER_PASSWORD_ELEMENT_RE =
  /password|passcode|\botp\b|\b2fa\b|one[-\s]?time|two[-\s]?factor|verification\s+code/i
export const BROWSER_PAY_ELEMENT_RE = /\b(?:pay|payment|payments|checkout|purchase|buy|billing|card)\b/i
export const BROWSER_SEND_ELEMENT_RE = /\b(?:send|submit|post|publish|book|order)\b|\bplace\s+order\b/i

/** Fail-closed confirmer used when none is wired: every gated act is denied. */
export const denyAllBrowserConfirmer: ConfirmerPort = {
  confirm: async () => false
}

export interface BrowserServiceDeps {
  headless: HeadlessBrowserPort
  headed?: HeadedBrowserHostPort
  /** When omitted, every gated act is DENIED (see `denyAllBrowserConfirmer`). */
  confirmer?: ConfirmerPort
  blocker?: BlockerPort
  onEvent?: (event: BrowserTierEvent) => void
  /** Countdown handed to the confirmer for gated acts. Default 15. */
  confirmCountdownSeconds?: number
}

export interface BrowserOpenOptions {
  interactive?: boolean
}

const BROWSER_ACTIONS: readonly BrowserActKind[] = ['click', 'fill', 'submit', 'press']

const LOGIN_WALL_TEXT_RE = /\b(?:sign\s*in|log\s*in|sign\s*up|log\s*into)\b/i

/** Heuristic: a snapshot that asks for credentials (password-ish element or sign-in copy + password field). */
export function isLoginWall(snapshot: BrowserSnapshot): boolean {
  const hasPasswordElement = snapshot.elements.some((el) => BROWSER_PASSWORD_ELEMENT_RE.test(el.name))
  if (hasPasswordElement) return true
  return LOGIN_WALL_TEXT_RE.test(snapshot.url) && LOGIN_WALL_TEXT_RE.test(snapshot.text)
}

export function isPasswordishElement(element: Pick<BrowserElement, 'name'> | undefined): boolean {
  return !!element && BROWSER_PASSWORD_ELEMENT_RE.test(element.name)
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export class BrowserService {
  private readonly deps: BrowserServiceDeps & { confirmer: ConfirmerPort }
  private readonly blocker: BlockerPort
  private lastHeadedSnapshot: BrowserSnapshot | null = null

  private searches = 0
  private opens = 0
  private acts = 0

  constructor(deps: BrowserServiceDeps) {
    if (!deps || typeof deps.headless?.search !== 'function' || typeof deps.headless?.open !== 'function') {
      throw new ProceedError(
        'browser/invalid-deps',
        'BrowserService requires a headless port with search() and open().'
      )
    }
    if (deps.confirmer !== undefined && typeof deps.confirmer.confirm !== 'function') {
      throw new ProceedError('browser/invalid-deps', 'BrowserService confirmer must implement confirm().')
    }
    this.deps = { ...deps, confirmer: deps.confirmer ?? denyAllBrowserConfirmer }
    this.blocker = deps.blocker ?? { blockReason: () => null }
  }

  get counts(): BrowserCounts {
    return { searches: this.searches, opens: this.opens, acts: this.acts }
  }

  getCounts(): BrowserCounts {
    return this.counts
  }

  private emit(event: BrowserTierEvent): void {
    try {
      this.deps.onEvent?.(event)
    } catch {
      /* Event consumers must never break a browser operation. */
    }
  }

  private headedOrThrow(): HeadedBrowserHostPort {
    if (!this.deps.headed) {
      throw new ProceedError(
        'browser/unavailable',
        'The headed browser is not available in this wiring. Interactive pages need a headed host (visible browser window); headless search/read still works.'
      )
    }
    return this.deps.headed
  }

  /**
   * Accept either headed-port flavour: `open`/`act` returning a snapshot,
   * or returning void with the snapshot available via `snapshot()`.
   */
  private async coerceHeadedSnapshot(
    result: unknown,
    headed: HeadedBrowserHostPort
  ): Promise<BrowserSnapshot> {
    if (
      result !== null &&
      typeof result === 'object' &&
      'url' in result &&
      'elements' in result &&
      Array.isArray((result as { elements?: unknown }).elements)
    ) {
      return result as BrowserSnapshot
    }
    return headed.snapshot()
  }

  private noteLoginWall(snapshot: BrowserSnapshot): void {
    if (isLoginWall(snapshot)) {
      this.emit({
        type: 'handoff',
        url: snapshot.url,
        reason: 'Login wall detected — sign in directly in the visible browser window; the agent never types passwords.'
      })
    }
  }

  /** Tier 1 only: search never touches the headed window. */
  async search(req: BrowserSearchRequest): Promise<BrowserSearchResultPage> {
    if (!req || typeof req.query !== 'string' || !req.query.trim()) {
      throw new ProceedError('browser/invalid-request', 'Browser search requires a non-empty query.')
    }
    const page = await this.deps.headless.search({
      query: req.query.trim(),
      ...(req.maxResults !== undefined ? { maxResults: req.maxResults } : {}),
      ...(req.signal ? { signal: req.signal } : {})
    })
    this.searches += 1
    this.emit({
      type: 'search',
      tier: 'headless',
      ...(page.provider ? { provider: page.provider } : {}),
      query: req.query.trim().slice(0, 200),
      results: page.results.length
    })
    return page
  }

  /**
   * Open a page. Non-interactive reads go headless (built for reading,
   * never logs in); interactive opens navigate the headed window so the
   * human can take over from there.
   */
  async open(url: string, opts?: BrowserOpenOptions): Promise<BrowserSnapshot> {
    const target = assertHttpUrl(url)
    if (opts?.interactive) {
      const headed = this.headedOrThrow()
      const snapshot = await this.coerceHeadedSnapshot(await headed.open(target), headed)
      this.lastHeadedSnapshot = snapshot
      this.opens += 1
      this.emit({ type: 'open', tier: 'headed', url: snapshot.url || target })
      this.noteLoginWall(snapshot)
      return snapshot
    }
    const snapshot = await this.deps.headless.open(target)
    this.opens += 1
    this.emit({ type: 'open', tier: 'headless', url: snapshot.url || target })
    this.noteLoginWall(snapshot)
    return snapshot
  }

  /** Current headed snapshot (a read; allowed under a blocker). */
  async snapshot(): Promise<BrowserSnapshot> {
    const headed = this.headedOrThrow()
    const snapshot = await headed.snapshot()
    this.lastHeadedSnapshot = snapshot
    this.emit({ type: 'snapshot', tier: 'headed', url: snapshot.url })
    return snapshot
  }

  private async headedElementForRef(ref: string): Promise<BrowserElement | undefined> {
    const cached = this.lastHeadedSnapshot
    const fromCache = cached?.elements.find((el) => el.ref === ref)
    if (fromCache) return fromCache
    const headed = this.headedOrThrow()
    const snapshot = await headed.snapshot()
    this.lastHeadedSnapshot = snapshot
    return snapshot.elements.find((el) => el.ref === ref)
  }

  /** Shape validation for one act entry (single or batch). Throws typed errors. */
  private validateActEntry(entry: BrowserActAction, where: string): void {
    if (!entry || !BROWSER_ACTIONS.includes(entry.action)) {
      throw new ProceedError(
        'browser/invalid-request',
        `Browser ${where} requires action click|fill|submit|press, got "${String(entry?.action)}".`
      )
    }
    if (entry.action === 'fill' && typeof entry.value !== 'string') {
      throw new ProceedError('browser/invalid-request', 'Browser fill requires a string value.')
    }
    if (entry.action === 'press' && (typeof entry.key !== 'string' || !entry.key.trim())) {
      throw new ProceedError('browser/invalid-request', 'Browser press requires a non-empty key.')
    }
    if ((entry.action === 'click' || entry.action === 'fill') && !entry.ref) {
      throw new ProceedError('browser/invalid-request', `Browser ${entry.action} requires an element ref.`)
    }
  }

  /** Clean copy of one act entry for the headed host (no stray fields). */
  private cleanActEntry(entry: BrowserActAction): BrowserActAction {
    return {
      action: entry.action,
      ...(entry.ref ? { ref: entry.ref } : {}),
      ...(entry.value !== undefined ? { value: entry.value } : {}),
      ...(entry.key !== undefined ? { key: entry.key } : {})
    }
  }

  /**
   * One classified act on the headed tier. See the module header for the
   * full gate order. Returns the post-action snapshot. When
   * `req.actions` is present this dispatches to the batch path and the
   * top-level fields are ignored.
   */
  async act(req: BrowserActRequest): Promise<BrowserSnapshot> {
    if (req && typeof req === 'object' && req.actions !== undefined) {
      return this.actBatch(req)
    }
    if (!req || !req.action || !BROWSER_ACTIONS.includes(req.action)) {
      throw new ProceedError(
        'browser/invalid-request',
        `Browser act requires action click|fill|submit|press, got "${String(req?.action)}".`
      )
    }
    this.validateActEntry(
      {
        action: req.action,
        ...(req.ref ? { ref: req.ref } : {}),
        ...(req.value !== undefined ? { value: req.value } : {}),
        ...(req.key !== undefined ? { key: req.key } : {})
      },
      'act'
    )
    const actionKind = req.action as BrowserActKind

    // 1. Human takeover / kill switch refuses every act (reads allowed).
    const blockReason = this.blocker.blockReason()
    if (blockReason) {
      this.emit({ type: 'blocked', action: actionKind, ...(req.ref ? { ref: req.ref } : {}), reason: blockReason })
      throw new ProceedError('browser/blocked', `Browser act refused: ${blockReason}`)
    }

    // 2. Headed tier must be wired.
    const headed = this.headedOrThrow()

    // Resolve the target element for classification (cache first).
    let element: BrowserElement | undefined
    if (req.ref) {
      element = await this.headedElementForRef(req.ref)
      if (!element) {
        throw new ProceedError(
          'browser/invalid-request',
          `Browser element ref "${req.ref}" was not found in the current snapshot. Re-open or re-snapshot the page.`
        )
      }
    }

    // 3. Password-ish element: always a handoff, never typed by the agent.
    if (element && isPasswordishElement(element)) {
      const reason =
        `Refusing to ${actionKind} on the password field "${element.name.slice(0, 80)}" — ` +
        'sign in directly in the visible browser window (handoff required).'
      this.emit({ type: 'blocked', action: actionKind, ...(req.ref ? { ref: req.ref } : {}), reason })
      this.emit({
        type: 'handoff',
        url: this.lastHeadedSnapshot?.url ?? '',
        reason: 'Password field targeted — the human must type credentials in the visible browser window.'
      })
      throw new ProceedError('browser/handoff-required', reason)
    }

    // 4. Submit / send / pay: confirmer gate (kind pay for pay-ish).
    const elementName = element?.name ?? ''
    const isPayish = BROWSER_PAY_ELEMENT_RE.test(elementName)
    const isSendish = BROWSER_SEND_ELEMENT_RE.test(elementName)
    if (actionKind === 'submit' || isPayish || isSendish) {
      const kind = isPayish ? 'pay' : 'send'
      const targetLabel = element ? `"${element.name.slice(0, 80)}"` : 'the current form'
      const summary = `Browser ${actionKind} on ${targetLabel} (${kind === 'pay' ? 'payment' : 'send'})`
      let approved = false
      try {
        approved = await this.deps.confirmer.confirm({
          kind,
          summary,
          countdownSeconds: this.deps.confirmCountdownSeconds ?? 15
        })
      } catch (error) {
        this.emit({
          type: 'blocked',
          action: actionKind,
          ...(req.ref ? { ref: req.ref } : {}),
          reason: `confirmation unavailable: ${errorMessage(error).slice(0, 200)}`
        })
        throw new ProceedError(
          'browser/blocked',
          `Browser ${actionKind} blocked: confirmation could not be obtained (${errorMessage(error).slice(0, 200)}).`
        )
      }
      if (!approved) {
        const reason = `Browser ${actionKind} on ${targetLabel} was denied (confirmation-${kind}).`
        this.emit({ type: 'blocked', action: actionKind, ...(req.ref ? { ref: req.ref } : {}), reason })
        throw new ProceedError('browser/blocked', reason)
      }
    }

    // 5. Act on the headed host; return the post-action snapshot.
    const acted = await headed.act({
      action: actionKind,
      ...(req.ref ? { ref: req.ref } : {}),
      ...(req.value !== undefined ? { value: req.value } : {}),
      ...(req.key !== undefined ? { key: req.key } : {})
    })
    const snapshot = await this.coerceHeadedSnapshot(acted, headed)
    this.lastHeadedSnapshot = snapshot
    this.acts += 1
    this.emit({
      type: 'act',
      tier: 'headed',
      action: actionKind,
      ...(req.ref ? { ref: req.ref } : {})
    })
    return snapshot
  }

  /**
   * Batch act: classify EVERY entry before anything runs (see module
   * header). Zero execution on any block; one confirmation for the
   * whole batch when any entry is submit/pay/send-ish. Executes via
   * the host's `batch()` when available, else sequential host `act`
   * calls labelled `sequential-fallback`.
   */
  private async actBatch(req: BrowserActRequest): Promise<BrowserSnapshot> {
    const actions = req.actions
    if (!Array.isArray(actions) || actions.length === 0) {
      throw new ProceedError('browser/invalid-request', 'Browser batch requires a non-empty actions array.')
    }
    if (actions.length > BROWSER_MAX_BATCH_ACTIONS) {
      throw new ProceedError(
        'browser/invalid-request',
        `Browser batch is capped at ${BROWSER_MAX_BATCH_ACTIONS} actions, got ${actions.length}.`
      )
    }
    for (const entry of actions) {
      this.validateActEntry(entry, 'batch')
    }
    const kinds = actions.map((entry) => entry.action)
    const first = actions[0] as BrowserActAction

    // 1. Human takeover / kill switch refuses the whole batch first.
    const blockReason = this.blocker.blockReason()
    if (blockReason) {
      this.emit({
        type: 'blocked',
        action: first.action,
        ...(first.ref ? { ref: first.ref } : {}),
        reason: blockReason
      })
      throw new ProceedError('browser/blocked', `Browser batch refused: ${blockReason}`)
    }

    // 2. Headed tier must be wired.
    const headed = this.headedOrThrow()

    // 3. Classify each entry before anything executes.
    const resolved: Array<{ entry: BrowserActAction; element?: BrowserElement }> = []
    for (const entry of actions) {
      let element: BrowserElement | undefined
      if (entry.ref) {
        element = await this.headedElementForRef(entry.ref)
        if (!element) {
          throw new ProceedError(
            'browser/invalid-request',
            `Browser element ref "${entry.ref}" was not found in the current snapshot. Re-open or re-snapshot the page.`
          )
        }
      }
      if (element && isPasswordishElement(element)) {
        const reason =
          `Refusing batch ${entry.action} on the password field "${element.name.slice(0, 80)}" — ` +
          'sign in directly in the visible browser window (handoff required). Nothing in this batch was executed.'
        this.emit({
          type: 'blocked',
          action: entry.action,
          ...(entry.ref ? { ref: entry.ref } : {}),
          reason
        })
        this.emit({
          type: 'handoff',
          url: this.lastHeadedSnapshot?.url ?? '',
          reason: 'Password field targeted in a batch — the human must type credentials in the visible browser window.'
        })
        throw new ProceedError('browser/handoff-required', reason)
      }
      resolved.push(element ? { entry, element } : { entry })
    }

    // 4. Submit / send / pay anywhere => ONE confirmation for the batch.
    const gated = resolved.filter(({ entry, element }) => {
      const name = element?.name ?? ''
      return (
        entry.action === 'submit' ||
        BROWSER_PAY_ELEMENT_RE.test(name) ||
        BROWSER_SEND_ELEMENT_RE.test(name)
      )
    })
    if (gated.length > 0) {
      const isPay = gated.some(({ element }) => BROWSER_PAY_ELEMENT_RE.test(element?.name ?? ''))
      const kind = isPay ? 'pay' : 'send'
      const summary =
        `Browser batch of ${actions.length} actions (${kinds.join(', ')}) — ` +
        `${kind === 'pay' ? 'payment' : 'send'} confirmation required`
      const gatedFirst = gated[0] as { entry: BrowserActAction }
      let approved = false
      try {
        approved = await this.deps.confirmer.confirm({
          kind,
          summary,
          countdownSeconds: this.deps.confirmCountdownSeconds ?? 15
        })
      } catch (error) {
        this.emit({
          type: 'blocked',
          action: gatedFirst.entry.action,
          ...(gatedFirst.entry.ref ? { ref: gatedFirst.entry.ref } : {}),
          reason: `confirmation unavailable: ${errorMessage(error).slice(0, 200)}`
        })
        throw new ProceedError(
          'browser/blocked',
          `Browser batch blocked: confirmation could not be obtained (${errorMessage(error).slice(0, 200)}).`
        )
      }
      if (!approved) {
        const reason =
          `Browser batch of ${actions.length} actions (${kinds.join(', ')}) was denied (confirmation-${kind}).`
        this.emit({
          type: 'blocked',
          action: gatedFirst.entry.action,
          ...(gatedFirst.entry.ref ? { ref: gatedFirst.entry.ref } : {}),
          reason
        })
        throw new ProceedError('browser/blocked', reason)
      }
    }

    // 5. Execute: host batch when available, else sequential acts.
    const cleaned = actions.map((entry) => this.cleanActEntry(entry))
    if (typeof headed.batch === 'function') {
      const acted = await headed.batch(cleaned)
      const snapshot = await this.coerceHeadedSnapshot(acted, headed)
      this.lastHeadedSnapshot = snapshot
      this.acts += cleaned.length
      this.emit({ type: 'batch', tier: 'headed', actions: kinds, count: cleaned.length, mode: 'batch' })
      this.emit({
        type: 'act',
        tier: 'headed',
        action: first.action,
        ...(first.ref ? { ref: first.ref } : {}),
        mode: 'batch',
        count: cleaned.length
      })
      return snapshot
    }

    let snapshot: BrowserSnapshot | null = this.lastHeadedSnapshot
    let completed = 0
    try {
      for (const entry of cleaned) {
        const acted = await headed.act(entry)
        snapshot = await this.coerceHeadedSnapshot(acted, headed)
        this.lastHeadedSnapshot = snapshot
        completed += 1
        this.emit({
          type: 'act',
          tier: 'headed',
          action: entry.action,
          ...(entry.ref ? { ref: entry.ref } : {}),
          mode: 'sequential-fallback',
          count: cleaned.length
        })
      }
    } catch (error) {
      // Honest partial progress: count what actually ran, then fail.
      this.acts += completed
      throw error
    }
    this.acts += completed
    this.emit({
      type: 'batch',
      tier: 'headed',
      actions: kinds,
      count: cleaned.length,
      mode: 'sequential-fallback'
    })
    return snapshot as BrowserSnapshot
  }

  /**
   * Auth probe on the headed tier: is `marker` present (case-sensitive)
   * in the current page text? Fail-closed: an empty marker, no headed
   * host, or a host error all answer `false` rather than throwing —
   * "not proven signed in" is the safe answer. Delegates to the host's
   * optional `verifyAuth` when implemented, else falls back to the
   * headed snapshot text.
   */
  async verifyAuth(marker: string): Promise<boolean> {
    if (!marker) return false
    const headed = this.deps.headed
    if (!headed) return false
    try {
      if (typeof headed.verifyAuth === 'function') {
        return await headed.verifyAuth(marker)
      }
      const snapshot = await this.snapshot()
      return snapshot.text.includes(marker)
    } catch {
      return false
    }
  }

  async close(): Promise<void> {
    if (this.deps.headed) {
      await this.deps.headed.close()
      this.emit({ type: 'closed', tier: 'headed' })
    }
    this.lastHeadedSnapshot = null
  }
}
