import { describe, expect, it } from 'vitest'

import { domainError } from '../shared/wireErrors'
import {
  MAX_CHAIN_STEPS,
  axNode,
  axSummary,
  buildStoredPageModel,
  countInteractive,
  createMemoryActionCacheStore,
  createSiteCatalog,
  deserializeStoredPageModel,
  err,
  executeChain,
  fillFieldOnPage,
  findConsequentialAction,
  finishPage,
  flattenInteractive,
  formFieldForPage,
  getFormState,
  hashInstruction,
  invalidateCacheEntry,
  listCache,
  lookup,
  ok,
  parseFormVerb,
  planChain,
  resolveHintSelector,
  resolveUrl,
  selectorProbe,
  serializeStoredPageModel,
  store as storeCache,
  submitFormOnPage,
  urlPatternFor,
  validate,
  clearFormState,
  type ChainRunner,
  type SiteInteractive,
  type SitePageIndexEntry,
  type SyntheticPage,
} from './index'

// ---------------------------------------------------------------------------
// Fake page models: hand-built, no browser or socket involved.
// ---------------------------------------------------------------------------

const BASE_INTERACTIVE: readonly SiteInteractive[] = [
  { selector: '#export-btn', role: 'button', name: 'Export CSV', action: 'download:csv' },
  { selector: '#invoice-8812 .approve-btn', role: 'button', name: 'Approve invoice', action: 'click:approve' },
  { selector: '#report-link', role: 'link', name: 'Reports', action: 'navigate:/reports' },
  { selector: 'nav >> text=Settings', role: 'link', name: 'Settings', action: 'navigate:/settings' },
]

