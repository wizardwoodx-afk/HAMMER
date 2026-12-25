import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import type { TrustedSurfaceProposal, VaultMode } from '@shared/osContracts'
import { Ed25519Keyring, verifyWithEd25519 } from './vaultCrypto'
import type { VaultStore } from './vaultStore'

export interface ShadowCommitRecord {
  commitId: string
  vault: VaultMode
  targetRoot: string
  backups: Array<{ absPath: string; existed: boolean; previousContent: Buffer | null }>
  committedAt: string
}

interface PersistedShadowBackup {
  absPath: string
  existed: boolean
  previousContentB64: string | null
}

export interface ThreeWayDiffEntry {
  relPath: string
  status: 'added' | 'modified' | 'unchanged' | 'conflict'
  baseBytes: number
  shadowBytes: number
  unifiedDiff?: string
}

function sha256Buf(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function buildSimpleUnifiedDiff(relPath: string, liveText: string, shadowText: string): string {
  const a = liveText.split(/\r?\n/)
  const b = shadowText.split(/\r?\n/)
  const lines: string[] = [`--- a/${relPath}`, `+++ b/${relPath}`]
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i += 1) {
    const la = a[i]
    const lb = b[i]
    if (la === lb) continue
    if (la !== undefined) lines.push(`-${la}`)
    if (lb !== undefined) lines.push(`+${lb}`)
  }
  return lines.join('\n')
}

/**
 * Disk-backed Copy-on-Write (CoW) Shadow Workspace + 3-Way Diff Commit Gate +
 * Atomic Rename + Conflict Detection + Persistent 1-Click Rollback.
 */
export class CowShadowWorkspace {
  private readonly commits = new Map<string, ShadowCommitRecord>()

  constructor(
    private readonly shadowBaseDir: string,
    private readonly getStore?: (vault: VaultMode) => VaultStore | undefined
  ) {}

