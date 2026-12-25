import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { buildHardeningPlan, summarizeHardeningPlan } from './hardeningPlan'
import { PRODUCTION_FUSE_PLAN, verifyFusePlan } from './fuses'
import { inspectCsp } from './csp'
import { checkWebPreferences } from './webPreferences'
import type { IpcChannelSpec } from './ipc'

describe('the assembled hardening plan', () => {
  it('gathers the fuse plan, an audited CSP and the webPreferences baseline', () => {
    const plan = buildHardeningPlan()
    expect(plan.version).toBe(1)
    expect(plan.fuses).toEqual(PRODUCTION_FUSE_PLAN)
    expect(verifyFusePlan(plan.fuses).ok).toBe(true)
    expect(inspectCsp(plan.csp.policy).ok).toBe(true)
    expect(plan.csp.headerName).toBe('Content-Security-Policy')
    expect(checkWebPreferences(plan.webPreferences).ok).toBe(true)
    expect(plan.webPreferencesProblems).toEqual([])
  })

  it('summarizes the IPC allowlist from registered specs', () => {
    const channels: IpcChannelSpec[] = [
      { channel: 'z.last', schema: z.object({}), direction: 'renderer->main' },
      { channel: 'a.first', schema: z.object({}), direction: 'renderer->main' }
    ]
    const plan = buildHardeningPlan({ ipcChannels: channels })
    expect(plan.ipc.channelCount).toBe(2)
    expect(plan.ipc.channels).toEqual(['a.first', 'z.last'])
  })

  it('carries wiring instructions for the exact host files', () => {
    const targets = buildHardeningPlan().wiring.map((instruction) => instruction.target)
    expect(targets).toContain('src/main/window.ts')
    expect(targets).toContain('src/main/index.ts')
    expect(targets).toContain('src/main/ipc.ts')
    expect(targets).toContain('scripts/afterPack.mjs')
    for (const instruction of buildHardeningPlan().wiring) {
      expect(instruction.change.length).toBeGreaterThan(0)
      expect(instruction.reason.length).toBeGreaterThan(0)
    }
  })

  it('passes connector hosts through to the policy', () => {
    const plan = buildHardeningPlan({ csp: { connectHosts: ['api.example.com'] } })
    expect(plan.csp.policy).toContain('https://api.example.com')
    expect(inspectCsp(plan.csp.policy).ok).toBe(true)
  })

  it('renders a human summary', () => {
    const summary = summarizeHardeningPlan(buildHardeningPlan())
    expect(summary).toContain('hardening plan v1')
    expect(summary).toContain('RunAsNode=OFF')
    expect(summary).toContain('webPreferences: baseline clean')
    expect(summary).toContain('wiring:')
  })
})