const BASE_AX = axNode('root', 'Invoices', {
  children: [
    axNode('webarea', 'Invoices', {
      children: [
        axNode('main', 'main', {
          children: [
            axNode('heading', 'Invoices'),
            axNode('button', 'Export CSV', { selector: '#export-btn', actionable: true }),
            axNode('button', 'Approve invoice', { selector: '#invoice-8812 .approve-btn', actionable: true }),
            axNode('text', 'note', { selector: '#note' }),
            axNode('group', 'deep', {
              children: [
                axNode('group', 'deeper', {
                  children: [axNode('button', 'Hidden', { selector: '#hidden', actionable: true })],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  ],
})

function makePage(overrides: Partial<Omit<SyntheticPage, 'landmarkFingerprint'>> = {}): SyntheticPage {
  return finishPage({
    id: 'portal:invoices',
    url: 'https://portal.example.com/invoices',
    title: 'Invoices',
    host: 'portal.example.com',
    path: '/invoices',
    textPreview: 'Open invoices ledger with export and approval controls.',
    axTree: BASE_AX,
    interactive: BASE_INTERACTIVE,
    ssoInterstitial: false,
    ...overrides,
  })
}

function makeFormPage(): SyntheticPage {
  return makePage({
    id: 'portal:new-ticket',
    url: 'https://portal.example.com/new-ticket',
    title: 'New Ticket',
    fields: [
      { name: 'Subject', type: 'textbox', selector: '#subject', required: true },
      { name: 'Priority', type: 'select', selector: '#priority', options: ['low', 'normal', 'high'], value: 'normal' },
      { name: 'Description', type: 'textarea', selector: '#description', required: true },
    ],
    formActions: [
      {
        selector: '#submit-ticket-btn',
        label: 'Create ticket',
        outcome: { kind: 'dispatch', recordKind: 'ticket_created' },
      },
    ],
  })
}

// ---------------------------------------------------------------------------
// 1-2. Page model
// ---------------------------------------------------------------------------

describe('page model', () => {
  it('round-trips a stored page model and rejects malformed payloads', () => {
    const stored = buildStoredPageModel(makePage({ ssoInterstitial: true }), 'tier3_stealth')
    expect(stored.model.interactiveCount).toBe(4)
    expect(stored.ssoInterstitial).toBe(true)

    const parsed = deserializeStoredPageModel(serializeStoredPageModel(stored))
    expect(parsed).not.toBeNull()
    expect(parsed?.model.url).toBe('https://portal.example.com/invoices')
    expect(parsed?.model.tier).toBe('tier3_stealth')
    expect(parsed?.interactive.length).toBe(4)
    expect(parsed?.ssoInterstitial).toBe(true)

    expect(deserializeStoredPageModel('')).toBeNull()
    expect(deserializeStoredPageModel('{}')).toBeNull()
    expect(deserializeStoredPageModel('{bad json')).toBeNull()
  })

  it('walks the AX tree for flattening, counting, and depth-capped summaries', () => {
    expect(flattenInteractive(BASE_AX).map((node) => node.selector)).toEqual([
      '#export-btn',
      '#invoice-8812 .approve-btn',
      '#hidden',
    ])
    expect(countInteractive(BASE_AX)).toBe(3)
    expect(axSummary(BASE_AX, 0)).toHaveLength(1)
    expect(axSummary(BASE_AX, 2)).toHaveLength(3)
    expect(axSummary(BASE_AX, 2)[2]).toContain('main "main"')
  })
})

// ---------------------------------------------------------------------------
// 3. Selector probing
// ---------------------------------------------------------------------------

describe('selectorProbe', () => {
  it('matches exact selectors, final segments, accessible names, and misses', () => {
    const page = makePage()
    expect(selectorProbe(page.interactive, '#export-btn')?.name).toBe('Export CSV')
    expect(selectorProbe(page.interactive, '#invoice-9911 .approve-btn')?.name).toBe('Approve invoice')
    expect(selectorProbe(page.interactive, 'header >> text=Settings')?.name).toBe('Settings')
    expect(selectorProbe(page.interactive, 'text=Reports')?.name).toBe('Reports')
    expect(selectorProbe(page.interactive, 'text=Missing')).toBeNull()
    expect(selectorProbe(page.interactive, '   ')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 4-5. Key derivation
// ---------------------------------------------------------------------------

describe('cache keys', () => {
  it('collapses URLs to scheme, host, and first path segment', () => {
    expect(urlPatternFor('https://portal.example.com/invoice/8812?q=1')).toBe('https://portal.example.com/invoice')
    expect(urlPatternFor('http://PORTAL.example.com/invoices')).toBe('http://portal.example.com/invoices')
    expect(urlPatternFor('about:blank')).toBe('about:blank')
    expect(urlPatternFor('not a url')).toBe('not a url')
  })

  it('folds and truncates instruction hashes deterministically', () => {
    expect(hashInstruction('Click  EXPORT csv')).toBe(hashInstruction('click export csv'))
    expect(hashInstruction('click export csv')).toMatch(/^[0-9a-f]{12}$/)
    expect(hashInstruction('click export csv')).not.toBe(hashInstruction('click import csv'))
  })
})

// ---------------------------------------------------------------------------
// 6-7. Action cache
// ---------------------------------------------------------------------------

describe('action cache', () => {
  it('records hits, invalidates after repeated misses, and repairs on store', async () => {
    const cache = createMemoryActionCacheStore()
    const page = makePage()
    const pattern = urlPatternFor(page.url)
    const hash = hashInstruction('export the ledger')

    const entry = await storeCache(cache, 'ws-1', pattern, hash, page.landmarkFingerprint, 'playwright_locator', '#export-btn')
    expect(entry.status).toBe('valid')

    const hit = await validate(cache, 'ws-1', pattern, hash, page.interactive)
    expect(hit.kind).toBe('hit')
    if (hit.kind === 'hit') {
      expect(hit.element.name).toBe('Export CSV')
      expect(hit.entry.hitCount).toBe(1)
    }

    let lastMiss = await validate(cache, 'ws-1', pattern, hash, [])
    expect(lastMiss.kind).toBe('miss')
    if (lastMiss.kind === 'miss') expect(lastMiss.invalidated).toBe(false)
    lastMiss = await validate(cache, 'ws-1', pattern, hash, [])
    if (lastMiss.kind === 'miss') expect(lastMiss.invalidated).toBe(false)
    lastMiss = await validate(cache, 'ws-1', pattern, hash, [])
    if (lastMiss.kind === 'miss') {
      expect(lastMiss.invalidated).toBe(true)
      expect(lastMiss.entry.missCount).toBe(3)
    }
    expect(await lookup(cache, 'ws-1', pattern, hash)).toBeNull()

    const repaired = await storeCache(cache, 'ws-1', pattern, hash, page.landmarkFingerprint, 'playwright_locator', '#export-btn')
    expect(repaired.status).toBe('valid')
    expect(repaired.missCount).toBe(0)
    expect((await validate(cache, 'ws-1', pattern, hash, page.interactive)).kind).toBe('hit')
  })

  it('lists entries and invalidates by key with wire errors', async () => {
    const cache = createMemoryActionCacheStore()
    const pattern = 'https://portal.example.com/invoices'
    const hash = hashInstruction('export the ledger')
    await storeCache(cache, 'ws-2', pattern, hash, 'fingerprint', 'playwright_locator', '#export-btn')

    const listed = await listCache(cache, 'ws-2')
    expect(listed.ok).toBe(true)
    if (listed.ok) {
      expect(listed.value).toHaveLength(1)
      expect(listed.value[0]?.locator).toBe('#export-btn')
    }

    const missing = await invalidateCacheEntry(cache, 'ws-2', 'https://none.example.com/x', 'deadbeef')
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.code).toBe('NOT_FOUND')

    const invalidated = await invalidateCacheEntry(cache, 'ws-2', pattern, hash)
    expect(invalidated.ok).toBe(true)
    expect(await lookup(cache, 'ws-2', pattern, hash)).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// 8-9. Form helpers
// ---------------------------------------------------------------------------

describe('form helpers', () => {
  it('resolves fields and parses fill and submit verbs', () => {
    const page = makeFormPage()
    expect(formFieldForPage(page, 'the subject')?.selector).toBe('#subject')
    expect(formFieldForPage(page, 'subj')?.selector).toBe('#subject')
    expect(formFieldForPage(page, 'missing')).toBeNull()

    const fill = parseFormVerb('fill Subject with Hello world', page)
    expect(fill).toMatchObject({ kind: 'fill', fieldQuery: 'Subject', value: 'Hello world' })
    expect(parseFormVerb('create ticket', page)?.kind).toBe('submit')
    expect(parseFormVerb('export the ledger', page)).toBeNull()
  })

  it('validates field types, options, and length caps', () => {
    clearFormState('s-fill')
    const page = makeFormPage()
    expect(fillFieldOnPage('s-fill', page, 'Subject', 'Hello').ok).toBe(true)
    expect(fillFieldOnPage('s-fill', page, 'Subject', '   ').ok).toBe(false)

    const badOption = fillFieldOnPage('s-fill', page, 'Priority', 'urgent')
    expect(badOption.ok).toBe(false)
    if (!badOption.ok) expect(badOption.error.code).toBe('INVALID_INPUT')
    expect(fillFieldOnPage('s-fill', page, 'Priority', 'high').ok).toBe(true)
  })

  it('reports incomplete forms and stops at consequential actions', async () => {
    clearFormState('s-submit')
    const page = makeFormPage()
    const incomplete = await submitFormOnPage({ id: 's-submit' }, page, null)
    expect(incomplete.ok).toBe(true)
    if (incomplete.ok) {
      expect(incomplete.value.status).toBe('incomplete')
      expect(incomplete.value.missing).toEqual(['Subject', 'Description'])
    }

    const consequentialPage = makePage({
      id: 'portal:compose',
      url: 'https://portal.example.com/compose',
      title: 'Compose',
      formActions: [
        { selector: '#send-btn', label: 'Send', consequential: true, outcome: { kind: 'confirm' } },
      ],
    })
    const stopped = await submitFormOnPage({ id: 's-submit' }, consequentialPage, null)
    expect(stopped.ok).toBe(true)
    if (stopped.ok) {
      expect(stopped.value.status).toBe('human_takeover')
      expect(stopped.value.tier).toBe('human_takeover')
    }
  })

  it('merges cart lines and reflects them in a state snapshot', async () => {
    clearFormState('s-cart')
    const page = makePage({
      id: 'portal:product',
      url: 'https://portal.example.com/product/item-1',
      title: 'Item 1',
      fields: [{ name: 'Quantity', type: 'textbox', selector: '#qty', value: '1' }],
      formActions: [
        {
          selector: '#add-btn',
          label: 'Add to cart',
          outcome: { kind: 'cart', sku: 'item-1', productName: 'Item 1', unitPrice: 10, qtyField: '#qty' },
        },
      ],
    })
    await fillFieldOnPage('s-cart', page, 'Quantity', '2')
    const first = await submitFormOnPage({ id: 's-cart' }, page, null)
    expect(first.ok && first.value.cartLine?.qty).toBe(2)

    await fillFieldOnPage('s-cart', page, 'Quantity', '3')
    const second = await submitFormOnPage({ id: 's-cart' }, page, null)
    expect(second.ok && second.value.cartLine?.qty).toBe(5)
    expect(second.ok && second.value.cartLine?.lineTotal).toBe(50)

    const state = getFormState('s-cart', page)
    expect(state.ok && state.value.cart.itemCount).toBe(5)
    expect(state.ok && state.value.cart.subtotalUsd).toBe(50)
  })

  it('resolves a navigate outcome to a page model through an injected resolver', async () => {
    clearFormState('s-nav')
    const catalog = createSiteCatalog()
    const target = makePage({
      id: 'portal:reports',
      url: 'https://portal.example.com/reports',
      title: 'Reports',
      interactive: [],
    })
    catalog.addStaticPage('portal.example.com', '/reports', () => target)
    const snapshot = catalog.snapshot()

    const page = makePage({
      formActions: [{ selector: '#go-btn', label: 'Go', outcome: { kind: 'navigate', target: '/reports' } }],
    })
    const result = await submitFormOnPage({ id: 's-nav' }, page, null, {
      resolvePage: (url) => resolveUrl(url, snapshot).page,
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value.navigateTo).toBe('https://portal.example.com/reports')
      expect(result.value.pageModel?.url).toBe('https://portal.example.com/reports')
      expect(result.value.pageModel?.title).toBe('Reports')
    }
  })
})

// ---------------------------------------------------------------------------
// 10. Site catalog
// ---------------------------------------------------------------------------

describe('site catalog', () => {
  it('resolves static, dynamic, blank, and unknown URLs and applies hints', () => {
    const catalog = createSiteCatalog()
    catalog.addStaticPage('portal.example.com', '/invoices', () => makePage())
    catalog.addResolver((host, path) =>
      host === 'portal.example.com' && path === '/invoice/8812'
        ? {
            page: makePage({ id: 'portal:invoice:8812', url: 'https://portal.example.com/invoice/8812', title: 'Invoice 8812' }),
            url: 'https://portal.example.com/invoice/8812',
            notFound: false,
          }
        : null,
    )
    const rule = { pagePrefix: 'portal:cart', selector: '#checkout-btn', reason: 'binding order' }
    catalog.addConsequentialAction(rule)
    const hint = { pagePrefix: 'portal:invoice', keywords: ['approve'], selector: '#invoice-{id} .approve-btn', note: 'approve' }
    catalog.addHint(hint)
    const snapshot = catalog.snapshot()

    expect(resolveUrl('https://portal.example.com/invoices?q=1', snapshot).page.title).toBe('Invoices')
    expect(resolveUrl('https://portal.example.com/invoice/8812', snapshot).notFound).toBe(false)
    expect(resolveUrl('https://unknown.example.com/x', snapshot).notFound).toBe(true)
    expect(resolveUrl('about:blank', snapshot).page.id).toBe('about:blank')
    expect(resolveHintSelector(hint, 'portal:invoice:8812', 'open invoice 9911')).toBe('#invoice-9911 .approve-btn')
    expect(findConsequentialAction(snapshot.consequentialActions, 'portal:cart', '#checkout-btn')?.reason).toBe('binding order')
  })
})

// ---------------------------------------------------------------------------
// 11-13. Chain planning and execution
// ---------------------------------------------------------------------------

const CHAIN_INDEX: readonly SitePageIndexEntry[] = [
  {
    url: 'https://portal.example.com/products/item-1',
    title: 'Item 1',
    pageId: 'portal:product:item-1',
    keywords: ['product', 'sku-1001', 'item'],
    summary: 'Product detail with quantity and add-to-cart.',
  },
  {
    url: 'https://portal.example.com/cart',
    title: 'Cart',
    pageId: 'portal:cart',
    keywords: ['cart', 'checkout', 'order'],
    summary: 'Saved cart lines and totals.',
  },
  {
    url: 'https://portal.example.com/tickets',
    title: 'Tickets',
    pageId: 'portal:tickets',
    keywords: ['ticket', 'support', 'create'],
    summary: 'Ticket queue and creation form.',
  },
]

function fakeRunner(overrides: Partial<ChainRunner> = {}): ChainRunner {
  const base: ChainRunner = {
    async getSession() {
      return ok({ currentUrl: 'https://portal.example.com/invoices', takeOverActive: false })
    },
    async navigate(_sessionId, url) {
      const page = makePage({ url, title: 'Reports', interactive: [] })
      return ok({
        tier: 'tier2_semantic',
        message: 'loaded page',
        url,
        title: 'Reports',
        textPreview: 'preview',
        extractedJson: null,
        humanTakeoverRequired: false,
        pageModel: buildStoredPageModel(page, 'tier2_semantic').model,
      })
    },
    async act(_sessionId, instruction, mode) {
      if (instruction === 'fail step') return err(domainError('INTERNAL', 'boom'))
      if (instruction === 'takeover') {
        return ok({
          tier: 'human_takeover',
          message: 'handed over',
          url: 'https://portal.example.com/invoices',
          title: null,
          textPreview: null,
          extractedJson: null,
          humanTakeoverRequired: true,
        })
      }
      return ok({
        tier: 'tier2_semantic',
        message: 'step done',
        url: 'https://portal.example.com/invoices',
        title: 'Invoices',
        textPreview: null,
        extractedJson: mode === 'extract' ? '{"ok":true}' : null,
        humanTakeoverRequired: false,
      })
    },
  }
  return { ...base, ...overrides }
}

describe('chain planning', () => {
  it('decomposes goals deterministically from the catalog', () => {
    const order = planChain('order 3 units of sku-1001 and show the cart', CHAIN_INDEX)
    expect(order.ok).toBe(true)
    if (order.ok) {
      expect(order.value.steps[0]?.instruction).toBe('navigate https://portal.example.com/products/item-1')
      expect(order.value.steps.some((step) => step.instruction === 'fill Quantity with 3')).toBe(true)
      expect(order.value.steps[order.value.steps.length - 1]?.instruction).toBe('navigate https://portal.example.com/cart')
      expect(order.value.interpretation).toContain('order 3 x Item 1')
    }

    const ticket = planChain('create a ticket about broken printer', CHAIN_INDEX)
    expect(ticket.ok).toBe(true)
    if (ticket.ok) expect(ticket.value.steps[0]?.instruction).toBe('navigate https://portal.example.com/tickets')
  })

  it('returns PLAN_INVALID for goals it cannot decompose', () => {
    const invalid = planChain('xyzzy qqqq', CHAIN_INDEX)
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.error.code).toBe('PLAN_INVALID')

    const empty = planChain('   ', CHAIN_INDEX)
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error.code).toBe('INVALID_INPUT')
  })
})

describe('chain execution', () => {
  it('routes navigate and extract steps and records visited pages', async () => {
    const calls: string[] = []
    const runner = fakeRunner({
      async navigate(_sessionId, url) {
        calls.push(`navigate:${url}`)
        const page = makePage({ url, title: 'Reports', interactive: [] })
        return ok({
          tier: 'tier2_semantic',
          message: 'loaded',
          url,
          title: 'Reports',
          textPreview: 'preview',
          extractedJson: null,
          humanTakeoverRequired: false,
          pageModel: buildStoredPageModel(page, 'tier2_semantic').model,
        })
      },
      async act(_sessionId, instruction, mode) {
        calls.push(`${mode}:${instruction}`)
        return ok({
          tier: 'tier2_semantic',
          message: 'done',
          url: 'https://portal.example.com/invoices',
          title: 'Invoices',
          textPreview: null,
          extractedJson: mode === 'extract' ? '{"ok":true}' : null,
          humanTakeoverRequired: false,
        })
      },
    })

    const trace = await executeChain(
      'sess-1',
      [
        { instruction: 'navigate https://portal.example.com/reports' },
        { instruction: 'extract the report' },
        { instruction: 'click export' },
      ],
      runner,
    )
    expect(trace.ok).toBe(true)
    if (trace.ok) {
      expect(trace.value.status).toBe('completed')
      expect(trace.value.stepResults).toHaveLength(3)
      expect(trace.value.pagesVisited).toEqual([
        'https://portal.example.com/reports',
        'https://portal.example.com/invoices',
      ])
    }
    expect(calls).toContain('navigate:https://portal.example.com/reports')
    expect(calls).toContain('extract:extract the report')
    expect(calls).toContain('act:click export')
  })

  it('stops on the first failed step or human takeover and preserves earlier results', async () => {
    const failed = await executeChain(
      'sess-2',
      [{ instruction: 'good step' }, { instruction: 'fail step' }, { instruction: 'never runs' }],
      fakeRunner(),
    )
    expect(failed.ok).toBe(true)
    if (failed.ok) {
      expect(failed.value.status).toBe('failed')
      expect(failed.value.stepResults).toHaveLength(2)
      expect(failed.value.stepResults[1]?.ok).toBe(false)
      expect(failed.value.stepResults[1]?.message).toBe('boom')
    }

    const takeover = await executeChain(
      'sess-3',
      [{ instruction: 'takeover' }, { instruction: 'never runs' }],
      fakeRunner(),
    )
    expect(takeover.ok).toBe(true)
    if (takeover.ok) {
      expect(takeover.value.status).toBe('human_takeover')
      expect(takeover.value.stepResults).toHaveLength(1)
    }
  })

  it('rejects empty, oversized, and takeover-locked chains', async () => {
    const empty = await executeChain('sess-4', [], fakeRunner())
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error.code).toBe('INVALID_INPUT')

    const tooLong = Array.from({ length: MAX_CHAIN_STEPS + 1 }, () => ({ instruction: 'step' }))
    const oversized = await executeChain('sess-4', tooLong, fakeRunner())
    expect(oversized.ok).toBe(false)
    if (!oversized.ok) expect(oversized.error.code).toBe('INVALID_INPUT')

    const locked = await executeChain(
      'sess-5',
      [{ instruction: 'step' }],
      fakeRunner({
        async getSession() {
          return ok({ currentUrl: 'https://portal.example.com/invoices', takeOverActive: true })
        },
      }),
    )
    expect(locked.ok).toBe(false)
    if (!locked.ok) expect(locked.error.code).toBe('TAKEOVER_LOCKED')
  })
})
