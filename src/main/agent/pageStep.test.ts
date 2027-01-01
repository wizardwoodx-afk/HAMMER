import { afterEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({ facts: null as unknown, elements: [] as unknown[] }))
vi.mock('../services/browser', () => ({
  browserService: {
    evaluate: vi.fn(async (_scope: string, script: string) =>
      script.includes('candidates.push') ? { elements: page.elements, url: '', title: '' } : page.facts
    )
  }
}))

import { actionVerb, bestMatch, termsOf } from '../services/browserCraft'
import { holdLastStep, isFinalStep, pageStep, targetOf, type PageFacts } from './pageStep'

const facts = (over: Partial<PageFacts> = {}): PageFacts => ({
  host: 'shop.example', url: 'https://shop.example/cart', label: 'Pay now', link: false, search: false, posts: false,
  password: false, card: false, fields: [{ label: 'Email', value: 'a@b.c' }], amounts: ['₹1,200'], ...over
})
const click = { selector: '#go' }

afterEach(() => { page.facts = null; page.elements = [] })

describe('which press is a last step', () => {
  it.each([
    ['paying', facts(), true],
    ['deleting', facts({ label: 'Delete', fields: [], amounts: [] }), true],
    ['sending what is written', facts({ label: 'Send', amounts: [] }), true],
    ['a form that writes, in any language', facts({ label: 'भेजें', posts: true }), true],
    ['a filled-in card', facts({ label: 'Continue', card: true, fields: [] }), true],
    ['searching', facts({ label: 'Search', search: true }), false],
    ['a send button with nothing written', facts({ label: 'Send', fields: [] }), false],
    ['an ordinary link', facts({ label: 'Our prices', link: true }), false],
    ['the cookie notice', facts({ label: 'Accept all', fields: [] }), false],
    ['opening a tab', facts({ label: 'Details', fields: [], amounts: [] }), false]
  ])('%s', (_name, given, wanted) => expect(isFinalStep(given)).toBe(wanted))
})

describe('the yes', () => {
  it('shows what is on the page and never a password or a card', async () => {
    page.facts = facts({ password: true, card: true })
    const step = await pageStep('t', 'browser_click', click)
    expect(step?.sentence).toBe('Press “Pay now” on shop.example')
    expect(JSON.stringify(step?.review)).toContain('₹1,200')
    expect(step?.review).toMatchObject({ fields: expect.arrayContaining([{ label: 'Password', value: 'filled in, not shown' }]) })
  })
  it('is good for one press', async () => {
    page.facts = facts()
    ;(await pageStep('t', 'browser_click', click))?.agree()
    await expect(holdLastStep('t', click)).resolves.toBeUndefined()
    await expect(holdLastStep('t', click)).rejects.toThrow('Not pressed')
  })
  it('is void when the page changed, and never crosses to another chat', async () => {
    page.facts = facts()
    ;(await pageStep('t', 'browser_click', click))?.agree()
    await expect(holdLastStep('other', click)).rejects.toThrow('Not pressed')
    page.facts = facts({ amounts: ['₹9,200'] })
    await expect(holdLastStep('t', click)).rejects.toThrow('Not pressed')
  })
  it('leaves ordinary presses and other tools alone', async () => {
    page.facts = facts({ label: 'Details', fields: [], amounts: [] })
    expect(await pageStep('t', 'browser_click', click)).toBeNull()
    await expect(holdLastStep('t', click)).resolves.toBeUndefined()
    page.facts = facts()
    expect(await pageStep('t', 'browser_open', {})).toBeNull()
  })
})

describe('steps in plain words', () => {
  it('goes by the first word, not by any "in" further on', () => {
    expect(actionVerb('click Pay now in the cart')).toBe('click')
    expect(actionVerb("type 'x' into search")).toBe('type')
    expect(actionVerb('scroll down')).toBe('scroll')
    expect(actionVerb('choose Standard')).toBe('select')
  })
  it('looks for the telling words', () => expect(termsOf('click the Pay now button')).toEqual(['pay', 'now']))
  it('finds nothing rather than the first thing', async () => {
    expect(bestMatch([])).toBeUndefined()
    page.elements = [{ text: 'Home', role: 'link', tag: 'a', suggestedAction: 'click', selector: '#home' }]
    expect(await targetOf('t', 'stage_act', { action: 'click Pay now' })).toBeNull()
  })
  it('takes the label said word for word over a longer one', async () => {
    page.elements = [
      { text: 'Pay now or pay later explained', role: 'link', tag: 'a', suggestedAction: 'click', selector: '#a' },
      { text: 'Pay now', role: 'button', tag: 'button', suggestedAction: 'click', selector: '#b' }
    ]
    expect(await targetOf('t', 'stage_act', { action: 'click Pay now' })).toEqual({ selector: '#b' })
  })
})
