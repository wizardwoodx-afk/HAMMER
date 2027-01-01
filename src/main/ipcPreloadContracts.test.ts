import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import type { SelfImpulseApi } from '@shared/types'

const h = vi.hoisted(() => ({
  invoke: vi.fn(async (_channel: string, _payload?: unknown): Promise<unknown> => undefined),
  expose: vi.fn()
}))

vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: h.expose },
  ipcRenderer: { invoke: h.invoke, sendSync: vi.fn(() => ({ apiVersion: -1 })), on: vi.fn(), removeListener: vi.fn() },
  webUtils: { getPathForFile: vi.fn() }
}))

import { Schemas, validateIpc } from './ipcValidate'
import './../preload/index'

const api = h.expose.mock.calls[0][1] as SelfImpulseApi
const TASK_ID = 'task_2f2a6d3e-91b7-4c0e-8a51-6f4d2b1c9a70'

beforeEach(() => h.invoke.mockClear())

/** Exercise the shipped bridge method, then parse its actual wire argument in main. */
async function invokeThroughValidator(
  call: () => Promise<unknown>,
  schema: (typeof Schemas)[keyof typeof Schemas]
): Promise<unknown> {
  await call()
  const [channel, payload] = h.invoke.mock.calls.at(-1)!
  expect(channel).toBeTypeOf('string')
  return validateIpc(schema, payload, String(channel))
}

describe('preload object payload contracts', () => {
  it('packs schedule update as one object and preserves the patch', async () => {
    const parsed = await invokeThroughValidator(
      () => api.updateSchedule('schedule-1', { title: 'Daily brief', enabled: true }),
      Schemas.scheduleUpdate
    )
    expect(parsed).toEqual({ id: 'schedule-1', title: 'Daily brief', enabled: true })
    expect(h.invoke).toHaveBeenLastCalledWith(IPC.scheduleUpdate, {
      id: 'schedule-1', title: 'Daily brief', enabled: true
    })
  })

  it('packs folder removal as one object', async () => {
    const parsed = await invokeThroughValidator(
      () => api.removeFolder(TASK_ID, 'C:/work'),
      Schemas.taskRemoveFolder
    )
    expect(parsed).toEqual({ id: TASK_ID, folder: 'C:/work' })
  })

  it('allows null to clear folder expiry through the real preload shape', async () => {
    const parsed = await invokeThroughValidator(
      () => api.setFolderExpiry(TASK_ID, 'C:/work', null),
      Schemas.taskSetFolderExpiry
    )
    expect(parsed).toEqual({ id: TASK_ID, folder: 'C:/work', hours: null })
  })

  it('packs task redo as one object so its validated door accepts it', async () => {
    const parsed = await invokeThroughValidator(
      () => api.redoChanges(TASK_ID, 'step-2'),
      Schemas.taskRedo
    )
    expect(parsed).toEqual({ id: TASK_ID, toStep: 'step-2' })
    expect(h.invoke).toHaveBeenLastCalledWith(IPC.taskRedo, { id: TASK_ID, toStep: 'step-2' })
  })

  it('packs artifact open and reveal as objects', async () => {
    await invokeThroughValidator(() => api.openArtifact(TASK_ID, 'report.pdf'), Schemas.artifactOpen)
    await invokeThroughValidator(() => api.revealArtifact(TASK_ID, 'report.pdf'), Schemas.artifactReveal)
    expect(h.invoke).toHaveBeenNthCalledWith(1, IPC.artifactOpen, { taskId: TASK_ID, relPath: 'report.pdf' })
    expect(h.invoke).toHaveBeenNthCalledWith(2, IPC.artifactReveal, { taskId: TASK_ID, relPath: 'report.pdf' })
  })

  it('packs screen capture with an optional task id', async () => {
    await invokeThroughValidator(() => api.captureScreen(), Schemas.screenCapture)
    await invokeThroughValidator(() => api.captureScreen(TASK_ID), Schemas.screenCapture)
    expect(h.invoke).toHaveBeenNthCalledWith(1, IPC.screenCapture, { taskId: undefined })
    expect(h.invoke).toHaveBeenNthCalledWith(2, IPC.screenCapture, { taskId: TASK_ID })
  })

  it('keeps the discriminated hands-off amendment payload intact', async () => {
    const parsed = await invokeThroughValidator(
      () => api.amendHandsOff({ taskId: TASK_ID, op: 'edit', index: 1, text: 'Check the result' }),
      Schemas.handsOffAmend
    )
    expect(parsed).toEqual({ taskId: TASK_ID, op: 'edit', index: 1, text: 'Check the result' })
  })
})
