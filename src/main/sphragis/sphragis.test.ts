import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReceiptService } from './service'
import { ephemeralSigner, signerFromSeed } from './signer'
import {
  RECEIPT_FORMAT,
  digestOfValue,
  receiptHash,
  requiresReceipt,
  type ActionReceipt
} from './schema'
import type { ActionIds } from '../nomos/types'

const IDS: ActionIds = {
  runId: 'run_1',
  taskId: 'task_1',
  actionId: 'act_1',
  agentId: 'Captain',
  principalId: 'local-user'
}

const AUTHORIZATION = {
  decision: 'allow' as const,
  rule: 'nomos-default-allow',
  reason: 'identity and capability verified',
  approvedBy: null,
  approvedAt: null
}

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sphragis-'))
  file = join(dir, 'receipts.jsonl')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

function service(signer = ephemeralSigner()): ReceiptService {
  return new ReceiptService({ signer, file, now: () => '2026-10-24T12:00:00.000Z' })
}

async function bracket(service: ReceiptService, actionId = IDS.actionId): Promise<ActionReceipt[]> {
  const intent = await service.recordIntent({
    ids: { ...IDS, actionId },
    tool: 'run_command',
    action: 'shell.exec',
    args: { command: 'npm test' },
    authorization: AUTHORIZATION
  })
  const result = await service.recordResult(actionId, 'success', { digest: digestOfValue({ exitCode: 0 }) })
  return [intent, result as ActionReceipt]
}

describe('the receipt barrier', () => {
  it('requires receipts for executing and high-risk actions only', () => {
    expect(requiresReceipt({ sideEffect: 'execute', risk: 'high' })).toBe(true)
    expect(requiresReceipt({ sideEffect: 'write', risk: 'high' })).toBe(true)
    expect(requiresReceipt({ sideEffect: 'write', risk: 'medium' })).toBe(false)
    expect(requiresReceipt({ sideEffect: 'read', risk: 'low' })).toBe(false)
    expect(requiresReceipt({ sideEffect: 'network', risk: 'medium' })).toBe(false)
  })

  it('stores digests, never the raw arguments', async () => {
    const svc = service()
    const [intent] = await bracket(svc)
    const serialized = JSON.stringify(intent)
    expect(intent.inputDigest).toMatch(/^[0-9a-f]{64}$/)
    expect(serialized).not.toContain('npm test')
    expect(intent.inputDigest).toBe(digestOfValue({ command: 'npm test' }))
  })

  it('refuses a result with no open intent', async () => {
    const svc = service()
    const result = await svc.recordResult('act_ghost', 'success', { digest: 'x' })
    expect(result).toBeNull()
  })

  it('stamps the delegation chain on intent and result, hash-covered', async () => {
    const svc = service()
    const chain = ['agent:worker-17', 'agent:finance-lead', 'mdt_2026_000123', 'human:alice@example.com']
    const intent = await svc.recordIntent({
      ids: { ...IDS, actionId: 'act_chain' },
      tool: 'run_command',
      action: 'shell.exec',
      args: { command: 'npm test' },
      authorization: AUTHORIZATION,
      delegationChain: chain,
      mandateId: 'mdt_2026_000123'
    })
    expect(intent.delegationChain).toEqual(chain)
    expect(intent.mandateId).toBe('mdt_2026_000123')

    const result = (await svc.recordResult('act_chain', 'success', {
      digest: digestOfValue({ exitCode: 0 })
    })) as ActionReceipt
    expect(result.delegationChain).toEqual(chain)
    expect(result.mandateId).toBe('mdt_2026_000123')

    /* tampering with the chain breaks the receipt hash */
    const tampered = { ...intent, delegationChain: ['agent:mallory'] }
    expect(receiptHash(tampered)).not.toBe(intent.hash)

    const report = await svc.verify()
    expect(report.ok).toBe(true)
    expect(report.problems).toEqual([])
  })

  it('stamps nothing when no mandate resolves (legacy shape)', async () => {
    const svc = service()
    const [intent, result] = await bracket(svc, 'act_plain')
    expect(intent.delegationChain).toBeUndefined()
    expect(result.delegationChain).toBeUndefined()
    expect((await svc.verify()).ok).toBe(true)
  })
})