  private safeShadowId(shadowId: string): string {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(shadowId)) {
      throw new Error(`Invalid shadowId: ${shadowId}`)
    }
    return shadowId
  }

  private safeResolve(rootDir: string, relPath: string): string {
    if (!relPath || relPath.includes('\0') || isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
      throw new Error(`Absolute/drive path rejected: ${relPath}`)
    }
    const resolvedRoot = resolve(rootDir)
    const resolvedTarget = resolve(resolvedRoot, relPath)
    const rel = relative(resolvedRoot, resolvedTarget)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Path traversal rejected: ${relPath}`)
    }
    const realRoot = existsSync(resolvedRoot) ? realpathSync(resolvedRoot) : resolvedRoot
    let cur = resolvedTarget
    while (cur !== resolvedRoot) {
      if (existsSync(cur)) {
        if (lstatSync(cur).isSymbolicLink()) {
          throw new Error(`Symlink escape rejected: ${relPath}`)
        }
        const realCur = realpathSync(cur)
        const realRel = relative(realRoot, realCur)
        if (!realRel || realRel.startsWith('..') || isAbsolute(realRel)) {
          throw new Error(`Symlink escape rejected: ${relPath}`)
        }
      }
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return resolvedTarget
  }

  private baseManifestPath(sid: string): string {
    return resolve(this.shadowBaseDir, sid, '.cow-base-hashes.json')
  }

  private readBaseHashes(sid: string): Record<string, string | null> {
    const p = this.baseManifestPath(sid)
    if (!existsSync(p)) return {}
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as Record<string, string | null>
    } catch {
      return {}
    }
  }

  private writeBaseHash(sid: string, relKey: string, hash: string | null): void {
    const hashes = this.readBaseHashes(sid)
    hashes[relKey] = hash
    const p = this.baseManifestPath(sid)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, JSON.stringify(hashes, null, 2), 'utf8')
  }

  forkFile(shadowId: string, targetRoot: string, relPath: string): string {
    const sid = this.safeShadowId(shadowId)
    const livePath = this.safeResolve(targetRoot, relPath)
    const shadowPath = this.safeResolve(resolve(this.shadowBaseDir, sid), relPath)
    mkdirSync(dirname(shadowPath), { recursive: true })
    const normRel = relative(resolve(targetRoot), livePath).replace(/\\/g, '/')
    if (existsSync(livePath)) {
      const buf = readFileSync(livePath)
      this.writeBaseHash(sid, normRel, sha256Buf(buf))
      copyFileSync(livePath, shadowPath)
    } else {
      this.writeBaseHash(sid, normRel, null)
      writeFileSync(shadowPath, '', 'utf8')
    }
    return shadowPath
  }

  writeShadow(shadowId: string, relPath: string, content: string): string {
    const sid = this.safeShadowId(shadowId)
    const shadowPath = this.safeResolve(resolve(this.shadowBaseDir, sid), relPath)
    mkdirSync(dirname(shadowPath), { recursive: true })
    writeFileSync(shadowPath, content, 'utf8')
    return shadowPath
  }

  diffShadow(shadowId: string, targetRoot: string, relPaths: string[]): ThreeWayDiffEntry[] {
    const sid = this.safeShadowId(shadowId)
    const baseHashes = this.readBaseHashes(sid)
    return relPaths.map((relPath) => {
      const livePath = this.safeResolve(targetRoot, relPath)
      const shadowPath = this.safeResolve(resolve(this.shadowBaseDir, sid), relPath)
      const liveBuf = existsSync(livePath) ? readFileSync(livePath) : null
      const shadowBuf = existsSync(shadowPath) ? readFileSync(shadowPath) : Buffer.alloc(0)
      const normRel = relative(resolve(targetRoot), livePath).replace(/\\/g, '/')
      const expectedBase = Object.hasOwn(baseHashes, normRel) ? baseHashes[normRel] : undefined
      const currentLiveHash = liveBuf ? sha256Buf(liveBuf) : null
      const conflict = expectedBase !== undefined && expectedBase !== currentLiveHash

      const status: ThreeWayDiffEntry['status'] = conflict
        ? 'conflict'
        : liveBuf === null
          ? 'added'
          : Buffer.compare(liveBuf, shadowBuf) === 0
            ? 'unchanged'
            : 'modified'
      return {
        relPath: normRel,
        status,
        baseBytes: liveBuf?.length ?? 0,
        shadowBytes: shadowBuf.length,
        unifiedDiff: buildSimpleUnifiedDiff(
          normRel,
          liveBuf ? liveBuf.toString('utf8') : '',
          shadowBuf.toString('utf8')
        ),
      }
    })
  }

  private atomicWriteFile(targetPath: string, data: Buffer): void {
    mkdirSync(dirname(targetPath), { recursive: true })
    const tmp = `${targetPath}.si-tmp-${randomUUID().slice(0, 8)}`
    writeFileSync(tmp, data)
    renameSync(tmp, targetPath)
  }

  commitShadow(vault: VaultMode, shadowId: string, targetRoot: string, relPaths: string[]): ShadowCommitRecord {
    const sid = this.safeShadowId(shadowId)
    const baseHashes = this.readBaseHashes(sid)

    // 3-way conflict pre-flight before mutating any live file
    for (const relPath of relPaths) {
      const livePath = this.safeResolve(targetRoot, relPath)
      const normRel = relative(resolve(targetRoot), livePath).replace(/\\/g, '/')
      if (Object.hasOwn(baseHashes, normRel)) {
        const currentHash = existsSync(livePath) ? sha256Buf(readFileSync(livePath)) : null
        if (baseHashes[normRel] !== currentHash) {
          throw new Error(`3-way conflict detected on "${normRel}": live file changed since shadow fork`)
        }
      } else if (existsSync(livePath)) {
        throw new Error(`Unforked live file "${normRel}" already exists; call forkFile() first`)
      }
    }

    const commitId = randomUUID()
    const backups: ShadowCommitRecord['backups'] = []
    for (const relPath of relPaths) {
      const livePath = this.safeResolve(targetRoot, relPath)
      const shadowPath = this.safeResolve(resolve(this.shadowBaseDir, sid), relPath)
      const existed = existsSync(livePath)
      const previousContent = existed ? readFileSync(livePath) : null
      backups.push({ absPath: livePath, existed, previousContent })
      const shadowBytes = readFileSync(shadowPath)
      this.atomicWriteFile(livePath, shadowBytes)
    }

    const rec: ShadowCommitRecord = {
      commitId,
      vault,
      targetRoot: resolve(targetRoot),
      backups,
      committedAt: new Date().toISOString(),
    }

    const store = this.getStore?.(vault)
    if (store) {
      const serialized: PersistedShadowBackup[] = backups.map((b) => ({
        absPath: b.absPath,
        existed: b.existed,
        previousContentB64: b.previousContent ? b.previousContent.toString('base64') : null,
      }))
      store
        .getDatabase()
        .prepare(
          `INSERT INTO cow_commits (commit_id, vault, target_root, committed_at, backups_enc)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(commitId, vault, rec.targetRoot, rec.committedAt, store.encryptJson(serialized))
    } else {
      this.commits.set(commitId, rec)
    }
    return rec
  }

  rollback(commitId: string, vaultHint?: VaultMode): boolean {
    if (this.getStore) {
      const vaults: VaultMode[] = vaultHint ? [vaultHint] : ['personal', 'work']
      for (const v of vaults) {
        const store = this.getStore(v)
        if (!store) continue
        const row = store
          .getDatabase()
          .prepare(`SELECT target_root, backups_enc FROM cow_commits WHERE commit_id = ?`)
          .get(commitId) as { target_root: string; backups_enc: string } | undefined
        if (!row) continue
        const serialized = store.decryptJson<PersistedShadowBackup[]>(row.backups_enc)
        for (const b of serialized) {
          const validatedPath = this.safeResolve(row.target_root, relative(row.target_root, b.absPath))
          if (b.existed && b.previousContentB64 !== null) {
            this.atomicWriteFile(validatedPath, Buffer.from(b.previousContentB64, 'base64'))
          } else if (!b.existed && existsSync(validatedPath)) {
            rmSync(validatedPath, { force: true })
          }
        }
        store.getDatabase().prepare(`DELETE FROM cow_commits WHERE commit_id = ?`).run(commitId)
        return true
      }
      return false
    }

    const rec = this.commits.get(commitId)
    if (!rec) return false
    for (const b of rec.backups) {
      if (b.existed && b.previousContent !== null) {
        this.atomicWriteFile(b.absPath, b.previousContent)
      } else if (!b.existed && existsSync(b.absPath)) {
        rmSync(b.absPath, { force: true })
      }
    }
    this.commits.delete(commitId)
    return true
  }

  listCommits(vault: VaultMode): Array<{ commitId: string; targetRoot: string; committedAt: string }> {
    const store = this.getStore?.(vault)
    if (store) {
      return store
        .getDatabase()
        .prepare(
          `SELECT commit_id AS commitId, target_root AS targetRoot, committed_at AS committedAt
           FROM cow_commits WHERE vault = ? ORDER BY committed_at DESC`
        )
        .all(vault) as Array<{ commitId: string; targetRoot: string; committedAt: string }>
    }
    return [...this.commits.values()]
      .filter((c) => c.vault === vault)
      .map((c) => ({ commitId: c.commitId, targetRoot: c.targetRoot, committedAt: c.committedAt }))
  }
}

