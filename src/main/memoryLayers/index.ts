import { join, resolve } from 'node:path'
import { getPaths } from '../paths'
import { PersonalMemoryLayer } from './personalMemory'
import { WorkMemoryLayer } from './workMemory'
import {
  MemoryIsolationError,
  PERSONAL_MEMORY_DB_FILE,
  WORK_MEMORY_DB_FILE,
  assertEngineMatch,
  isMemoryEngineId,
  requireNonEmptyString,
  type MemoryEngineId,
  type MemoryEngineRouter,
  type MemoryEngineRouterOptions,
  type MemoryEntry,
  type MemoryLayerInterface,
  type MemoryLayerStats,
  type MemoryQuery,
  type MemoryScope,
  type MemorySearchHit,
  type MemoryWriteInput,
  type PersonalMemoryWriteInput,
  type WorkMemoryWriteInput
} from './types'

export * from './types'
export { PersonalMemoryLayer } from './personalMemory'
export { WorkMemoryLayer } from './workMemory'

function resolveDefaultBaseDir(): string {
  const envDir = process.env.SELFIMPULSE_DATA_DIR?.trim()
  if (envDir) return join(envDir, 'memory-layers')
  return join(getPaths().root, 'memory-layers')
}

export function assertScope(engine: MemoryEngineId, scope: MemoryScope): void {
  if (!isMemoryEngineId(engine)) {
    throw new MemoryIsolationError(
      'CROSS_ENGINE_ACCESS',
      `Unknown memory engine "${String(engine)}". Expected "personal" or "work".`
    )
  }
  assertEngineMatch(engine, scope.engine, 'MemoryEngineRouter.assertScope')
  if (engine === 'work') {
    requireNonEmptyString(scope.tenantId, 'scope.tenantId')
    requireNonEmptyString(scope.workspaceId, 'scope.workspaceId')
  }
}

function resolveDbPaths(options: MemoryEngineRouterOptions): {
  personalPath: string
  workPath: string
  inMemory: boolean
} {
  if (options.inMemory) {
    return { personalPath: ':memory:', workPath: ':memory:', inMemory: true }
  }
  const baseDir = options.baseDir ?? (options.personalDbPath && options.workDbPath ? undefined : resolveDefaultBaseDir())
  const personalPath = options.personalDbPath ?? join(baseDir!, PERSONAL_MEMORY_DB_FILE)
  const workPath = options.workDbPath ?? join(baseDir!, WORK_MEMORY_DB_FILE)

  if (personalPath !== ':memory:' && workPath !== ':memory:' && resolve(personalPath) === resolve(workPath)) {
    throw new MemoryIsolationError(
      'CROSS_ENGINE_ACCESS',
      `PersonalSpace and WorkSpace memory layers must use separate SQLite database files (got "${resolve(personalPath)}").`
    )
  }
  return { personalPath, workPath, inMemory: false }
}

/**
 * Creates a strictly isolated router owning at most one `PersonalMemoryLayer`
 * (`personal-memory.sqlite`) and one `WorkMemoryLayer` (`work-memory.sqlite`).
 */
