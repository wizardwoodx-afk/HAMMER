import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeImage,
  net,
  protocol,
  screen,
  session,
  shell,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { IPC } from '@shared/ipc'
import { bootMark } from './bootMarks'
import { toast } from './emitter'
import { getHostOs } from './agent/os/hostOs'
import { permissionAllowed } from './security/sessionPolicy'
import { secureWebPreferences } from './antitamper/electron/webPreferences'
import { buildHardeningPlan } from './antitamper/electron/hardeningPlan'
import type { HttpVerb } from './agent/os/zeroTrustKernel'

let mainWindow: BrowserWindow | null = null

/**
 * Whether a host is an address literal rather than a name.
 *
 * Every spelling a resolver accepts as an IP has a numeric (or hex) final
 * label: `127.0.0.1`, the short forms `127.1` and `127.0.0.1.`, decimal
 * `2130706433`, hex/octal components like `0x7f.0.0.1`. A DNS name never ends
 * in an all-numeric label, so this catches the family without enumerating it.
 * A dotted quad embedded anywhere in a name is refused as well, because a
 * wildcard-DNS service resolves it back to the address. IPv6 arrives
 * bracketed from the URL parser.
 */
function isAddressLiteral(host: string): boolean {
  if (host.startsWith('[')) return true
  const labels = host.split('.')
  if (/^(?:\d+|0x[0-9a-f]*)$/i.test(labels[labels.length - 1] ?? '')) return true
  /* An address embedded in a DNS name (`127.0.0.1.nip.io`) still resolves to
   * the address through wildcard-DNS services, so a dotted quad anywhere in
   * the name is refused too. */
  return /(?:^|\.)\d{1,3}(?:\.\d{1,3}){3}(?:\.|$)/.test(host)
}

export function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:') return false
    if (parsed.username || parsed.password) return false
    /* A trailing dot is the same host to DNS but a different string to every
       check below, so it is folded away first (`localhost.` is `localhost`). */
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    if (!host || host === 'localhost' || host.endsWith('.local')) return false
    if (isAddressLiteral(host)) return false
    return host.includes('.')
  } catch {
    return false
  }
}

/* Window presentation ------------------------------------------------------------
 * Whether the window can actually be seen decides a few things upstream, most
 * importantly the out-of-window signal for an approval nobody has answered yet. */

export type WindowPresentation = 'visible' | 'minimized' | 'hidden' | 'none'

type PresentationListener = () => void
const presentationListeners = new Set<PresentationListener>()

export function getWindowPresentation(): WindowPresentation {
  const win = getMainWindow()
  if (!win) return 'none'
  if (win.isMinimized()) return 'minimized'
  if (!win.isVisible()) return 'hidden'
  return 'visible'
}

export function isMainWindowFocused(): boolean {
  return Boolean(getMainWindow()?.isFocused())
}

/**
 * Subscribe to anything that changes whether the window can be seen. The
 * listener is kept here rather than on a per-window basis so a window recreated
 * after `activate` cannot stack a second handler on the same event.
 */
export function onMainWindowPresentationChange(listener: PresentationListener): () => void {
  presentationListeners.add(listener)
  return () => {
    presentationListeners.delete(listener)
  }
}

function announcePresentationChange(): void {
  for (const listener of presentationListeners) {
    try {
      listener()
    } catch {
      // A failing listener must not take the window down with it.
    }
  }
}

export interface ApprovalAttentionState {
  hasPendingApproval: boolean
  presentation: WindowPresentation
  focused: boolean
}

export interface ApprovalAttentionPlan {
  tooltipWaiting: boolean
  flash: boolean
  showWindow: boolean
  balloon: boolean
}

function noAttention(): ApprovalAttentionPlan {
  return { tooltipWaiting: false, flash: false, showWindow: false, balloon: false }
}

/**
 * The approval dialog only exists once the renderer paints it, so a window that
 * is minimized or hidden in the tray leaves the task blocked with nothing on
 * screen to answer. Each state gets the loudest native signal it can actually
 * deliver: an unfocused but visible window flashes, a hidden window has no
 * taskbar button to flash so it comes back, and a minimized one keeps its place
 * in the taskbar and talks through the tray instead.
 */
