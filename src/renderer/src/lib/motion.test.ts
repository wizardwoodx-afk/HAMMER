import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MOTION_BAND_MS, MOTION_TOKEN, MOTION_TOKENS } from '../motion/timing'

type Listener = (event: { matches: boolean; media: string }) => void

interface FakeWindow {
  matchMedia: (query: string) => {
    media: string
    matches: boolean
    addEventListener: (type: string, listener: Listener) => void
    removeEventListener: (type: string, listener: Listener) => void
    addListener: (listener: Listener) => void
    removeListener: (listener: Listener) => void
    dispatchEvent: () => boolean
  }
  localStorage?: Storage
}

/**
 * A browser that reports "reduce motion", which is what a machine with the
 * animation setting off says. The person in front of it never asked for that.
 */
function machineThatPrefersReduced(): { win: FakeWindow; listeners: Listener[] } {
  const listeners: Listener[] = []
  const win: FakeWindow = {
    matchMedia: (query: string) => ({
      media: query,
      matches: true,
      addEventListener: (_type: string, listener: Listener) => listeners.push(listener),
      removeEventListener: () => undefined,
      addListener: (listener: Listener) => listeners.push(listener),
      removeListener: () => undefined,
      dispatchEvent: () => true
    })
  }
  return { win, listeners }
}

const globals = globalThis as unknown as { window?: unknown; document?: unknown }

afterEach(() => {
  delete globals.window
  delete globals.document
})

async function loadMotion(win: FakeWindow) {
  globals.window = win
  globals.document = { documentElement: { dataset: {} as Record<string, string> } }
  vi.resetModules()
  const mod = await import('./motion')
  mod.initMotion()
  return mod
}

describe('motion authority', () => {
  it('opens with Full motion before the person has chosen anything', async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    expect(mod.useMotion.getState().preference).toBe('full')
    expect(mod.useMotion.getState().resolved).toBe('full')
    expect(win.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false)
  })

  it('still lets an explicit Full choice override a reduce machine', async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    mod.useMotion.getState().setPreference('full')
    expect(mod.useMotion.getState().resolved).toBe('full')
    expect(win.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false)
  })

  it('follows the machine when the person asked to follow the system', async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    mod.useMotion.getState().setPreference('system')
    expect(mod.useMotion.getState().resolved).toBe('reduced')
    expect(win.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true)
  })

  it('reports the change to renderers that already asked', async () => {
    const { win, listeners } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    const seen: boolean[] = []
    win.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (event) => {
      seen.push(event.matches)
    })

    mod.useMotion.getState().setPreference('reduced')
    expect(seen.at(-1)).toBe(true)

    mod.useMotion.getState().setPreference('full')
    expect(seen.at(-1)).toBe(false)
    expect(listeners.length).toBeGreaterThan(0)
  })

  it('leaves every other media query to the browser', async () => {
    const { win } = machineThatPrefersReduced()
    await loadMotion(win)
    expect(win.matchMedia('(pointer: fine)').matches).toBe(true)
  })
})

/**
 * The duration router. Reduced motion is not a shorter animation, it is no
 * travel: every token must come back static. And a token is only allowed to
 * live inside its frequency band - a press that runs at modal speed reads as
 * lag, however pretty it looks.
 */
describe('motion duration routing', () => {
  it('returns a static duration for every token under reduced motion', async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    mod.useMotion.getState().setPreference('reduced')
    expect(mod.useMotion.getState().resolved).toBe('reduced')
    for (const token of MOTION_TOKENS) {
      expect(mod.motionDurationMs(token), `${token} still travels in reduced mode`).toBe(0)
      expect(mod.motionDuration(token), `${token} still travels in reduced mode`).toBe(0)
    }
  })

  it('keeps every token inside its frequency band', () => {
    for (const token of MOTION_TOKENS) {
      const spec = MOTION_TOKEN[token]
      expect(spec.ms, `${token} (${spec.ms}ms) exceeds the ${spec.band} band`).toBeLessThanOrEqual(
        MOTION_BAND_MS[spec.band]
      )
      expect(spec.ms, `${token} has no duration at all`).toBeGreaterThan(0)
    }
  })

  it("gives full motion each token's own duration", async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    mod.useMotion.getState().setPreference('full')
    for (const token of MOTION_TOKENS) {
      expect(mod.motionDurationMs(token)).toBe(MOTION_TOKEN[token].ms)
      expect(mod.motionDuration(token)).toBeCloseTo(MOTION_TOKEN[token].ms / 1000)
    }
  })

  it('answers no-preference with the inverse of reduce', async () => {
    const { win } = machineThatPrefersReduced()
    const mod = await loadMotion(win)

    mod.useMotion.getState().setPreference('reduced')
    expect(win.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true)
    expect(win.matchMedia('(prefers-reduced-motion: no-preference)').matches).toBe(false)

    mod.useMotion.getState().setPreference('full')
    expect(win.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false)
    expect(win.matchMedia('(prefers-reduced-motion: no-preference)').matches).toBe(true)
  })
})

/**
 * F-09 — the renderer had two roots for "reduce": `data-motion-mode` (painted by
 * `paintMotion`) and `data-motion="reduce"` (defined in the oc sheets, set by
 * nobody). A rule that can never match is worse than no rule, because it reads
 * as coverage. Every root-level freeze now keys off the one attribute the app
 * actually paints; element-level `data-motion="essential|state"` tiers are a
 * different, live contract and are deliberately not touched here.
 */
describe('one painted reduced-motion attribute (F-09)', () => {
  it('has no dead :root[data-motion="reduce"] rules in the renderer stylesheets', () => {
    const root = resolve(process.cwd(), 'src/renderer/src')
    const files: string[] = []
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.endsWith('.css')) files.push(path)
      }
    }
    walk(root)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      expect(css, `${file} uses the dead data-motion root contract`).not.toContain(
        'data-motion="reduce"'
      )
    }
  })
})
