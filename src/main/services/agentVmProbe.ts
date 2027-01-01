/**
 * SelfImpulse - non-elevated readiness probe for the agent isolation sandbox.
 *
 * This module only reads. One fixed PowerShell/CIM script asks Windows whether
 * a hypervisor is already running, whether the processor exposes virtualization
 * firmware, and whether this Windows edition ships the Windows Hypervisor
 * Platform feature. None of those reads needs administrator rights, and the
 * probe never tries to enable anything.
 *
 * `enableAgentVmProtection` is the one place that can change the machine. It
 * runs one fixed, hard-coded elevated command; no renderer input is ever
 * interpolated into it. The confirm dialog in the UI is the human approval, and
 * Windows adds its own UAC prompt on top.
 *
 * Fail soft: every error becomes `unavailable` with a plain-language reason.
 * The card then says "Standard protection"; a non-technical user never sees a
 * PowerShell error or a virtualization term.
 */

import { execFile } from 'node:child_process'
import type { AgentVmEnableResult, AgentVmProbeResult } from '@shared/types'

/** One finished PowerShell invocation. */
export interface AgentVmCommandResult {
  stdout: string
  exitCode: number
}

/** Injected in tests; the default spawns a hidden, non-interactive PowerShell. */
export type AgentVmCommandRunner = (script: string) => Promise<AgentVmCommandResult>

export interface AgentVmProbeDeps {
  platform?: NodeJS.Platform
  run?: AgentVmCommandRunner
}

export interface AgentVmEnableDeps {
  run?: AgentVmCommandRunner
}

/**
 * Read-only. `Win32_OptionalFeature` is queried without elevation (unlike
 * `Get-WindowsOptionalFeature`, which needs an administrator prompt).
 */
export const AGENT_VM_PROBE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$os = Get-CimInstance -ClassName Win32_OperatingSystem',
  '$system = Get-CimInstance -ClassName Win32_ComputerSystem',
  '$processor = Get-CimInstance -ClassName Win32_Processor | Select-Object -First 1',
  '$whp = Get-CimInstance -ClassName Win32_OptionalFeature -Filter "Name=\'HypervisorPlatform\'" -ErrorAction SilentlyContinue',
  '$whpState = $null',
  'if ($null -ne $whp) { $whpState = [int]$whp.InstallState }',
  '[pscustomobject]@{',
  '  caption = $os.Caption',
  '  version = $os.Version',
  '  buildNumber = $os.BuildNumber',
  '  productType = $os.ProductType',
  '  operatingSystemSku = $os.OperatingSystemSKU',
  '  osArchitecture = $os.OSArchitecture',
  '  hypervisorPresent = $system.HypervisorPresent',
  '  virtualizationFirmwareEnabled = $processor.VirtualizationFirmwareEnabled',
  '  vmMonitorModeExtensions = $processor.VMMonitorModeExtensions',
  '  hypervisorPlatformState = $whpState',
  '} | ConvertTo-Json -Compress'
].join('\n')

/**
 * Fixed by construction. The elevated child is a separate PowerShell that runs
 * exactly one feature-enable command, then exits; `-Wait` lets the caller know
 * when the user-approved step is over. Nothing from the renderer reaches it.
 */
export const AGENT_VM_ENABLE_SCRIPT = [
  "Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -ArgumentList '-NoProfile','-NonInteractive','-Command','Enable-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform -All -NoRestart'"
].join('; ')

function defaultRunner(script: string): Promise<AgentVmCommandResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: 30_000, windowsHide: true, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout) => {
        if (error && typeof (error as NodeJS.ErrnoException).code !== 'number') {
          reject(error)
          return
        }
        resolve({
          stdout: String(stdout ?? ''),
          exitCode: error ? Number((error as { code?: unknown }).code) || 1 : 0
        })
      }
    )
  })
}

interface OsReport {
  caption: string
  buildNumber: number | null
  productType: number | null
  sku: number | null
  architecture: string
  hypervisorPresent: boolean
  virtualizationFirmware: boolean | null
  hypervisorPlatformState: number | null
}

/** Home-edition SKUs (Core, Home, Home N, Home Single Language, ...). */
const HOME_EDITION_SKUS = new Set([2, 3, 5, 26, 98, 99, 100, 101])

function finiteNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function cimBoolean(value: unknown): boolean | null {
  if (value === true) return true
  if (value === false) return false
  return null
}

