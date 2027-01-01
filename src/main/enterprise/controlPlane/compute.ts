/**
 * The compute-driver contract: how a deployment target is validated and what
 * would be done there.
 *
 * This is the control plane's only view of a machine. A driver may *plan* a
 * deployment (a pure description), but it never runs an agent chat turn and
 * never executes an agent tool. The one fully implemented driver is the
 * dry-run/no-op driver; the Kubernetes and SSH drivers declare their typed
 * configuration and target grammar, validate both, and then refuse to act
 * because no cluster or host is contacted in this slice.
 */
import { z } from 'zod'
import type { AgentRevisionSpec, ComputeDriverKind } from './schemas'

export class ComputeTargetError extends Error {
  readonly driver: ComputeDriverKind

  constructor(driver: ComputeDriverKind, message: string) {
    super(message)
    this.name = 'ComputeTargetError'
    this.driver = driver
  }
}

/** A driver that is declared but deliberately cannot act yet. */
export class ComputeDriverUnavailableError extends Error {
  readonly driver: ComputeDriverKind

  constructor(driver: ComputeDriverKind) {
    super(
      `The ${driver} compute driver is a declared contract in this release and is not implemented; no cluster or host was contacted.`
    )
    this.name = 'ComputeDriverUnavailableError'
    this.driver = driver
  }
}

/** Everything a driver needs to describe one deployment. No credentials. */
export interface ComputeDeploymentRequest {
  installationId: string
  namespaceId: string
  agentId: string
  revisionId: string
  revision: number
  target: string
  spec: AgentRevisionSpec
}

export interface ComputeDeploymentPlan {
  driver: ComputeDriverKind
  target: string
  accepted: boolean
  dryRun: boolean
  summary: string
  steps: readonly string[]
}

export interface ComputeDriver {
  readonly kind: ComputeDriverKind
  /** True when planning cannot change anything outside the process. */
  readonly dryRun: boolean
  /** Validate and normalize the driver-specific target; throws ComputeTargetError. */
  normalizeTarget(target: string): string
  /** Plan one deployment. Pure: no filesystem, network or process side effects. */
  plan(request: ComputeDeploymentRequest): Promise<ComputeDeploymentPlan>
  /** Stop a workload this driver started. Dry-run has nothing to stop. */
  stop(target: string): Promise<void>
}

/* ── dry-run: fully implemented, changes nothing ────────────────────────── */

export const DRY_RUN_TARGET_PATTERN = /^local:\/\/[a-z0-9][a-z0-9-]{0,62}$/

export function normalizeDryRunTarget(target: string): string {
  const value = String(target ?? '').trim()
  if (!DRY_RUN_TARGET_PATTERN.test(value)) {
    throw new ComputeTargetError(
      'dry-run',
      `A dry-run target is "local://<slot>" with a lowercase slot of up to 63 characters; got "${value}".`
    )
  }
  return value
}

/**
 * The no-op driver. It validates the target and returns the plan a real
 * driver would follow, but reserves nothing, starts nothing and contacts
 * nothing. This is the default driver, so an unconfigured control plane can
 * still record deployments honestly.
 */
export const dryRunComputeDriver: ComputeDriver = {
  kind: 'dry-run',
  dryRun: true,
  normalizeTarget: normalizeDryRunTarget,
  async plan(request: ComputeDeploymentRequest): Promise<ComputeDeploymentPlan> {
    const target = normalizeDryRunTarget(request.target)
    return {
      driver: 'dry-run',
      target,
      accepted: true,
      dryRun: true,
      summary: `Would prepare ${request.spec.executionMode} agent revision ${request.revision} at ${target}; nothing was started.`,
      steps: [
        `validate revision ${request.revision} of agent ${request.agentId}`,
        `render harness configuration for model ${request.spec.model}`,
        `reserve slot ${target}`,
        'report readiness without starting a workload'
      ]
    }
  },
  async stop(): Promise<void> {
    /* Nothing was ever started, so there is nothing to stop. */
  }
}

/* ── Kubernetes: typed contract, no cluster access ─────────────────────── */

const KubernetesName = z
  .string()
  .min(1)
  .max(63)
  .regex(/^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/, 'a Kubernetes name is lowercase DNS-1123')

export const KubernetesComputeDriverConfigSchema = z
  .object({
    /** API server URL, for example https://cluster.example:6443 */
    apiServer: z.string().url().max(2048),
    /** The tenant namespace the workload would live in. */
    namespace: KubernetesName,
    /** The service account the workload would run as. */
    serviceAccount: z.string().min(1).max(253)
  })
  .strict()
export type KubernetesComputeDriverConfig = z.infer<typeof KubernetesComputeDriverConfigSchema>

export const KUBERNETES_TARGET_PATTERN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/

export function normalizeKubernetesTarget(target: string): string {
  const value = String(target ?? '').trim()
  if (!KUBERNETES_TARGET_PATTERN.test(value) || value.length > 63) {
    throw new ComputeTargetError(
      'kubernetes',
      `A Kubernetes target is a workload name (lowercase DNS-1123, up to 63 characters); got "${value}".`
    )
  }
  return value
}

export interface KubernetesComputeDriver extends ComputeDriver {
  readonly kind: 'kubernetes'
  readonly config: KubernetesComputeDriverConfig
}

export function createKubernetesComputeDriver(config: unknown): KubernetesComputeDriver {
  const parsed = KubernetesComputeDriverConfigSchema.parse(config)
  return {
    kind: 'kubernetes',
    dryRun: false,
    config: parsed,
    normalizeTarget: normalizeKubernetesTarget,
    async plan(): Promise<ComputeDeploymentPlan> {
      throw new ComputeDriverUnavailableError('kubernetes')
    },
    async stop(): Promise<void> {
      throw new ComputeDriverUnavailableError('kubernetes')
    }
  }
}

/* ── SSH: typed contract, no host access ────────────────────────────────── */

export const SshComputeDriverConfigSchema = z
  .object({
    host: z.string().trim().min(1).max(255),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().trim().min(1).max(64),
    /** Absolute directory the agent's harness would be installed into. */
    installRoot: z.string().trim().min(1).max(1024)
  })
  .strict()
export type SshComputeDriverConfig = z.infer<typeof SshComputeDriverConfigSchema>

export const SSH_TARGET_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export function normalizeSshTarget(target: string): string {
  const value = String(target ?? '').trim()
  if (!SSH_TARGET_PATTERN.test(value)) {
    throw new ComputeTargetError(
      'ssh',
      `An SSH target is a lowercase slot name up to 64 characters; got "${value}".`
    )
  }
  return value
}

export interface SshComputeDriver extends ComputeDriver {
  readonly kind: 'ssh'
  readonly config: SshComputeDriverConfig
}

export function createSshComputeDriver(config: unknown): SshComputeDriver {
  const parsed = SshComputeDriverConfigSchema.parse(config)
  return {
    kind: 'ssh',
    dryRun: false,
    config: parsed,
    normalizeTarget: normalizeSshTarget,
    async plan(): Promise<ComputeDeploymentPlan> {
      throw new ComputeDriverUnavailableError('ssh')
    },
    async stop(): Promise<void> {
      throw new ComputeDriverUnavailableError('ssh')
    }
  }
}
