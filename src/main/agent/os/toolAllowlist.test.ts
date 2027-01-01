import { afterEach, describe, expect, it } from 'vitest'
import {
  blockedToolsFor,
  decideVaultTool,
  seedToolPinsFromStore,
  setToolPinMemory
} from './toolAllowlist'

/* Round 20 tool pins: Home's defaults refuse shell outright, Work refuses
   nothing by default, and the person's pins always win over defaults. */

function resetPins(): void {
  for (const vault of ['personal', 'work'] as const) {
    for (const tool of ['run_command', 'read_file', 'delete_path']) {
      setToolPinMemory(vault, tool, null)
    }
  }
}

afterEach(resetPins)

describe('tool pins', () => {
  it('blocks shell and delete tools in Home by default', () => {
    expect(decideVaultTool('personal', 'run_command').allowed).toBe(false)
    expect(decideVaultTool('personal', 'delete_path').allowed).toBe(false)
    expect(decideVaultTool('personal', 'read_file').allowed).toBe(true)
    expect(blockedToolsFor('personal')).toContain('run_command')
  })

  it('blocks nothing in Work by default', () => {
    expect(decideVaultTool('work', 'run_command').allowed).toBe(true)
    expect(blockedToolsFor('work')).toEqual([])
  })

  it("the person's pin wins over the default, both ways", () => {
    setToolPinMemory('personal', 'run_command', true)
    expect(decideVaultTool('personal', 'run_command').allowed).toBe(true)
    expect(blockedToolsFor('personal')).not.toContain('run_command')

    setToolPinMemory('work', 'read_file', false)
    expect(decideVaultTool('work', 'read_file').allowed).toBe(false)
    expect(blockedToolsFor('work')).toEqual(['read_file'])
  })

  it('seeds from the vault KV, and a torn entry falls back to defaults', () => {
    const saving = {
      getKv: () => ({ read_file: false, run_command: true })
    } as unknown as Parameters<typeof seedToolPinsFromStore>[1]
    seedToolPinsFromStore('personal', saving)
    expect(decideVaultTool('personal', 'read_file').allowed).toBe(false)
    expect(decideVaultTool('personal', 'run_command').allowed).toBe(true)

    const torn = {
      getKv: () => {
        throw new Error('corrupt')
      }
    } as unknown as Parameters<typeof seedToolPinsFromStore>[1]
    expect(() => seedToolPinsFromStore('personal', torn)).not.toThrow()
    expect(decideVaultTool('personal', 'run_command').allowed).toBe(false)
  })
})