const REQUIRED_MILESTONES: Record<string, readonly string[]> = {
  'payment.execute': ['stage4.debias_passed', 'trusted_surface.approved'],
  'deploy.production': ['stage4.debias_passed', 'cow.diff_reviewed', 'trusted_surface.approved'],
  'email.send_external': ['stage4.debias_passed', 'trusted_surface.approved'],
}

export class NeuroSymbolicGate {
  private readonly milestonesByTask = new Map<string, Set<string>>()

  constructor(private readonly getStore?: () => VaultStore | undefined) {}

  recordMilestone(taskId: string, milestone: string): void {
    const store = this.getStore?.()
    if (store) {
      store
        .getDatabase()
        .prepare(`INSERT OR IGNORE INTO task_milestones (task_id, milestone) VALUES (?, ?)`)
        .run(taskId, milestone)
      return
    }
    const set = this.milestonesByTask.get(taskId) ?? new Set<string>()
    set.add(milestone)
    this.milestonesByTask.set(taskId, set)
  }

  canInvoke(taskId: string, action: string): { allowed: boolean; missing: string[] } {
    const required = REQUIRED_MILESTONES[action]
    if (!required || required.length === 0) return { allowed: true, missing: [] }
    let held: Set<string>
    const store = this.getStore?.()
    if (store) {
      const rows = store
        .getDatabase()
        .prepare(`SELECT milestone FROM task_milestones WHERE task_id = ?`)
        .all(taskId) as Array<{ milestone: string }>
      held = new Set(rows.map((r) => r.milestone))
    } else {
      held = this.milestonesByTask.get(taskId) ?? new Set<string>()
    }
    const missing = required.filter((m) => !held.has(m))
    return { allowed: missing.length === 0, missing }
  }
}

/**
 * Unspoofable Non-Agentic Trusted Surface signer with Ed25519 (default in production)
 * or HMAC-SHA256 (when legacy symmetric secret is passed), plus persistent replay protection.
 */
export class TrustedSurfaceSigner {
  private readonly hostKey: Buffer | null
  private readonly keyring: Ed25519Keyring | null
  private readonly consumedProposals = new Set<string>()

