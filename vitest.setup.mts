// Vitest setup: mock Electron modules so main-process code can be tested
// in a plain Node environment without an Electron binary.

import { readFileSync } from 'node:fs'
import { vi } from 'vitest'
import { APP_VERSION } from './src/shared/constants'

const appMock = {
  getName: vi.fn(() => 'SelfImpulse'),
  getVersion: vi.fn(() => APP_VERSION),
  getPath: vi.fn(() => '/tmp/selfimpulse-test'),
  setPath: vi.fn(),
  setName: vi.fn(),
  setAppUserModelId: vi.fn(),
  commandLine: { appendSwitch: vi.fn() },
  requestSingleInstanceLock: vi.fn(() => true),
  on: vi.fn(),
  once: vi.fn(),
  removeAllListeners: vi.fn(),
  quit: vi.fn(),
  exit: vi.fn(),
  relaunch: vi.fn(),
  isPackaged: false,
  isDefaultProtocolClient: vi.fn(() => false),
  whenReady: vi.fn(() => Promise.resolve()),
  Notification: {
    isSupported: vi.fn(() => false)
  },
  protocol: {
    registerSchemesAsPrivileged: vi.fn(),
    handle: vi.fn(),
    interceptFileProtocol: vi.fn(),
    uninterceptFileProtocol: vi.fn()
  },
  Tray: class {
    constructor() {
      this.destroy = vi.fn()
      this.setToolTip = vi.fn()
      this.setContextMenu = vi.fn()
      this.on = vi.fn()
    }
  },
  BrowserWindow: class {
    constructor() {
      this.destroy = vi.fn()
      this.isDestroyed = vi.fn(() => false)
      this.isMinimized = vi.fn(() => false)
      this.isVisible = vi.fn(() => false)
      this.isFocused = vi.fn(() => false)
      this.show = vi.fn()
      this.hide = vi.fn()
      this.restore = vi.fn()
      this.focus = vi.fn()
      this.setAlwaysOnTop = vi.fn()
      this.setMenuBarVisibility = vi.fn()
      this.setTitleBarOverlay = vi.fn()
      this.webContents = {
        destroy: vi.fn(),
        isDestroyed: vi.fn(() => false),
        loadURL: vi.fn(() => Promise.resolve()),
        loadFile: vi.fn(() => Promise.resolve()),
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
        once: vi.fn(),
        removeAllListeners: vi.fn(),
        session: { setPermissionRequestHandler: vi.fn() },
        getURL: vi.fn(() => ''),
        replaceMisspelling: vi.fn()
      }
      this.on = vi.fn()
      this.once = vi.fn()
      this.removeAllListeners = vi.fn()
      this.close = vi.fn()
      this.getTitle = vi.fn(() => '')
    }
    static getAllWindows = vi.fn(() => [])
  },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn()
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
    openPath: vi.fn(() => Promise.resolve())
  },
  dialog: {
    showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })),
    showOpenDialog: vi.fn(() => Promise.resolve({ filePaths: [], canceled: true })),
    showSaveDialog: vi.fn(() => Promise.resolve({ filePath: '', canceled: true }))
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true }))
  },
  Menu: {
    buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
    setApplicationMenu: vi.fn()
  },
  session: {
    fromPartition: vi.fn(() => ({}))
  },
  net: {
    request: vi.fn()
  }
}

