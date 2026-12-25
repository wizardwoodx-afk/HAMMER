/**
 * Session and web-contents policy, applied to every session this app creates.
 *
 * Electron grants renderer permission requests unless a handler says otherwise,
 * and `session.defaultSession` starts life with no handler at all. That is a
 * standing invitation: any script running in the renderer — a compromised
 * dependency, a hijacked markdown renderer, a malicious skill output — could
 * ask for the camera, the microphone, geolocation, or a USB device and be given
 * it without a single pixel of UI.
 *
 * This module closes that door once, at the session level, so it cannot be
 * forgotten by whichever code path happens to create a window next:
 *
 *  1. permission requests are denied unless the permission is in a two-item
 *     allowlist that only covers a clipboard write the UI legitimately needs;
 *  2. permission *checks* are denied too, so a synchronous `navigator.permissions`
 *     probe cannot report support for something a request would refuse;
 *  3. device permissions (USB, HID, serial, Bluetooth) are refused outright —
 *     this app drives the desktop through its own main-process actuators, never
 *     through a renderer-attached device;
 *  4. `<webview>` attachment is refused, because a webview is a second renderer
 *     with its own navigation and the app has no surface that needs one.
 *
 * The connector sign-in window uses a separate partition (`connector-sign-in`)
 * and therefore a separate session; `app.on('session-created')` makes the same
 * policy follow it instead of only covering `defaultSession`.
 */

import { app, session, type Session, type WebContents } from 'electron'

/** Permissions the shipped UI actually exercises. Nothing else is granted. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set<string>([
  /* Copying a reply, a path, or a receipt code from the UI. */
  'clipboard-sanitized-write'
])

/**
 * Whether a requesting document is the app's own (the packaged `app://` shell,
 * or the dev server while developing).
 *
 * The allowlist alone is not least privilege: the connector sign-in window runs
 * remote pages on a session that inherits this policy, and a remote page has no
 * business writing to the person's clipboard. Only the app's document gets the
 * one permission, and a frame that is not the app's document gets nothing.
 */
function isAppDocument(contents: WebContents | null, requestingOrigin?: string): boolean {
  const raw = requestingOrigin || contents?.getURL() || ''
  try {
    const url = new URL(raw)
    if (url.protocol === 'app:' && url.host === 'selfimpulse') return true
    const dev = process.env['ELECTRON_RENDERER_URL']
    if (dev && !app.isPackaged) return url.origin === new URL(dev).origin
  } catch {
    // An unparseable origin is not the app's.
  }
  return false
}

/** The one decision both permission handlers (and the partition wiring) share. */
export function permissionAllowed(
  contents: WebContents | null,
  permission: string,
  requestingOrigin?: string
): boolean {
  return ALLOWED_PERMISSIONS.has(permission) && isAppDocument(contents, requestingOrigin)
}

function applySessionPolicy(target: Session): void {
  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permissionAllowed(contents, permission, details?.requestingUrl))
  })

  target.setPermissionCheckHandler((contents, permission, requestingOrigin) =>
    permissionAllowed(contents, permission, requestingOrigin)
  )

  /* USB/HID/serial/Bluetooth. An unknown device is never the app's device. */
  target.setDevicePermissionHandler(() => false)
}

/**
 * Install the policy on the default session and on every session created
 * afterwards. Safe to call more than once: Electron replaces a handler rather
 * than stacking a second one, and the `session-created` listener is registered
 * through a module flag so a repeated boot path cannot double it.
 */
let installed = false

export function installSessionPolicy(): void {
  if (installed) return
  installed = true

  applySessionPolicy(session.defaultSession)
  app.on('session-created', (created) => applySessionPolicy(created))

  /* A webview is a second renderer; the app renders every external page in the
     connector window or the browser service instead. Refusing the attachment
     means a compromised renderer cannot mint one. */
  app.on('web-contents-created', (_event, contents) => {
    denyWebviewAttachment(contents)
    /* Packaged builds never keep DevTools open — on ANY contents (main,
     * sign-in, standalone browser window, embedded views, and every
     * future surface). This is the global backstop behind the per-window
     * helper in window.ts; the application menu also omits the role when
     * packaged. */
    contents.on('devtools-opened', () => {
      if (app.isPackaged) contents.closeDevTools()
    })
  })
}

/** Refuse `<webview>` attachment on one web contents. Exported for direct tests. */
export function denyWebviewAttachment(contents: WebContents): void {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault()
  })
}

/** Test seam: the allowlist, so a test can assert it has not grown silently. */
export function allowedPermissions(): ReadonlySet<string> {
  return ALLOWED_PERMISSIONS
}
