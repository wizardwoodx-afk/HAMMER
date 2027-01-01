import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  app: {
    isPackaged: true,
    relaunch: vi.fn(),
    exit: vi.fn()
  },
  windows: [] as FakeWindow[]
}))

class FakeWebContents extends EventEmitter {
  closeDevTools = vi.fn()
  toggleDevTools = vi.fn()
  setWindowOpenHandler = vi.fn()
  loadURL = vi.fn(() => Promise.resolve())
  loadFile = vi.fn(() => Promise.resolve())
  getURL = vi.fn(() => 'file:///app/index.html')
  send = vi.fn()
  replaceMisspelling = vi.fn()
  isDestroyed = vi.fn(() => false)
}

class FakeWindow extends EventEmitter {
  webContents = new FakeWebContents()
  loadURL = vi.fn(() => Promise.resolve())
  loadFile = vi.fn(() => Promise.resolve())
  isDestroyed = vi.fn(() => false)
  isMinimized = vi.fn(() => false)
  isVisible = vi.fn(() => true)
  isFocused = vi.fn(() => true)
  isMaximized = vi.fn(() => false)
  isAlwaysOnTop = vi.fn(() => false)
  show = vi.fn()
  hide = vi.fn()
  restore = vi.fn()
  focus = vi.fn()
  close = vi.fn()
  destroy = vi.fn()
  setAlwaysOnTop = vi.fn()
  setMenuBarVisibility = vi.fn()
  getTitle = vi.fn(() => '')

  constructor() {
    super()
    mocks.windows.push(this)
  }

  static getAllWindows(): FakeWindow[] {
    return mocks.windows
  }
}

vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: FakeWindow,
  dialog: { showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })) },
  Menu: { buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })) },
  nativeImage: { createFromPath: vi.fn(() => ({ isEmpty: () => false, getSize: () => ({ width: 32, height: 32 }) })) },
  screen: { getPrimaryDisplay: vi.fn(() => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } })) },
  shell: { openExternal: vi.fn(() => Promise.resolve()) }
}))

type MenuRole = string | undefined
type MenuItem = { role?: MenuRole; submenu?: MenuItem[] }

function roles(items: MenuItem[]): MenuRole[] {
  return items.flatMap((item) => [item.role, ...roles(item.submenu ?? [])]).filter(Boolean)
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  mocks.windows.length = 0
  mocks.app.isPackaged = true
})

afterEach(() => {
  vi.useRealTimers()
})

describe('packaged DevTools policy', () => {
  it('omits debugger and reload roles from packaged menus but keeps them in development', async () => {
    const { applicationMenuTemplate } = (await import('./window')) as unknown as {
      applicationMenuTemplate: (packaged: boolean) => MenuItem[]
    }

    expect(applicationMenuTemplate).toBeTypeOf('function')
    expect(roles(applicationMenuTemplate(true))).not.toEqual(
      expect.arrayContaining(['toggleDevTools', 'reload', 'forceReload'])
    )
    expect(roles(applicationMenuTemplate(false))).toEqual(
      expect.arrayContaining(['toggleDevTools', 'reload', 'forceReload'])
    )
  })

  it('closes DevTools immediately when a packaged window emits devtools-opened', async () => {
    const { createMainWindow } = await import('./window')
    const win = createMainWindow()

    expect(win.webContents.listenerCount('before-input-event')).toBe(0)
    expect(win.webContents.listenerCount('devtools-opened')).toBeGreaterThan(0)

    win.webContents.emit('devtools-opened')
    expect(win.webContents.closeDevTools).toHaveBeenCalledTimes(1)
  })

  it('preserves the development F12 inspector shortcut', async () => {
    mocks.app.isPackaged = false
    const { createMainWindow } = await import('./window')
    const win = createMainWindow()
    const preventDefault = vi.fn()

    win.webContents.emit('before-input-event', { preventDefault }, { key: 'F12' })

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(win.webContents.toggleDevTools).toHaveBeenCalledTimes(1)
  })
})

describe('main-window navigation guards', () => {
  async function openedWindow() {
    const { createMainWindow } = await import('./window')
    const win = createMainWindow()
    const electron = (await import('electron')) as unknown as {
      shell: { openExternal: ReturnType<typeof vi.fn> }
    }
    electron.shell.openExternal.mockClear()
    return { win, openExternal: electron.shell.openExternal }
  }

  it('refuses navigation away from the app and hands a public https target to the browser', async () => {
    const { win, openExternal } = await openedWindow()
    const preventDefault = vi.fn()

    win.webContents.emit('will-navigate', { preventDefault }, 'https://example.com/docs')

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs')
  })

  it('refuses a non-public target without opening it anywhere', async () => {
    const { win, openExternal } = await openedWindow()
    const preventDefault = vi.fn()

    win.webContents.emit('will-navigate', { preventDefault }, 'https://127.0.0.1/')

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(openExternal).not.toHaveBeenCalled()
  })

  it('leaves the document it is already on alone', async () => {
    const { win } = await openedWindow()
    const preventDefault = vi.fn()

    win.webContents.emit('will-navigate', { preventDefault }, 'file:///app/index.html')

    expect(preventDefault).not.toHaveBeenCalled()
  })

  it('applies the same rule to a redirect, not just a link', async () => {
    const { win, openExternal } = await openedWindow()
    const preventDefault = vi.fn()

    win.webContents.emit('will-redirect', { preventDefault }, 'https://example.com/redirected')

    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(openExternal).toHaveBeenCalledWith('https://example.com/redirected')
  })

  it('keeps subframes on local content', async () => {
    const { win } = await openedWindow()

    const remote = { isMainFrame: false, url: 'https://ads.example/', preventDefault: vi.fn() }
    win.webContents.emit('will-frame-navigate', remote)
    expect(remote.preventDefault).toHaveBeenCalledTimes(1)

    const local = { isMainFrame: false, url: 'selfimpulse-file://file/task-1/preview.html', preventDefault: vi.fn() }
    win.webContents.emit('will-frame-navigate', local)
    expect(local.preventDefault).not.toHaveBeenCalled()

    const main = { isMainFrame: true, url: 'https://example.com/', preventDefault: vi.fn() }
    win.webContents.emit('will-frame-navigate', main)
    expect(main.preventDefault).not.toHaveBeenCalled()
  })
})
