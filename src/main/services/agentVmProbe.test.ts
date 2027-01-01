/**
 * The agent isolation probe is a read-only contract: it reports the three
 * states from CIM data, fails soft to `unavailable`, and never carries an
 * enabling command. The enable door is pinned to its one fixed script.
 */
import { describe, expect, it } from 'vitest'
import {
  AGENT_VM_ENABLE_SCRIPT,
  AGENT_VM_PROBE_SCRIPT,
  enableAgentVmProtection,
  probeAgentVm,
  type AgentVmCommandResult
} from './agentVmProbe'

function cimReport(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    caption: 'Microsoft Windows 11 Pro',
    version: '10.0.22631',
    buildNumber: '22631',
    productType: 1,
    operatingSystemSku: 48,
    osArchitecture: '64-bit',
    hypervisorPresent: false,
    virtualizationFirmwareEnabled: true,
    vmMonitorModeExtensions: true,
    hypervisorPlatformState: 2,
    ...overrides
  })
}

function runner(output: string | Error, exitCode = 0) {
  const scripts: string[] = []
  const run = async (script: string): Promise<AgentVmCommandResult> => {
    scripts.push(script)
    if (output instanceof Error) throw output
    return { stdout: output, exitCode }
  }
  return { run, scripts }
}

describe('probeAgentVm', () => {
  it('reports vm-ready when the hypervisor runs and the platform feature is on', async () => {
    const { run } = runner(
      cimReport({ hypervisorPresent: true, virtualizationFirmwareEnabled: false, hypervisorPlatformState: 1 })
    )
    const result = await probeAgentVm({ platform: 'win32', run })
    expect(result).toEqual({
      platform: 'vm-ready',
      hypervisorPresent: true,
      virtualizationFirmware: false,
      osSupportsWhp: true
    })
  })

  it('reports can-enable when the edition supports it and the hardware can virtualize', async () => {
    const { run } = runner(cimReport())
    const result = await probeAgentVm({ platform: 'win32', run })
    expect(result.platform).toBe('can-enable')
    expect(result.osSupportsWhp).toBe(true)
    expect(result.virtualizationFirmware).toBe(true)
    expect(result.reason).toBeUndefined()
  })

  it('reports can-enable on a supported server edition', async () => {
    const { run } = runner(
      cimReport({ caption: 'Microsoft Windows Server 2022', productType: 3, operatingSystemSku: 7, buildNumber: '20348' })
    )
    expect((await probeAgentVm({ platform: 'win32', run })).platform).toBe('can-enable')
  })

  it('stays unavailable when the processor cannot virtualize', async () => {
    const { run } = runner(cimReport({ virtualizationFirmwareEnabled: false }))
    const result = await probeAgentVm({ platform: 'win32', run })
    expect(result.platform).toBe('unavailable')
    expect(result.reason).toBe("This computer's processor doesn't support the extra protection.")
  })

  it('stays unavailable on a Home edition without the platform feature', async () => {
    const { run } = runner(cimReport({ operatingSystemSku: 101, caption: 'Microsoft Windows 11 Home', hypervisorPlatformState: null }))
    const result = await probeAgentVm({ platform: 'win32', run })
    expect(result.platform).toBe('unavailable')
    expect(result.osSupportsWhp).toBe(false)
    expect(result.reason).toBe("This version of Windows doesn't include the extra protection.")
  })

  it('trusts the live feature state over the edition estimate', async () => {
    const home = runner(cimReport({ operatingSystemSku: 101, hypervisorPlatformState: 2 }))
    expect((await probeAgentVm({ platform: 'win32', run: home.run })).platform).toBe('can-enable')
    const pro = runner(cimReport({ hypervisorPlatformState: 3 }))
    expect((await probeAgentVm({ platform: 'win32', run: pro.run })).platform).toBe('unavailable')
  })

  it('stays unavailable on an old build', async () => {
    const { run } = runner(cimReport({ buildNumber: '10240', hypervisorPlatformState: null }))
    expect((await probeAgentVm({ platform: 'win32', run })).platform).toBe('unavailable')
  })

  it('does not probe on another operating system', async () => {
    const { run, scripts } = runner(cimReport())
    const result = await probeAgentVm({ platform: 'darwin', run })
    expect(result.platform).toBe('unavailable')
    expect(result.reason).toBe('Agent protection is only available on Windows.')
    expect(scripts).toEqual([])
  })

  it('fails soft when PowerShell rejects', async () => {
    const { run } = runner(new Error('powershell is missing'))
    const result = await probeAgentVm({ platform: 'win32', run })
    expect(result).toEqual({
      platform: 'unavailable',
      hypervisorPresent: false,
      virtualizationFirmware: null,
      osSupportsWhp: false,
      reason: "We couldn't check this computer's protection."
    })
  })

  it('fails soft on malformed output', async () => {
    const { run } = runner('not json at all')
    expect((await probeAgentVm({ platform: 'win32', run })).platform).toBe('unavailable')
  })

  it('only ever reads: the probe script never enables a feature or starts a process', async () => {
    const { run, scripts } = runner(cimReport())
    await probeAgentVm({ platform: 'win32', run })
    expect(scripts).toEqual([AGENT_VM_PROBE_SCRIPT])
    expect(AGENT_VM_PROBE_SCRIPT).toContain('Win32_ComputerSystem')
    expect(AGENT_VM_PROBE_SCRIPT).toContain('VirtualizationFirmwareEnabled')
    expect(AGENT_VM_PROBE_SCRIPT).toContain('Win32_OptionalFeature')
    expect(AGENT_VM_PROBE_SCRIPT).not.toContain('Enable-WindowsOptionalFeature')
    expect(AGENT_VM_PROBE_SCRIPT).not.toContain('Start-Process')
  })
})

describe('enableAgentVmProtection', () => {
  it('runs the one fixed elevated command and asks for a restart', async () => {
    const scripts: string[] = []
    const result = await enableAgentVmProtection({
      run: async (script) => {
        scripts.push(script)
        return { stdout: '', exitCode: 0 }
      }
    })
    expect(result).toEqual({ ok: true, restartRequired: true })
    expect(scripts).toEqual([AGENT_VM_ENABLE_SCRIPT])
    expect(AGENT_VM_ENABLE_SCRIPT).toContain("Start-Process -FilePath 'powershell.exe' -Verb RunAs")
    expect(AGENT_VM_ENABLE_SCRIPT).toContain(
      'Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart'
    )
  })

  it('treats a cancelled or failed prompt as a quiet no', async () => {
    const result = await enableAgentVmProtection({ run: async () => ({ stdout: '', exitCode: 1 }) })
    expect(result).toEqual({ ok: false, restartRequired: false })
  })

  it('never rejects when the runner fails', async () => {
    const result = await enableAgentVmProtection({
      run: async () => {
        throw new Error('the operation was canceled by the user')
      }
    })
    expect(result).toEqual({ ok: false, restartRequired: false })
  })
})
