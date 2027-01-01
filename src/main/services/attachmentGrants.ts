/**
 * Attachment grants — the main process remembers which paths its own
 * native file dialog (or a verified drop) handed to a renderer, per
 * sender, and only those paths (plus workspace/task-folder paths) may be
 * copied into a task workspace as attachments.
 *
 * Why: attachment refs arrive from the renderer as plain path strings.
 * Without a grant check, any renderer code path could attach arbitrary
 * disk paths (the trusted-frame gate limits who can call, but a grant
 * makes the authorization explicit and bounded — the same mechanism the
 * reference desktop apps use: dialog grants with a byte budget, revoked
 * when the granting renderer goes away).
 */
import { resolve } from 'node:path'

/** Per-file attachment budget enforced at copy time (20 MB). */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
/** Folder attachments: total budget + entry cap before refusing. */
export const MAX_FOLDER_ATTACHMENT_BYTES = 100 * 1024 * 1024
export const MAX_FOLDER_ATTACHMENT_FILES = 2000

const grants = new Map<number, Set<string>>()
const watchedSenders = new Set<number>()

/** The slice of a renderer sender this module needs. Structural on purpose:
 *  Electron's WebContents satisfies it, and tests can stand in a plain
 *  emitter. */
export interface GrantSender {
  id: number
  once(event: 'destroyed', listener: () => void): void
  on?(
    event: 'did-start-navigation',
    listener: (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => void
  ): void
  on?(event: 'render-process-gone', listener: () => void): void
}

function norm(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function grantPickedPaths(senderId: number, paths: readonly string[]): void {
  let owned = grants.get(senderId)
  if (!owned) {
    owned = new Set()
    grants.set(senderId, owned)
  }
  for (const p of paths) owned.add(norm(p))
}

export function isPathGranted(senderId: number | undefined, path: string): boolean {
  if (senderId === undefined) return false
  return grants.get(senderId)?.has(norm(path)) ?? false
}

export function clearGrantsForSender(senderId: number): void {
  grants.delete(senderId)
  watchedSenders.delete(senderId)
}

/**
 * Watch a sender once: its grants die with it, and also with its document.
 * The WebContents id is stable across reloads, so `destroyed` alone would let
 * a fresh document inherit grants the previous one earned; a main-frame
 * navigation (including reload) or a gone renderer process clears them too.
 * The listener stays registered on the same WebContents, so later grants in
 * the new document are watched by the same handler.
 */
export function watchSenderGrants(sender: GrantSender): void {
  if (watchedSenders.has(sender.id)) return
  watchedSenders.add(sender.id)
  sender.once('destroyed', () => clearGrantsForSender(sender.id))
  sender.on?.('did-start-navigation', (details) => {
    if (!details || details.isMainFrame !== true || details.isSameDocument) return
    grants.delete(sender.id)
  })
  sender.on?.('render-process-gone', () => grants.delete(sender.id))
}
