/**
 * The workforce module has no effectful path around the governed seam.
 *
 * The gap this closes: the workforce used to mint Sphragis receipts claiming a
 * self-authorized "allow" while its provisioning and dispatch writes never
 * crossed Nomos — receipts without the gate. Two checks, in the style of
 * security-sinks.test.ts and gatewayCompleteness.test.ts:
 *   1. a source scan of the workforce implementation for the forbidden sinks
 *      (process execution, receipt minting outside the seam, a receipt or
 *      record that claims an ungated allow);
 *   2. a runtime proof that a refused gate leaves zero side effects behind.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { GovernanceGate } from '../nomos/gate'
import { IdentityRegistry } from '../nomos/identity'
import { KillSwitch } from '../nomos/kill'
import { TrustEngine } from '../nomos/trust'
import { ReceiptService } from '../sphragis/service'
import { ephemeralSigner } from '../sphragis/signer'
import { WorkforceService } from './service'

const ROOT = __dirname

/**
 * The four forbidden shapes. Quote-tolerant so the same sink reintroduced with
 * the other quote style is still caught. This comment deliberately spells no
 * sink literally: the scan reads its own directory and must not match prose.
 */
const FORBIDDEN: Array<[string, RegExp]> = [
  ['process exec import', /["'](?:node:)?child_process["']/],
  [
    'process exec sink',
    /\b(?:spawnSync|execFileSync|execSync|execFile|spawn|exec|fork)\s*\(/
  ],
  [
    'receipt minted outside the governed seam',
    /\.recordIntent\s*\(|\.recordResult\s*\(|\breceiptService\s*\(|\bdigestOfValue\s*\(/
  ],
  ['self-authorized allow', /decision:\s*["']allow["']/]
]

/** The implementation files (the scan must not read its own test file, whose
 *  patterns would otherwise match themselves). */
function implFiles(): string[] {
  return readdirSync(ROOT)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => join(ROOT, name))
}

describe('workforce governance seam', () => {
  it('keeps every forbidden effectful sink out of the workforce module', () => {
    const scanned = implFiles()
    expect(scanned.map((f) => f.replace(/\\/g, '/'))).toContain(
      join(ROOT, 'service.ts').replace(/\\/g, '/')
    )
    expect(scanned.length, 'the scan must read the whole workforce implementation').toBeGreaterThanOrEqual(4)

    const offenders: string[] = []
    for (const file of scanned) {
      const text = readFileSync(file, 'utf8')
      for (const [label, pattern] of FORBIDDEN) {
        if (pattern.test(text)) offenders.push(`${label}: ${file}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('routes every mutating operation through the governed seam', () => {
    const text = readFileSync(join(ROOT, 'service.ts'), 'utf8')
    expect(text, 'service.ts must import the governed seam').toMatch(
      /from ["']\.\.\/agent\/governed["']/
    )
    /* One governed call per mutating operation: spawn, bindModel, decompose,
     * updateTaskState, relayHandoff. The floor is the point: a new mutating
     * method added without the seam can only keep this passing by reusing an
     * existing call site, which the denial tests below would then expose. */
    const calls = text.match(/runGovernedAction\(/g) ?? []
    expect(calls.length, 'a mutating operation lost its governed call').toBeGreaterThanOrEqual(5)
    for (const method of [
      'spawnSpecialist',
      'bindSpecialistModel',
      'decomposeMission',
      'updateTaskState',
      'relayHandoff'
    ]) {
      expect(text, `${method} must be governed`).toContain(method)
    }
  })

  describe('a refused gate leaves zero side effects', () => {
    let dir: string

    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'si-workforce-gate-'))
    })

    afterEach(() => {
      rmSync(dir, { recursive: true, force: true })
    })

    /** A gate with no registered identity: fail-closed, the policy denies. */
    function refused(): WorkforceService {
      return new WorkforceService(dir, {
        gate: new GovernanceGate({
          identities: new IdentityRegistry(),
          trust: new TrustEngine(),
          kill: new KillSwitch()
        }),
        receipts: new ReceiptService({ signer: ephemeralSigner(), file: join(dir, 'receipts.jsonl') })
      })
    }

    it('refuses specialist provisioning before any file is written', async () => {
      const svc = refused()
      await expect(
        svc.spawnSpecialist({
          shortName: 'Analyst',
          primaryJob: 'Summarize filings',
          standingNote: '',
          role: 'specialist',
          compartment: 'work',
          modelBinding: { providerId: 'local', modelId: 'default' },
          skills: [],
          connectors: [],
          allotmentCents: 100
        })
      ).rejects.toThrow(/governance gate/)
      expect(existsSync(join(dir, 'chambers', 'analyst'))).toBe(false)
      expect(existsSync(join(dir, 'charters', 'analyst.json'))).toBe(false)
    })

    it('refuses a mission dispatch before the state file is touched', async () => {
      const svc = refused()
      await expect(
        svc.decomposeMission({ goal: 'Prepare Q4 brief', compartment: 'work', budgetCents: 100 })
      ).rejects.toThrow(/governance gate/)
      expect(existsSync(join(dir, 'workforce-state.json'))).toBe(false)
    })

    it('refuses a relay handoff before the board is mutated', async () => {
      const svc = refused()
      await expect(
        svc.relayHandoff({
          fromSpecialistId: 'spec_lead',
          toSpecialistId: 'spec_lead',
          missionId: 'msn_1',
          summary: 'handoff'
        })
      ).rejects.toThrow(/governance gate/)
      expect(existsSync(join(dir, 'workforce-state.json'))).toBe(false)
    })
  })
})