export function planApprovalAttention(
  state: ApprovalAttentionState
): ApprovalAttentionPlan {
  if (!state.hasPendingApproval) return noAttention()

  if (state.presentation === 'visible') {
    // The dialog is already on screen; ask for attention without stealing focus.
    if (state.focused) return noAttention()
    return { tooltipWaiting: true, flash: true, showWindow: false, balloon: false }
  }

  if (state.presentation === 'hidden') {
    return { tooltipWaiting: true, flash: true, showWindow: true, balloon: false }
  }

  if (state.presentation === 'minimized') {
    return { tooltipWaiting: true, flash: true, showWindow: false, balloon: true }
  }

  // No window to show or flash: the tray is the only thing left that can speak.
  return { tooltipWaiting: true, flash: false, showWindow: false, balloon: true }
}

/**
 * Where the application icon lives, tried in order until one is really there.
 *
 * The extra candidates exist because a missing icon used to fail silently:
 * `nativeImage.createFromPath` returns an empty image for a path that is not
 * there, and handing Electron a bare path string it cannot read leaves the
 * window with no icon at all — so Windows falls back to the class icon
 * registered from the Electron binary and the taskbar shows the Electron logo
 * instead of the app's. Resolving against a list, and verifying, means that can
 * no longer happen quietly.
 */
function resolveIcon(): string {
  const file = process.platform === 'win32' ? 'icon.ico' : 'icon.png'
  const candidates = [
    app.isPackaged && process.resourcesPath ? join(process.resourcesPath, file) : null,
    join(__dirname, `../../resources/${file}`),
    join(__dirname, `../../../resources/${file}`),
    process.resourcesPath ? join(process.resourcesPath, file) : null
  ].filter((candidate): candidate is string => Boolean(candidate))

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  console.warn('[window] no application icon found; tried:', candidates.join(' | '))
  return candidates[0] ?? ''
}

/**
 * A window icon known to be usable, or null when there is none.
 *
 * Null is returned rather than an empty image so the caller can tell "no icon
 * asset" from "asset that failed to decode", and log the difference.
 */
function resolveWindowIcon(): { path: string; image: Electron.NativeImage | null } {
  const path = resolveIcon()
  if (!path) return { path, image: null }
  const image = nativeImage.createFromPath(path)
  if (image.isEmpty()) {
    console.warn(
      '[window] application icon did not decode; the window will fall back to the executable icon:',
      path
    )
    return { path, image: null }
  }
  return { path, image }
}

export interface CreateMainWindowOptions {
  /**
   * Construct and show the window without navigating it yet.
   *
   * Startup uses this to put a real window on screen while the main process is
   * still opening the database and wiring IPC. The renderer is navigated later
   * by `loadMainWindow`, so it never loads into a main process that cannot
   * answer it.
   */
  deferLoad?: boolean
}

/** Application menu roles that would expose a debugger or reload a packaged UI. */
export function applicationMenuTemplate(packaged: boolean): Electron.MenuItemConstructorOptions[] {
  const developmentViewItems: Electron.MenuItemConstructorOptions[] = packaged
    ? []
    : [{ role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' }, { type: 'separator' }]

  return [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open SelfImpulse',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => showMainWindow()
        },
        { type: 'separator' },
        { role: 'quit', label: 'Quit SelfImpulse' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        ...developmentViewItems,
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }]
    }
  ]
}

/** Defense in depth for every app-created web contents, including sign-in windows. */
export function enforcePackagedDevToolsPolicy(contents: WebContents): void {
  contents.on('devtools-opened', () => {
    if (!app.isPackaged) return
    contents.closeDevTools()
  })
}

/* The window draws its own caption buttons in the renderer, the way the rest
   of the app draws its own chrome. Electron's native overlay would draw a
   second set on top of them — the two never quite line up, and the native one
   cannot follow the app's theme. So the overlay stays off and the renderer
   owns the buttons. */
