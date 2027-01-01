/**
 * SelfImpulse — the fleet control-plane barrel.
 *
 * Node registry with heartbeat liveness, lease-based distributed locking
 * with fencing tokens, the adversarial red-team suite, and the local
 * HTTP control server that binds them for a self-hosted enterprise fleet.
 */
export * from './registry'
export * from './locks'
export * from './redteam'
export * from './server'

import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { FleetRegistry } from './registry'
import { FleetLockService } from './locks'
import { RedTeamRunner } from './redteam'
import type { RedTeamPorts } from './redteam'
import { ControlPlaneServer } from './server'

/** The fleet services bundle. */
export interface FleetServices {
  storeDir: string
  registry: FleetRegistry
  locks: FleetLockService
  redteam: RedTeamRunner
}

/** Construct the fleet services bundle for a store root. */
export async function createFleetServices(
  storeDir: string,
  redteamPorts: RedTeamPorts
): Promise<FleetServices> {
  await mkdir(join(storeDir, 'fleet'), { recursive: true })
  return {
    storeDir,
    registry: new FleetRegistry(storeDir),
    locks: new FleetLockService(storeDir),
    redteam: new RedTeamRunner(storeDir, redteamPorts)
  }
}

/** Build (but do not start) a control-plane server over the bundle. */
export function createControlPlane(
  services: FleetServices,
  options: { host?: string; port?: number; dashboardToken?: string } = {}
): ControlPlaneServer {
  return new ControlPlaneServer({
    host: options.host,
    port: options.port,
    dashboardToken: options.dashboardToken,
    registry: services.registry,
    locks: services.locks,
    redteam: services.redteam
  })
}
