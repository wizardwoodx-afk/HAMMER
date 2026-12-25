import { BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import type { ApprovalRequest, TaskEvent } from '@shared/types'
import type { CoworkRunLiveEvent } from '@shared/coworkEngine'
import { publishAgUiEvent } from './agent/agui/live'

const localListeners = new Set<(event: TaskEvent) => void>()

export function subscribeTaskEvents(listener: (event: TaskEvent) => void): () => void {
  localListeners.add(listener)
  return () => localListeners.delete(listener)
}

export function sendTaskEvent(event: TaskEvent): void {
  /* The AG-UI mirror is observational: it opens no port and its failure can
     never stop the broadcast below. */
  try {
    publishAgUiEvent(event)
  } catch {
    // The mirror is best-effort; the task event still goes out.
  }
  for (const listener of localListeners) {
    try {
      listener(event)
    } catch {
      // A failing local listener must not break broadcasting.
    }
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.eventTask, event)
  }
}

/** Live Work run events to subscribed trace views (dashboard-style stream). */
export function sendCoworkRunEvent(view: CoworkRunLiveEvent): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.eventCoworkRun, view)
  }
}

export function sendApprovalRequest(request: ApprovalRequest): void {
  try {
    publishAgUiEvent(request)
  } catch {
    // Same rule as sendTaskEvent: the mirror never blocks the real request.
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.eventApproval, request)
  }
}

export function sendLibraryChanged(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IPC.eventLibrary)
  }
}

export function toast(level: 'info' | 'success' | 'error', message: string, taskId?: string): void {
  sendTaskEvent({ type: 'toast', level, message, ...(taskId ? { taskId } : {}) })
}