export function applyTitleBarTheme(): void {
  // Nothing to apply: there is no native overlay to recolour.
}

export function createMainWindow(options: CreateMainWindowOptions = {}): BrowserWindow {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow

  const { path: iconPath, image: winIcon } = resolveWindowIcon()
  console.log(
    `[window] icon path=${iconPath} decoded=${Boolean(winIcon)}` +
      (winIcon ? ` size=${winIcon.getSize().width}x${winIcon.getSize().height}` : '')
  )
  /* Fit the initial bounds to the display's work area: at 125%+ scaling a
     fixed 1320 DIP window can be wider than the screen, which pushes the
     window-command buttons (minimize/maximize/close, top-right) off-screen
     where they look missing. */
  const workArea = screen.getPrimaryDisplay().workArea
  const initialWidth = Math.min(1320, Math.max(980, workArea.width - 32))
  const initialHeight = Math.min(860, Math.max(640, workArea.height - 32))

  mainWindow = new BrowserWindow({
    x: workArea.x + Math.max(0, Math.floor((workArea.width - initialWidth) / 2)),
    y: workArea.y + Math.max(0, Math.floor((workArea.height - initialHeight) / 2)),
    width: initialWidth,
    height: initialHeight,
    minWidth: 980,
    minHeight: 640,
    show: true,
    backgroundColor: '#0f1211',
    /* A decoded image, or nothing at all. Passing a path string Electron
       cannot read leaves the window with no icon, and Windows then falls back
       to the class icon from the Electron binary — the Electron logo in the
       taskbar. With no icon option the window takes the executable's own
       embedded icon instead, which is this app's. */
    icon: winIcon ?? undefined,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      /* One validated baseline (src/main/antitamper/electron/webPreferences)
         instead of per-call-site literals: every dangerous default is stated
         explicitly and a critical insecure override throws at creation time.
         DevTools stays available in a development build only; the packaged
         policy closes it on open in any case. */
      ...secureWebPreferences({ devTools: !app.isPackaged }).prefs,
      preload: join(__dirname, '../preload/index.js'),
      spellcheck: true
    }
  })

  enforcePackagedDevToolsPolicy(mainWindow.webContents)

  /* Bounds clamp (black-window incident, 2026-12-13): the window was once
   * found at 300x206 CSS px despite minWidth/minHeight — an OS/DPI resize
   * path that bypasses the constructor minimums, leaving a black, unusable
   * frame. Re-assert the minimums after any resize that lands below them
   * (never while fullscreen/maximized, where the OS legitimately owns size). */
  let clampTimer: ReturnType<typeof setTimeout> | undefined
  mainWindow.on('resize', () => {
    if (clampTimer) clearTimeout(clampTimer)
    clampTimer = setTimeout(() => {
      const win = mainWindow
      if (!win || win.isDestroyed() || win.isFullScreen() || win.isMaximized()) return
      const { width, height } = win.getBounds()
      if (width < 980 || height < 640) {
        win.setSize(Math.max(width, 980), Math.max(height, 640))
      }
    }, 150)
  })

  mainWindow.once('ready-to-show', () => {
    bootMark('window ready-to-show')
    console.log('[window] ready-to-show fired, showing window')
    mainWindow?.show()
    mainWindow?.focus()
    console.log('[window] state after show -> isVisible:', mainWindow?.isVisible(), 'bounds:', mainWindow?.getBounds())
  })

  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    console.log(`[renderer console][${level}] ${message} (${sourceId}:${line})`)
  })

  /* DevTools stay available on a development build and are refused on a
     packaged one: the inspector exposes every message, attachment and provider
     value the window holds, and shipping that hotkey is shipping a data-export
     button nobody asked for. */
  if (!app.isPackaged) {
    mainWindow.webContents.on('before-input-event', (event, input) => {
      if ((input.control && input.shift && input.key.toLowerCase() === 'i') || input.key === 'F12') {
        mainWindow?.webContents.toggleDevTools()
        event.preventDefault()
      }
    })
  }

  // Safety fallback: if ready-to-show is delayed by GPU or background throttling,
  // ensure the window is still presented so the process never runs invisibly.
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      console.log('[window] fallback showing window')
      mainWindow.show()
      mainWindow.focus()
    }
  }, 1000)

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[window] Failed to load renderer: ${errorDescription} (${errorCode}) at ${validatedURL}`)
  })

  /* The caption button draws a square while the window is restored and two
     squares while it is maximized, so the renderer has to know which one it
     is. The window says so whenever that changes. */
  const announceState = () => {
    const win = controlWindow()
    if (!win) return
    win.webContents.send(IPC.eventWindow, {
      maximized: win.isMaximized(),
      minimized: win.isMinimized(),
      alwaysOnTop: win.isAlwaysOnTop()
    })
  }
  mainWindow.on('maximize', announceState)
  mainWindow.on('unmaximize', announceState)
  mainWindow.on('minimize', announceState)
  mainWindow.on('restore', announceState)

  /* Electron installs no default right-click menu, so in a frameless window a
   * right-click did nothing at all: no Copy on selected text, no Paste in the
   * composer, no spelling suggestions even though spellcheck is on. The edit
   * roles go through webContents, so they share the native undo stack rather
   * than the deprecated renderer-side commands. */
  mainWindow.webContents.on('context-menu', (_event, params) => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    const items: MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      for (const suggestion of (params.dictionarySuggestions ?? []).slice(0, 4)) {
        items.push({
          label: suggestion,
          click: () => win.webContents.replaceMisspelling(suggestion)
        })
      }
      if (items.length) items.push({ type: 'separator' })
      items.push(
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut', enabled: params.editFlags.canCut },
        { role: 'copy', enabled: params.editFlags.canCopy },
        { role: 'paste', enabled: params.editFlags.canPaste },
        { role: 'selectAll' }
      )
    } else if (params.selectionText) {
      items.push({ role: 'copy', enabled: params.editFlags.canCopy })
    }
    if (!items.length) return
    Menu.buildFromTemplate(items).popup({ window: win })
  })

  /* A dead renderer takes the whole frame with it: Chromium leaves it blank and
   * gives the person nothing to press. Reload it, and let the reload announce
   * itself once the page is standing again — a normal load stays silent. If it
   * will not stay up, the native dialog is the only thing still reachable,
   * because the window that would carry a message is the broken part. */
  let recoveryPending = false
  let recoveryTries = 0

  mainWindow.webContents.on('did-finish-load', () => {
    bootMark('renderer did-finish-load')
    if (!recoveryPending) return
    recoveryPending = false
    /* The reload's own page has to be listening before the message is sent, and
     * it subscribes while mounting — so the word follows the reload instead of
     * arriving to an empty room. */
    setTimeout(() => toast('info', 'The window reloaded after it stopped responding.'), 600)
  })

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error('[window] Renderer process gone:', details.reason, details.exitCode)
    if (details.reason === 'clean-exit') return
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    if (recoveryTries >= 2) {
      void dialog
        .showMessageBox(win, {
          type: 'error',
          title: 'SelfImpulse',
          message: 'The window keeps stopping.',
          detail:
            'Finished work is saved. Restart SelfImpulse to keep going.',
          buttons: ['Restart now', 'Close'],
          noLink: true
        })
        .then(({ response }) => {
          if (response === 0) {
            app.relaunch()
            app.exit(0)
          } else {
            win.close()
          }
        })
      return
    }
    recoveryTries += 1
    recoveryPending = true
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload()
    }, 300)
  })

  /* One rule for every way the main frame can try to leave the app: the
   * document it is already on stays, everything else is refused, and a public
   * https target is handed to the browser instead. `will-navigate` covers
   * links and location changes; `will-redirect` covers a server redirect that
   * would otherwise slip past it. */
  const guardMainFrameNavigation = (
    event: Electron.Event,
    url: string,
    _isInPlace?: boolean,
    isMainFrame?: boolean
  ): void => {
    if (isMainFrame === false) return
    const current = mainWindow?.webContents.getURL() ?? ''
    if (url === current) return
    event.preventDefault()
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  mainWindow.webContents.on('will-navigate', guardMainFrameNavigation)
  mainWindow.webContents.on('will-redirect', guardMainFrameNavigation)

  /* Subframes get no network navigation at all: the app's own document only
   * ever frames local previews, so a frame that tries to become a remote page
   * is refused without even opening it in the browser (a framed ad must not
   * be able to pop windows). */
  mainWindow.webContents.on('will-frame-navigate', (details) => {
    if (details.isMainFrame) return
    try {
      const scheme = new URL(details.url).protocol
      if (/^(?:https?|wss?|ftp|file):$/.test(scheme)) details.preventDefault()
    } catch {
      details.preventDefault()
    }
  })

  if (!options.deferLoad) loadMainWindow()

  /* Whether the window can be seen is load-bearing for the approval signal, so
   * every way of losing or regaining the screen is reported. Each handler takes
   * no arguments and is idempotent on the receiving side. */
  mainWindow.on('show', announcePresentationChange)
  mainWindow.on('hide', announcePresentationChange)
  mainWindow.on('minimize', announcePresentationChange)
  mainWindow.on('restore', announcePresentationChange)
  mainWindow.on('focus', announcePresentationChange)
  mainWindow.on('blur', announcePresentationChange)

  mainWindow.on('closed', () => {
    mainWindow = null
    announcePresentationChange()
  })

  return mainWindow
}

/**
 * Navigate the main window to the renderer.
 *
 * Separate from creation so startup can show a window before the main process
 * is ready to answer it. A window that already has a page is left alone.
 */
export function loadMainWindow(win: BrowserWindow | null = getMainWindow()): void {
  if (!win || win.isDestroyed()) return
  if (win.webContents.getURL()) return
  /* Dev-server URL only in development. A packaged build must never honour
   * it: a polluted launch environment (trojanized shortcut, parent process)
   * would otherwise load attacker JS into the bridged main window. */
  if (!app.isPackaged && process.env['ELECTRON_RENDERER_URL']) {
    void win.loadURL(process.env['ELECTRON_RENDERER_URL']).catch((error) => {
      console.error('[window] failed to load renderer URL:', error)
    })
    return
  }
  /* The desktop frontend: the electron-vite renderer served over app://, with
     no server process. The legacy web/out export is only a fallback when the
     renderer was never built. */
  const desktopBundle = join(app.getAppPath(), 'web/out/index.html')
  if (existsSync(desktopBundle) || existsSync(join(__dirname, '../renderer/index.html'))) {
    void win.loadURL('app://selfimpulse/index.html').catch((error) => {
      console.error('[window] failed to load app://selfimpulse/index.html:', error)
    })
  }
}

let appProtocolRegistered = false

export interface AppProtocolIo {
  exists?: (path: string) => boolean
  realpath?: (path: string) => string
  isFile?: (path: string) => boolean
}

/**
 * Map one `app://` request onto a regular file inside the renderer root.
 *
 * Every decision is made on resolved paths: a link planted inside the renderer
 * tree cannot hand out a file that lives outside it, and a directory is never
 * served as a document. A request that cannot be mapped returns null, and the
 * protocol answers 404 instead of an error page.
 */
