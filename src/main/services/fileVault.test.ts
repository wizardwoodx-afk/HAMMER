/**
 * File Vault contract: magic sniffing, threat heuristics, upload policy,
 * streaming record seal/open (tamper, truncation, swapped ids, key rotation),
 * sealed folder manifests with traversal defense and rollback, the consent-
 * gated quarantine, and the facade pipeline over a real temp directory.
 */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync, symlinkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SCAN_POLICY,
  FileVault,
  FileVaultError,
  QuarantineStore,
  TEST_SIGNATURE_PREFIX,
  UploadPolicyEngine,
  assertSafeRelPath,
  checkExtensionMismatch,
  nodeFileVaultIo,
  openRecord,
  reencryptRecord,
  rotateRecordKeySlot,
  scanUpload,
  scanZipMembers,
  sealManifest,
  sealRecord,
  sealTree,
  sniffType,
  summarizeVerdict,
  unsealTree,
  type FileVaultEnv,
  type FileVaultRandom,
  type ScanVerdict,
  type TreeManifest
} from './fileVault'

// ---------------------------------------------------------------------------
// Deterministic ports + fixtures
// ---------------------------------------------------------------------------

function testClock(start = 1_750_000_000_000): { now(): number; advance(ms: number): void } {
  let t = start
  return {
    now: () => t,
    advance: (ms) => {
      t += ms
    }
  }
}

function seededRandom(seed = 1): FileVaultRandom {
  let state = seed >>> 0
  return {
    bytes(length) {
      const out = new Uint8Array(length)
      for (let i = 0; i < length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0
        out[i] = state >>> 24
      }
      return out
    }
  }
}

function testEnv(clock = testClock(), seed = 5): FileVaultEnv {
  return { clock, random: seededRandom(seed) }
}

function vaultKey(seed = 7): Uint8Array {
  return seededRandom(seed).bytes(32)
}

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'si-filevault-'))
}

const EICAR = `${TEST_SIGNATURE_PREFIX}-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*`

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