  constructor(
    secretOrKeyring: Buffer | string | Ed25519Keyring = randomBytes(32),
    private readonly getStore?: () => VaultStore | undefined
  ) {
    if (secretOrKeyring instanceof Ed25519Keyring) {
      this.keyring = secretOrKeyring
      this.hostKey = null
    } else {
      this.keyring = null
      this.hostKey = typeof secretOrKeyring === 'string' ? Buffer.from(secretOrKeyring, 'utf8') : secretOrKeyring
    }
  }

  private canonicalPayload(p: Omit<TrustedSurfaceProposal, 'hostSignature' | 'signatureAlg' | 'publicKeyPem'>): string {
    return JSON.stringify({
      proposalId: p.proposalId,
      taskId: p.taskId,
      vault: p.vault,
      action: p.action,
      cowDiffSummary: p.cowDiffSummary,
      preMortemRisks: p.preMortemRisks,
      planB: p.planB,
      ap2Mandate: p.ap2Mandate ?? null,
      expiresAt: p.expiresAt,
    })
  }

  private isConsumed(proposalId: string): boolean {
    const store = this.getStore?.()
    if (store) {
      const row = store
        .getDatabase()
        .prepare(`SELECT 1 FROM consumed_proposals WHERE proposal_id = ?`)
        .get(proposalId)
      return Boolean(row)
    }
    return this.consumedProposals.has(proposalId)
  }

  private markConsumed(proposalId: string): void {
    const store = this.getStore?.()
    if (store) {
      store
        .getDatabase()
        .prepare(`INSERT OR IGNORE INTO consumed_proposals (proposal_id, consumed_at) VALUES (?, ?)`)
        .run(proposalId, new Date().toISOString())
      return
    }
    this.consumedProposals.add(proposalId)
  }

  signProposal(
    input: Omit<TrustedSurfaceProposal, 'hostSignature' | 'signatureAlg' | 'publicKeyPem'>
  ): TrustedSurfaceProposal {
    const payload = this.canonicalPayload(input)
    if (this.keyring) {
      const kp = this.keyring.getOrCreateKeypair()
      return {
        ...input,
        hostSignature: this.keyring.sign(payload),
        signatureAlg: 'ed25519',
        publicKeyPem: kp.publicKeyPem,
      }
    }
    const sig = createHmac('sha256', this.hostKey!).update(payload).digest('hex')
    return { ...input, hostSignature: sig, signatureAlg: 'hmac-sha256' }
  }

  verifyProposal(proposal: TrustedSurfaceProposal, nowMs = Date.now()): boolean {
    if (this.isConsumed(proposal.proposalId)) return false
    const exp = Date.parse(proposal.expiresAt)
    if (!Number.isFinite(exp) || exp <= nowMs) return false
    const payload = this.canonicalPayload(proposal)

    if (this.keyring) {
      const pub = this.keyring.getOrCreateKeypair().publicKeyPem
      if (!verifyWithEd25519(payload, proposal.hostSignature, pub)) return false
      this.markConsumed(proposal.proposalId)
      return true
    }
    if (proposal.signatureAlg === 'ed25519') return false

    if (!this.hostKey || !/^[0-9a-f]{64}$/i.test(proposal.hostSignature)) return false
    const expected = createHmac('sha256', this.hostKey).update(payload).digest('hex')
    const a = Buffer.from(expected, 'hex')
    const b = Buffer.from(proposal.hostSignature, 'hex')
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false
    this.markConsumed(proposal.proposalId)
    return true
  }
}

export class DelayedSendBuffer {
  private readonly pending = new Map<string, { timer: ReturnType<typeof setTimeout>; cancelled: boolean }>()

  schedule(
    id: string,
    delayMs: number,
    deliver: () => Promise<void> | void,
    minDelayMs = 30_000
  ): { id: string; recallUntilMs: number } {
    this.recall(id)
    const clamped = Math.max(minDelayMs, Math.min(60_000, delayMs))
    const entry = {
      timer: setTimeout(() => {
        if (!entry.cancelled) {
          this.pending.delete(id)
          void deliver()
        }
      }, clamped),
      cancelled: false,
    }
    this.pending.set(id, entry)
    return { id, recallUntilMs: Date.now() + clamped }
  }

  recall(id: string): boolean {
    const entry = this.pending.get(id)
    if (!entry) return false
    entry.cancelled = true
    clearTimeout(entry.timer)
    this.pending.delete(id)
    return true
  }
}