export function resolveAppProtocolTarget(
  baseRoot: string,
  requestUrl: string,
  io: AppProtocolIo = {}
): string | null {
  const exists = io.exists ?? existsSync
  const realpath = io.realpath ?? realpathSync
  const isFile =
    io.isFile ??
    ((candidate: string) => {
      try {
        return statSync(candidate).isFile()
      } catch {
        return false
      }
    })

  let url: URL
  try {
    url = new URL(requestUrl)
  } catch {
    return null
  }
  if (url.protocol !== 'app:') return null

  let pathname: string
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    /* A malformed percent escape is not a path we can judge. */
    return null
  }
  if (pathname.includes('\0')) return null
  if (!pathname || pathname === '/') pathname = '/index.html'

  const relPath = normalize(pathname).replace(/^[/\\]+/, '')
  let target = resolve(baseRoot, relPath)
  const rel = relative(baseRoot, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    target = join(baseRoot, 'index.html')
  }
  if (!exists(target)) {
    const htmlTarget = `${target}.html`
    if (exists(htmlTarget)) target = htmlTarget
    else target = join(baseRoot, 'index.html')
  }

  let realRoot: string
  let realTarget: string
  try {
    realRoot = realpath(baseRoot)
    realTarget = realpath(target)
  } catch {
    return null
  }
  const realRel = relative(realRoot, realTarget)
  if (realRel.startsWith('..') || isAbsolute(realRel)) return null
  if (!isFile(realTarget)) return null
  return realTarget
}

