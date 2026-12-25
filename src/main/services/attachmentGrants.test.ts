/**
 * Attachment grant boundary: only paths the native dialog handed to a
 * sender (or a verified drop) are attachable by that sender. Grants are
 * path-normalized and die with their sender and with its document.
 */
import { describe, expect, it } from 'vitest'
import {
  clearGrantsForSender,
  grantPickedPaths,
  isPathGranted,
  watchSenderGrants
} from './attachmentGrants'

type Listener = (...args: unknown[]) => void

/** A WebContents stand-in: stable id, emitter for the lifecycle events. */
function fakeSender(id: number): {
  id: number
  once: (event: string, listener: Listener) => void
  on: (event: string, listener: Listener) => void
  emit: (event: string, ...args: unknown[]) => void
} {
  const listeners = new Map<string, Listener[]>()
  const add = (event: string, listener: Listener): void => {
    const list = listeners.get(event) ?? []
    list.push(listener)
    listeners.set(event, list)
  }
  return {
    id,
    once: add,
    on: add,
    emit: (event, ...args) => {
      const list = listeners.get(event) ?? []
      listeners.set(event, [])
      for (const listener of list) listener(...args)
    }
  }
}

describe('attachment grants', () => {
  it('grants picked paths to their sender only', () => {
    grantPickedPaths(42, ['C:\\Users\\test\\photo.png', 'D:\\docs\\report.pdf'])
    expect(isPathGranted(42, 'C:\\Users\\test\\photo.png')).toBe(true)
    expect(isPathGranted(42, 'c:\\users\\test\\PHOTO.PNG')).toBe(true)
    expect(isPathGranted(7, 'C:\\Users\\test\\photo.png')).toBe(false)
    expect(isPathGranted(undefined, 'C:\\Users\\test\\photo.png')).toBe(false)
    expect(isPathGranted(42, 'C:\\Users\\test\\other.png')).toBe(false)
  })

  it('revokes on clear (sender gone)', () => {
    grantPickedPaths(99, ['C:\\x\\a.txt'])
    expect(isPathGranted(99, 'C:\\x\\a.txt')).toBe(true)
    clearGrantsForSender(99)
    expect(isPathGranted(99, 'C:\\x\\a.txt')).toBe(false)
  })

  it('keeps grants across same-document navigation and subframe loads', () => {
    const sender = fakeSender(7)
    watchSenderGrants(sender)
    grantPickedPaths(7, ['C:\\x\\keep.txt'])

    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true })
    expect(isPathGranted(7, 'C:\\x\\keep.txt')).toBe(true)

    sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false })
    expect(isPathGranted(7, 'C:\\x\\keep.txt')).toBe(true)
  })

  it('revokes on a main-frame navigation (reload keeps the WebContents id)', () => {
    const sender = fakeSender(8)
    watchSenderGrants(sender)
    grantPickedPaths(8, ['C:\\x\\reload.txt'])
    expect(isPathGranted(8, 'C:\\x\\reload.txt')).toBe(true)

    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
    expect(isPathGranted(8, 'C:\\x\\reload.txt')).toBe(false)
  })

  it('revokes when the renderer process is gone', () => {
    const sender = fakeSender(9)
    watchSenderGrants(sender)
    grantPickedPaths(9, ['C:\\x\\crash.txt'])
    expect(isPathGranted(9, 'C:\\x\\crash.txt')).toBe(true)

    sender.emit('render-process-gone')
    expect(isPathGranted(9, 'C:\\x\\crash.txt')).toBe(false)
  })

  it('watches a sender once and revokes on destroy', () => {
    const sender = fakeSender(10)
    watchSenderGrants(sender)
    watchSenderGrants(sender)
    grantPickedPaths(10, ['C:\\x\\closed.txt'])
    expect(isPathGranted(10, 'C:\\x\\closed.txt')).toBe(true)

    sender.emit('destroyed')
    expect(isPathGranted(10, 'C:\\x\\closed.txt')).toBe(false)
  })
})
