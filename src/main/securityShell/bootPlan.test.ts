import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_CSP,
  ELECTRON_FUSE_PLAN,
  HARDENED_WEB_PREFERENCES,
  auditBootPlan,
  auditCsp,
  auditFuses,
  auditWebPreferences,
  buildAppCsp,
  buildHardenedBootPlan,
  parseCsp,
  serializeCsp
} from './bootPlan'

/**
 * The window module is imported for one reason: its webPreferences must be the
 * baseline this plan ships. Electron is faked just enough to construct it and
 * read the options back.
 */
const mocks = vi.hoisted(() => ({ windowOptions: [] as Array<Record<string, unknown>> }))

class FakeWebContents extends EventEmitter {
  closeDevTools = vi.fn()
  toggleDevTools = vi.fn()
  setWindowOpenHandler = vi.fn()
  loadURL = vi.fn(() => Promise.resolve())
  getURL = vi.fn(() => 'app://selfimpulse/index.html')
  send = vi.fn()
  replaceMisspelling = vi.fn()
}

class FakeWindow extends EventEmitter {
  webContents = new FakeWebContents()
  loadURL = vi.fn(() => Promise.resolve())
  isDestroyed = vi.fn(() => false)
  isMinimized = vi.fn(() => false)
  isVisible = vi.fn(() => true)
  isFocused = vi.fn(() => true)
  isMaximized = vi.fn(() => false)
  isAlwaysOnTop = vi.fn(() => false)
  isFullScreen = vi.fn(() => false)
  show = vi.fn()
  hide = vi.fn()
  restore = vi.fn()
  focus = vi.fn()
  close = vi.fn()
  setAlwaysOnTop = vi.fn()
  setMenuBarVisibility = vi.fn()
  setSize = vi.fn()
  getBounds = vi.fn(() => ({ x: 0, y: 0, width: 1320, height: 860 }))
  getTitle = vi.fn(() => '')

  constructor(options: Record<string, unknown>) {
    super()
    mocks.windowOptions.push(options)
  }

  static getAllWindows(): FakeWindow[] {
    return []
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, relaunch: vi.fn(), exit: vi.fn() },
  BrowserWindow: FakeWindow,
  dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })) },
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => false, getSize: () => ({ width: 32, height: 32 }) }))
  },
  screen: { getPrimaryDisplay: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })) },
  shell: { openExternal: vi.fn(() => Promise.resolve()) }
}))

function repoFile(relative: string): string {
  return readFileSync(join(process.cwd(), relative), 'utf8')
}

/** The Csp meta content the renderer actually ships. */
function shippedCsp(): string {
  const html = repoFile('src/renderer/index.html')
  const match = /http-equiv="Content-Security-Policy"[\s\S]*?content="([^"]+)"/.exec(html)
  if (!match?.[1]) throw new Error('renderer index.html has no CSP meta tag')
  return match[1]
}

/** The fuse table the packaging script actually applies. */
function shippedFuses(): Record<string, boolean> {
  const source = repoFile('scripts/afterPack.mjs')
  const actual: Record<string, boolean> = {}
  for (const match of source.matchAll(/\[FuseV1Options\.(\w+)\]:\s*(true|false)/g)) {
    actual[match[1] as string] = match[2] === 'true'
  }
  return actual
}

/** The webPreferences the main window actually constructs. */
async function shippedWebPreferences(): Promise<Record<string, unknown>> {
  const { createMainWindow } = await import('../window')
  createMainWindow({ deferLoad: true })
  const options = mocks.windowOptions.at(-1)
  if (!options) throw new Error('the main window was not constructed')
  return options['webPreferences'] as Record<string, unknown>
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  mocks.windowOptions.length = 0
})

afterEach(() => {
  vi.useRealTimers()
})

describe('the boot plan mirrors the shipped configuration', () => {
  it('CSP: the baseline is exactly the renderer meta policy', () => {
    const real = shippedCsp()
    expect(real).toBe(APP_CSP)
    expect(auditCsp(real)).toEqual({ ok: true, findings: [] })
  })

  it('fuses: the plan is exactly the packaging policy', () => {
    const real = shippedFuses()
    expect(Object.keys(real)).toHaveLength(8)
    expect(real).toEqual(ELECTRON_FUSE_PLAN)
    expect(auditFuses(real)).toEqual({ ok: true, findings: [] })
  })

  it('webPreferences: the baseline is exactly what the main window sets', async () => {
    const real = await shippedWebPreferences()
    for (const [key, expected] of Object.entries(HARDENED_WEB_PREFERENCES)) {
      expect(real[key], key).toBe(expected)
    }
    expect(real['preload']).toBeTypeOf('string')
    expect(auditWebPreferences(real)).toEqual({ ok: true, findings: [] })
  })

  it('aggregate: the real values pass the whole boot audit', async () => {
    const report = auditBootPlan({
      fuses: shippedFuses(),
      csp: shippedCsp(),
      webPreferences: await shippedWebPreferences()
    })
    expect(report.findings.filter((finding) => finding.severity === 'error')).toEqual([])
    expect(report.ok).toBe(true)
  })
})

describe('fuse audit', () => {
  it('flags a flipped fuse as an error', () => {
    const report = auditFuses({ ...ELECTRON_FUSE_PLAN, RunAsNode: true })
    expect(report.ok).toBe(false)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'fuses.RunAsNode.drift', severity: 'error' })
    )
  })

  it('treats an unread fuse as an error, never as correct', () => {
    const { RunAsNode: _omitted, ...partial } = ELECTRON_FUSE_PLAN
    const report = auditFuses(partial)
    expect(report.ok).toBe(false)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'fuses.RunAsNode.missing', severity: 'error' })
    )
  })

  it('reports an unreviewed wire fuse as information, not failure', () => {
    const report = auditFuses({ ...ELECTRON_FUSE_PLAN, FutureFuse: true })
    expect(report.ok).toBe(true)
    expect(report.findings).toEqual([
      expect.objectContaining({ code: 'fuses.FutureFuse.unplanned', severity: 'info' })
    ])
  })
})

