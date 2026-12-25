/**
 * Boundary behaviour of the engine analytics doors. The handler body is only
 * reached from the app's own main frame, and an invalid argument is refused
 * before it runs. These use the same registrant the real app installs.
 */
import { describe, expect, it, vi } from 'vitest'

const frameStub = { url: 'file:///app/index.html' }
const windowStub = { webContents: { mainFrame: frameStub, getURL: () => frameStub.url } }

vi.mock('./window', () => ({
  applyTitleBarTheme: vi.fn(),
  getMainWindow: vi.fn(() => windowStub)
}))

const registrations = new Map<string, (...args: unknown[]) => unknown>()

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, listener: (...args: unknown[]) => unknown) => {
      registrations.set(channel, listener)
      return undefined as never
    })
  }
}))

import { IPC } from '@shared/ipc'
import { installIpcBoundary } from './ipcBoundary'
import { Schemas, handleValidated } from './ipcValidate'

const trusted = { senderFrame: frameStub }
const untrusted = { senderFrame: { url: 'file:///elsewhere/index.html' } }

installIpcBoundary()

describe('engine analytics IPC boundary', () => {
  it('refuses a rogue frame before the body parses its payload', () => {
    const body = vi.fn(() => 'ran')
    handleValidated(IPC.engineMissionProgress, Schemas.engineMissionProgress, body)

    const listener = registrations.get(IPC.engineMissionProgress)!
    expect(() => listener(untrusted as never, { missionId: 'mission_1' })).toThrow(/Untrusted IPC sender/)
    expect(body, 'the body never ran for a rogue frame').not.toHaveBeenCalled()

    expect(listener(trusted as never, { missionId: 'mission_1' })).toBe('ran')
    expect(body).toHaveBeenCalledTimes(1)
  })

  it('rejects an invalid argument before the body runs', () => {
    const received: unknown[] = []
    handleValidated(IPC.engineKnowledgeSearch, Schemas.engineKnowledgeSearch, (_event, input) => {
      received.push(input)
      return 'ran'
    })

    const listener = registrations.get(IPC.engineKnowledgeSearch)!
    for (const bad of [
      'query-as-a-bare-string',
      { workspaceId: '../etc/passwd', query: 'x' },
      { workspaceId: 'w', query: '' },
      { workspaceId: 'w', query: 'x', limit: 999 },
      { workspaceId: 'w', query: 'x', mode: 'execute' }
    ]) {
      expect(() => listener(trusted as never, bad)).toThrow(/Invalid engine:knowledge:search input/)
    }
    expect(received, 'no invalid payload reached the handler').toEqual([])

    expect(listener(trusted as never, { workspaceId: 'w', query: 'x' })).toBe('ran')
    expect(received).toHaveLength(1)
  })

  it('gives every analytics channel a schemaed, trusted door', () => {
    const doors = [
      [IPC.engineKnowledgeSearch, Schemas.engineKnowledgeSearch],
      [IPC.engineEvaluationRuns, Schemas.engineEvaluationRuns],
      [IPC.engineOpsReport, Schemas.engineOpsReport],
      [IPC.engineWorkflowList, Schemas.engineWorkflowList],
      [IPC.engineReliabilityHealth, Schemas.engineReliabilityHealth],
      [IPC.engineMissionProgress, Schemas.engineMissionProgress]
    ] as const
    for (const [channel, schema] of doors) {
      handleValidated(channel, schema, () => 'ran')
      expect(registrations.has(channel), `${channel} registered`).toBe(true)
    }
    expect(() => registrations.get(IPC.engineWorkflowList)!(untrusted as never, {})).toThrow(
      /Untrusted IPC sender/
    )
  })
})
