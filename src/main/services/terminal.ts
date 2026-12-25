import { spawn } from 'node:child_process'
import { BrowserWindow, session } from 'electron'
import type { IPty } from 'node-pty'
import * as pty from 'node-pty'
import { IPC } from '@shared/ipc'
import type { TerminalDataEvent, TerminalSessionInfo } from '@shared/types'
import { ensureTaskWorkspace } from '../paths'
import { newId, nowIso } from '../util'

const MAX_LIVE_SESSIONS = 8
const MAX_BUFFER_CHARS = 400_000
/* Exited sessions keep their scrollback for inspection, but not forever:
   each one can retain MAX_BUFFER_CHARS, so the map would grow unbounded. */
const MAX_RETAINED_EXITED = 8
const MAX_INPUT_CHARS = 64_000
const MIN_COLS = 20
const MAX_COLS = 500
const MIN_ROWS = 5
const MAX_ROWS = 200
const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24

interface TerminalSession {
  info: TerminalSessionInfo
  proc: IPty
  buffer: string
  exited: boolean
  /** node-pty queues calls made before its own ready flag flips on the first
   *  chunk, so a resize in that window can fire against a process that has
   *  already gone. Hold it until the first byte, then one microtask later the
   *  call goes straight through. */
  ready: boolean
  pendingResize?: { cols: number; rows: number }
}

/**
 * PTY output is deliberately sent only to the app's own renderer. The in-app
 * browser opens windows in their own partitions with no preload bridge, so a
 * page has no way to receive these messages — but there is no reason to hand a
 * chunk of a shell session to a foreign webContents either. Keeping delivery on
 * the default session also stops an unrelated window from becoming an audience
 * for another task's output.
 */
export function isAppWindow(win: BrowserWindow): boolean {
  return !win.isDestroyed() && win.webContents.session === session.defaultSession
}

function emit(event: TerminalDataEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (isAppWindow(win)) win.webContents.send(IPC.eventTerminal, event)
  }
}

function shellForPlatform(): { shell: string; args: string[]; title: string } {
  if (process.platform === 'win32') {
    return {
      shell: process.env.COMSPEC || 'cmd.exe',
      args: ['/Q', '/K', 'chcp 65001>nul'],
      title: 'Command prompt'
    }
  }
  return { shell: process.env.SHELL || '/bin/bash', args: ['-l'], title: 'Shell' }
}