export function registerAppDesktopProtocol(): void {
  if (appProtocolRegistered) return
  appProtocolRegistered = true
  const webOutRoot = resolve(app.getAppPath(), 'web/out')
  const rendererRoot = resolve(__dirname, '../renderer')
  /* The electron-vite renderer is the app this source builds, so it wins when
     present. web/out is a legacy Next export kept only for a package that
     shipped nothing else; letting it win silently shipped the old UI. */
  const baseRoot = existsSync(join(rendererRoot, 'index.html'))
    ? rendererRoot
    : existsSync(join(webOutRoot, 'index.html'))
      ? webOutRoot
      : rendererRoot

  /* The document CSP as a response header: the renderer's meta tag stays the
     document-level fallback, but a header also covers responses the renderer
     did not author and cannot be edited out of a built bundle. The hardening
     plan owns both the policy text and the header name; bootPlan audits them
     against what the app actually ships. */
  const csp = buildHardeningPlan().csp
  protocol.handle('app', async (request) => {
    const target = resolveAppProtocolTarget(baseRoot, request.url)
    if (!target) return new Response('Not found', { status: 404 })
    const response = await net.fetch(pathToFileURL(target).toString())
    const headers = new Headers(response.headers)
    if (!headers.has(csp.headerName)) headers.set(csp.headerName, csp.policy)
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers
    })
  })
}

