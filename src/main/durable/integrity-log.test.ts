/**
 * SelfImpulse — behavioral tests for `@main/durable/integrity-log`.
 *
 * The integrity log is the tamper-evidence layer, so the tests attack it:
 * flipped payload bits, deleted entries, truncated tails, forged anchors.
 * Every attack must be either a detectable torn tail (crash artifact,
 * repaired) or a reported chain failure (evidence preserved) — never a
 * silently valid chain.
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isSelfImpulseError } from '@shared/sovereign'
import { IntegrityLog } from './integrity-log'

let dir: string
const logId = 'audit'

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'si-ilog-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

const payload = (text: string): Uint8Array => new TextEncoder().encode(text)

async function openLog(options: { anchorKey?: Uint8Array; fsyncEvery?: number } = {}): Promise<IntegrityLog> {
  return IntegrityLog.open({ dir, name: logId, ...options })
}

function activePath(): string {
  return join(dir, `${logId}-000001.jsonl`)
}

describe('IntegrityLog', () => {
  it('appends a hash chain and verifies it', async () => {
    const log = await openLog()
    const first = await log.append('tool', payload('one'))
    const second = await log.append('tool', payload('two'))
    expect(first.seq).toBe(1)
    expect(second.seq).toBe(2)
    expect(second.chainHash).not.toBe(first.chainHash)
    expect(log.lastSeq).toBe(2)
    expect(log.chainRoot).toBe(second.chainHash)
    const verify = await log.verifyChain()
    expect(verify).toMatchObject({ valid: true, checked: 2 })
    await log.close()
  })

  it('continues the chain across reopen', async () => {
    const log = await openLog()
    await log.append('a', payload('x'))
    await log.append('b', payload('y'))
    const root = log.chainRoot
    await log.close()

    const reborn = await openLog()
    expect(reborn.lastSeq).toBe(2)
    expect(reborn.chainRoot).toBe(root)
    const next = await reborn.append('c', payload('z'))
    expect(next.seq).toBe(3)
    expect((await reborn.verifyChain()).valid).toBe(true)
    await reborn.close()
  })

  it('appends canonical JSON payloads', async () => {
    const log = await openLog()
    await log.appendJson('decision', { b: 2, a: 1 })
    const raw = await readFile(activePath(), 'utf8')
    const entryLine = raw.trim().split('\n')[1]
    const entry = JSON.parse(entryLine) as { p: string }
    expect(Buffer.from(entry.p, 'base64').toString('utf8')).toBe('{"a":1,"b":2}')
    await log.close()
  })

  it('detects a flipped payload bit as a chain mismatch (evidence preserved)', async () => {
    const log = await openLog()
    await log.append('a', payload('one'))
    await log.append('b', payload('two'))
    await log.append('c', payload('three'))
    await log.close()
    const raw = await readFile(activePath(), 'utf8')
    const lines = raw.split('\n')
    const record = JSON.parse(lines[2]) as { p: string }
    const bytes = Buffer.from(record.p, 'base64')
    bytes[0] ^= 0xff
    record.p = bytes.toString('base64')
    lines[2] = JSON.stringify(record)
    await writeFile(activePath(), lines.join('\n'))

    const reborn = await openLog()
    const report = await reborn.openReport()
    expect(report.tamperSuspected).toBe(true)
    const verify = await reborn.verifyChain()
    expect(verify.valid).toBe(false)
    expect(verify.firstBadSeq).toBe(2)
    // The tampered file was NOT truncated: the evidence is still there.
    expect((await readFile(activePath(), 'utf8')).length).toBeGreaterThan(0)
    await reborn.close()
  })

  it('detects a deleted entry as a broken chain', async () => {
    const log = await openLog()
    for (let i = 0; i < 4; i++) await log.append('e', payload(`p${i}`))
    await log.close()
    const lines = (await readFile(activePath(), 'utf8')).split('\n')
    // Drop entry seq 2 (lines[2]) but keep the rest.
    lines.splice(2, 1)
    await writeFile(activePath(), lines.join('\n'))

    const reborn = await openLog()
    expect((await reborn.openReport()).tamperSuspected).toBe(true)
    expect((await reborn.verifyChain()).valid).toBe(false)
    await reborn.close()
  })

  it('repairs a partial trailing record (torn tail) and keeps the good chain', async () => {
    const log = await openLog()
    await log.append('a', payload('one'))
    await log.append('b', payload('two'))
    const goodLength = (await readFile(activePath(), 'utf8')).length
    await log.close()
    const handle = await readFile(activePath(), 'utf8')
    await writeFile(activePath(), handle + '{"seq":3,"at":0,"kind":"c')
    const reborn = await openLog()
    const report = await reborn.openReport()
    expect(report.tornTail).toBe(true)
    expect(report.repairedBytes).toBeGreaterThan(0)
    expect((await readFile(activePath(), 'utf8')).length).toBe(goodLength)
    expect((await reborn.verifyChain()).valid).toBe(true)
    // Appends continue cleanly after the repair.
    expect((await reborn.append('c', payload('three'))).seq).toBe(3)
    await reborn.close()
  })

  it('anchors ranges with an HMAC and verifies them', async () => {
    const key = new Uint8Array(32).fill(7)
    const log = await openLog({ anchorKey: key })
    await log.append('a', payload('one'))
    await log.append('b', payload('two'))
    const anchor = await log.anchor()
    expect(anchor).toMatchObject({ fromSeq: 1, toSeq: 2 })
    expect((await log.verifyAnchors()).valid).toBe(true)
    await log.append('c', payload('three'))
    expect(await log.anchor()).toMatchObject({ fromSeq: 3, toSeq: 3 })
    expect((await log.verifyAnchors()).count).toBe(2)
    await log.close()

    // A forged anchor tag fails verification.
    const anchorsPath = join(dir, `${logId}-anchors.jsonl`)
    const lines = (await readFile(anchorsPath, 'utf8')).split('\n')
    const forged = JSON.parse(lines[1]) as { tag: string }
    forged.tag = forged.tag.replace(/^./, (c) => (c === '0' ? '1' : '0'))
    lines[1] = JSON.stringify(forged)
    await writeFile(anchorsPath, lines.join('\n'))
    const reborn = await openLog({ anchorKey: key })
    const result = await reborn.verifyAnchors()
    expect(result.valid).toBe(false)
    expect(result.firstBadIndex).toBe(0)
    await reborn.close()
  })

  it('refuses to anchor without a key', async () => {
    const log = await openLog()
    await log.append('a', payload('one'))
    await expect(log.anchor()).rejects.toSatisfy(isSelfImpulseError)
    await log.close()
  })

  it('compacts into a snapshot and keeps the whole chain verifiable', async () => {
    const log = await openLog()
    for (let i = 0; i < 5; i++) await log.append('e', payload(`p${i}`))
    const info = await log.compact()
    expect(info.verified).toBe(true)
    expect(info.newGeneration).toBe(2)
    expect((await log.verifyChain()).valid).toBe(true)
    // The active generation continues the chain from the carried root.
    const next = await log.append('f', payload('after'))
    expect(next.seq).toBe(6)
    await log.close()

    const reborn = await openLog()
    expect(reborn.lastSeq).toBe(6)
    expect((await reborn.verifyChain(1, 6)).valid).toBe(true)
    await reborn.close()
  })

  it('rejects malformed kinds and payloads at the boundary', async () => {
    const log = await openLog()
    await expect(log.append('', payload('x'))).rejects.toSatisfy(isSelfImpulseError)
    await expect(log.append('k'.repeat(65), payload('x'))).rejects.toSatisfy(isSelfImpulseError)
    await expect(log.append('k', 'not-bytes' as unknown as Uint8Array)).rejects.toSatisfy(isSelfImpulseError)
    await log.close()
    await expect(log.append('k', payload('x'))).rejects.toSatisfy(isSelfImpulseError)
  })
})