export function createMemoryEngineRouter(options: MemoryEngineRouterOptions = {}): MemoryEngineRouter {
  let personalLayer: PersonalMemoryLayer | null = null
  let workLayer: WorkMemoryLayer | null = null

  function getMemoryLayer(engine: 'personal'): PersonalMemoryLayer
  function getMemoryLayer(engine: 'work'): WorkMemoryLayer
  function getMemoryLayer(engine: MemoryEngineId): MemoryLayerInterface
  function getMemoryLayer(engine: MemoryEngineId): MemoryLayerInterface {
    if (!isMemoryEngineId(engine)) {
      throw new MemoryIsolationError(
        'CROSS_ENGINE_ACCESS',
        `Unknown memory engine "${String(engine)}". Expected "personal" or "work".`
      )
    }
    const { personalPath, workPath, inMemory } = resolveDbPaths(options)
    if (engine === 'personal') {
      if (!personalLayer) {
        personalLayer = new PersonalMemoryLayer({
          dbPath: personalPath,
          inMemory,
          now: options.now
        })
      }
      return personalLayer
    }
    if (!workLayer) {
      workLayer = new WorkMemoryLayer({
        dbPath: workPath,
        inMemory,
        now: options.now
      })
    }
    return workLayer
  }

  return {
    getMemoryLayer,
    assertScope,
    list(query: MemoryQuery): MemoryEntry[] {
      assertScope(query.engine, query)
      if (query.engine === 'personal') {
        return getMemoryLayer('personal').list(query)
      }
      return getMemoryLayer('work').list(query)
    },
    write(input: MemoryWriteInput): MemoryEntry {
      if (!isMemoryEngineId(input.engine)) {
        throw new MemoryIsolationError(
          'CROSS_ENGINE_ACCESS',
          `Unknown memory engine "${String((input as { engine?: unknown }).engine)}".`
        )
      }
      if (input.engine === 'personal') {
        return getMemoryLayer('personal').write(input as PersonalMemoryWriteInput)
      }
      return getMemoryLayer('work').write(input as WorkMemoryWriteInput)
    },
    search(queryText: string, query: MemoryQuery): MemorySearchHit[] {
      assertScope(query.engine, query)
      if (query.engine === 'personal') {
        return getMemoryLayer('personal').search(queryText, query)
      }
      return getMemoryLayer('work').search(queryText, query)
    },
    deleteById(id: string, scope: MemoryScope, actorId?: string): boolean {
      assertScope(scope.engine, scope)
      if (scope.engine === 'personal') {
        return getMemoryLayer('personal').deleteById(id, scope)
      }
      return getMemoryLayer('work').deleteById(id, scope, actorId)
    },
    stats(engine: MemoryEngineId, scope?: Partial<MemoryScope>): MemoryLayerStats {
      if (scope?.engine !== undefined) {
        assertEngineMatch(engine, scope.engine, 'MemoryEngineRouter.stats')
      }
      if (engine === 'personal') {
        return getMemoryLayer('personal').stats(scope)
      }
      if (engine === 'work') {
        return getMemoryLayer('work').stats(scope)
      }
      throw new MemoryIsolationError(
        'CROSS_ENGINE_ACCESS',
        `Unknown memory engine "${String(engine)}". Expected "personal" or "work".`
      )
    },
    pruneExpired(engine?: MemoryEngineId): { personal: number; work: number } {
      if (engine !== undefined && !isMemoryEngineId(engine)) {
        throw new MemoryIsolationError(
          'CROSS_ENGINE_ACCESS',
          `Unknown memory engine "${String(engine)}". Expected "personal" or "work".`
        )
      }
      const personal = !engine || engine === 'personal' ? getMemoryLayer('personal').pruneExpired() : 0
      const work = !engine || engine === 'work' ? getMemoryLayer('work').pruneExpired() : 0
      return { personal, work }
    },
    closeAll(): void {
      if (personalLayer) {
        personalLayer.close()
        personalLayer = null
      }
      if (workLayer) {
        workLayer.close()
        workLayer = null
      }
    }
  }
}

let defaultOptions: MemoryEngineRouterOptions = {}
let defaultRouter: MemoryEngineRouter = createMemoryEngineRouter(defaultOptions)

/**
 * Reconfigure the process-wide default memory router (closing any open handles first).
 */
export function configureMemoryLayers(options: MemoryEngineRouterOptions): void {
  defaultRouter.closeAll()
  defaultOptions = { ...options }
  defaultRouter = createMemoryEngineRouter(defaultOptions)
}

export function getMemoryLayer(engine: 'personal'): PersonalMemoryLayer
export function getMemoryLayer(engine: 'work'): WorkMemoryLayer
export function getMemoryLayer(engine: MemoryEngineId): MemoryLayerInterface
export function getMemoryLayer(engine: MemoryEngineId): MemoryLayerInterface {
  return defaultRouter.getMemoryLayer(engine)
}

export function closeAll(): void {
  defaultRouter.closeAll()
}
