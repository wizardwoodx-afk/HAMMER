/**
 * Vitest setup for the bundled selfimpulse-ui catalog (happy-dom environment).
 *
 * Loaded by the renderer project after the host's own setup, so it only
 * adds what the host does not provide: the jest-dom-style matcher
 * vocabulary (see ./matchers), a `window.matchMedia` guarantee for the
 * theme store, and deterministic animation teardown.
 *
 * Everything that changes global behavior is scoped to the catalog's own
 * suites by test path, so the host renderer tests keep their semantics.
 */

import './matchers'
import { cleanup } from '@testing-library/react'
import { MotionGlobalConfig } from 'framer-motion'
import { afterEach, beforeEach } from 'vitest'

interface MediaQueryListLike {
  readonly matches: boolean
  readonly media: string
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
}

function installMatchMediaPolyfill(): void {
  if (typeof window === 'undefined' || typeof window.matchMedia === 'function') {
    return
  }
  const stub = (media: string): MediaQueryListLike => ({
    matches: false,
    media,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: stub
  })
}

/**
 * happy-dom's `Animation.cancel()` rejects the animation's `finished`
 * promise, and framer-motion's exit teardown never attaches a catch —
 * so every overlay exit animation surfaces as an unhandled
 * `AbortError: The animation was canceled` and fails the Vitest run.
 * The rejection is expected teardown noise, not a product bug: the
 * patch pre-attaches a silent catch so the cancel stays handled.
 */
function installAnimationCancelShim(): void {
  if (typeof globalThis.Animation === 'undefined') return
  const originalCancel = globalThis.Animation.prototype.cancel
  globalThis.Animation.prototype.cancel = function (this: Animation): void {
    void this.finished.catch((): void => undefined)
    originalCancel.call(this)
  }
}

installMatchMediaPolyfill()
installAnimationCancelShim()

/** True when the running suite belongs to the selfimpulse-ui catalog. */
function isSiSuite(file: string | undefined): boolean {
  return (file ?? '').replace(/\\/g, '/').includes('src/renderer/src/selfimpulse-ui/')
}

beforeEach((context): void => {
  if (!isSiSuite(context.task.file?.name)) return
  // Deterministic motion: framer-motion otherwise schedules rAF/WAAPI work
  // whose completion order under a loaded worker lets entrance/exit
  // animations race their assertions (the gallery flake). Tests that care
  // about a specific animation mock their own props per test, so skipping
  // the scheduler does not weaken them. Isolation per file keeps this from
  // leaking into the host's suites.
  MotionGlobalConfig.skipAnimations = true
})

// RTL's auto-cleanup does not always bind to vitest's global afterEach;
// binding it here guarantees every catalog test file starts from a clean
// DOM (orphan renders leak into getByTitle/getByText and cause the classic
// "found multiple elements" flake).
afterEach((context): void => {
  if (!isSiSuite(context.task.file?.name)) return
  MotionGlobalConfig.skipAnimations = false
  cleanup()
})
