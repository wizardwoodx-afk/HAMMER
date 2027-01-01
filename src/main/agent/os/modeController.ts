import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import type { EnterprisePolicyBundle, VaultMode } from '@shared/osContracts'
import { interceptModeMismatch, type ModeMismatchResult } from './dualCluster'
import { PiiVaultProxy } from './piiVaultProxy'
import { secureZeroOverwriteFile, VaultKeyManager, verifyWithEd25519 } from './vaultCrypto'
import { VaultStore } from './vaultStore'

export interface VaultRuntimeHandle {
  vault: VaultMode
  rootDir: string
  memoryDir: string
  sessionsDir: string
  browserProfileDir: string
  quarantineDir: string
  toolAllowlist: Set<string>
  quietHoursPolicy: 'evening_weekend_active' | 'workday_only'
}

export interface AnonymousBusyBlock {
  opaqueRef: string
  startIso: string
  endIso: string
  busy: true
}

export interface AirlockTransferLog {
  id: string
  fromVault: VaultMode
  toVault: VaultMode
  relPath: string
  transferredAt: string
}

const TEXT_EXTS = new Set(['.txt', '.md', '.json', '.csv', '.log', '.ts', '.js'])

export class ModeController {
  private activeVault: VaultMode = 'personal'
  private readonly handles: Record<VaultMode, VaultRuntimeHandle>
  private readonly stores: Record<VaultMode, VaultStore>
  private readonly keyManager = new VaultKeyManager()
  private readonly piiProxy = new PiiVaultProxy()
  private enterprisePolicy: Readonly<EnterprisePolicyBundle> | null = null

  constructor(private readonly baseRoot: string) {
    this.handles = {
      personal: this.initHandle('personal', 'evening_weekend_active'),
      work: this.initHandle('work', 'workday_only'),
    }
    this.stores = {
      personal: this.openStore('personal'),
      work: this.openStore('work'),
    }
    const savedVault = this.stores.personal.getKv<VaultMode>('active_vault')
    if (savedVault === 'personal' || savedVault === 'work') {
      this.activeVault = savedVault
    }
    const savedPolicy = this.stores.work.getKv<EnterprisePolicyBundle>('enterprise_policy')
    if (savedPolicy) {
      this.enterprisePolicy = Object.freeze({
        ...savedPolicy,
        allowedDomains: [...savedPolicy.allowedDomains],
        allowedMcpServers: [...savedPolicy.allowedMcpServers],
        ...(savedPolicy.approvedProviders ? { approvedProviders: [...savedPolicy.approvedProviders] } : {}),
      })
    }
  }

  private initHandle(vault: VaultMode, quietHoursPolicy: VaultRuntimeHandle['quietHoursPolicy']): VaultRuntimeHandle {
    const rootDir = resolve(this.baseRoot, 'vaults', vault)
    const memoryDir = join(rootDir, 'memory')
    const sessionsDir = join(rootDir, 'sessions')
    const browserProfileDir = join(rootDir, 'browser-profile')
    const quarantineDir = join(rootDir, 'quarantine')
    for (const dir of [rootDir, memoryDir, sessionsDir, browserProfileDir, quarantineDir]) {
      mkdirSync(dir, { recursive: true })
    }
    return {
      vault,
      rootDir,
      memoryDir,
      sessionsDir,
      browserProfileDir,
      quarantineDir,
      toolAllowlist: new Set<string>(),
      quietHoursPolicy,
    }
  }

  private openStore(vault: VaultMode): VaultStore {
    const rootDir = this.handles[vault].rootDir
    const masterKey = this.keyManager.getOrCreateVaultKey(rootDir, vault)
    return new VaultStore(rootDir, masterKey)
  }

  getStore(vault: VaultMode = this.activeVault): VaultStore {
    return this.stores[vault]
  }

  getKeyManager(): VaultKeyManager {
    return this.keyManager
  }

  getActiveVault(): VaultMode {
    return this.activeVault
  }

  getHandle(vault: VaultMode = this.activeVault): Omit<VaultRuntimeHandle, 'toolAllowlist'> & { toolAllowlist: ReadonlySet<string> } {
    const h = this.handles[vault]
    return { ...h, toolAllowlist: new Set(h.toolAllowlist) }
  }

  switchVault(target: VaultMode): Omit<VaultRuntimeHandle, 'toolAllowlist'> & { toolAllowlist: ReadonlySet<string> } {
    this.activeVault = target
    this.stores.personal.setKv('active_vault', target)
    return this.getHandle(target)
  }

  checkModeMismatch(text: string): ModeMismatchResult {
    return interceptModeMismatch(text, this.activeVault)
  }

