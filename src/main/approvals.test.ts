import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The renderer draws the approval dialog, so a window nobody can see leaves a
 * task blocked with nothing to answer it. Every path that stops a request from
 * being pending has to announce itself, or the taskbar flash and the tray
 * tooltip stay up forever: answering, cancelling a task, cancelling on quit and
 * a lapsed question are each one of those paths.
 */
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] }
}))

import { approvals } from './approvals'

const REQUEST = {
  tool: 'file_write',
  title: 'Write a file',
  summary: 'Replace notes.txt',
  risk: 'medium' as const
}

const FIVE_MINUTES = 5 * 60 * 1000

afterEach(() => {
  approvals.cancelAll()
  vi.useRealTimers()
})

describe('approvals.onPendingChanged', () => {
  it('fires when a request is created and again when it is answered', async () => {
    const changed = vi.fn()
    approvals.onPendingChanged(changed)

    const pendingRequest = approvals.request('task-1', REQUEST)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(approvals.listPending()).toHaveLength(1)

    const id = approvals.listPending()[0].id
    approvals.respond(id, true)
    expect(changed).toHaveBeenCalledTimes(2)
    expect(approvals.listPending()).toHaveLength(0)
    await expect(pendingRequest).resolves.toBe(true)
  })

  it('fires when the request times out', async () => {
    vi.useFakeTimers()
    const changed = vi.fn()

    const settled = approvals.request('task-2', REQUEST)
    approvals.onPendingChanged(changed)
    changed.mockClear()

    vi.advanceTimersByTime(FIVE_MINUTES)
    expect(changed).toHaveBeenCalledTimes(1)
    expect(approvals.listPending()).toHaveLength(0)
    await expect(settled).resolves.toBe(false)
  })

  it('says when the question lapses and honours a shorter ttl', async () => {
    vi.useFakeTimers()
    const settled = approvals.request('task-ttl', { ...REQUEST, ttlMs: 1000 })
    const pending = approvals.listPending()[0]
    expect(pending.expiresAt).toBeDefined()
    expect(Date.parse(pending.expiresAt!) - Date.now()).toBe(1000)

    vi.advanceTimersByTime(1000)
    expect(approvals.listPending()).toHaveLength(0)
    await expect(settled).resolves.toBe(false)
  })

  it('publishes a five-minute default expiry', () => {
    approvals.request('task-default-ttl', REQUEST)
    const pending = approvals.listPending()[0]
    expect(pending.expiresAt).toBeDefined()
    expect(Math.round((Date.parse(pending.expiresAt!) - Date.now()) / 1000)).toBe(300)
  })

  it('does not let a lapsed question become a standing grant', async () => {
    vi.useFakeTimers()
    const settled = approvals.request('task-lapsed', { ...REQUEST, allowAlways: true, ttlMs: 500 })
    const id = approvals.listPending()[0].id
    vi.advanceTimersByTime(500)
    approvals.respond(id, true, true)
    await expect(settled).resolves.toBe(false)
    expect(approvals.isAlwaysAllowed('task-lapsed', REQUEST.tool)).toBe(false)
  })

  it('fires once for a task cancel and once for a quit cancel', async () => {
    approvals.request('task-3', REQUEST)
    approvals.request('task-4', REQUEST)
    const changed = vi.fn()
    approvals.onPendingChanged(changed)

    approvals.cancelTask('task-3')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(approvals.listPending()).toHaveLength(1)

    approvals.cancelAll()
    expect(changed).toHaveBeenCalledTimes(2)
    expect(approvals.listPending()).toHaveLength(0)
  })

  it('says nothing when there was nothing to cancel', () => {
    const changed = vi.fn()
    approvals.onPendingChanged(changed)

    approvals.cancelTask('absent')
    approvals.cancelAll()
    approvals.respond('absent', true)
    expect(changed).not.toHaveBeenCalled()
  })

  it('keeps deciding the approval even when the signal handler throws', async () => {
    approvals.onPendingChanged(() => {
      throw new Error('the tray exploded')
    })

    const settled = approvals.request('task-5', REQUEST)
    expect(approvals.listPending()).toHaveLength(1)
    approvals.respond(approvals.listPending()[0].id, false)
    await expect(settled).resolves.toBe(false)
  })

  it('stops reporting after the listener is dropped', () => {
    const changed = vi.fn()
    const unsubscribe = approvals.onPendingChanged(changed)
    unsubscribe()

    approvals.request('task-6', REQUEST)
    expect(changed).not.toHaveBeenCalled()
  })
})

describe('what "always" is allowed to mean', () => {
  it('defaults to no standing grant', async () => {
    const settled = approvals.request('task-once', REQUEST)
    expect(approvals.listPending()[0].allowAlways).toBe(false)
    approvals.respond(approvals.listPending()[0].id, true, true)
    await expect(settled).resolves.toBe(true)
    expect(approvals.isAlwaysAllowed('task-once', REQUEST.tool)).toBe(false)
  })

  it('keeps the tool-only grant when no folder was named', async () => {
    const settled = approvals.request('task-tool', { ...REQUEST, allowAlways: true })
    approvals.respond(approvals.listPending()[0].id, true, true)
    await expect(settled).resolves.toBe(true)
    expect(approvals.isAlwaysAllowed('task-tool', REQUEST.tool)).toBe(true)
    expect(approvals.isAlwaysAllowed('task-tool', 'other_tool')).toBe(false)
  })

  it('scopes a folder grant to that tool and that real folder', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'si-approval-'))
    mkdirSync(join(folder, 'inside'), { recursive: true })
    try {
      const settled = approvals.request('task-folder', {
        ...REQUEST,
        allowAlways: true,
        grantFolder: folder
      })
      expect(approvals.listPending()[0].grantFolder).toBe(folder)
      approvals.respond(approvals.listPending()[0].id, true, true)
      await expect(settled).resolves.toBe(true)

      expect(
        approvals.isAlwaysAllowed('task-folder', REQUEST.tool, join(folder, 'inside', 'a.txt'))
      ).toBe(true)
      expect(
        approvals.isAlwaysAllowed('task-folder', REQUEST.tool, join(folder, '..', 'elsewhere.txt'))
      ).toBe(false)
      expect(approvals.isAlwaysAllowed('task-folder', REQUEST.tool)).toBe(false)
      expect(
        approvals.isAlwaysAllowed('task-folder', 'other_tool', join(folder, 'a.txt'))
      ).toBe(false)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })
})
