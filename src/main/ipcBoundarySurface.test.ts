/**
 * Every raw `ipcMain.handle` that reads arguments must be accounted for.
 *
 * The boundary enforces this at boot, which is the right place, but boot only
 * happens once and a registration added in a file no test imports would surface
 * as a crash rather than a named gap. This test reads the same source the
 * boundary reads at runtime, before anything runs, and says which channel is
 * unaccounted for.
 *
 * The parser is deliberately dumb — balanced parentheses, top-level commas —
 * because a clever parser can be wrong in ways that look like coverage. The
 * `found > 50` assertion is what keeps a broken parse from reporting a clean tree.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { IPC_ARG_SCHEMAS, SELF_VALIDATED_CHANNELS } from './ipcArgSchemas'

function mainSourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) mainSourceFiles(full, out)
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

const files = mainSourceFiles(join(process.cwd(), 'src/main'))

/** Top-level commas only, so `(a: { b: number }, c)` splits into two. */
function splitParams(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let current = ''
  for (const char of list) {
    if ('([{<'.includes(char)) depth += 1
    else if (')]}>'.includes(char)) depth -= 1
    if (char === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += char
    }
  }
  if (current.trim()) parts.push(current)
  return parts.map((part) => part.trim()).filter(Boolean)
}

type Registration = { file: string; line: number; channel: string; params: string[] }