const clamp = (value: number, min: number, max: number, fallback: number): number => {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/**
 * A terminal is a live session the person drives from the panel, not a command
 * the model gets to run: nothing here is reachable through the agent tool set,
 * the shell always opens in the task workspace, and every keystroke is the
 * user's own.
 */
class TerminalService {
  private readonly sessions = new Map<string, TerminalSession>()

  create(input: { taskId: string; cols?: number; rows?: number; title?: string }): TerminalSessionInfo {
    const taskId = String(input?.taskId ?? '').trim()
    if (!taskId) throw new Error('A terminal session needs a task id.')

    const live = [...this.sessions.values()].filter((item) => !item.exited)
    if (live.length >= MAX_LIVE_SESSIONS) {
      throw new Error(`At most ${MAX_LIVE_SESSIONS} terminals can run at once. Stop one first.`)
    }

    const cwd = ensureTaskWorkspace(taskId)
    const cols = clamp(input.cols ?? DEFAULT_COLS, MIN_COLS, MAX_COLS, DEFAULT_COLS)
    const rows = clamp(input.rows ?? DEFAULT_ROWS, MIN_ROWS, MAX_ROWS, DEFAULT_ROWS)
    const { shell, args, title } = shellForPlatform()

    const id = newId('term')
    const info: TerminalSessionInfo = {
      id,
      taskId,
      title: input.title?.trim() || title,
      cwd,
      shell,
      status: 'running',
      cols,
      rows,
      startedAt: nowIso()
    }

    let proc: IPty
    try {
      proc = pty.spawn(shell, args, {
        name: 'xterm-256color',
        cols,
        rows,
        cwd,
        env: { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor' } as Record<string, string>
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'the shell could not start'
      throw new Error(`Terminal could not start: ${reason}`, { cause: error })
    }

    const session: TerminalSession = { info, proc, buffer: '', exited: false, ready: false }
    this.sessions.set(id, session)

    const push = (data: string, stream: TerminalDataEvent['stream']): void => {
      if (!data) return
      session.buffer = (session.buffer + data).slice(-MAX_BUFFER_CHARS)
      emit({ sessionId: id, taskId, data, stream })
    }

    proc.onData((data) => {
      if (!session.ready) {
        session.ready = true
        const pending = session.pendingResize
        session.pendingResize = undefined
        if (pending) {
          queueMicrotask(() => {
            if (session.exited || info.status !== 'running') return
            try {
              proc.resize(pending.cols, pending.rows)
            } catch {
              /* the process left before the resize landed */
            }
          })
        }
      }
      push(data, 'stdout')
    })
    proc.onExit(({ exitCode, signal }) => {
      if (session.exited) return
      session.exited = true
      info.status = 'exited'
      info.exitCode = exitCode
      push(
        `\r\n[process exited${exitCode === null ? '' : ` with code ${exitCode}`}${signal ? ` (${signal})` : ''}]\r\n`,
        'system'
      )
      /* Map order is insertion order, so the oldest exited sessions are first */
      const exited = [...this.sessions.entries()].filter(([, item]) => item.exited)
      for (const [oldId] of exited.slice(0, Math.max(0, exited.length - MAX_RETAINED_EXITED))) {
        if (oldId !== id) this.sessions.delete(oldId)
      }
    })

    return { ...info }
  }

  list(taskId?: string): TerminalSessionInfo[] {
    const wanted = taskId?.trim()
    return [...this.sessions.values()]
      .filter((item) => !wanted || item.info.taskId === wanted)
      .map((item) => ({ ...item.info }))
  }

  buffer(id: string): string {
    return this.sessions.get(id)?.buffer ?? ''
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session) throw new Error('That terminal session is gone.')
    if (session.exited || session.info.status !== 'running') {
      throw new Error('That terminal session has exited.')
    }
    const text = String(data ?? '')
    if (!text) return
    if (text.length > MAX_INPUT_CHARS) throw new Error('Terminal input is too large for one write.')
    session.proc.write(text)
  }

  resize(id: string, cols: number, rows: number): void {
    const session = this.sessions.get(id)
    if (!session || session.exited || session.info.status !== 'running') return
    const nextCols = clamp(cols, MIN_COLS, MAX_COLS, session.info.cols)
    const nextRows = clamp(rows, MIN_ROWS, MAX_ROWS, session.info.rows)
    if (nextCols === session.info.cols && nextRows === session.info.rows) return
    session.info.cols = nextCols
    session.info.rows = nextRows
    if (!session.ready) {
      session.pendingResize = { cols: nextCols, rows: nextRows }
      return
    }
    try {
      session.proc.resize(nextCols, nextRows)
    } catch {
      /* A window that closed mid-resize is not an error worth surfacing. */
    }
  }

  stop(id: string): void {
    const session = this.sessions.get(id)
    if (!session || session.exited) return
    const pid = session.proc.pid
    /* Never call proc.kill() on Windows: node-pty's Windows kill forks a
       helper process (child_process.fork) to enumerate the console tree,
       and the packaged binary's RunAsNode fuse refuses fork() — the throw
       lands inside node-pty's own Promise executor and surfaces as an
       unhandledRejection no caller try/catch can intercept (crash.log
       2026-12-12/13). The taskkill tree-kill below terminates the shell
       and its children directly, so on Windows it is the whole stop. */
    if (process.platform !== 'win32') {
      try {
        session.proc.kill()
      } catch {
        /* already gone */
      }
    }
    if (process.platform === 'win32' && pid) {
      // The shell spawns children; killing the tree is what actually stops a build.
      spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      }).on('error', () => undefined)
    }
    session.info.status = 'exited'
  }

  remove(id: string): void {
    this.stop(id)
    this.sessions.delete(id)
  }

  removeForTask(taskId: string): void {
    for (const [id, session] of this.sessions) {
      if (session.info.taskId === taskId) this.remove(id)
    }
  }

  disposeAll(): void {
    for (const id of [...this.sessions.keys()]) this.remove(id)
  }
}

export const terminalService = new TerminalService()
