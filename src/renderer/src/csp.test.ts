/**
 * The renderer shell's security headers and window defaults, asserted from the
 * files that ship them.
 *
 * These are the settings a future refactor is most likely to loosen by accident
 * — a CSP edited to make one preview work, a `webPreferences` block copied from
 * a stale example — and none of them fail loudly at runtime when they regress.
 * Reading the source here costs nothing and turns a silent downgrade into a red
 * test.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hardenedWebPreferences } from '../../main/antitamper/electron/webPreferences'

const root = process.cwd()
const html = readFileSync(join(root, 'src/renderer/index.html'), 'utf8')
const windowSource = readFileSync(join(root, 'src/main/window.ts'), 'utf8')

function directive(name: string): string {
  const match = new RegExp(`(?:^|;)\\s*${name}\\s([^;"]*)`).exec(html)
  return match ? match[1].trim() : ''
}

describe('renderer content security policy', () => {
  it('declares every lockdown directive', () => {
    expect(directive('object-src')).toBe("'none'")
    expect(directive('base-uri')).toBe("'none'")
    expect(directive('form-action')).toBe("'none'")
    /* `frame-ancestors` is deliberately absent: Chromium ignores it in a meta
       tag, and Electron owns the only window that can host this document. */
    expect(directive('frame-ancestors')).toBe('')
    expect(directive('worker-src')).toBe("'self'")
    expect(directive('script-src')).toBe("'self'")
  })

  it('never allows inline or evaluated script', () => {
    expect(directive('script-src')).not.toContain('unsafe-inline')
    expect(directive('script-src')).not.toContain('unsafe-eval')
    expect(html).not.toContain('unsafe-eval')
  })

  it('does not allow remote image loads', () => {
    /* A remote `img-src` is an exfiltration channel: model output can name any
       URL, and the browser fetches it. Only local, blob and data sources. */
    expect(directive('img-src')).not.toContain('https:')
    expect(directive('img-src')).not.toContain('*')
  })

  it('keeps network fetch on the app origin', () => {
    expect(directive('connect-src')).toBe("'self' selfimpulse-file:")
  })

  it('boots the workbench entry with a blocking, external theme script', () => {
    expect(html).toContain('src="/src/app/main.tsx"')
    expect(html).toContain('<script src="./theme-init.js"></script>')
    const init = readFileSync(join(root, 'src/renderer/public/theme-init.js'), 'utf8')
    expect(init).toContain("'selfimpulse.theme'")
    for (const theme of ['graphite', 'paper']) {
      expect(init).toContain(`'${theme}'`)
    }
  })
})

describe('browser window defaults', () => {
  it('keeps the renderer isolated and sandboxed', () => {
    /* window.ts spreads the validated baseline from
       src/main/antitamper/electron/webPreferences instead of spelling
       literals, so the security posture is asserted on the effective
       values the window actually receives. */
    expect(windowSource).toContain('secureWebPreferences(')
    const prefs = hardenedWebPreferences()
    expect(prefs.contextIsolation).toBe(true)
    expect(prefs.nodeIntegration).toBe(false)
    expect(prefs.sandbox).toBe(true)
    expect(prefs.webSecurity).toBe(true)
  })

  it('refuses webviews and worker node access explicitly', () => {
    /* window.ts builds its webPreferences from the validated baseline in
       src/main/antitamper/electron/webPreferences, so the refusal is asserted
       on the effective values rather than on literals inside window.ts. */
    expect(windowSource).toContain('secureWebPreferences(')
    const prefs = hardenedWebPreferences()
    expect(prefs.webviewTag).toBe(false)
    expect(prefs.nodeIntegrationInWorker).toBe(false)
    expect(prefs.nodeIntegrationInSubFrames).toBe(false)
  })

  it('does not ship the inspector hotkey on a packaged build', () => {
    expect(windowSource).toMatch(/if\s*\(!app\.isPackaged\)/)
  })
})