export function installElectronVaultPartitionsAndEgress(): void {
  /* Each partition answers to its own vault: browsing in the Work partition
   * must not inherit Personal's allowlist (or the other way round) just
   * because that is the vault on screen. The default session and the
   * transient sign-in window have no vault of their own and follow the
   * active one. */
  const partitions: Array<{ ses: Electron.Session; vault: 'personal' | 'work' | null }> = [
    { ses: session.defaultSession, vault: null },
    { ses: session.fromPartition('persist:personal'), vault: 'personal' },
    { ses: session.fromPartition('persist:work'), vault: 'work' },
    { ses: session.fromPartition('connector-sign-in'), vault: null }
  ]
  for (const { ses, vault: partitionVault } of partitions) {
    /* This handler replaces the one installSessionPolicy set, so it must make
       the same decision: the shared helper keeps the origin rule identical
       (only the app's own document gets the clipboard write). */
    ses.setPermissionRequestHandler((wc, permission, callback, details) =>
      callback(permissionAllowed(wc, permission, details?.requestingUrl))
    )
    ses.setPermissionCheckHandler((wc, permission, requestingOrigin) =>
      permissionAllowed(wc, permission, requestingOrigin)
    )
    ses.webRequest.onBeforeRequest((details, callback) => {
      const rawUrl = details.url
      /* In development the app's own document is served by Vite over http on
         localhost (ELECTRON_RENDERER_URL), and its HMR client connects back
         over ws on the same host. Both are the renderer, not egress, so the
         vault allowlist must not block them. Packaged builds never take this
         branch: the renderer loads from app://selfimpulse. */
      const devRendererUrl = process.env['ELECTRON_RENDERER_URL']
      if (!app.isPackaged && devRendererUrl) {
        try {
          const devOrigin = new URL(devRendererUrl)
          const requested = new URL(rawUrl)
          if (requested.host === devOrigin.host && /^(?:https?|wss?):$/.test(requested.protocol)) {
            callback({ cancel: false })
            return
          }
        } catch {
          /* malformed URL: fall through to the policy below */
        }
      }
      if (
        rawUrl.startsWith('app://') ||
        rawUrl.startsWith('devtools://') ||
        rawUrl.startsWith('data:') ||
        rawUrl.startsWith('blob:')
      ) {
        callback({ cancel: false })
        return
      }
      if (/^(?:https?|wss?|ftp):\/\//i.test(rawUrl)) {
        try {
          const os = getHostOs()
          const vault = partitionVault ?? os.mode.getActiveVault()
          const parsed = new URL(rawUrl)
          if (!os.mode.isDomainAllowed(vault, parsed.hostname)) {
            os.ledger.append(vault, 'nhi:electron:net', `session.blocked.domain:${parsed.hostname}`, [rawUrl])
            callback({ cancel: true })
            return
          }
          const verb = ((details.method || 'GET').toUpperCase() as HttpVerb)
          const verdict = os.egress.evaluate(verb, rawUrl, ['USER_DIRECT'])
          if (!verdict.allowed) {
            os.ledger.append(vault, 'nhi:electron:net', `session.blocked:${verdict.reason ?? 'egress'}`, [rawUrl])
            callback({ cancel: true })
            return
          }
        } catch {
          callback({ cancel: true })
          return
        }
      }
      callback({ cancel: false })
    })
  }
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow && !mainWindow.isDestroyed() ? mainWindow : null
}

