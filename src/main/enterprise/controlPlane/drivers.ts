/**
 * Pluggable compute target drivers (Local, SSH, Kubernetes) for the
 * SelfImpulse Enterprise Control Plane.
 */

export type ComputeTargetKind = 'local' | 'ssh' | 'kubernetes'

export interface ComputeTargetConfig {
  kind: ComputeTargetKind
  endpoint?: string
  namespace?: string
}

export interface ComputeDriverHealth {
  kind: ComputeTargetKind
  reachable: boolean
  detail: string
}

export interface EnterpriseComputeDriver {
  readonly kind: ComputeTargetKind
  planDeployment(agentId: string, revisionId: string, config: ComputeTargetConfig): string[]
  checkHealth(config: ComputeTargetConfig): ComputeDriverHealth
}

export const localComputeDriver: EnterpriseComputeDriver = {
  kind: 'local',
  planDeployment(agentId, revisionId) {
    return [`validate-bundle ${agentId}@${revisionId}`, `spawn-local-worker ${agentId}`]
  },
  checkHealth() {
    return { kind: 'local', reachable: true, detail: 'Local host runtime ready' }
  }
}

export const sshComputeDriver: EnterpriseComputeDriver = {
  kind: 'ssh',
  planDeployment(agentId, revisionId, config) {
    const host = config.endpoint ?? 'unconfigured-host'
    return [`ssh ${host} mkdir -p /opt/selfimpulse/${agentId}`, `scp bundle@${revisionId} ${host}:/opt/selfimpulse/${agentId}`]
  },
  checkHealth(config) {
    return {
      kind: 'ssh',
      reachable: Boolean(config.endpoint),
      detail: config.endpoint ? `SSH target ${config.endpoint} configured` : 'Missing SSH endpoint'
    }
  }
}

export const kubernetesComputeDriver: EnterpriseComputeDriver = {
  kind: 'kubernetes',
  planDeployment(agentId, revisionId, config) {
    const ns = config.namespace ?? 'default'
    return [`kubectl -n ${ns} apply -f deployment-${agentId}-${revisionId}.yaml`, `kubectl -n ${ns} rollout status deploy/${agentId}`]
  },
  checkHealth(config) {
    return {
      kind: 'kubernetes',
      reachable: Boolean(config.namespace),
      detail: config.namespace ? `Kubernetes namespace ${config.namespace} configured` : 'Missing Kubernetes namespace'
    }
  }
}

export function getComputeDriver(kind: ComputeTargetKind): EnterpriseComputeDriver {
  switch (kind) {
    case 'ssh':
      return sshComputeDriver
    case 'kubernetes':
      return kubernetesComputeDriver
    default:
      return localComputeDriver
  }
}