  /**
   * Zero-Knowledge Availability Bridge (ONLY automatic cross-vault channel):
   * Exposes ONLY opaque boolean time blocks — zero titles, attendees, domains, or sourceIds.
   */
  publishBusyBlock(vault: VaultMode, startIso: string, endIso: string): AnonymousBusyBlock {
    const startMs = Date.parse(startIso)
    const endMs = Date.parse(endIso)
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new Error('Invalid busy block ISO interval')
    }
    const block: AnonymousBusyBlock = {
      opaqueRef: `blk_${randomUUID().slice(0, 12)}`,
      startIso,
      endIso,
      busy: true,
    }
    this.stores[vault]
      .getDatabase()
      .prepare(`INSERT INTO busy_blocks (opaque_ref, vault, start_iso, end_iso) VALUES (?, ?, ?, ?)`)
      .run(block.opaqueRef, vault, startIso, endIso)
    return block
  }

  queryAnonymousAvailability(fromVault: VaultMode): readonly AnonymousBusyBlock[] {
    const rows = this.stores[fromVault]
      .getDatabase()
      .prepare(`SELECT opaque_ref AS opaqueRef, start_iso AS startIso, end_iso AS endIso FROM busy_blocks WHERE vault = ?`)
      .all(fromVault) as Array<{ opaqueRef: string; startIso: string; endIso: string }>
    return rows.map((b) => ({
      opaqueRef: b.opaqueRef,
      startIso: b.startIso,
      endIso: b.endIso,
      busy: true,
    }))
  }

  private safeVaultPath(vault: VaultMode, relPath: string, mustExist = false): string {
    if (!relPath || relPath.includes('\0') || isAbsolute(relPath) || /^[A-Za-z]:/.test(relPath)) {
      throw new Error(`Invalid vault relative path: ${relPath}`)
    }
    const root = realpathSync(this.handles[vault].rootDir)
    const target = resolve(root, relPath)
    const rel = relative(root, target)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
      throw new Error(`Vault path escape rejected: ${relPath}`)
    }
    let cur = target
    while (cur !== root) {
      if (existsSync(cur)) {
        const st = lstatSync(cur)
        if (st.isSymbolicLink()) throw new Error(`Symlink rejected in vault path: ${relPath}`)
        if (mustExist && cur === target && !st.isFile()) {
          throw new Error(`Airlock source must be a regular file: ${relPath}`)
        }
        const realCur = realpathSync(cur)
        const realRel = relative(root, realCur)
        if (realRel.startsWith('..') || isAbsolute(realRel)) {
          throw new Error(`Realpath escape rejected: ${relPath}`)
        }
      }
      const parent = dirname(cur)
      if (parent === cur) break
      cur = parent
    }
    return target
  }

  /** Explicit user-triggered sanitized file airlock between vaults (isolated to `airlock-inbox/`). */
  copySanitizedFileAcross(
    fromVault: VaultMode,
    toVault: VaultMode,
    relPath: string,
    destRelPath = relPath
  ): AirlockTransferLog {
    if (fromVault === toVault) throw new Error('Source and destination vault must differ')
    if (this.enterprisePolicy?.enforceAirgap) {
      throw new Error('Cross-vault airlock transfer blocked by enterprise airgap policy')
    }
    const src = this.safeVaultPath(fromVault, relPath, true)
    if (!existsSync(src)) throw new Error(`Source file not found in ${fromVault}: ${relPath}`)
    const safeInboxRel = join('airlock-inbox', `${randomUUID()}_${destRelPath.replace(/[\\/]/g, '_')}`)
    const dst = this.safeVaultPath(toVault, safeInboxRel, false)
    mkdirSync(dirname(dst), { recursive: true })
    if (TEXT_EXTS.has(extname(src).toLowerCase())) {
      const sanitized = this.piiProxy.redact(`airlock_${randomUUID()}`, readFileSync(src, 'utf8'))
      writeFileSync(dst, sanitized, { encoding: 'utf8', flag: 'wx' })
    } else {
      copyFileSync(src, dst, fsConstants.COPYFILE_EXCL)
    }
    const entry: AirlockTransferLog = {
      id: randomUUID(),
      fromVault,
      toVault,
      relPath: safeInboxRel,
      transferredAt: new Date().toISOString(),
    }
    this.stores[toVault]
      .getDatabase()
      .prepare(
        `INSERT INTO airlock_logs (id, from_vault, to_vault, rel_path, transferred_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(entry.id, fromVault, toVault, safeInboxRel, entry.transferredAt)
    return entry
  }

  getAirlockLogs(): readonly AirlockTransferLog[] {
    const out: AirlockTransferLog[] = []
    for (const v of ['personal', 'work'] as const) {
      const rows = this.stores[v]
        .getDatabase()
        .prepare(
          `SELECT id, from_vault AS fromVault, to_vault AS toVault, rel_path AS relPath, transferred_at AS transferredAt FROM airlock_logs`
        )
        .all() as unknown as AirlockTransferLog[]
      out.push(...rows)
    }
    return out
  }

  private policyCanonicalPayload(bundle: EnterprisePolicyBundle): string {
    return JSON.stringify({
      bundleId: bundle.bundleId,
      ...(bundle.policyVersion !== undefined ? { policyVersion: bundle.policyVersion } : {}),
      allowedDomains: bundle.allowedDomains,
      allowedMcpServers: bundle.allowedMcpServers,
      ...(bundle.approvedProviders !== undefined ? { approvedProviders: bundle.approvedProviders } : {}),
      requirePiiRedaction: bundle.requirePiiRedaction,
      enforceAirgap: bundle.enforceAirgap,
      autonomousSpendCapUsd: bundle.autonomousSpendCapUsd,
      ...(bundle.dailyTokenCap !== undefined ? { dailyTokenCap: bundle.dailyTokenCap } : {}),
      auditRetentionDays: bundle.auditRetentionDays,
    })
  }

  /**
   * Verify Ed25519 (preferred) or HMAC-SHA256 signature + monotonic policyVersion anti-rollback,
   * and persist the verified policy bundle to the Work Vault SQLite store.
   */
  applyEnterprisePolicy(bundle: EnterprisePolicyBundle, verifyingKeyOrHmacSecret: string): boolean {
    if (!verifyingKeyOrHmacSecret || verifyingKeyOrHmacSecret.length < 16) return false
    const payload = this.policyCanonicalPayload(bundle)

    if (verifyingKeyOrHmacSecret.includes('BEGIN PUBLIC KEY')) {
      if (!verifyWithEd25519(payload, bundle.signature, verifyingKeyOrHmacSecret)) return false
    } else {
      if (bundle.signatureAlg === 'ed25519') return false
      if (!/^[0-9a-f]{64}$/i.test(bundle.signature)) return false
      const expected = createHmac('sha256', verifyingKeyOrHmacSecret).update(payload).digest('hex')
      const a = Buffer.from(expected, 'hex')
      const b = Buffer.from(bundle.signature, 'hex')
      if (a.length !== b.length || !timingSafeEqual(a, b)) return false
    }

    const incomingVersion = bundle.policyVersion ?? 1
    const lastVersion = this.stores.work.getKv<number>('policy_version') ?? 0
    if (incomingVersion < lastVersion) {
      return false
    }

    this.enterprisePolicy = Object.freeze({
      ...bundle,
      allowedDomains: [...bundle.allowedDomains],
      allowedMcpServers: [...bundle.allowedMcpServers],
      ...(bundle.approvedProviders ? { approvedProviders: [...bundle.approvedProviders] } : {}),
    })
    this.stores.work.setKv('enterprise_policy', this.enterprisePolicy)
    this.stores.work.setKv('policy_version', incomingVersion)
    return true
  }

  getEnterprisePolicy(): Readonly<EnterprisePolicyBundle> | null {
    return this.enterprisePolicy
  }

  isDomainAllowed(vault: VaultMode, host: string): boolean {
    if (vault !== 'work' || !this.enterprisePolicy) return true
    if (this.enterprisePolicy.enforceAirgap) return false
    const clean = host.trim().toLowerCase()
    return this.enterprisePolicy.allowedDomains.some((d) => d.toLowerCase() === clean)
  }

  flushAll(): void {
    this.stores.personal.flush()
    this.stores.work.flush()
  }

  closeAll(): void {
    this.stores.personal.close()
    this.stores.work.close()
  }

  /**
   * Selective Enterprise Remote Wipe: closes Work SQLite DB, securely overwrites Work key & DB,
   * purges 100% of `work` vault data and work airlock logs while leaving `personal` 100% intact.
   */
  selectiveEnterpriseRemoteWipe(): { wipedVault: 'work'; personalIntact: boolean } {
    const workRoot = this.handles.work.rootDir
    this.stores.work.close()
    this.keyManager.dropCachedKey(workRoot)
    secureZeroOverwriteFile(join(workRoot, '.vault.key.sealed'))
    secureZeroOverwriteFile(join(workRoot, 'vault.db'))
    if (existsSync(workRoot)) {
      rmSync(workRoot, { recursive: true, force: true })
    }
    this.enterprisePolicy = null
    // Also scrub any work-related airlock log entries stored in personal's log table
    this.stores.personal
      .getDatabase()
      .prepare(`DELETE FROM airlock_logs WHERE from_vault = 'work' OR to_vault = 'work'`)
      .run()

    this.handles.work = this.initHandle('work', 'workday_only')
    this.stores.work = this.openStore('work')
    if (this.activeVault === 'work') {
      this.switchVault('personal')
    }
    return { wipedVault: 'work', personalIntact: existsSync(this.handles.personal.rootDir) }
  }
}