/**
 * The control door for renderer-triggered chrome. Usually the module's
 * singleton, but if it is momentarily null (restart, destroy race, reload)
 * fall back to the most recently created Electron window, so the buttons
 * never no-op.
 */
export function controlWindow(): BrowserWindow | null {
  const win = getMainWindow()
  if (win) return win
  const all = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed())
  return all.length > 0 ? all[all.length - 1] : null
}

/* Sign-in pages belong in front of the person who asked for them. Handing the
 * address to the default browser opens a tab behind the app, which reads as a
 * dead button, so the page gets its own small window instead; the browser is
 * only the fallback when that window cannot load. */
export function openSignInWindow(url: string, title: string): BrowserWindow {
  let existing: BrowserWindow | null = null
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win.getTitle() === title) existing = win
  }
  if (existing) {
    if (existing.isMinimized()) existing.restore()
    existing.show()
    existing.focus()
    return existing
  }
  const win = new BrowserWindow({
    width: 640,
    height: 800,
    minWidth: 420,
    minHeight: 520,
    show: false,
    title,
    autoHideMenuBar: true,
    backgroundColor: '#fafafa',
    webPreferences: {
      ...secureWebPreferences({ devTools: false }).prefs,
      partition: 'connector-sign-in'
    }
  })
  enforcePackagedDevToolsPolicy(win.webContents)
  win.setMenuBarVisibility(false)
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (isAllowedExternalUrl(target)) void win.loadURL(target)
    return { action: 'deny' }
  })
  const guardSignInNavigation = (event: Electron.Event, target: string): void => {
    if (!isAllowedExternalUrl(target)) event.preventDefault()
  }
  win.webContents.on('will-navigate', guardSignInNavigation)
  win.webContents.on('will-redirect', guardSignInNavigation)
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    win.focus()
  })
  void win.loadURL(url).catch(() => {
    if (!win.isDestroyed()) win.close()
    if (isAllowedExternalUrl(url)) void shell.openExternal(url)
  })
  return win
}

export function showMainWindow(): BrowserWindow {
  let win = getMainWindow()
  if (!win || win.isDestroyed()) {
    win = createMainWindow()
  }
  if (win.isMinimized()) win.restore()
  win.show()
  win.setAlwaysOnTop(true)
  win.focus()
  win.setAlwaysOnTop(false)
  return win
}
