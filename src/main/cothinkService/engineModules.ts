/**
 * Live inventory of the engine capability modules compiled into this build.
 *
 * Every namespace below is imported for real — not named in a string — so a
 * module that is not linked into the app cannot appear in the inventory. The
 * numbers are derived from the imported module surfaces on every read: export
 * counts are measured from the actual runtime exports, not hand-maintained.
 * Nothing here starts a timer, opens a port or touches the host; each module is
 * a pure library whose behaviour is driven by injected ports from its callers.
 */

import type { CothinkEngineSummary } from '@shared/types'

import * as observatory from '../coworkEngine/engine/observatory'
import * as research from '../coworkEngine/engine/research'
import * as dataplane from '../coworkEngine/engine/dataplane'
import * as skillforge from '../coworkEngine/engine/skillforge'
import * as pluginhost from '../coworkEngine/engine/pluginhost'
import * as simulab from '../coworkEngine/engine/simulab'
import * as voice from '../coworkEngine/engine/voice'
import * as atlas from '../coworkEngine/engine/atlas'
import * as flow from '../coworkEngine/engine/security/flow'
import * as flows from '../coworkEngine/engine/flows/compiler'
import * as heartbeat from '../cothink/heartbeat/src/index'
import * as kv from '../cothink/storage/src/kv/index'
import * as devices from '../cothink/devices/src/index'
import * as tools from '../cothink/tools/src/index'
import * as chat from '../services/chat/index'

/** The family a module belongs to, used to derive the distinct-family count. */
type ModuleFamily = 'engine' | 'runtime' | 'service'

interface Registration {
  readonly id: string
  readonly family: ModuleFamily
  readonly surface: object
}

/**
 * The modules wired into the running app. Adding a module here is what links it
 * into the shipped bundle; removing one drops it from both the bundle and this
 * inventory, so the two can never disagree.
 */
const REGISTRATIONS: readonly Registration[] = [
  { id: 'observatory', family: 'engine', surface: observatory },
  { id: 'research', family: 'engine', surface: research },
  { id: 'dataplane', family: 'engine', surface: dataplane },
  { id: 'skillforge', family: 'engine', surface: skillforge },
  { id: 'pluginhost', family: 'engine', surface: pluginhost },
  { id: 'simulab', family: 'engine', surface: simulab },
  { id: 'voice', family: 'engine', surface: voice },
  { id: 'atlas', family: 'engine', surface: atlas },
  { id: 'flow', family: 'engine', surface: flow },
  { id: 'flows', family: 'engine', surface: flows },
  { id: 'heartbeat', family: 'runtime', surface: heartbeat },
  { id: 'kv', family: 'runtime', surface: kv },
  { id: 'devices', family: 'runtime', surface: devices },
  { id: 'tools', family: 'runtime', surface: tools },
  { id: 'chat', family: 'service', surface: chat }
]

/** A single module's honest, derived view. Only counts and ids — no code text. */
export interface EngineModuleView {
  readonly id: string
  readonly family: ModuleFamily
  readonly exports: number
}

function countExports(surface: object): number {
  return Object.keys(surface).filter((key) => key !== 'default').length
}

function freeze<T extends object>(value: T): T {
  return Object.freeze(value)
}

/** The full per-module inventory, derived from the real imported surfaces. */
export function engineModuleInventory(): readonly EngineModuleView[] {
  return freeze(
    REGISTRATIONS.map((entry) =>
      freeze({
        id: entry.id,
        family: entry.family,
        exports: countExports(entry.surface)
      })
    )
  )
}

/**
 * The bounded summary carried by the capability snapshot. `observed` is true
 * because these modules are compiled into the running app and always readable;
 * the counts are measured from the real exports, never estimated or hand-maintained.
 */
export function engineModuleSummary(): CothinkEngineSummary {
  const inventory = engineModuleInventory()
  const families = new Set(inventory.map((module) => module.family))
  return freeze({
    observed: true,
    modules: inventory.length,
    exports: inventory.reduce((total, module) => total + module.exports, 0),
    families: families.size
  })
}