describe('CSP audit', () => {
  it('parses directives, keeps the first duplicate and round-trips', () => {
    const parsed = parseCsp("default-src 'self'; script-src 'self'; script-src *")
    expect(parsed.directives).toEqual({ 'default-src': ["'self'"], 'script-src': ["'self'"] })
    expect(parsed.duplicates).toEqual(['script-src'])
    expect(serializeCsp(APP_CSP_DIRECTIVE_TABLE())).toBe(APP_CSP)
  })

  it('refuses a wildcard or eval script source regardless of the baseline', () => {
    const report = auditCsp("default-src 'self'; script-src * 'unsafe-eval'; object-src 'none'; base-uri 'none'")
    expect(report.ok).toBe(false)
    expect(report.findings.filter((finding) => finding.code === 'csp.script-hazard')).toHaveLength(2)
  })

  it('flags a missing object-src as an error and a lost baseline source as a warning', () => {
    const dropped = APP_CSP.replace("img-src 'self' data: blob: selfimpulse-file:", "img-src 'self'")
    const report = auditCsp(dropped)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'csp.img-src.missing-source', severity: 'warn' })
    )
    expect(report.ok).toBe(true) // warnings alone do not fail the plan

    const noObject = APP_CSP.replace("object-src 'none'; ", '')
    const objectReport = auditCsp(noObject)
    expect(objectReport.ok).toBe(false)
    expect(objectReport.findings).toContainEqual(
      expect.objectContaining({ code: 'csp.object-src', severity: 'error' })
    )
  })

  it('refuses an empty policy', () => {
    expect(auditCsp('   ')).toEqual({
      ok: false,
      findings: [{ code: 'csp.empty', severity: 'error', detail: 'no CSP was supplied' }]
    })
  })

  it('builds the shipped policy and only admits concrete https/wss connect origins', () => {
    expect(buildAppCsp()).toBe(APP_CSP)
    const widened = buildAppCsp({ extraConnectSources: ['https://api.example.com'] })
    expect(widened).toContain('connect-src \'self\' selfimpulse-file: https://api.example.com')
    expect(() => buildAppCsp({ extraConnectSources: ['*'] })).toThrow(/concrete https/)
    expect(() => buildAppCsp({ extraConnectSources: ['http://api.example.com'] })).toThrow(/concrete https/)
  })
})

describe('webPreferences audit', () => {
  it('flags a downgraded baseline value as an error', () => {
    const report = auditWebPreferences({ ...HARDENED_WEB_PREFERENCES, sandbox: false })
    expect(report.ok).toBe(false)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'webPreferences.sandbox.drift', severity: 'error' })
    )
  })

  it('warns when a baseline key is left to the default', () => {
    const { webSecurity: _omitted, ...partial } = HARDENED_WEB_PREFERENCES
    const report = auditWebPreferences(partial)
    expect(report.ok).toBe(true)
    expect(report.findings).toContainEqual(
      expect.objectContaining({ code: 'webPreferences.webSecurity.missing', severity: 'warn' })
    )
  })

  it('checks dangerous options outside the baseline too', () => {
    const report = auditWebPreferences({
      ...HARDENED_WEB_PREFERENCES,
      enableRemoteModule: true,
      additionalArguments: ['--inspect=9229'],
      enableBlinkFeatures: 'ExperimentalWebPlatformFeatures'
    })
    expect(report.ok).toBe(false)
    expect(report.findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining([
        'webPreferences.enableRemoteModule',
        'webPreferences.additionalArguments',
        'webPreferences.enableBlinkFeatures'
      ])
    )
  })

  it('warns when no preload is stated, and refuses a non-object', () => {
    expect(
      auditWebPreferences(HARDENED_WEB_PREFERENCES).findings
    ).toContainEqual(expect.objectContaining({ code: 'webPreferences.preload.missing', severity: 'warn' }))
    expect(auditWebPreferences(null as unknown as Record<string, unknown>).ok).toBe(false)
  })
})

describe('boot plan assembly', () => {
  it('bundles the three baselines with notes', () => {
    const plan = buildHardenedBootPlan()
    expect(plan.fuses).toBe(ELECTRON_FUSE_PLAN)
    expect(plan.csp).toBe(APP_CSP)
    expect(plan.webPreferences).toBe(HARDENED_WEB_PREFERENCES)
    expect(plan.notes.length).toBeGreaterThan(0)
  })

  it('reports an unaudited plan honestly and a drifted one as failing', () => {
    expect(auditBootPlan({})).toEqual({
      ok: true,
      findings: [
        {
          code: 'boot.nothing-differs',
          severity: 'info',
          detail: 'no actual values were supplied to audit'
        }
      ]
    })
    const drifted = auditBootPlan({ fuses: { ...ELECTRON_FUSE_PLAN, OnlyLoadAppFromAsar: false } })
    expect(drifted.ok).toBe(false)
  })
})

/** The baseline table as a plain map, for the round-trip assertion. */
function APP_CSP_DIRECTIVE_TABLE(): Record<string, readonly string[]> {
  const table: Record<string, readonly string[]> = {}
  for (const chunk of APP_CSP.split(';')) {
    const [directive, ...sources] = chunk.trim().split(/\s+/)
    if (directive) table[directive] = sources
  }
  return table
}
