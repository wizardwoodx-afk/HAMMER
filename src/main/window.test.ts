import { promises as fs } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/**
 * Which native signal a waiting approval gets, per window state. The window is
 * the thing that hides the dialog, so the mapping from "can the user see it" to
 * "what wakes the user up" is the whole fix and it is decided here, away from
 * the tray and the real BrowserWindow that apply it.
 */
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: class {},
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  shell: { openExternal: async () => undefined }
}))

import {
  getWindowPresentation,
  isAllowedExternalUrl,
  isMainWindowFocused,
  planApprovalAttention,
  resolveAppProtocolTarget
} from './window'

const OFF = { tooltipWaiting: false, flash: false, showWindow: false, balloon: false }

function plan(presentation: 'visible' | 'minimized' | 'hidden' | 'none', focused = false) {
  return planApprovalAttention({ hasPendingApproval: true, presentation, focused })
}

describe('planApprovalAttention', () => {
  it('signals nothing once the decision is answered, in every window state', () => {
    for (const presentation of ['visible', 'minimized', 'hidden', 'none'] as const) {
      for (const focused of [false, true]) {
        expect(
          planApprovalAttention({ hasPendingApproval: false, presentation, focused })
        ).toEqual(OFF)
      }
    }
  })

  it('drops the signal when the window is back in the foreground', () => {
    expect(plan('visible', true)).toEqual(OFF)
  })

  it('flashes a window that is on screen but behind another app', () => {
    expect(plan('visible', false)).toEqual({
      tooltipWaiting: true,
      flash: true,
      showWindow: false,
      balloon: false
    })
  })

  it('brings the window back when the app was closed to the tray', () => {
    expect(plan('hidden')).toEqual({
      tooltipWaiting: true,
      flash: true,
      showWindow: true,
      balloon: false
    })
  })

  it('leaves a minimized window alone and speaks through the tray', () => {
    expect(plan('minimized')).toEqual({
      tooltipWaiting: true,
      flash: true,
      showWindow: false,
      balloon: true
    })
  })

  it('relies on the tray when there is no window at all', () => {
    expect(plan('none')).toEqual({
      tooltipWaiting: true,
      flash: false,
      showWindow: false,
      balloon: true
    })
  })
})

describe('window presentation without a window', () => {
  it('reports the main window as absent rather than throwing', () => {
    expect(getWindowPresentation()).toBe('none')
    expect(isMainWindowFocused()).toBe(false)
  })
})

describe('isAllowedExternalUrl', () => {
  it('admits ordinary public https pages, with or without a trailing dot', () => {
    expect(isAllowedExternalUrl('https://example.com/docs')).toBe(true)
    expect(isAllowedExternalUrl('https://example.com./docs')).toBe(true)
    expect(isAllowedExternalUrl('https://docs.example.co.uk/')).toBe(true)
  })

  it('refuses every scheme but https', () => {
    for (const url of [
      'http://example.com',
      'file:///C:/Windows/win.ini',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'mailto:person@example.com'
    ]) {
      expect(isAllowedExternalUrl(url), url).toBe(false)
    }
  })

  it('refuses credentials in the URL', () => {
    expect(isAllowedExternalUrl('https://user:pass@example.com')).toBe(false)
    expect(isAllowedExternalUrl('https://user@example.com')).toBe(false)
  })

  it('refuses loopback and local names in every spelling', () => {
    for (const url of [
      'https://localhost/',
      'https://localhost./',
      'https://LOCALHOST:8443/',
      'https://app.local/',
      'https://app.local./',
      'https://127.0.0.1/',
      'https://127.0.0.1./',
      'https://127.1/',
      'https://127.0.0.1.nip.io/',
      'https://0x7f.0.0.1/',
      'https://0177.0.0.1/',
      'https://2130706433/',
      'https://0x7f000001/',
      'https://[::1]/',
      'https://[::ffff:127.0.0.1]/'
    ]) {
      expect(isAllowedExternalUrl(url), url).toBe(false)
    }
  })

  it('refuses a host with no dot rather than treating it as public', () => {
    expect(isAllowedExternalUrl('https://intranet/')).toBe(false)
  })
})

describe('resolveAppProtocolTarget', () => {
  let root = ''
  let outside = ''

  beforeAll(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'selfimpulse-app-'))
    outside = join(root, '..', `selfimpulse-outside-${process.pid}.txt`)
    await fs.writeFile(join(root, 'index.html'), '<!doctype html><title>app</title>')
    await fs.mkdir(join(root, 'assets'), { recursive: true })
    await fs.writeFile(join(root, 'assets', 'app.js'), 'console.log(1)')
    await fs.writeFile(outside, 'OUTSIDE')
  })

  afterAll(async () => {
    await fs.rm(root, { recursive: true, force: true })
    await fs.rm(outside, { force: true })
  })

  it('serves the index for the bare app origin and for /', () => {
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/')).toBe(join(root, 'index.html'))
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse')).toBe(join(root, 'index.html'))
  })

  it('serves a nested asset and falls back to the index for a missing page', () => {
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/assets/app.js')).toBe(
      join(root, 'assets', 'app.js')
    )
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/does/not/exist.js')).toBe(
      join(root, 'index.html')
    )
  })

  it('folds an extensionless route onto its .html file', () => {
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/index')).toBe(join(root, 'index.html'))
  })

  it('refuses encoded traversal instead of serving the parent tree', async () => {
    const target = resolveAppProtocolTarget(root, 'app://selfimpulse/%2e%2e%2foutside.txt')
    expect(target).not.toBe(outside)
    expect(target).toBe(join(root, 'index.html'))
    expect(await fs.readFile(target!, 'utf8')).not.toContain('OUTSIDE')
  })

  it('refuses an absolute drive path smuggled in as a pathname', () => {
    const target = resolveAppProtocolTarget(root, 'app://selfimpulse/C:/Windows/win.ini')
    expect(target).toBe(join(root, 'index.html'))
  })

  it('returns null for a malformed escape, a null byte, or a foreign scheme', () => {
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/%zz')).toBeNull()
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/%00')).toBeNull()
    expect(resolveAppProtocolTarget(root, 'file:///C:/Windows/win.ini')).toBeNull()
    expect(resolveAppProtocolTarget(root, 'not a url')).toBeNull()
  })

  it('never serves a directory as a document', () => {
    expect(resolveAppProtocolTarget(root, 'app://selfimpulse/assets')).toBeNull()
  })

  it('refuses a path whose real path leaves the renderer root', () => {
    const link = join(root, 'assets', 'link.js')
    const target = resolveAppProtocolTarget(root, 'app://selfimpulse/assets/link.js', {
      exists: () => true,
      realpath: (candidate) => (candidate === link ? outside : candidate),
      isFile: () => true
    })
    expect(target).toBeNull()
  })
})