vi.mock('electron', () => ({
  app: appMock,
  BrowserWindow: class {
    constructor() {
      this.destroy = vi.fn()
      this.isDestroyed = vi.fn(() => false)
      this.isMinimized = vi.fn(() => false)
      this.isVisible = vi.fn(() => false)
      this.isFocused = vi.fn(() => false)
      this.show = vi.fn()
      this.hide = vi.fn()
      this.restore = vi.fn()
      this.focus = vi.fn()
      this.setAlwaysOnTop = vi.fn()
      this.setMenuBarVisibility = vi.fn()
      this.setTitleBarOverlay = vi.fn()
      this.webContents = {
        destroy: vi.fn(),
        isDestroyed: vi.fn(() => false),
        loadURL: vi.fn(() => Promise.resolve()),
        loadFile: vi.fn(() => Promise.resolve()),
        setWindowOpenHandler: vi.fn(),
        on: vi.fn(),
        once: vi.fn(),
        removeAllListeners: vi.fn(),
        session: { setPermissionRequestHandler: vi.fn() },
        getURL: vi.fn(() => ''),
        replaceMisspelling: vi.fn()
      }
      this.on = vi.fn()
      this.once = vi.fn()
      this.removeAllListeners = vi.fn()
      this.close = vi.fn()
      this.getTitle = vi.fn(() => '')
    }
    static getAllWindows = vi.fn(() => [])
  },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn(),
    removeAllListeners: vi.fn()
  },
  shell: {
    openExternal: vi.fn(() => Promise.resolve()),
    openPath: vi.fn(() => Promise.resolve())
  },
  dialog: {
    showMessageBox: vi.fn(() => Promise.resolve({ response: 0 })),
    showOpenDialog: vi.fn(() => Promise.resolve({ filePaths: [], canceled: true })),
    showSaveDialog: vi.fn(() => Promise.resolve({ filePath: '', canceled: true }))
  },
  nativeImage: {
    createFromPath: vi.fn(() => ({ isEmpty: () => true }))
  },
  safeStorage: {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn((val) => Buffer.from('enc:' + val)),
    decryptString: vi.fn((buffer) => {
      const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer)
      if (text.startsWith('enc:')) return text.slice(4)
      throw new Error('Failed to decrypt: invalid sealed value')
    })
  },
  Menu: {
    buildFromTemplate: vi.fn(() => ({ popup: vi.fn() })),
    setApplicationMenu: vi.fn()
  },
  session: {
    fromPartition: vi.fn(() => ({}))
  },
  net: {
    request: vi.fn()
  }
}))

vi.mock('node-pty', () => {
  const sessions = new Map()
  return {
    spawn: vi.fn(() => {
      const id = Math.random().toString(36).slice(2)
      let onDataCb: ((data: string) => void) | null = null
      let onExitCb: ((ev: { exitCode: number; signal: string | null }) => void) | null = null
      let exited = false
      const proc = {
        onData: vi.fn((cb) => { onDataCb = cb }),
        onExit: vi.fn((cb) => { onExitCb = cb }),
        write: vi.fn((data: string) => {
          if (!exited && onDataCb) {
            // Echo input back (terminal echo), then shell output
            onDataCb(String(data))
            queueMicrotask(() => { if (!exited && onDataCb) onDataCb(String(data)) })
          }
        }),
        resize: vi.fn(() => {}),
        kill: vi.fn(() => {
          exited = true
          if (onExitCb) onExitCb({ exitCode: 0, signal: null })
        }),
        exit: null,
        pid: Number(id.slice(-4), 36) || 1,
        _triggerData: (data: string) => { if (!exited && onDataCb) onDataCb(data) },
        _triggerExit: (code = 0, sig: string | null = null) => {
          exited = true
          if (onExitCb) onExitCb({ exitCode: code, signal: sig })
        }
      }
      sessions.set(id, proc)
      return proc
    })
  }
})

// happy-dom 21 exposes navigator/localStorage/sessionStorage/history as
// getter-only properties on the window prototype. Renderer suites
// legitimately swap them for a fresh window (`globals.navigator = win.navigator`),
// which used to throw "Cannot set property … which has only a getter". An own,
// writable data property keeps the same values but lets a suite reassign them.
for (const key of ['navigator', 'localStorage', 'sessionStorage', 'history'] as const) {
  const desc =
    Object.getOwnPropertyDescriptor(globalThis, key) ??
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(globalThis), key)
  if (!desc || desc.writable) continue
  const current = (globalThis as Record<string, unknown>)[key]
  Object.defineProperty(globalThis, key, {
    value: current,
    writable: true,
    configurable: true,
    enumerable: desc.enumerable ?? true
  })
}

// The renderer suites read their pinned source files with Bun's file
// API (`await Bun.file(path).text()`). The bun:test shim covers the test
// surface but not the Bun global, so under Node provide exactly the one method
// those suites use instead of a broad fake.
if (!('Bun' in globalThis)) {
  Object.defineProperty(globalThis, 'Bun', {
    value: {
      file: (path: string) => ({
        text: async () => readFileSync(path, 'utf8')
      })
    },
    writable: true,
    configurable: true
  })
}
