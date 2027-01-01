// The renderer-facing IPC boundary in `ipcValidate.ts` is the main process's
// only chance to say "this payload is not what the handler claims to accept".
// These tests pin the two ways that boundary can fail: a schema loose enough to
// hand an untyped object to a typed handler, and a schema tight enough to reject
// something the shipped renderer legitimately sends.

import { describe, expect, it } from 'vitest'
import { Schemas, validateIpc } from './ipcValidate'

const TASK_ID = 'task_2f2a6d3e-91b7-4c0e-8a51-6f4d2b1c9a70'
const PROVIDER_ID = 'provider_9b1d2c3e-4f5a-6b7c-8d9e-0f1a2b3c4d5e'

describe('IPC validation boundary', () => {
  it('parses a settings patch into the typed shape store.saveSettings consumes', () => {
    const patch = validateIpc(
      Schemas.settingsPatch,
      {
        providers: [
          {
            id: PROVIDER_ID,
            name: 'Impulses',
            kind: 'compatible',
            baseUrl: 'http://localhost:11434/v1',
            models: ['glm-4.7'],
            enabled: true,
            apiKey: '  '
          }
        ],
        mcpServers: [
          {
            id: 'mcp-rea',
            name: 'rea',
            command: 'npx',
            args: ['-y', 'rea-agents@6.7.0', 'mcp'],
            enabled: true,
            preset: 'rea',
            toolAllowlist: ['read_file']
          }
        ],
        connectors: { enabled: true, toolkits: ['github'], userId: 'selfimpulse-local' },
        defaultProviderId: PROVIDER_ID,
        defaultModel: 'glm-4.7',
        defaultPermissionMode: 'manual',
        engineMode: 'internal',
        customInstructions: 'Be brief.',
        allowShell: false,
        dailyTokenCap: 0,
        onboardingComplete: true,
        agentName: 'Rook',
        governance: undefined
      },
      'settingsSave'
    )

    expect(patch.providers?.[0]?.kind).toBe('compatible')
    expect(patch.mcpServers?.[0]?.args).toEqual(['-y', 'rea-agents@6.7.0', 'mcp'])
    /* Dropped by a schema that forgot the key, silently losing the whole save. */
    expect(patch.connectors?.toolkits).toEqual(['github'])
  })

  it('keeps a governance patch whole and refuses an unknown role', () => {
    const governance = {
      defaultRole: 'executor',
      custom: { capabilities: ['read'], maxRisk: 'low', toolAllowlist: [], toolDenylist: [] },
      dlp: { mode: 'redact', categories: ['email'] },
      airGappedSovereign: false,
      approvalEscalation: {
        enabled: true,
        requireDualApprovalForHighRisk: false,
        escalationRole: 'admin'
      }
    }
    expect(validateIpc(Schemas.settingsPatch, { governance }, 'settingsSave').governance).toEqual(
      governance
    )
    expect(() =>
      validateIpc(Schemas.settingsPatch, { governance: { ...governance, defaultRole: 'god' } }, 'x')
    ).toThrow(/defaultRole/)
  })

  it('rejects a provider the handler could not merge', () => {
    expect(() =>
      validateIpc(Schemas.settingsPatch, { providers: [{ name: 'No kind' }] }, 'settingsSave')
    ).toThrow(/kind/)
  })

  it('accepts the ids main actually issues and rejects a path-shaped one', () => {
    expect(() =>
      validateIpc(Schemas.sendMessage, { taskId: TASK_ID, text: 'keep going' }, 'taskSend')
    ).not.toThrow()
    expect(() =>
      validateIpc(Schemas.sendMessage, { taskId: '../../settings', text: 'hi' }, 'taskSend')
    ).toThrow(/taskId/)
  })

  it('accepts an attachment-only message, which has no text and no objective', () => {
    const sent = validateIpc(
      Schemas.sendMessage,
      {
        taskId: TASK_ID,
        text: '',
        attachments: [
          { id: 'att_1', name: 'spec.pdf', path: 'C:\\tmp\\spec.pdf', size: 4096 }
        ]
      },
      'taskSend'
    )
    expect(sent.text).toBe('')
    expect(sent.attachments?.[0]?.name).toBe('spec.pdf')

    const created = validateIpc(
      Schemas.createTask,
      { objective: '', mode: 'chat', permissionMode: 'manual', folders: [] },
      'taskCreate'
    )
    expect(created.objective).toBe('')
  })

  it('has no room for null in an optional string the store reads as unchanged', () => {
    expect(() =>
      validateIpc(
        Schemas.createTask,
        { objective: 'Do the thing', mode: 'chat', permissionMode: 'auto', title: null },
        'taskCreate'
      )
    ).toThrow(/title/)
  })

  it('rejects an agent role outside the governance contract', () => {
    expect(() =>
      validateIpc(
        Schemas.createTask,
        { objective: 'Do it', mode: 'chat', permissionMode: 'auto', agentRole: 'anything' },
        'taskCreate'
      )
    ).toThrow(/agentRole/)
    expect(
      validateIpc(
        Schemas.createTask,
        { objective: 'Do it', mode: 'chat', permissionMode: 'auto', agentRole: 'researcher' },
        'taskCreate'
      ).agentRole
    ).toBe('researcher')
  })

  it('requires the mcp command and args the shared type promises', () => {
    const remote = validateIpc(
      Schemas.mcpServerConfig,
      {
        id: 'market_figma',
        name: 'Figma',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.figma.com/mcp',
        enabled: true,
        source: 'lobehub',
        sourceUrl: 'https://lobehub.com/mcp/figma'
      },
      'mcpUpsert'
    )
    expect(remote.transport).toBe('http')
    expect(() =>
      validateIpc(Schemas.mcpServerConfig, { id: 'x', name: 'X', enabled: true }, 'mcpUpsert')
    ).toThrow(/command/)
  })

  it('names the failing path so a rejected call is debuggable', () => {
    expect(() => validateIpc(Schemas.sendMessage, { taskId: TASK_ID, text: 42 }, 'taskSend')).toThrow(
      /Invalid taskSend input: text/
    )
  })

  /* REGRESSION: the update schema dropped oneShot (which the store applies)
     while accepting surviveAppExit/taskSchedulerActive (which no scheduler
     honors). The update contract now carries exactly the fields the scheduler
     supports, and refuses anything else instead of stripping it. */
  it('accepts every schedule field the scheduler honors', () => {
    const parsed = validateIpc(
      Schemas.scheduleUpdate,
      {
        id: 'schedule-1',
        title: 'Daily brief',
        prompt: 'Summarize the day',
        cron: '0 9 * * *',
        enabled: false,
        providerId: PROVIDER_ID,
        model: 'glm-4.7',
        permissionMode: 'auto',
        folders: ['C:\\work'],
        oneShot: true,
        lastRunAt: '2026-12-18T00:00:00.000Z',
        lastTaskId: TASK_ID
      },
      'scheduleUpdate'
    )
    expect(parsed.oneShot).toBe(true)
    expect(parsed.lastTaskId).toBe(TASK_ID)
  })

  it('rejects schedule fields no scheduler can honor', () => {
    for (const field of ['surviveAppExit', 'taskSchedulerActive']) {
      expect(() =>
        validateIpc(Schemas.scheduleUpdate, { id: 'schedule-1', [field]: true }, 'scheduleUpdate')
      ).toThrow(new RegExp(field))
    }
  })
})
