/**
 * The terminal is a live PTY, so these tests spawn a real shell. They are the
 * only way to know the panel's contract holds: output arrives, input reaches
 * the process, resize takes effect in the model, and stopping reports an exit.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { state, defaultSession } = vi.hoisted(() => ({ state: { dir: '' }, defaultSession: Symbol('defaultSession') }))

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  session: { defaultSession }
}))
vi.mock('../paths', () => ({ ensureTaskWorkspace: () => state.dir }))

import { isAppWindow, terminalService } from './terminal'

beforeAll(() => {
  state.dir = mkdtempSync(join(tmpdir(), 'si-term-'))
})

afterEach(() => terminalService.disposeAll())

afterAll(() => {
  try {
    rmSync(state.dir, { recursive: true, force: true })
  } catch {
    /* A dying shell can still hold its old cwd for a moment on Windows. */
  }
})

const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1

describe('terminal event audience', () => {
  it('only accepts the app renderer, never a browser page or a dead window', () => {
    const appWin = {
      isDestroyed: () => false,
      webContents: { session: defaultSession }
    }
    const pageWin = {
      isDestroyed: () => false,
      webContents: { session: Symbol('browserPartition') }
    }
    const deadWin = {
      isDestroyed: () => true,
      webContents: { session: defaultSession }
    }

    expect(isAppWindow(appWin as never)).toBe(true)
    expect(isAppWindow(pageWin as never)).toBe(false)
    expect(isAppWindow(deadWin as never)).toBe(false)
  })
})

describe('terminal sessions', () => {
  it('opens in the task workspace and runs a real shell', async () => {
    const info = terminalService.create({ taskId: 'task-term', cols: 90, rows: 30 })

    expect(info.cwd).toBe(state.dir)
    expect(info.cols).toBe(90)
    expect(info.rows).toBe(30)
    expect(info.status).toBe('running')
    expect(terminalService.list('task-term')).toHaveLength(1)
    expect(terminalService.list('some-other-task')).toHaveLength(0)
  })

  it('passes a typed command to the shell and delivers its output', async () => {
    const info = terminalService.create({ taskId: 'task-echo' })
    terminalService.write(info.id, 'echo si_term_mark\r')

    await vi.waitFor(
      () => expect(occurrences(terminalService.buffer(info.id), 'si_term_mark')).toBeGreaterThanOrEqual(2),
      { timeout: 15_000, interval: 50 }
    )
  })

  it('clamps, applies and reports a resize', () => {
    const info = terminalService.create({ taskId: 'task-resize', cols: 1, rows: 10_000 })
    expect(terminalService.list()[0]).toMatchObject({ cols: 20, rows: 200 })

    terminalService.resize(info.id, 120, 40)
    expect(terminalService.list()[0]).toMatchObject({ cols: 120, rows: 40 })

    terminalService.resize(info.id, -5, 0)
    expect(terminalService.list()[0]).toMatchObject({ cols: 20, rows: 5 })
  })

  it('refuses input after the session has exited', async () => {
    const info = terminalService.create({ taskId: 'task-stop' })
    terminalService.stop(info.id)

    await vi.waitFor(() => expect(terminalService.list()[0].status).toBe('exited'), {
      timeout: 15_000,
      interval: 50
    })
    expect(() => terminalService.write(info.id, 'echo late\r')).toThrow(/exited|gone/)
  })

  it('caps a single write at the input limit', () => {
    const info = terminalService.create({ taskId: 'task-cap' })
    expect(() => terminalService.write(info.id, 'x'.repeat(64_001))).toThrow(/too large/)
  })
})
