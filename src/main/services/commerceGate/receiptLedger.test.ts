/**
 * Receipt ledger: hash-chain integrity from genesis, verified-prefix reads,
 * tamper quarantine, torn-tail repair, idempotency-key dedupe, normalization,
 * replay folds and restart continuity.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { describe, expect, it } from 'vitest'
import { expectGateError, intent, mkHarness, seedSpent, collectingAudit } from './commerceGateTestkit'
import { RECEIPT_CHAIN_GENESIS, receiptChainLink, verifyReceiptChain } from './receiptChain'

describe('receipt ledger', () => {
  it('chains every receipt from genesis and verifies green', async () => {
    const h = await mkHarness()
    const seeded = await seedSpent(h, 3, { amountMinor: 100 })
    const receipts = await h.gate.receipts.readVerified()
    expect(receipts).toHaveLength(3)
    let previous = RECEIPT_CHAIN_GENESIS
    for (const receipt of receipts) {
      expect(receipt.id).toMatch(/^receipt_/)
      expect(receipt.hash).toBe(receiptChainLink(previous, receipt.payload))
      previous = receipt.hash
    }
    expect(verifyReceiptChain(receipts)).toBeNull()
    const status = await h.gate.receipts.verify()
    expect(status.ok).toBe(true)
    expect(status.breakAt).toBeNull()
    expect(status.quarantined).toBe(false)
    expect(status.head).toBe(seeded[2]!.hash)
    h.dispose()
  })

  it('read(limit) returns the newest tail oldest-to-newest; bad limits refuse', async () => {
    const h = await mkHarness()
    const seeded = await seedSpent(h, 5, { amountMinor: 100 })
    const read = await h.gate.receipts.read(2)
    expect(read.receipts.map((receipt) => receipt.id)).toEqual([seeded[3]!.id, seeded[4]!.id])
    expect((await h.gate.receipts.read(0)).receipts).toHaveLength(0)
    expect((await h.gate.receipts.read(100)).receipts).toHaveLength(5)
    await expectGateError(() => h.gate.receipts.read(-1), 'commerceGate.limit_invalid')
    await expectGateError(() => h.gate.receipts.read(1.5), 'commerceGate.limit_invalid')
    h.dispose()
  })

  it('a tampered payload quarantines at the break index; only the verified prefix is served', async () => {
    const h = await mkHarness()
    const seeded = await seedSpent(h, 3, { amountMinor: 100 })
    const path = h.gate.receipts.ledgerPath
    const lines = readFileSync(path, 'utf8').split('\n')
    const tampered = JSON.parse(lines[1]!) as { payload: { intent: { amountMinor: number } } }
    tampered.payload.intent.amountMinor = 999_999
    lines[1] = JSON.stringify(tampered)
    writeFileSync(path, lines.join('\n'))

    const read = await h.gate.receipts.read(10)
    expect(read.quarantined).toBe(true)
    expect(read.breakAt).toBe(1)
    expect(read.verifiedCount).toBe(1)
    expect(read.receipts.map((receipt) => receipt.id)).toEqual([seeded[0]!.id])
    const status = await h.gate.receipts.verify()
    expect(status.ok).toBe(false)
    expect(status.quarantined).toBe(true)
    // a broken chain is never extended
    await expectGateError(
      () =>
        h.gate.receipts.record({
          intent: intent({ at: h.clock.now() }),
          verdict: { kind: 'allow', reason: 'within-limits' },
          decidedAt: h.clock.now(),
          decidedBy: 'auto',
          idempotencyKey: 'after-tamper'
        }),
      'commerceGate.ledger_quarantined'
    )
    h.dispose()
  })

  it('a torn tail is reported, then repaired on the next append with the bytes preserved', async () => {
    const h = await mkHarness()
    await seedSpent(h, 3, { amountMinor: 100 })
    const path = h.gate.receipts.ledgerPath
    const text = readFileSync(path, 'utf8')
    writeFileSync(path, text.slice(0, text.length - 5))

    const read = await h.gate.receipts.read(10)
    expect(read.quarantined).toBe(true)
    expect(read.breakAt).toBeNull()
    expect(read.tornCount).toBe(1)
    expect(read.receipts).toHaveLength(2)

    const recorded = await h.gate.receipts.record({
      intent: intent({ amountMinor: 250, at: h.clock.now() }),
      verdict: { kind: 'allow', reason: 'within-limits' },
      decidedAt: h.clock.now(),
      decidedBy: 'auto',
      idempotencyKey: 'after-torn'
    })
    expect(recorded.duplicate).toBe(false)
    expect((await h.gate.receipts.verify()).ok).toBe(true)
    expect((await h.gate.receipts.readVerified())).toHaveLength(3)
    // the truncated bytes were copied aside, never silently dropped
    const ledgerDir = dirname(h.gate.receipts.ledgerPath)
    expect(readdirSync(ledgerDir).some((name) => name.includes('.torn-'))).toBe(true)
    h.dispose()
  })

  it('an unparseable line quarantines reads and refuses appends', async () => {
    const h = await mkHarness()
    await seedSpent(h, 2, { amountMinor: 100 })
    const path = h.gate.receipts.ledgerPath
    writeFileSync(path, `${readFileSync(path, 'utf8')}not-json\n`)
    const read = await h.gate.receipts.read(10)
    expect(read.quarantined).toBe(true)
    expect(read.receipts).toHaveLength(2)
    await expectGateError(
      () =>
        h.gate.receipts.record({
          intent: intent({ at: h.clock.now() }),
          verdict: { kind: 'allow', reason: 'within-limits' },
          decidedAt: h.clock.now(),
          decidedBy: 'auto',
          idempotencyKey: 'after-garbage'
        }),
      'commerceGate.ledger_quarantined'
    )
    h.dispose()
  })

  it('dedupes by idempotency key: a retry returns the first receipt and appends nothing', async () => {
    const h = await mkHarness()
    const input = {
      intent: intent({ at: h.clock.now() }),
      verdict: { kind: 'allow' as const, reason: 'within-limits' },
      decidedAt: h.clock.now(),
      decidedBy: 'auto' as const,
      idempotencyKey: 'cart-42'
    }
    const first = await h.gate.receipts.record(input)
    const retry = await h.gate.receipts.record(input)
    expect(first.duplicate).toBe(false)
    expect(retry.duplicate).toBe(true)
    expect(retry.receipt.id).toBe(first.receipt.id)
    expect(await h.gate.receipts.readVerified()).toHaveLength(1)
    expect((await h.gate.receipts.findByIdempotencyKey('cart-42'))?.id).toBe(first.receipt.id)
    await expectGateError(() => h.gate.receipts.findByIdempotencyKey('   '), 'commerceGate.idempotency_key_invalid')
    h.dispose()
  })

  it('normalizes the recorded intent (host, currency) and keeps the amount exact', async () => {
    const h = await mkHarness()
    const { receipt } = await h.gate.receipts.record({
      intent: intent({ merchantHost: 'WWW.Shop.Example.COM.', currency: ' usd ', amountMinor: 1_234, at: h.clock.now() }),
      verdict: { kind: 'allow', reason: 'within-limits' },
      decidedAt: h.clock.now(),
      decidedBy: 'auto',
      idempotencyKey: 'normalize-me'
    })
    expect(receipt.payload.intent.merchantHost).toBe('shop.example.com')
    expect(receipt.payload.intent.currency).toBe('USD')
    expect(receipt.payload.intent.amountMinor).toBe(1_234)
    h.dispose()
  })

  it('replays the verified prefix into spend cuts, never summing across currencies', async () => {
    const h = await mkHarness()
    await seedSpent(h, 2, { amountMinor: 100, category: 'groceries' })
    await seedSpent(h, 1, { amountMinor: 500, currency: 'EUR', host: 'other.example.com' })
    await seedSpent(h, 1, { amountMinor: 900, verdictKind: 'deny' })
    const replay = await h.gate.receipts.replay()
    expect(replay.receipts).toHaveLength(4)
    expect(replay.spentCount).toBe(3)
    expect(replay.spentByCurrency.get('USD')).toBe(200)
    expect(replay.spentByCurrency.get('EUR')).toBe(500)
    expect(replay.spentByHost.get('shop.example.com')).toBe(200)
    expect(replay.spentByHost.get('other.example.com')).toBe(500)
    expect(replay.spentByCategory.get('groceries')).toBe(200)
    expect(replay.byIdempotencyKey.size).toBe(4)
    expect(replay.quarantined).toBe(false)
    h.dispose()
  })

  it('records an approval receipt with its approval id', async () => {
    const h = await mkHarness()
    const { receipt } = await h.gate.receipts.record({
      intent: intent({ at: h.clock.now() }),
      verdict: { kind: 'allow', reason: 'approval-granted' },
      decidedAt: h.clock.now(),
      decidedBy: 'approval',
      idempotencyKey: 'approval:approval_0001',
      approvalId: 'approval_0001',
      steps: [{ stepId: 'approval_required', outcome: 'pass', reason: 'approval-granted', at: h.clock.now() }]
    })
    expect(receipt.payload.approvalId).toBe('approval_0001')
    expect(receipt.payload.decidedBy).toBe('approval')
    expect(receipt.payload.steps).toHaveLength(1)
    h.dispose()
  })

  it('refuses malformed receipt input typed', async () => {
    const h = await mkHarness()
    const base = {
      intent: intent({ at: h.clock.now() }),
      verdict: { kind: 'allow' as const, reason: 'within-limits' },
      decidedAt: h.clock.now(),
      decidedBy: 'auto' as const,
      idempotencyKey: 'k'
    }
    await expectGateError(
      () => h.gate.receipts.record({ ...base, idempotencyKey: '  ' }),
      'commerceGate.idempotency_key_invalid'
    )
    await expectGateError(
      () => h.gate.receipts.record({ ...base, verdict: { kind: 'nope' } as never }),
      'commerceGate.receipt_invalid'
    )
    await expectGateError(
      () => h.gate.receipts.record({ ...base, decidedAt: -1 }),
      'commerceGate.receipt_invalid'
    )
    await expectGateError(
      () => h.gate.receipts.record({ ...base, steps: [{ stepId: '', outcome: 'pass', reason: 'x', at: 0 }] }),
      'commerceGate.receipt_invalid'
    )
    h.dispose()
  })

  it('a fresh instance continues the chain from the file alone', async () => {
    const h = await mkHarness()
    await seedSpent(h, 2, { amountMinor: 100 })
    const h2 = await h.reopen()
    const recorded = await h2.gate.receipts.record({
      intent: intent({ amountMinor: 250, at: h2.clock.now() }),
      verdict: { kind: 'allow', reason: 'within-limits' },
      decidedAt: h2.clock.now(),
      decidedBy: 'auto',
      idempotencyKey: 'restart-1'
    })
    expect(recorded.duplicate).toBe(false)
    const status = await h2.gate.receipts.verify()
    expect(status.ok).toBe(true)
    expect(status.records).toBe(3)
    h.dispose()
  })

  it('publishes a receipt event per append and forwards terminal receipts to the audit port', async () => {
    const audit = collectingAudit()
    const h = await mkHarness({ audit })
    await seedSpent(h, 1, { amountMinor: 400 })
    const receiptEvents = h.events.events.filter((event) => event.kind === 'commerce.receipt')
    expect(receiptEvents).toHaveLength(1)
    expect(receiptEvents[0]!.payload).toMatchObject({ verdictKind: 'allow', decidedBy: 'auto', amountMinor: 400 })
    expect(audit.entries).toHaveLength(1)
    expect(audit.entries[0]!.action).toBe('commerce.receipt')
    expect(audit.entries[0]!.outcome).toBe('allowed')
    h.dispose()
  })
})
