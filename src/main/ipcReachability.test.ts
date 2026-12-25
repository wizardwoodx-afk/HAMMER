/**
 * Every IPC door the main process opens is either reachable from the renderer
 * through the shipped preload bridge, or explicitly declared internal.
 *
 * The enterprise subsystem once registered fourteen channels and the proactive
 * hub two more that no preload method could ever invoke: real doors, but dead
 * surface from the renderer's point of view, and nothing failed when they were
 * added. This reads the same sources the app ships, resolves channel constants
 * through their catalogs, and refuses a registration that is neither reachable
 * nor listed in `INTERNAL_IPC_CHANNELS` with a reason.
 *
 * The parser is deliberately dumb (regex over comment-stripped source) and the
 * count assertions keep a broken parse from reporting a clean tree.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ENGINE_IPC, IPC } from '@shared/ipc'
import { AUDIT_IPC } from '@shared/audit'
import { MISSIONS_IPC, NOMOS_IPC, SPHRAGIS_IPC } from '@shared/enterprise'
import { COWORK_CONTROL_IPC } from '@shared/coworkControl'
import { GOVERNANCE_IPC } from '@shared/governance'
import { RSIRALS_IPC } from '@shared/rsirals'
import { SELFIMPULSE_ENTERPRISE_IPC } from '@shared/selfimpulseCowork/ipc'
import { COTHINK_IPC } from '@shared/cothink'
import { SOVEREIGN_IPC } from '@shared/sovereign'
import { INTERNAL_IPC_CHANNELS } from './ipcInternalChannels'

const mainDir = join(process.cwd(), 'src/main')
const preloadFile = join(process.cwd(), 'src/preload/index.ts')

function mainSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) mainSourceFiles(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

/** Blank out comments while keeping newlines, so registrations are read as code. */
function stripComments(source: string): string {
  let out = ''
  let index = 0
  while (index < source.length) {
    const two = source.slice(index, index + 2)
    if (two === '//') {
      while (index < source.length && source[index] !== '\n') {
        out += ' '
        index += 1
      }
      continue
    }
    if (two === '/*') {
      out += '  '
      index += 2
      while (index < source.length && source.slice(index, index + 2) !== '*/') {
        out += source[index] === '\n' ? '\n' : ' '
        index += 1
      }
      out += '  '
      index += 2
      continue
    }
    out += source[index]
    index += 1
  }
  return out
}

/** Every channel value, keyed by the expression the source writes (`IPC.taskSend`). */
const catalogValues = new Map<string, string>()
for (const [name, catalog] of Object.entries({
  IPC,
  ENGINE_IPC,
  AUDIT_IPC,
  MISSIONS_IPC,
  NOMOS_IPC,
  SPHRAGIS_IPC,
  COWORK_CONTROL_IPC,
  GOVERNANCE_IPC,
  RSIRALS_IPC,
  SELFIMPULSE_ENTERPRISE_IPC,
  COTHINK_IPC,
  SOVEREIGN_IPC
})) {
  for (const [key, value] of Object.entries(catalog as Record<string, unknown>)) {
    if (typeof value === 'string') catalogValues.set(`${name}.${key}`, value)
  }
}

interface Registration {
  channel: string
  file: string
}

const registrations: Registration[] = []
const dynamicExpressions = new Set<string>()
const unresolvedRegistrations: string[] = []

for (const file of mainSourceFiles(mainDir)) {
  const source = stripComments(readFileSync(file, 'utf8'))
  const relative = file.replace(/\\/g, '/').replace(/^.*?src\/main\//, 'src/main/')
  for (const match of source.matchAll(
    /(?:ipcMain\.handle|handleValidated|handleTrustedValidated)\(\s*([\w.]+)\s*,/g
  )) {
    const expression = match[1]
    if (!expression.includes('.')) {
      // A wrapper's channel parameter; resolved per call from a local map.
      dynamicExpressions.add(expression)
      continue
    }
    const channel = catalogValues.get(expression)
    if (channel === undefined) {
      unresolvedRegistrations.push(`${relative} ${expression}`)
      continue
    }
    registrations.push({ channel, file: relative })
  }
}

const preloadSource = stripComments(readFileSync(preloadFile, 'utf8'))
const preloadChannels = new Set<string>()
const unresolvedPreloadExpressions: string[] = []
for (const match of preloadSource.matchAll(/ipcRenderer\.invoke\(\s*([\w.]+)/g)) {
  const expression = match[1]
  const channel = catalogValues.get(expression)
  if (channel === undefined) unresolvedPreloadExpressions.push(expression)
  else preloadChannels.add(channel)
}

const registeredChannels = new Set(registrations.map((entry) => entry.channel))
const unreachable = [...registeredChannels].filter((channel) => !preloadChannels.has(channel))

describe('IPC reachability from the preload bridge', () => {
  it('parses enough of both surfaces for the check to mean anything', () => {
    expect(mainSourceFiles(mainDir).length).toBeGreaterThan(150)
    expect(registrations.length).toBeGreaterThan(400)
    expect(preloadChannels.size).toBeGreaterThan(400)
  })

  it('resolves every channel constant it reads', () => {
    expect(unresolvedRegistrations).toEqual([])
    expect(unresolvedPreloadExpressions).toEqual([])
  })

  it('keeps the dynamic registration wrappers a reviewed, explicit set', () => {
    // `channel` is the parameter of the backend/enterprise/security-shell
    // wrappers, each resolved from a local map that has its own tests. A new
    // dynamic wrapper must be reviewed here, not appear silently.
    expect([...dynamicExpressions].sort()).toEqual(['channel'])
  })

  it('every registered channel is preload-reachable or declared internal', () => {
    const unlisted = unreachable.filter((channel) => !(channel in INTERNAL_IPC_CHANNELS))
    expect(unlisted, `unreachable and undeclared: ${unlisted.join(', ')}`).toEqual([])
  })

  it('keeps the internal list honest: no stale entry, no channel already exposed', () => {
    const stale = Object.keys(INTERNAL_IPC_CHANNELS).filter(
      (channel) => !registeredChannels.has(channel) || preloadChannels.has(channel)
    )
    expect(stale, `stale internal entries: ${stale.join(', ')}`).toEqual([])
  })
})