/** `'cowork:run'` and `IPC.coworkRun` are both channel expressions; compare shapes. */
function unquote(text: string): string {
  return text.replace(/^["'`]|["'`]$/g, '')
}

/**
 * Blank out comments while keeping every newline, so a reported line number
 * still points at the registration. Without this the scanner matches the
 * `ipcMain.handle(IPC.taskSend, …)` example inside a doc comment and reports a
 * channel that does not exist.
 */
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

function registrations(): Registration[] {
  const found: Registration[] = []
  for (const file of files) {
    const source = stripComments(readFileSync(file, 'utf8'))
    for (const match of source.matchAll(/ipcMain\.handle\(\s*([\w.]+)\s*,\s*(?:async\s*)?\(/g)) {
      const open = (match.index ?? 0) + match[0].length - 1
      let depth = 0
      let close = open
      for (let index = open; index < source.length; index += 1) {
        const char = source[index]
        if (char === '(') depth += 1
        else if (char === ')') {
          depth -= 1
          if (depth === 0) {
            close = index
            break
          }
        }
      }
      const params = splitParams(source.slice(open + 1, close))
      if (params.length > 1) {
        found.push({
          file: file.replace(/\\/g, '/').replace(/^.*?src\/main\//, 'src/main/'),
          line: source.slice(0, match.index ?? 0).split('\n').length,
          channel: match[1],
          params
        })
      }
    }
  }
  return found
}

/** `IPC.taskRevert` and `AUDIT_IPC.events` are string values in their catalogs. */
const catalogValues = new Map<string, string>()
for (const [catalogName, value] of [
  ['IPC', await import('@shared/ipc').then((m) => m.IPC)],
  ['AUDIT_IPC', await import('@shared/audit').then((m) => m.AUDIT_IPC)],
  ['COWORK_CONTROL_IPC', await import('@shared/coworkControl').then((m) => m.COWORK_CONTROL_IPC)],
  ['SELFIMPULSE_ENTERPRISE_IPC', await import('@shared/selfimpulseCowork/ipc').then((m) => m.SELFIMPULSE_ENTERPRISE_IPC)]
] as const) {
  for (const [key, channel] of Object.entries(value as Record<string, string>)) {
    catalogValues.set(`${catalogName}.${key}`, channel)
  }
}

const all = registrations()

describe('the argument-taking registration surface', () => {
  it('parses enough of the tree for the check to mean anything', () => {
    expect(files.length).toBeGreaterThan(150)
    // Measured 68 on 2026-11-06; a parse that silently finds a third of them is
    // the failure mode this assertion exists for.
    expect(all.length).toBeGreaterThan(50)
  })

  it('resolves every channel expression it finds', () => {
    const unresolved = all
      .filter((entry) => !catalogValues.has(entry.channel) && entry.channel !== 'channel')
      .map((entry) => `${entry.file}:${entry.line} ${entry.channel}`)
    // `channel` is the parameter of the two generic wrappers, resolved per call.
    expect(unresolved).toEqual([])
  })

  it('accounts for every argument-taking registration with a schema or a reason', () => {
    const unaccounted = all
      .filter((entry) => catalogValues.has(entry.channel))
      .filter((entry) => {
        const channel = catalogValues.get(entry.channel)!
        // A rest-parameter wrapper (`(event, ...raw)`) reads nothing directly.
        const readsRest = entry.params.some((param) => param.startsWith('...'))
        if (readsRest) return false
        return !IPC_ARG_SCHEMAS[channel] && !SELF_VALIDATED_CHANNELS.has(channel)
      })
      .map((entry) => `${entry.file}:${entry.line} ${entry.channel}`)
    expect(unaccounted, `unaccounted channels: ${unaccounted.join(', ')}`).toEqual([])
  })

  it('keeps the two local wrapper maps covering what they register', () => {
    /**
     * `backend/ipc.ts` and `enterprise/ipc.ts` register through their own
     * `handleTrusted`, which reads a file-local `ChannelSchemas` map with
     * `ChannelSchemas[channel] ?? []`. The `?? []` is the whole risk: a channel
     * registered with an argument and no entry is validated by nothing, silently.
     * These files never reach `installIpcBoundary`'s table, so the rule is
     * checked against their own maps here.
     */
    const wrappers = ['src/main/backend/ipc.ts', 'src/main/enterprise/ipc.ts']
    const gaps: string[] = []
    for (const relative of wrappers) {
      const source = stripComments(readFileSync(join(process.cwd(), relative), 'utf8'))
      const mapStart = source.indexOf('const ChannelSchemas')
      expect(mapStart, `${relative} declares a ChannelSchemas map`).toBeGreaterThan(-1)
      let depth = 0
      let cursor = source.indexOf('{', mapStart)
      let mapBody = ''
      for (; cursor < source.length; cursor += 1) {
        const char = source[cursor]
        if (char === '{') depth += 1
        else if (char === '}') {
          depth -= 1
          if (depth === 0) break
        }
        if (depth > 0) mapBody += char
      }
      const keys = new Set(
        [...mapBody.matchAll(/^\s*(?:\[([^\]]+)\]|["'`]?([\w:.-]+)["'`]?)\s*:/gm)].map((m) =>
          unquote((m[1] ?? m[2]).trim())
        )
      )
      for (const match of source.matchAll(/handleTrusted\w*\(\s*([^,]+),\s*(?:async\s*)?\(/g)) {
        const open = (match.index ?? 0) + match[0].length - 1
        let paramDepth = 0
        let close = open
        for (let index = open; index < source.length; index += 1) {
          const char = source[index]
          if (char === '(') paramDepth += 1
          else if (char === ')') {
            paramDepth -= 1
            if (paramDepth === 0) {
              close = index
              break
            }
          }
        }
        const params = splitParams(source.slice(open + 1, close))
        if (params.length > 1 && !params.some((param) => param.startsWith('...'))) {
          const channel = match[1].trim()
          if (!keys.has(unquote(channel))) gaps.push(`${relative} ${channel}`)
        }
      }
    }
    expect(gaps, `positional channels with no schema entry: ${gaps.join(', ')}`).toEqual([])
  })

  it('does not let the self-validated list carry a channel that stopped parsing', () => {
    // Each entry was confirmed by reading its body. This pins the four whose
    // bodies call `validateIpc` so a future edit that drops the parse is caught
    // by the text it leaves behind.
    const source = readFileSync(join(process.cwd(), 'src/main/ipc.ts'), 'utf8')
    for (const expression of [
      'IPC.mcpUpsert',
      'IPC.browserViewNavigate',
      'IPC.libraryPageUpdate',
      'IPC.workDiscoveryScan'
    ]) {
      const at = source.indexOf(`ipcMain.handle(${expression}`)
      expect(at, `${expression} is still registered in ipc.ts`).toBeGreaterThan(-1)
      const body = source.slice(at, at + 700)
      expect(body, `${expression} still parses its argument`).toContain('validateIpc')
    }
  })
})
