import { beforeAll, describe, expect, it } from 'vitest'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { InMemoryAuditKeys, TamperLog } from './tamper'

const DIR = join('.tmp-test', 'tamper', String(Date.now()))
let log: TamperLog

beforeAll(async () => {
  await rm(DIR, { recursive: true, force: true })
  await mkdir(DIR, { recursive: true })
  log = new TamperLog({ dir: DIR, stream: 'audit/test', keys: new InMemoryAuditKeys(), sealEvery: 8 })
  await log.load()
})

describe('TamperLog', () => {
  it('appends and reloads with a clean verification', async () => {
    for (let i = 1; i <= 6; i++) {
      await log.append({ index: i, note: `entry ${i}` })
    }
    const fresh = new TamperLog({ dir: DIR, stream: 'audit/test', keys: new InMemoryAuditKeys() })
    const report = await fresh.load()
    expect(report.ok).toBe(true)
    expect(report.entries).toBe(6)
    expect(fresh.entries()[0]!.body).toEqual({ index: 1, note: 'entry 1' })
  })

  it('detects an edited entry', async () => {
    await log.append({ index: 99, note: 'sensitive' })
    const path = join(DIR, 'audit__test.jsonl')
    const raw = await readFile(path, 'utf-8')
    const lines = raw.trim().split('\n')
    const tampered = JSON.parse(lines[1]!) as { body: string; mac: string }
    tampered.mac = 'f'.repeat(64)
    lines[1] = JSON.stringify(tampered)
    await writeFile(path, lines.join('\n') + '\n')
    const fresh = new TamperLog({ dir: DIR, stream: 'audit/test', keys: new InMemoryAuditKeys() })
    const report = await fresh.load()
    expect(report.ok).toBe(false)
    expect(report.findings.some((f) => f.kind === 'mac-mismatch')).toBe(true)
  })

  it('detects truncation via the anchor head', async () => {
    const sealed = new TamperLog({ dir: join(DIR, 'b'), stream: 'audit/trunc', keys: new InMemoryAuditKeys(), sealEvery: 8 })
    await sealed.load()
    for (let i = 0; i < 5; i++) {
      await sealed.append({ i })
    }
    await sealed.seal()
    const path = join(DIR, 'b', 'audit__trunc.jsonl')
    const raw = await readFile(path, 'utf-8')
    const lines = raw.trim().split('\n').slice(0, 3)
    await writeFile(path, lines.join('\n') + '\n')
    const fresh = new TamperLog({ dir: join(DIR, 'b'), stream: 'audit/trunc', keys: new InMemoryAuditKeys() })
    const report = await fresh.load()
    expect(report.ok).toBe(false)
    expect(report.findings.some((f) => f.kind === 'truncated')).toBe(true)
  })

  it('detects an anchor head lowered to hide a truncation', async () => {
    const keys = new InMemoryAuditKeys()
    const dir = join(DIR, 'd')
    const log = new TamperLog({ dir, stream: 'audit/anchor', keys, sealEvery: 8 })
    await log.load()
    for (let i = 0; i < 5; i++) await log.append({ i })
    await log.seal()
    const anchorPath = join(dir, 'audit__anchor.anchor.json')
    const anchor = JSON.parse(await readFile(anchorPath, 'utf-8')) as { headSeq: number }
    anchor.headSeq = 3 // attacker lowers the truncation floor; the seal still covers 5
    await writeFile(anchorPath, JSON.stringify(anchor))
    const fresh = new TamperLog({ dir, stream: 'audit/anchor', keys })
    const report = await fresh.load()
    expect(report.ok).toBe(false)
    expect(report.findings.some((f) => f.kind === 'bad-seal' && /anchor head/.test(f.detail))).toBe(true)
  })

  it('detects deleted middle seals (non-contiguous segments)', async () => {
    const keys = new InMemoryAuditKeys()
    const dir = join(DIR, 'e')
    const log = new TamperLog({ dir, stream: 'audit/seals', keys, sealEvery: 8 })
    await log.load()
    for (let i = 0; i < 9; i++) await log.append({ i }) // auto seal at 8
    await log.seal() // second seal covers 9
    const anchorPath = join(dir, 'audit__seals.anchor.json')
    const anchor = JSON.parse(await readFile(anchorPath, 'utf-8')) as { seals: unknown[] }
    anchor.seals = anchor.seals.slice(1) // drop the first segment, keep the signed tail
    await writeFile(anchorPath, JSON.stringify(anchor))
    const fresh = new TamperLog({ dir, stream: 'audit/seals', keys })
    const report = await fresh.load()
    expect(report.ok).toBe(false)
    expect(report.findings.some((f) => f.kind === 'bad-seal' && /not contiguous/.test(f.detail))).toBe(true)
  })
})