describe('verification', () => {
  it('verifies a signed intent→result pair', async () => {
    const svc = service()
    await bracket(svc)
    const report = await svc.verify()
    expect(report.ok).toBe(true)
    expect(report.signed).toBe(true)
    expect(report.receipts).toBe(2)
    expect(report.problems).toEqual([])
  })

  it('detects an edited outcome', async () => {
    const svc = service()
    await bracket(svc)
    const entries = await ReceiptService.read(file)
    entries[1].outcome = 'failure'
    const report = (await import('./verify')).verifyReceiptChain(entries)
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('modified after signing')
  })

  it('detects a stripped signature', async () => {
    const svc = service()
    await bracket(svc)
    const entries = await ReceiptService.read(file)
    entries[0].signature = null
    const report = (await import('./verify')).verifyReceiptChain(entries)
    expect(report.ok).toBe(false)
    expect(report.signed).toBe(false)
    expect(report.problems.join(' ')).toContain('authorship is not attested')
  })

  it('detects a receipt signed by a different key than it names', async () => {
    const svc = service()
    await bracket(svc)
    const other = ephemeralSigner()
    const entries = await ReceiptService.read(file)
    entries[0].issuer = { keyId: other.keyId, publicKeyHex: other.publicKeyHex }
    const report = (await import('./verify')).verifyReceiptChain(entries)
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('signature verification FAILED')
  })

  it('detects a deleted intent (a result left without its authorization)', async () => {
    const svc = service()
    await bracket(svc)
    const entries = await ReceiptService.read(file)
    entries.shift()
    const report = (await import('./verify')).verifyReceiptChain(entries)
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('no preceding intent')
  })

  it('detects a reordered journal', async () => {
    const svc = service()
    await bracket(svc, 'act_a')
    await bracket(svc, 'act_b')
    const entries = await ReceiptService.read(file)
    const swapped = [entries[1], entries[0], ...entries.slice(2)]
    const report = (await import('./verify')).verifyReceiptChain(swapped)
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('the chain breaks')
  })

  it('reports an unclosed intent — the crash signal', async () => {
    const svc = service()
    await svc.recordIntent({
      ids: IDS,
      tool: 'run_command',
      action: 'shell.exec',
      args: { command: 'long job' },
      authorization: AUTHORIZATION
    })
    const report = await svc.verify()
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('reconcile before retrying')
  })

  it('is honest when the runtime cannot sign', async () => {
    const svc = new ReceiptService({ signer: null, file, now: () => '2026-10-24T12:00:00.000Z' })
    await bracket(svc)
    const report = await svc.verify()
    expect(report.ok).toBe(false)
    expect(report.signed).toBe(false)
    expect(report.problems.join(' ')).toContain('OS keychain is unavailable')
    expect(svc.summary().unsigned).toBe(2)
  })

  it('rejects a forged journal that wears a trusted keyId on a foreign key', async () => {
    /* The pinned check used to match only the issuer keyId STRING and then
     * verify the signature against the receipt's OWN public key. An attacker
     * who rewrote the journal could sign with their key and copy the victim's
     * (public) keyId onto every receipt. */
    const victim = ephemeralSigner()
    const svc = service(victim)
    await bracket(svc, 'act_victim')
    expect((await svc.verify()).ok).toBe(true)

    const attacker = ephemeralSigner()
    const spoofedIssuer = {
      keyId: victim.keyId,
      publicKeyHex: attacker.publicKeyHex,
      signDigest: (digest: string) => attacker.signDigest(digest)
    }
    const forgedFile = join(dir, 'forged.jsonl')
    await bracket(new ReceiptService({ signer: spoofedIssuer, file: forgedFile }), 'act_forged')
    const forged = await ReceiptService.read(forgedFile)
    const fs = await import('node:fs/promises')
    await fs.writeFile(file, forged.map((entry) => JSON.stringify(entry)).join('\n') + '\n', 'utf8')

    const report = await svc.verify()
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('is not the id of the public key it carries')
  })
})