/** One zip local-header entry (enough for the bounded member walk). */
function zipEntry(name: string, data: Uint8Array): Uint8Array {
  const nameBytes = ascii(name)
  const header = new Uint8Array(30 + nameBytes.length + data.length)
  header.set([0x50, 0x4b, 0x03, 0x04], 0)
  header[4] = 20
  header[5] = 0
  const view = new DataView(header.buffer)
  view.setUint32(18, data.length, true) // compressed size
  view.setUint32(22, data.length, true) // uncompressed size
  view.setUint16(26, nameBytes.length, true)
  view.setUint16(28, 0, true)
  header.set(nameBytes, 30)
  header.set(data, 30 + nameBytes.length)
  return header
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

// ---------------------------------------------------------------------------
// Sniffing
// ---------------------------------------------------------------------------

describe('magic-byte sniffing', () => {
  it('identifies common types from content alone', () => {
    expect(sniffType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))).toMatchObject({ mime: 'image/png', category: 'image', confidence: 1 })
    expect(sniffType(ascii('%PDF-1.7'))).toMatchObject({ mime: 'application/pdf', category: 'document' })
    expect(sniffType(ascii('<?xml version="1.0"?><svg></svg>'))).toMatchObject({ ext: 'svg', category: 'image' })
    expect(sniffType(ascii('hello plain world'))).toMatchObject({ mime: 'text/plain', category: 'text' })
    expect(sniffType(new Uint8Array(0))).toMatchObject({ mime: 'application/octet-stream', matched: [] })
  })

  it('refines containers into their families', () => {
    expect(sniffType(zipEntry('word/document.xml', ascii('x')))).toMatchObject({ ext: 'docx', category: 'document' })
    expect(sniffType(zipEntry('META-INF/MANIFEST.MF', ascii('x')))).toMatchObject({ ext: 'jar', category: 'executable' })
    expect(sniffType(zipEntry('plain.txt', ascii('x')))).toMatchObject({ ext: 'zip', category: 'archive' })
    const mp4 = new Uint8Array(16)
    mp4.set(ascii('ftypqt  '), 4)
    expect(sniffType(mp4)).toMatchObject({ ext: 'mov', category: 'video' })
  })

  it('detects executables and confirms a real PE header', () => {
    const plainMz = concatBytes(Uint8Array.of(0x4d, 0x5a), new Uint8Array(80))
    expect(sniffType(plainMz)).toMatchObject({ category: 'executable', confidence: 0.9 })
    const pe = concatBytes(Uint8Array.of(0x4d, 0x5a), new Uint8Array(58), Uint8Array.of(0x40, 0, 0, 0), ascii('PE\u0000\u0000'))
    expect(sniffType(pe)).toMatchObject({ category: 'executable', confidence: 1 })
    expect(sniffType(Uint8Array.of(0x7f, 0x45, 0x4c, 0x46, 2, 1, 1))).toMatchObject({ category: 'executable' })
  })

  it('flags declared-extension contradictions', () => {
    const exe = sniffType(Uint8Array.of(0x4d, 0x5a, 0, 0))
    const mismatch = checkExtensionMismatch('holiday.png', exe)
    expect(mismatch.mismatch).toBe(true)
    expect(mismatch.declaredExt).toBe('png')
    expect(mismatch.reason).toMatch(/declared \.png/)
    expect(checkExtensionMismatch('holiday.exe', exe).mismatch).toBe(false)
    expect(checkExtensionMismatch('no-extension', exe).mismatch).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Threat heuristics
// ---------------------------------------------------------------------------

describe('upload threat heuristics', () => {
  it('rejects the canonical test signature', () => {
    const verdict = scanUpload(ascii(EICAR))
    expect(verdict.severity).toBe(100)
    expect(verdict.action).toBe('reject')
    expect(verdict.findings.map((f) => f.rule)).toContain('test-signature')
  })

  it('flags macro-carrying office archives', () => {
    const zip = zipEntry('word/vbaProject.bin', ascii('macro'))
    const verdict = scanUpload(zip, { declaredName: 'report.docx' })
    expect(verdict.findings.map((f) => f.rule)).toContain('macro-ooxml')
    expect(verdict.action).toBe('reject')
    expect(scanZipMembers(zip).sawMacroProject).toBe(true)
  })

  it('rejects PDF active content', () => {
    const verdict = scanUpload(ascii('%PDF-1.4\n/OpenAction 1 0 R\n/JavaScript alert(1)'), { declaredName: 'x.pdf' })
    const rules = verdict.findings.map((f) => f.rule)
    expect(rules).toContain('pdf-javascript')
    expect(rules).toContain('pdf-openaction')
    expect(verdict.action).toBe('reject')
  })

  it('warns about script-smuggling HTML but quarantines with event handlers', () => {
    const scriptOnly = scanUpload(ascii('<html><script>go()</script></html>'), { declaredName: 'page.html' })
    expect(scriptOnly.action).toBe('warn')
    const withEvent = scanUpload(ascii('<html><script>go()</script><body onclick="x"></html>'), { declaredName: 'page.html' })
    expect(withEvent.action).toBe('quarantine')
    expect(withEvent.findings.map((f) => f.rule)).toContain('html-event')
  })

  it('flags an executable in disguise and archives with executable members', () => {
    const exe = scanUpload(concatBytes(Uint8Array.of(0x4d, 0x5a), new Uint8Array(64)), { declaredName: 'cat.jpg' })
    expect(exe.findings.map((f) => f.rule)).toContain('exec-disguise')
    const archive = scanUpload(zipEntry('payload.ps1', ascii('x')), { declaredName: 'data.zip' })
    expect(archive.findings.map((f) => f.rule)).toContain('archive-exec')
  })

  it('honors per-rule forced actions over thresholds', () => {
    const verdict = scanUpload(ascii(EICAR), {}, { ...DEFAULT_SCAN_POLICY, actionOverrides: { 'test-signature': 'quarantine' } })
    expect(verdict.severity).toBe(100)
    expect(verdict.action).toBe('quarantine')
  })

  it('allows clean content and summarizes verdicts', () => {
    const verdict = scanUpload(ascii('a perfectly ordinary note'))
    expect(verdict.action).toBe('allow')
    expect(verdict.severity).toBe(0)
    expect(summarizeVerdict(verdict)).toEqual({ severity: 0, action: 'allow', rules: [] })
  })

  it('never throws on hostile input', () => {
    const verdict = scanUpload(Uint8Array.of(0xff, 0x00, 0x13, 0x37))
    expect(['allow', 'warn', 'quarantine', 'reject']).toContain(verdict.action)
  })
})

// ---------------------------------------------------------------------------
// Upload policy
// ---------------------------------------------------------------------------

describe('upload policy engine', () => {
  it('rejects blocked extensions purely from the filename', () => {
    const engine = new UploadPolicyEngine()
    expect(engine.checkExtension('dropper.exe')).toMatchObject({ ok: false, blockedExtension: '.exe' })
    expect(engine.checkExtension('notes.txt').ok).toBe(true)
    const decision = engine.enforceUpload({ name: 'dropper.exe', size: 1 })
    expect(decision).toMatchObject({ ok: false, reason: 'blocked-extension' })
  })

  it('enforces size, chunk and vault-size budgets', () => {
    const engine = new UploadPolicyEngine({ maxFileSize: 1000, maxChunksPerRecord: 4, chunkSize: 1024, maxTotalVaultSize: 5000 })
    expect(engine.checkFile({ name: 'a.bin', size: 1001 })).toMatchObject({ ok: false, reason: 'file-too-large' })
    const chunkEngine = new UploadPolicyEngine({ maxFileSize: 10_000, maxChunksPerRecord: 4, chunkSize: 1024, maxTotalVaultSize: 5000 })
    expect(chunkEngine.checkFile({ name: 'a.bin', size: 5000 })).toMatchObject({ ok: false, reason: 'chunk-budget-exceeded' })
    engine.recordSealed(4500)
    expect(engine.checkFile({ name: 'a.bin', size: 600 })).toMatchObject({ ok: false, reason: 'vault-size-exceeded' })
    engine.recordRemoved(4500)
    expect(engine.checkFile({ name: 'a.bin', size: 600 }).ok).toBe(true)
  })

  it('enforces the category allowlist on the sniffed content', () => {
    const engine = new UploadPolicyEngine({ allowedMimeCategories: ['image'] })
    const sniffed = sniffType(ascii('%PDF-1.4'))
    expect(engine.checkFile({ name: 'a.pdf', size: 10, sniffed })).toMatchObject({ ok: false, reason: 'category-not-allowed' })
    expect(engine.checkFile({ name: 'a.png', size: 10, sniffed: sniffType(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) }).ok).toBe(true)
  })

  it('slides a deterministic rate window', () => {
    const clock = testClock()
    const engine = new UploadPolicyEngine({ rate: { limit: 2, windowMs: 1000 } }, () => clock.now())
    expect(engine.enforceUpload({ name: 'a.txt', size: 1 }).ok).toBe(true)
    expect(engine.enforceUpload({ name: 'b.txt', size: 1 }).ok).toBe(true)
    const third = engine.enforceUpload({ name: 'c.txt', size: 1 })
    expect(third).toMatchObject({ ok: false, reason: 'rate-limited' })
    if (!third.ok) expect(third.retryAfterMs).toBe(1000)
    clock.advance(1000)
    expect(engine.enforceUpload({ name: 'c.txt', size: 1 }).ok).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Record sealing
// ---------------------------------------------------------------------------

describe('sealed records', () => {
  const recordId = 'rec-0123456789ab'

  it('round-trips bytes and hides the metadata on the wire', () => {
    const key = vaultKey()
    const plaintext = ascii('the launch codes are in the drawer')
    const sealed = sealRecord({
      plaintext,
      recordId,
      vaultKey: key,
      meta: { originalName: 'very-secret-name.txt', mimeType: 'text/plain' },
      env: testEnv()
    })
    expect(Buffer.from(sealed.wire).includes(Buffer.from('very-secret-name'))).toBe(false)
    const opened = openRecord(key, recordId, sealed.wire)
    expect(Buffer.from(opened.plaintext).toString()).toBe('the launch codes are in the drawer')
    expect(opened.meta.originalName).toBe('very-secret-name.txt')
    expect(opened.meta.sha256).toBe(sealed.sha256)
    expect(opened.totals.bytesProcessed).toBe(plaintext.length)
  })

  it('fails closed on tampering, truncation, wrong key and swapped ids', () => {
    const key = vaultKey()
    const sealed = sealRecord({ plaintext: ascii('payload'), recordId, vaultKey: key, meta: { originalName: 'a.txt' }, env: testEnv() })
    const tampered = sealed.wire.slice()
    tampered[tampered.length - 1] ^= 0xff
    expect(() => openRecord(key, recordId, tampered)).toThrow(FileVaultError)
    expect(() => openRecord(key, recordId, sealed.wire.subarray(0, sealed.wire.length - 3))).toThrow(FileVaultError)
    expect(() => openRecord(vaultKey(99), recordId, sealed.wire)).toThrow(/record key slot failed/)
    expect(() => openRecord(key, 'rec-other', sealed.wire)).toThrow(/record key slot failed|metadata failed/)
    const garbage = new Uint8Array(8)
    expect(() => openRecord(key, recordId, garbage)).toThrow(/header truncated|bad magic/)
  })

  it('rejects swapped records even under the same vault key', () => {
    const key = vaultKey()
    const a = sealRecord({ plaintext: ascii('aaa'), recordId: 'rec-a', vaultKey: key, meta: { originalName: 'a' }, env: testEnv() })
    expect(() => openRecord(key, 'rec-b', a.wire)).toThrow(FileVaultError)
  })

  it('rotates the key slot without touching payload bytes, and re-encrypts for a real rotation', () => {
    const oldKey = vaultKey(1)
    const newKey = vaultKey(2)
    const sealed = sealRecord({ plaintext: ascii('rotate me'), recordId, vaultKey: oldKey, meta: { originalName: 'a.txt' }, env: testEnv() })
    const rotated = rotateRecordKeySlot(oldKey, newKey, recordId, sealed.wire, testEnv())
    // payload bytes are unchanged
    expect(Buffer.from(rotated.subarray(rotated.length - 8)).equals(Buffer.from(sealed.wire.subarray(sealed.wire.length - 8)))).toBe(true)
    expect(() => openRecord(oldKey, recordId, rotated)).toThrow(FileVaultError)
    expect(Buffer.from(openRecord(newKey, recordId, rotated).plaintext).toString()).toBe('rotate me')
    const fresh = reencryptRecord(newKey, recordId, rotated, { env: testEnv() })
    expect(Buffer.from(fresh.wire).equals(Buffer.from(rotated))).toBe(false)
    expect(Buffer.from(openRecord(newKey, recordId, fresh.wire).plaintext).toString()).toBe('rotate me')
  })

  it('supports multi-chunk payloads with chunk-sized frames', () => {
    const key = vaultKey()
    const plaintext = new Uint8Array(10_000)
    for (let i = 0; i < plaintext.length; i++) plaintext[i] = i & 0xff
    const sealed = sealRecord({ plaintext, recordId, vaultKey: key, meta: { originalName: 'big.bin' }, chunkSize: 1024, env: testEnv() })
    expect(sealed.chunkCount).toBe(10)
    const opened = openRecord(key, recordId, sealed.wire)
    expect(opened.plaintext).toEqual(plaintext)
    // dropping the last chunk breaks the authenticated final frame
    expect(() => openRecord(key, recordId, sealed.wire.subarray(0, sealed.wire.length - 20))).toThrow(FileVaultError)
  })
})

// ---------------------------------------------------------------------------
// Trees
// ---------------------------------------------------------------------------

describe('sealed folder trees', () => {
  function buildSource(root: string): string {
    const source = join(root, 'photos')
    mkdirSync(join(source, 'nested', 'deeper'), { recursive: true })
    mkdirSync(join(source, 'empty-dir'), { recursive: true })
    writeFileSync(join(source, 'top.txt'), 'top level')
    writeFileSync(join(source, 'nested', 'inner.txt'), 'inner file')
    writeFileSync(join(source, 'nested', 'deeper', 'deep.bin'), Buffer.from([0, 1, 2, 3, 4]))
    return source
  }

  it('seals a folder into flat records and reconstructs the exact tree', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const env = testEnv()
    const key = vaultKey()
    const source = buildSource(root)
    const recordsDir = join(root, 'records')
    const manifestsDir = join(root, 'manifests')
    const sealed = await sealTree(key, io, source, recordsDir, manifestsDir, {
      recordId: 'tree-1',
      chunkSize: 1024,
      env
    })
    expect(sealed.fileCount).toBe(3)
    expect(sealed.emptyDirs).toEqual(['empty-dir'])
    // flat names only: no path structure on disk
    const recordNames = readdirSync(recordsDir)
    expect(recordNames.every((name) => /^[0-9a-f-]{36}\.sifv$/.test(name))).toBe(true)
    // manifest bytes leak nothing
    const manifestBytes = readFileSync(join(manifestsDir, 'tree-1.sifm'))
    expect(manifestBytes.includes(Buffer.from('top.txt'))).toBe(false)

    const dest = join(root, 'restored')
    const result = await unsealTree(key, 'tree-1', dest, { recordsDir, manifestDir: manifestsDir, io })
    expect(result.fileCount).toBe(3)
    expect(readFileSync(join(dest, 'top.txt'), 'utf8')).toBe('top level')
    expect(readFileSync(join(dest, 'nested', 'inner.txt'), 'utf8')).toBe('inner file')
    expect(readFileSync(join(dest, 'nested', 'deeper', 'deep.bin'))).toEqual(Buffer.from([0, 1, 2, 3, 4]))
    expect(existsSync(join(dest, 'empty-dir'))).toBe(true)
  })

  it('rejects a tampered manifest and a tampered member with rollback', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const env = testEnv()
    const key = vaultKey()
    const source = buildSource(root)
    const recordsDir = join(root, 'records')
    const manifestsDir = join(root, 'manifests')
    const sealed = await sealTree(key, io, source, recordsDir, manifestsDir, { recordId: 'tree-2', chunkSize: 1024, env })

    const manifestPath = join(manifestsDir, 'tree-2.sifm')
    const manifestBytes = readFileSync(manifestPath)
    manifestBytes[manifestBytes.length - 1] ^= 0xff
    writeFileSync(manifestPath, manifestBytes)
    await expect(unsealTree(key, 'tree-2', join(root, 'restored-a'), { recordsDir, manifestDir: manifestsDir, io })).rejects.toThrow(/manifest authentication failed/)

    // restore a good manifest, then tamper the SECOND member record
    writeFileSync(manifestPath, sealManifest(key, {
      version: 1,
      recordId: 'tree-2',
      rootName: 'photos',
      createdAt: new Date(env.clock.now()).toISOString(),
      entries: sealed.entries,
      emptyDirs: sealed.emptyDirs
    }, env))
    const member = sealed.entries[1]!
    const memberPath = join(recordsDir, member.recordId + '.sifv')
    const memberBytes = readFileSync(memberPath)
    memberBytes[memberBytes.length - 1] ^= 0xff
    writeFileSync(memberPath, memberBytes)
    const destination = join(root, 'restored-b')
    await expect(unsealTree(key, 'tree-2', destination, { recordsDir, manifestDir: manifestsDir, io })).rejects.toThrow(FileVaultError)
    // the first member was written then rolled back
    expect(existsSync(join(destination, sealed.entries[0]!.relPath))).toBe(false)
  })

  it('rejects traversal paths in a hostile manifest before writing anything', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const env = testEnv()
    const key = vaultKey()
    const manifestsDir = join(root, 'manifests')
    const recordsDir = join(root, 'records')
    const hostile: TreeManifest = {
      version: 1,
      recordId: 'tree-evil',
      rootName: 'evil',
      createdAt: new Date(env.clock.now()).toISOString(),
      entries: [{ relPath: '../escape.txt', size: 1, sha256: '0'.repeat(64), recordId: 'rec-x' }],
      emptyDirs: []
    }
    mkdirSync(manifestsDir, { recursive: true })
    writeFileSync(join(manifestsDir, 'tree-evil.sifm'), sealManifest(key, hostile, env))
    const destination = join(root, 'dest')
    await expect(unsealTree(key, 'tree-evil', destination, { recordsDir, manifestDir: manifestsDir, io })).rejects.toThrow(/traversal defense|path-escape/)
    expect(existsSync(join(root, 'escape.txt'))).toBe(false)
    expect(() => assertSafeRelPath('../x')).toThrow(FileVaultError)
    expect(() => assertSafeRelPath('a/../../x')).toThrow(FileVaultError)
    expect(() => assertSafeRelPath('C:/x')).toThrow(FileVaultError)
    expect(() => assertSafeRelPath('ok/nested/file.txt')).not.toThrow()
  })

  it('skips symbolic links instead of following them', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const env = testEnv()
    const key = vaultKey()
    const source = join(root, 'linked')
    mkdirSync(source, { recursive: true })
    writeFileSync(join(source, 'real.txt'), 'real')
    try {
      symlinkSync(join(source, 'real.txt'), join(source, 'link.txt'))
    } catch {
      return // Windows without developer mode cannot create symlinks
    }
    const sealed = await sealTree(key, io, source, join(root, 'records'), join(root, 'manifests'), { recordId: 'tree-3', env })
    expect(sealed.fileCount).toBe(1)
    expect(sealed.symlinksSkipped).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Quarantine
// ---------------------------------------------------------------------------

describe('consent-gated quarantine', () => {
  const verdict: ScanVerdict = {
    severity: 60,
    action: 'quarantine',
    findings: [{ rule: 'html-script', category: 'html-active-content', weight: 25, evidence: 'x' }]
  }

  it('stores payloads under opaque names with a sealed index', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const env = testEnv()
    const store = new QuarantineStore({ dir: join(root, 'q'), vaultKey: vaultKey(), io, env })
    const source = join(root, 'suspicious.html')
    writeFileSync(source, '<html><script>x</script>')
    const entry = await store.quarantineFile(source, 'suspicious.html', summarizeVerdict(verdict))
    expect(existsSync(source)).toBe(false)
    const listed = await store.list()
    expect(listed.length).toBe(1)
    expect(listed[0]?.originalName).toBe('suspicious.html')
    // the stored name is opaque and the sealed index hides the original name
    const names = (await import('node:fs')).readdirSync(join(root, 'q'))
    expect(names.some((name) => name.startsWith('q-'))).toBe(true)
    expect(readFileSync(join(root, 'q', 'index.sifq')).includes(Buffer.from('suspicious.html'))).toBe(false)
    expect(entry.storedName.startsWith('q-')).toBe(true)
  })

  it('restores only with a valid, unexpired, one-time consent token', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const clock = testClock()
    const env = testEnv(clock)
    const store = new QuarantineStore({ dir: join(root, 'q'), vaultKey: vaultKey(), io, env, consentTtlMs: 1000 })
    const entry = await store.quarantineBytes(ascii('payload'), 'name.txt', summarizeVerdict(verdict))
    const dest = join(root, 'restored')
    await expect(store.restore(entry.recordId, dest, 'no-consent')).rejects.toThrow(/consent token/)
    const { token } = await store.issueRestoreConsent(entry.recordId)
    await expect(store.restore(entry.recordId, dest, 'wrong-token')).rejects.toThrow(/mismatch/)
    const second = await store.restore(entry.recordId, dest, token)
    expect(readFileSync(second.path, 'utf8')).toBe('payload')
    await expect(store.restore(entry.recordId, dest, token)).rejects.toThrow(/already restored/)

    const entry2 = await store.quarantineBytes(ascii('payload2'), 'name2.txt', summarizeVerdict(verdict))
    const consent2 = await store.issueRestoreConsent(entry2.recordId)
    clock.advance(1001)
    await expect(store.restore(entry2.recordId, dest, consent2.token)).rejects.toThrow(/unexpired consent token/)
  })

  it('purges entries before a retention horizon and keeps undeletable ones tracked', async () => {
    const root = tempRoot()
    const io = nodeFileVaultIo()
    const clock = testClock()
    const env = testEnv(clock)
    const store = new QuarantineStore({ dir: join(root, 'q'), vaultKey: vaultKey(), io, env })
    await store.quarantineBytes(ascii('one'), 'one.txt', summarizeVerdict(verdict))
    clock.advance(5000)
    await store.quarantineBytes(ascii('two'), 'two.txt', summarizeVerdict(verdict))
    const purged = await store.purge(new Date(clock.now()))
    expect(purged.length).toBe(1)
    expect((await store.list()).length).toBe(1)
  })
})

// ---------------------------------------------------------------------------
// Facade
// ---------------------------------------------------------------------------

describe('file vault facade', () => {
  function makeVault(root: string, opts: Partial<ConstructorParameters<typeof FileVault>[0]> = {}): FileVault {
    return new FileVault({
      vaultKey: vaultKey(),
      rootDir: join(root, 'vault'),
      io: nodeFileVaultIo(),
      env: testEnv(),
      ...opts
    })
  }

  it('uploads, indexes and downloads a file', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    const outcome = await vault.uploadFile({ bytes: ascii('hello vault'), name: 'note.txt' })
    expect(outcome.status).toBe('sealed')
    if (outcome.status !== 'sealed') return
    expect(outcome.mimeType).toBe('text/plain')
    const records = await vault.listRecords()
    expect(records.length).toBe(1)
    // the sealed index hides the file name
    expect(readFileSync(join(root, 'vault', 'index.sifx')).includes(Buffer.from('note.txt'))).toBe(false)

    const dest = join(root, 'out', 'note.txt')
    const download = await vault.downloadRecord(outcome.recordId, dest)
    expect(readFileSync(dest, 'utf8')).toBe('hello vault')
    expect(download.sha256).toBe(outcome.sha256)
  })

  it('runs the extension gate before any I/O', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    await expect(vault.uploadFile({ path: join(root, 'does-not-exist.exe') })).rejects.toThrow(/blocked by extension policy/)
  })

  it('rejects threatened uploads and quarantines the middle band', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    await expect(vault.uploadFile({ bytes: ascii(EICAR), name: 'eicar.txt' })).rejects.toThrow(/content scan/)
    await expect(vault.uploadFile({ bytes: ascii('%PDF-1.4 /JavaScript 1'), name: 'doc.pdf' })).rejects.toThrow(/content scan/)

    const source = join(root, 'page.html')
    writeFileSync(source, '<html><script>x</script><body onclick="y">')
    const outcome = await vault.uploadFile({ path: source })
    expect(outcome.status).toBe('quarantined')
    expect(existsSync(source)).toBe(false)
    const quarantined = await vault.listQuarantined()
    expect(quarantined.length).toBe(1)
    const consent = await vault.issueRestoreConsent(quarantined[0]!.recordId)
    const restoredDir = join(root, 'restored')
    const restored = await vault.restoreQuarantined(quarantined[0]!.recordId, restoredDir, consent.token)
    expect(readFileSync(restored.path, 'utf8')).toContain('<script>')
  })

  it('seals and reconstructs a folder through the manifest', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    const source = join(root, 'bundle')
    mkdirSync(join(source, 'sub'), { recursive: true })
    writeFileSync(join(source, 'a.txt'), 'alpha')
    writeFileSync(join(source, 'sub', 'b.txt'), 'beta')
    const outcome = await vault.uploadFolder(source)
    expect(outcome.fileCount).toBe(2)
    const dest = join(root, 'unpacked')
    const unsealed = await vault.downloadFolder(outcome.recordId, dest)
    expect(unsealed.fileCount).toBe(2)
    expect(readFileSync(join(dest, 'a.txt'), 'utf8')).toBe('alpha')
    expect(readFileSync(join(dest, 'sub', 'b.txt'), 'utf8')).toBe('beta')
    const records = await vault.listRecords()
    expect(records[0]?.kind).toBe('tree')
  })

  it('rotates the vault key across records, manifests and indexes', async () => {
    const root = tempRoot()
    const key = vaultKey()
    const vault = new FileVault({ vaultKey: key, rootDir: join(root, 'vault'), io: nodeFileVaultIo(), env: testEnv() })
    const uploaded = await vault.uploadFile({ bytes: ascii('rotate me'), name: 'r.txt' })
    if (uploaded.status !== 'sealed') throw new Error('expected sealed')
    const nextKey = vaultKey(42)
    await vault.rotateVaultKey(nextKey)
    // the new key opens; the old key no longer does
    const dest = join(root, 'out.txt')
    await vault.downloadRecord(uploaded.recordId, dest)
    expect(readFileSync(dest, 'utf8')).toBe('rotate me')
    const stale = new FileVault({ vaultKey: key, rootDir: join(root, 'vault'), io: nodeFileVaultIo(), env: testEnv() })
    await expect(stale.downloadRecord(uploaded.recordId, join(root, 'stale.txt'))).rejects.toThrow(FileVaultError)
  })

  it('locks, refuses use while locked, and purges indexed records', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    const uploaded = await vault.uploadFile({ bytes: ascii('byebye'), name: 'b.txt' })
    if (uploaded.status !== 'sealed') throw new Error('expected sealed')
    await vault.purgeRecord(uploaded.recordId)
    expect((await vault.listRecords()).length).toBe(0)
    vault.lock()
    expect(vault.isUnlocked()).toBe(false)
    await expect(vault.uploadFile({ bytes: ascii('x'), name: 'x.txt' })).rejects.toThrow(/locked/)
    await expect(vault.downloadRecord(uploaded.recordId, join(root, 'x.txt'))).rejects.toThrow(/locked/)
  })

  it('reports stats without exposing secrets', async () => {
    const root = tempRoot()
    const vault = makeVault(root)
    await vault.uploadFile({ bytes: ascii('one'), name: 'one.txt' })
    const stats = await vault.stats()
    expect(stats.unlocked).toBe(true)
    expect(stats.fileRecords).toBe(1)
    expect(stats.quarantined).toBe(0)
    expect(stats.policy.maxFileSize).toBeGreaterThan(0)
  })
})
