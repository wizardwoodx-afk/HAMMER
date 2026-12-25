/**
 * The IPC registration surface is only correct if it agrees with the bridge
 * the renderer actually calls. Ten no-argument doors were once registered with
 * a non-empty-string schema, so every legitimate `invoke(CHANNEL)` threw in
 * `validateIpc` before its handler body ran. This pins the agreement in both
 * directions, plus the schema behaviour that made it possible.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Schemas, validateIpc } from './ipcValidate'

const mainIpc = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')

/** Channels the shipped preload invokes with no argument at all. */
const zeroArgChannels = new Set(
  [...preload.matchAll(/ipcRenderer\.invoke\(\s*(IPC\.\w+)\s*\)/g)].map((m) => m[1])
)

/** Every `handleValidated(CHANNEL, SCHEMA, handler)` registration in main. */
const registrations = [...mainIpc.matchAll(/handleValidated\(\s*(IPC\.\w+)\s*,\s*(Schemas\.\w+)\s*,/g)].map(
  (m) => ({ channel: m[1], schema: m[2] })
)

describe('the no-argument IPC contract', () => {
  it('parses enough of both surfaces for the check to mean anything', () => {
    expect(zeroArgChannels.size).toBeGreaterThan(50)
    expect(registrations.length).toBeGreaterThan(100)
  })

  it('accepts undefined and refuses any value on a no-argument door', () => {
    expect(validateIpc(Schemas.noArg, undefined, 'appInfo')).toBeUndefined()
    expect(() => validateIpc(Schemas.noArg, 'unexpected', 'appInfo')).toThrow(/Invalid appInfo input/)
  })

  it('documents the trap: an id schema rejects a no-argument invoke', () => {
    expect(() => validateIpc(Schemas.ipcId, undefined, 'taskGet')).toThrow(/Invalid taskGet input/)
  })

  it('every zero-argument channel is registered with the no-arg schema', () => {
    const offenders = registrations
      .filter((entry) => zeroArgChannels.has(entry.channel))
      .filter((entry) => entry.schema !== 'Schemas.noArg')
      .map((entry) => `${entry.channel} uses ${entry.schema}`)
    expect(offenders).toEqual([])
  })

  it('no channel that takes an argument is registered with the no-arg schema', () => {
    const offenders = registrations
      .filter((entry) => entry.schema === 'Schemas.noArg')
      .filter((entry) => !zeroArgChannels.has(entry.channel))
      .map((entry) => entry.channel)
    expect(offenders).toEqual([])
  })

  it('pins every no-argument door (the original ten, plus deliberate additions)', () => {
    const expected = [
      'IPC.appInfo',
      'IPC.settingsGet',
      'IPC.windowState',
      'IPC.zipStatus',
      'IPC.securityPosture',
      'IPC.engineStatus',
      'IPC.tasksList',
      'IPC.tasksArchived',
      'IPC.pickFolder',
      'IPC.pickFiles',
      'IPC.scheduleList',
      'IPC.cothinkHandoffs',
      'IPC.cothinkLaunch',
      'IPC.memoryEngineSnapshot',
      'IPC.secureMemoryStatus',
      'IPC.secureMemoryList',
      'IPC.secureMemoryLock',
      'IPC.composioStatus',
      'IPC.composioDisconnect',
      'IPC.browserHistoryList',
      'IPC.browserHistoryClear',
      'IPC.browserDownloadsList',
      // Deliberate addition: goal graph list is a genuine no-argument door.
      'IPC.goalsList',
      // Deliberate addition: the owner's desk and the proof ledger.
      'IPC.deskGet',
      'IPC.deskOpenFile',
      'IPC.deskProof',
      // Pre-existing no-argument doors registered by concurrent work outside
      // this change; pinned so the contract stays a complete list.
      'IPC.browserImportDetect',
      'IPC.hooksList',
      'IPC.proceederStatus',
      'IPC.proceederStop',
      // Deliberate additions: proactive-loop hub reads, company template
      // reads plus the bootstrap lifecycle, and the harness status doors.
      'IPC.proactiveLoopOverview',
      'IPC.proactiveLoopCadencePass',
      'IPC.companyCharter',
      'IPC.companyDepartments',
      'IPC.companyOperatingSystem',
      'IPC.companyRoster',
      'IPC.companyBootstrapStatus',
      'IPC.companyBootstrapRun',
      'IPC.companyDismantle',
      'IPC.harnessStatus',
      'IPC.harnessReceiptsVerify',
      // Deliberate addition: the switchboard's read-only view is a no-argument door.
      'IPC.subagentsSwitchboard',
      // Deliberate addition: the Proceeder settings read is a no-argument
      // door on the Schemas.noArg convention. (The Engine settings-scope read
      // is no-argument too but uses the engines module's own NoPayload union,
      // so it is not part of this particular ratchet.)
      'IPC.proceederGetSettings',
      // Deliberate additions: agent isolation status is a read-only probe and
      // its setup takes no renderer input (fixed elevated command in main).
      'IPC.vmStatus',
      'IPC.vmEnable',
      // Deliberate addition: the profile's reaction library read (the save
      // takes the arranged document, so only the read is a no-argument door).
      'IPC.reactionSetGet'
    ]
    const noArg = registrations
      .filter((entry) => entry.schema === 'Schemas.noArg')
      .map((entry) => entry.channel)
    expect(noArg.slice().sort()).toEqual(expected.slice().sort())
  })
})