describe('the journal survives a restart', () => {
  it('reloads and verifies a journal written by a previous process', async () => {
    const signer = signerFromSeed(Buffer.alloc(32, 7))
    await bracket(service(signer))
    const reopened = new ReceiptService({ signer, file })
    const report = await reopened.verify()
    expect(report.ok).toBe(true)
    expect(reopened.summary().intents).toBe(1)
    expect(reopened.summary().keyId).toBe(signer.keyId)
  })

  it('continues the chain after a restart', async () => {
    const signer = ephemeralSigner()
    const first = service(signer)
    await bracket(first, 'act_a')
    const second = new ReceiptService({ signer, file, now: () => '2026-10-24T12:01:00.000Z' })
    await bracket(second, 'act_b')
    const report = await second.verify()
    expect(report.ok).toBe(true)
    const entries = await ReceiptService.read(file)
    expect(entries).toHaveLength(4)
    expect(entries[2].prev).toBe(entries[1].hash)
    expect(entries[2].seq).toBe(2)
  })

  it('serialises concurrent intents so a cold start cannot fork the chain', async () => {
    const signer = ephemeralSigner()
    /* A pre-existing chain: the head a fresh process must link to. */
    await bracket(service(signer), 'act_a')
    const before = await ReceiptService.read(file)
    const head = before[before.length - 1]

    /* Two intents right after boot, before the journal has been read. The
     * old load() flipped `loaded` before the read finished, so both minted
     * prev=ZERO_HASH and forked the chain. */
    const reopened = new ReceiptService({ signer, file, now: () => '2026-10-24T12:05:00.000Z' })
    const intent = (actionId: string) =>
      reopened.recordIntent({
        ids: { ...IDS, actionId },
        tool: 'run_command',
        action: 'shell.exec',
        args: { command: actionId },
        authorization: AUTHORIZATION
      })
    await Promise.all([intent('act_b'), intent('act_c')])

    const entries = await ReceiptService.read(file)
    expect(entries).toHaveLength(4)
    expect(entries[2].prev).toBe(head.hash)
    expect(entries[2].seq).toBe(head.seq + 1)
    expect(entries[3].prev).toBe(entries[2].hash)
    expect(entries[3].seq).toBe(entries[2].seq + 1)
    expect(entries.filter((entry) => entry.prev === '0'.repeat(64))).toHaveLength(1)

    /* The chain links; close the two intents and it verifies end to end. */
    await reopened.recordResult('act_b', 'success', { digest: digestOfValue({ ok: true }) })
    await reopened.recordResult('act_c', 'success', { digest: digestOfValue({ ok: true }) })
    const report = await reopened.verify()
    expect(report.problems).toEqual([])
    expect(report.ok).toBe(true)
  })

  it('serialises concurrent intents on a fresh journal', async () => {
    const signer = ephemeralSigner()
    const svc = service(signer)
    await Promise.all([
      svc
        .recordIntent({
          ids: { ...IDS, actionId: 'act_b' },
          tool: 'run_command',
          action: 'shell.exec',
          args: {},
          authorization: AUTHORIZATION
        })
        .then((minted) => svc.recordResult(minted.ids.actionId, 'success', { digest: digestOfValue({}) })),
      svc
        .recordIntent({
          ids: { ...IDS, actionId: 'act_c' },
          tool: 'run_command',
          action: 'shell.exec',
          args: {},
          authorization: AUTHORIZATION
        })
        .then((minted) => svc.recordResult(minted.ids.actionId, 'success', { digest: digestOfValue({}) }))
    ])
    const report = await svc.verify()
    expect(report.ok).toBe(true)
    const entries = await ReceiptService.read(file)
    expect(entries.map((entry) => entry.seq)).toEqual([0, 1, 2, 3])
    expect(entries.filter((entry) => entry.prev === '0'.repeat(64))).toHaveLength(1)
  })
})

describe('the wire format', () => {
  it('stamps the current format on every receipt', async () => {
    const svc = service()
    const [intent, result] = await bracket(svc)
    expect(intent.format).toBe(RECEIPT_FORMAT)
    expect(result.format).toBe(RECEIPT_FORMAT)
    expect(intent.kind).toBe('intent')
    expect(result.kind).toBe('result')
    expect(result.prev).toBe(intent.hash)
  })

  it('archives older receipts to archive file while retaining active head', async () => {
    const svc = service()
    await bracket(svc, 'act_1') // seq 0, 1
    await bracket(svc, 'act_2') // seq 2, 3
    await bracket(svc, 'act_3') // seq 4, 5

    expect((await svc.verify()).ok).toBe(true)

    const archivePath = join(dir, 'archive.jsonl')
    const archiveResult = await svc.archive(3, archivePath)

    expect(archiveResult.archivedCount).toBe(3) // seq 0, 1, 2
    expect(archiveResult.remainingCount).toBe(3) // seq 3, 4, 5

    const archived = await ReceiptService.read(archivePath)
    expect(archived.map((e) => e.seq)).toEqual([0, 1, 2])

    const active = await ReceiptService.read(file)
    expect(active.map((e) => e.seq)).toEqual([3, 4, 5])

    // Compaction verifies clean with documented anchor (PROOF for P1 #5)
    const activeReport = await svc.verify()
    expect(activeReport.ok).toBe(true)
    expect(activeReport.problems).toEqual([])
  })

  it('rejects a forged journal re-signed with a foreign keypair (PROOF for P0 #1)', async () => {
    const svc = service()
    await bracket(svc, 'act_1')
    expect((await svc.verify()).ok).toBe(true)

    // Forge the journal using a foreign signer
    const attackerSigner = ephemeralSigner()
    const attackerFile = join(dir, 'attacker.jsonl')
    const attackerSvc = new ReceiptService({ signer: attackerSigner, file: attackerFile })
    await bracket(attackerSvc, 'forged_act')

    // Overwrite the victim's journal file with the attacker's forged receipts
    const forgedEntries = await ReceiptService.read(attackerFile)
    const fs = await import('node:fs/promises')
    await fs.writeFile(file, forgedEntries.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')

    // Verification must fail because the signer key is not in trusted set
    const report = await svc.verify()
    expect(report.ok).toBe(false)
    expect(report.problems.join(' ')).toContain('signed by an untrusted key')

    // Offline mode reports not pinned
    const offlineReport = await svc.verify({ offline: true })
    expect(offlineReport.ok).toBe(false)
    expect(offlineReport.problems.join(' ')).toContain('not pinned')
  })
})