function parseOsReport(stdout: string): OsReport {
  const root = JSON.parse(stdout) as Record<string, unknown> | null
  if (!root || typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('the system report was not an object')
  }
  const report: OsReport = {
    caption: typeof root.caption === 'string' ? root.caption : '',
    buildNumber: finiteNumber(root.buildNumber),
    productType: finiteNumber(root.productType),
    sku: finiteNumber(root.operatingSystemSku),
    architecture: typeof root.osArchitecture === 'string' ? root.osArchitecture : '',
    hypervisorPresent: root.hypervisorPresent === true,
    virtualizationFirmware: cimBoolean(root.virtualizationFirmwareEnabled),
    hypervisorPlatformState: finiteNumber(root.hypervisorPlatformState)
  }
  if (report.buildNumber === null && report.sku === null) {
    throw new Error('the system report carried no Windows version')
  }
  return report
}

/** The platform is a 64-bit OS only; an unreported architecture is not a refusal. */
function is64BitArchitecture(architecture: string): boolean {
  const value = architecture.trim().toLowerCase()
  if (value === '') return true
  return !value.includes('32-bit') && !value.startsWith('x86')
}

/**
 * Edition/build fallback for when the optional-feature class could not be read.
 * The live `HypervisorPlatform` state, when present, outranks this estimate.
 */
function editionSupportsWhp(report: OsReport): boolean {
  if (report.buildNumber === null) return false
  const server = report.productType === 2 || report.productType === 3
  if (report.buildNumber < (server ? 14393 : 17134)) return false
  if (server) return true
  if (report.sku !== null && HOME_EDITION_SKUS.has(report.sku)) return false
  if (report.sku === null && /home/i.test(report.caption)) return false
  return true
}

function unavailable(reason: string): AgentVmProbeResult {
  return {
    platform: 'unavailable',
    hypervisorPresent: false,
    virtualizationFirmware: null,
    osSupportsWhp: false,
    reason
  }
}

/**
 * Reads the machine's readiness. Never throws, never elevates, never enables:
 * any failure (missing PowerShell, unreadable CIM, malformed output) returns
 * `unavailable` with a reason a non-technical person can read.
 */
export async function probeAgentVm(deps: AgentVmProbeDeps = {}): Promise<AgentVmProbeResult> {
  const hostPlatform = deps.platform ?? process.platform
  if (hostPlatform !== 'win32') {
    return unavailable('Agent protection is only available on Windows.')
  }
  const run = deps.run ?? defaultRunner

  let report: OsReport
  try {
    const result = await run(AGENT_VM_PROBE_SCRIPT)
    report = parseOsReport(result.stdout)
  } catch (error) {
    console.warn('[agent-vm] readiness check failed:', error)
    return unavailable("We couldn't check this computer's protection.")
  }

  const featureState = report.hypervisorPlatformState
  const featurePresent = featureState === 1 || featureState === 2
  const featureAbsent = featureState === 3
  const osSupportsWhp =
    is64BitArchitecture(report.architecture) &&
    (featurePresent || (!featureAbsent && editionSupportsWhp(report)))

  const hypervisorPresent = report.hypervisorPresent
  const state: AgentVmProbeResult['platform'] =
    osSupportsWhp && hypervisorPresent && featureState === 1
      ? 'vm-ready'
      : osSupportsWhp && (hypervisorPresent || report.virtualizationFirmware === true)
        ? 'can-enable'
        : 'unavailable'

  let reason: string | undefined
  if (state === 'unavailable') {
    if (!osSupportsWhp) {
      reason = "This version of Windows doesn't include the extra protection."
    } else if (!hypervisorPresent && report.virtualizationFirmware === false) {
      reason = "This computer's processor doesn't support the extra protection."
    } else {
      reason = "The extra protection isn't available on this computer."
    }
  }

  return {
    platform: state,
    hypervisorPresent,
    virtualizationFirmware: report.virtualizationFirmware,
    osSupportsWhp,
    ...(reason ? { reason } : {})
  }
}

/**
 * Runs the one fixed elevated setup command. A cancelled UAC prompt, a failed
 * command or a missing PowerShell all resolve to `{ ok: false }` - this never
 * rejects, because the card must stay calm either way. The app never restarts
 * the machine; `restartRequired` only lets the card say "Restart to finish".
 */
export async function enableAgentVmProtection(
  deps: AgentVmEnableDeps = {}
): Promise<AgentVmEnableResult> {
  const run = deps.run ?? defaultRunner
  try {
    const result = await run(AGENT_VM_ENABLE_SCRIPT)
    const ok = result.exitCode === 0
    return { ok, restartRequired: ok }
  } catch (error) {
    console.warn('[agent-vm] protection setup did not finish:', error)
    return { ok: false, restartRequired: false }
  }
}
