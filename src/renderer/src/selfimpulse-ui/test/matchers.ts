/**
 * SelfImpulse (selfimpulse-ui subtree) — local stand-in for the jest-dom matchers.
 *
 * The host application does not ship `@testing-library/jest-dom`, and this
 * subtree is bundled without adding dependencies. Rather than dropping the
 * catalog's assertions, this module registers exactly the matchers the
 * catalog's suites use (measured, not guessed) with jest-dom's semantics,
 * and augments vitest's `Assertion` so the original spellings typecheck.
 *
 * Registered: toBeInTheDocument, toHaveAttribute, toHaveClass, toBeDisabled,
 * toBeEnabled, toBeVisible, toHaveDisplayValue, toHaveFocus, toHaveStyle,
 * toHaveTextContent, toHaveValue.
 */
import { expect } from 'vitest'

interface MatcherResult {
  pass: boolean
  message: () => string
}

const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim()

const describeReceived = (received: unknown): string => {
  if (received instanceof Element) return `element <${received.tagName.toLowerCase()}>`
  return String(received)
}

const result = (name: string, pass: boolean, received: unknown, expected?: unknown): MatcherResult => ({
  pass,
  message: () =>
    `expected ${describeReceived(received)} ${pass ? 'not ' : ''}${name}` +
    (expected === undefined ? '' : ` ${String(expected)}`)
})

const isDisabled = (element: Element): boolean => {
  const disabled = (element as { disabled?: unknown }).disabled
  if (disabled === true) return true
  return element.getAttribute('aria-disabled') === 'true'
}

const isVisible = (element: Element): boolean => {
  if (!element.isConnected) return false
  let node: Element | null = element
  while (node) {
    if (node.hasAttribute('hidden')) return false
    const style = getComputedStyle(node)
    if (style.display === 'none') return false
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
    node = node.parentElement
  }
  return true
}

const displayValue = (element: Element): string => {
  if (element instanceof HTMLSelectElement) {
    return Array.from(element.selectedOptions)
      .map((option) => normalize(option.textContent ?? ''))
      .join(', ')
  }
  const value = (element as HTMLInputElement).value
  return typeof value === 'string' ? value : normalize(element.textContent ?? '')
}

const toCssProperty = (property: string): string =>
  property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)

expect.extend({
  toBeInTheDocument(received: unknown): MatcherResult {
    const pass = received instanceof Node && received.isConnected
    return result('to be in the document', pass, received)
  },

  toHaveAttribute(received: Element, name: string, expected?: unknown): MatcherResult {
    if (!(received instanceof Element)) return result(`to have attribute "${name}"`, false, received)
    const has = received.hasAttribute(name)
    const pass = expected === undefined ? has : has && received.getAttribute(name) === String(expected)
    return result(`to have attribute "${name}"${expected === undefined ? '' : `="${String(expected)}"`}`, pass, received)
  },

  toHaveClass(received: Element, ...expected: string[]): MatcherResult {
    const classes = received instanceof Element ? received.classList : null
    const pass = classes !== null && expected.every((name) => classes.contains(name))
    return result(`to have class "${expected.join(' ')}"`, pass, received)
  },

  toBeDisabled(received: Element): MatcherResult {
    const pass = received instanceof Element && isDisabled(received)
    return result('to be disabled', pass, received)
  },

  toBeEnabled(received: Element): MatcherResult {
    const pass = received instanceof Element && !isDisabled(received)
    return result('to be enabled', pass, received)
  },

  toBeVisible(received: Element): MatcherResult {
    const pass = received instanceof Element && isVisible(received)
    return result('to be visible', pass, received)
  },

  toHaveDisplayValue(received: Element, expected: string | RegExp | Array<string | RegExp>): MatcherResult {
    const actual = displayValue(received)
    const wanted = Array.isArray(expected) ? expected : [expected]
    const pass = wanted.every((entry) =>
      typeof entry === 'string' ? actual === entry : entry instanceof RegExp ? entry.test(actual) : actual === String(entry)
    )
    return result(`to have display value "${String(expected)}"`, pass, received)
  },

  toHaveFocus(received: Element): MatcherResult {
    const pass = received instanceof Element && received === received.ownerDocument.activeElement
    return result('to have focus', pass, received)
  },

  toHaveStyle(received: HTMLElement, expected: Record<string, unknown> | string): MatcherResult {
    if (!(received instanceof HTMLElement)) return result('to have style', false, received)
    let pass: boolean
    if (typeof expected === 'string') {
      const probe = received.ownerDocument.createElement('div')
      probe.setAttribute('style', expected)
      pass = Array.from(probe.style).every(
        (property) => received.style.getPropertyValue(property) === probe.style.getPropertyValue(property)
      )
    } else {
      pass = Object.entries(expected).every(([property, value]) => {
        const actual = received.style.getPropertyValue(toCssProperty(property))
        return actual === String(value)
      })
    }
    return result('to have style', pass, received)
  },

  toHaveTextContent(received: Element, expected: string | RegExp): MatcherResult {
    const text = normalize(received.textContent ?? '')
    const pass = typeof expected === 'string' ? text.includes(normalize(expected)) : expected.test(text)
    return result(`to have text content "${String(expected)}"`, pass, received)
  },

  toHaveValue(received: Element, expected: unknown): MatcherResult {
    if (received instanceof HTMLSelectElement) {
      const wanted = Array.isArray(expected) ? expected.map(String) : [String(expected)]
      const actual = Array.from(received.selectedOptions).map((option) => option.value)
      const pass = wanted.length === actual.length && wanted.every((value) => actual.includes(value))
      return result(`to have value "${String(expected)}"`, pass, received)
    }
    const value = (received as HTMLInputElement).value
    if (typeof value !== 'string') return result(`to have value "${String(expected)}"`, false, received)
    const inputType = (received as HTMLInputElement).type
    const pass =
      inputType === 'number' && typeof expected === 'number' ? Number(value) === expected : value === String(expected)
    return result(`to have value "${String(expected)}"`, pass, received)
  }
})

/** The matcher surface this shim adds to vitest's assertions. */
interface SiMatchers<R = void> {
  toBeInTheDocument(): R
  toHaveAttribute(name: string, expected?: unknown): R
  toHaveClass(...expected: string[]): R
  toBeDisabled(): R
  toBeEnabled(): R
  toBeVisible(): R
  toHaveDisplayValue(expected: string | RegExp | Array<string | RegExp>): R
  toHaveFocus(): R
  toHaveStyle(expected: Record<string, unknown> | string): R
  toHaveTextContent(expected: string | RegExp): R
  toHaveValue(expected: unknown): R
}

declare module 'vitest' {
  interface Assertion<R, T> extends SiMatchers<R> {}
  interface AsymmetricMatchersContaining extends SiMatchers {}
}
