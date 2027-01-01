import { join } from 'node:path'
import { getPaths } from '../paths'
import { WorkforceService } from './service'

export * from './schemas'
export * from './chamber'
export * from './service'

let singleton: WorkforceService | null = null

export function workforceDirectory(): string {
  return join(getPaths().root, 'workforce')
}

export function workforceService(): WorkforceService {
  if (!singleton) {
    singleton = new WorkforceService(workforceDirectory())
  }
  return singleton
}

export function setWorkforceService(instance: WorkforceService | null): void {
  singleton = instance
}
