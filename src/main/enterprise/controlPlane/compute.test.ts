/**
 * The compute-driver contracts: the dry-run driver plans and changes nothing,
 * while the Kubernetes and SSH drivers validate their typed configuration and
 * target grammar and then refuse to act. No test reaches a cluster or a host.
 */
import { describe, expect, it } from 'vitest'
import {
  ComputeDriverUnavailableError,
  ComputeTargetError,
  createKubernetesComputeDriver,
  createSshComputeDriver,
  dryRunComputeDriver,
  KubernetesComputeDriverConfigSchema,
  normalizeDryRunTarget,
  SshComputeDriverConfigSchema
} from './compute'
import type { AgentRevisionSpec } from './schemas'

const SPEC: AgentRevisionSpec = {
  instructions: 'You are a careful reviewer.',
  model: 'subq-savant',
  tools: ['files.read'],
  executionMode: 'embedded'
}

const REQUEST = {
  installationId: 'ins_1',
  namespaceId: 'ns_1',
  agentId: 'agt_1',
  revisionId: 'rev_1',
  revision: 1,
  target: 'local://slot-a',
  spec: SPEC
}

describe('dry-run compute driver', () => {
  it('normalizes local:// targets and refuses everything else', () => {
    expect(normalizeDryRunTarget('  local://slot-a  ')).toBe('local://slot-a')
    expect(() => normalizeDryRunTarget('local://Slot A')).toThrow(ComputeTargetError)
    expect(() => normalizeDryRunTarget('https://cluster.example')).toThrow(ComputeTargetError)
  })

  it('returns a deterministic, side-effect-free plan', async () => {
    const first = await dryRunComputeDriver.plan(REQUEST)
    const second = await dryRunComputeDriver.plan(REQUEST)
    expect(first).toEqual(second)
    expect(first).toMatchObject({
      driver: 'dry-run',
      target: 'local://slot-a',
      accepted: true,
      dryRun: true
    })
    expect(first.steps.length).toBeGreaterThan(0)
    await expect(dryRunComputeDriver.stop('local://slot-a')).resolves.toBeUndefined()
  })
})

describe('Kubernetes compute driver contract', () => {
  const config = {
    apiServer: 'https://cluster.example:6443',
    namespace: 'tenant-a',
    serviceAccount: 'agent-runner'
  }

  it('validates its typed configuration', () => {
    expect(KubernetesComputeDriverConfigSchema.parse(config)).toEqual(config)
    expect(() =>
      KubernetesComputeDriverConfigSchema.parse({ ...config, namespace: 'Tenant A' })
    ).toThrow()
    expect(() =>
      KubernetesComputeDriverConfigSchema.parse({ ...config, apiServer: 'not a url' })
    ).toThrow()
  })

  it('validates a workload target and then refuses to act', async () => {
    const driver = createKubernetesComputeDriver(config)
    expect(driver.config).toEqual(config)
    expect(driver.normalizeTarget('workload-a')).toBe('workload-a')
    expect(() => driver.normalizeTarget('Workload A')).toThrow(ComputeTargetError)
    await expect(driver.plan({ ...REQUEST, target: 'workload-a' })).rejects.toBeInstanceOf(
      ComputeDriverUnavailableError
    )
    await expect(driver.stop('workload-a')).rejects.toBeInstanceOf(
      ComputeDriverUnavailableError
    )
  })
})

describe('SSH compute driver contract', () => {
  const config = { host: 'build.example', user: 'agent', installRoot: '/opt/selfimpulse' }

  it('validates its typed configuration and defaults the port', () => {
    expect(SshComputeDriverConfigSchema.parse(config)).toMatchObject({ ...config, port: 22 })
    expect(() => SshComputeDriverConfigSchema.parse({ ...config, host: '' })).toThrow()
    expect(() =>
      SshComputeDriverConfigSchema.parse({ ...config, port: 70000 })
    ).toThrow()
  })

  it('validates a slot target and then refuses to act', async () => {
    const driver = createSshComputeDriver(config)
    expect(driver.normalizeTarget('slot-1')).toBe('slot-1')
    expect(() => driver.normalizeTarget('../escape')).toThrow(ComputeTargetError)
    await expect(driver.plan({ ...REQUEST, target: 'slot-1' })).rejects.toBeInstanceOf(
      ComputeDriverUnavailableError
    )
  })
})
