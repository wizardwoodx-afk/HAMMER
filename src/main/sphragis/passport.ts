/**
 * Diabaterion: Cryptographic Agent Passport System (APS) for SelfImpulse.
 *
 * Named from Greek "Î´Î¹Î±Î²Î±Ï„Î®ÏÎ¹Î¿Î½" (passport / safe-conduct pass).
 * Provides verifiable, cryptographically signed credentials for autonomous agents,
 * governing:
 * 1. Verifiable Agent Identity (Ed25519 key ID, role, model)
 * 2. Principal Attestation (human operator / organization)
 * 3. Scoped Capability Delegations & Confined Workspace Roots
 * 4. Real-time Revocation Verification (checked by Gateway & Nomos before any action)
 */
import { createHash } from 'node:crypto'
import { join, resolve, sep } from 'node:path'
import { getPaths } from '../paths'
import { atomicWriteJson, newId, nowIso, readJsonTolerant, dataFallbackDir } from '../util'
import { ephemeralSigner, verifyDigestSignature, type ReceiptSigner } from './signer'
import type { AgentCapability, AgentPassport, IssuePassportInput } from '@shared/types'
import type { Capability } from '../nomos/types'

function getPassportsFile(): string {
  try {
    return join(getPaths().root, 'agent_passports.json')
  } catch {
    return join(dataFallbackDir(), '.agent_passports.json')
  }
}

export function computePassportHash(payload: string): string {
  return createHash('sha256').update(payload, 'utf8').digest('hex')
}

const SEED_PASSPORTS: IssuePassportInput[] = [
  {
    /* The id the runtime actually uses for the lead agent is `Captain`, from
     * `CAPTAIN_AGENT_ID` in nomos. The seeded ids below ('agent', 'coder',
     * 'auditor') matched no caller at all, so the only reason the lead ever
     * passed the authority check was the unknown-agent fallback — which meant
     * the passport layer gated nothing. Seeding the real id is what makes the
     * check meaningful and lets that fallback become a refusal. */
    agentId: 'Captain',
    agentRole: 'Lead agent for the local owner',
    principalName: 'Local owner',
    capabilities: ['fs.read', 'fs.write', 'fs.delete', 'shell.exec', 'net.fetch', 'browser.control', 'document.create', 'studio.run', 'mission.dispatch', 'memory.read', 'memory.write', 'tool.other']
  },
  {
    agentId: 'agent',
    agentRole: 'Primary agent',
    principalName: 'Local owner',
    capabilities: ['fs.read', 'fs.write', 'document.create', 'studio.run', 'mission.dispatch', 'memory.read', 'memory.write', 'tool.other']
  },
  {
    agentId: 'coder',
    agentRole: 'Coding and patch agent',
    principalName: 'Local owner',
    capabilities: ['fs.read', 'fs.write', 'shell.exec']
  },
  {
    agentId: 'auditor',
    agentRole: 'Security and policy auditor',
    principalName: 'Local owner',
    capabilities: ['fs.read', 'tool.other']
  },
  {
    agentId: 'creative',
    agentRole: 'Creative director',
    principalName: 'Local owner',
    capabilities: ['fs.read', 'fs.write', 'studio.run']
  }
]

/* The ids the seeded seats carried before the app stopped using codenames.
   A profile written by an older build still holds them, and their names are
   the ones the user must never see again. */
const RETIRED_SEED_IDS = new Set(['captain', 'daedalus', 'nomos_auditor', 'theatron_director'])

/**
 * True when `target` stays inside `root` after lexical resolution.
 *
 * `resolve` collapses `.` and `..`, so a target such as
 * `<root>/../elsewhere` is judged by where it actually lands, not by its
 * prefix. The comparison is segment-aware on both platforms
 * (`<root>-evil` is not inside `<root>`) and case-insensitive on Windows,
 * where the filesystem is. A `*` root is the seeded/legacy "unrestricted"
 * marker.
 */
function confinedByRoot(root: string, target: string): boolean {
  if (root.replace(/[/\\]+$/, '') === '*') return true
  if (root.length === 0) return false
  const fold = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)
  const resolvedRoot = fold(resolve(root))
  const resolvedTarget = fold(resolve(target))
  if (resolvedTarget === resolvedRoot) return true
  return resolvedTarget.startsWith(resolvedRoot.endsWith(sep) ? resolvedRoot : `${resolvedRoot}${sep}`)
}

export class PassportManager {
  private passports: Map<string, AgentPassport> = new Map()
  private signer: ReceiptSigner
  private loaded = false
  private file: string | null

  constructor(signer?: ReceiptSigner, file?: string) {
    this.signer = signer ?? ephemeralSigner()
    this.file = file ?? null
  }

  private passportsFile(): string {
    return this.file ?? getPassportsFile()
  }

  setSigner(signer: ReceiptSigner): void {
    this.signer = signer
  }

  getSigner(): ReceiptSigner {
    return this.signer
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    const file = this.passportsFile()
    const stored = await readJsonTolerant<AgentPassport[]>(file, [])
    if (stored.length === 0) {
      await this.seed()
    } else {
      let reseeded = false
      for (const p of stored) {
        if (RETIRED_SEED_IDS.has(p.agentId)) {
          reseeded = true
          continue
        }
        this.passports.set(p.agentId, p)
      }
      /* The retired seats are replaced by freshly minted ones under their new
         names. Re-minting rather than editing the stored record is what keeps
         the payload hash and the signature true of what is on disk. */
      for (const seat of SEED_PASSPORTS) {
        if (!this.passports.has(seat.agentId)) this.mintInto(seat)
      }
      if (reseeded) {
        try {
          await this.persist()
        } catch {
          // Fallback for tests
        }
      }
    }
    this.loaded = true
  }

  private async seed(): Promise<void> {
    for (const seat of SEED_PASSPORTS) this.mintInto(seat)
    try {
      await this.persist()
    } catch {
      // Fallback for tests
    }
  }

  private mintInto(input: IssuePassportInput): void {    const passport = this.mintPassport(input)
    this.passports.set(passport.agentId, passport)
  }

  private async persist(): Promise<void> {
    const file = this.passportsFile()
    const list = Array.from(this.passports.values())
    await atomicWriteJson(file, list)
  }

  private mintPassport(input: IssuePassportInput): AgentPassport {
    const passportId = newId('pass')
    const issuedAt = nowIso()
    const validFrom = issuedAt
    const hours = input.validityHours ?? 24 * 365
    const validUntil = new Date(Date.now() + hours * 60 * 60 * 1000).toISOString()
    const principalName = input.principalName ?? 'Local owner'
    const allowedRoots = input.allowedRoots ?? ['*']

    const payload = `${passportId}:${input.agentId}:${input.agentRole}:${principalName}:${input.capabilities.sort().join(',')}:${allowedRoots.sort().join(',')}:${validFrom}:${validUntil}`
    const passportHash = computePassportHash(payload)
    const signature = this.signer.signDigest(passportHash)

    return {
      passportId,
      agentId: input.agentId,
      agentRole: input.agentRole,
      principalName,
      principalKeyId: this.signer.keyId,
      capabilities: input.capabilities,
      allowedRoots,
      maxToolCallsPerRun: input.maxToolCallsPerRun ?? 100,
      validFrom,
      validUntil,
      revoked: false,
      passportHash,
      signature,
      signerKeyId: this.signer.keyId,
      issuedAt
    }
  }

  async issuePassport(input: IssuePassportInput): Promise<AgentPassport> {
    await this.ensureLoaded()
    const passport = this.mintPassport(input)
    this.passports.set(passport.agentId, passport)
    await this.persist()
    return passport
  }

  async getPassport(agentId: string): Promise<AgentPassport | null> {
    await this.ensureLoaded()
    return this.passports.get(agentId) ?? null
  }

  async listPassports(): Promise<AgentPassport[]> {
    await this.ensureLoaded()
    return Array.from(this.passports.values())
  }

  async revokePassport(passportId: string, reason: string): Promise<boolean> {
    await this.ensureLoaded()
    for (const p of this.passports.values()) {
      if (p.passportId === passportId) {
        p.revoked = true
        p.revocationReason = reason
        await this.persist()
        return true
      }
    }
    return false
  }

  async verifyPassport(passportId: string): Promise<{ valid: boolean; reason?: string; passport?: AgentPassport }> {
    await this.ensureLoaded()
    let found: AgentPassport | undefined
    for (const p of this.passports.values()) {
      if (p.passportId === passportId) {
        found = p
        break
      }
    }

    if (!found) {
      return { valid: false, reason: `Passport not found: ${passportId}` }
    }

    if (found.revoked) {
      return { valid: false, reason: `Passport has been revoked: ${found.revocationReason ?? 'Security violation'}`, passport: found }
    }

    const now = new Date().getTime()
    if (now < new Date(found.validFrom).getTime() || now > new Date(found.validUntil).getTime()) {
      return { valid: false, reason: 'Passport is expired or not yet valid', passport: found }
    }

    // Verify cryptographic integrity
    const payload = `${found.passportId}:${found.agentId}:${found.agentRole}:${found.principalName}:${found.capabilities.sort().join(',')}:${found.allowedRoots.sort().join(',')}:${found.validFrom}:${found.validUntil}`
    const expectedHash = computePassportHash(payload)
    if (found.passportHash !== expectedHash) {
      return { valid: false, reason: 'Passport payload hash tampering detected', passport: found }
    }

    /* The signature is only checkable when this process holds the key that
       signed the passport. A mismatch is NOT a pass: it means the passport was
       signed by a key this install cannot speak for, so the signature is
       reported as unverifiable rather than quietly ignored. */
    if (this.signer.keyId !== found.signerKeyId) {
      return {
        valid: false,
        reason: `Passport signature cannot be verified: signed by key ${found.signerKeyId}, this device holds ${this.signer.keyId}`,
        passport: found
      }
    }

    const sigOk = verifyDigestSignature(found.passportHash, found.signature, this.signer.publicKeyHex)
    if (!sigOk) {
      return { valid: false, reason: 'Cryptographic signature verification failed', passport: found }
    }

    return { valid: true, passport: found }
  }

  /**
   * Fast runtime authority verification called by ToolExecutionGateway.
   */
  async checkAuthority(
    agentId: string,
    requiredCapability: Capability,
    _targetPath?: string
  ): Promise<{ allowed: boolean; reason?: string }> {
    await this.ensureLoaded()
    const passport = this.passports.get(agentId)
    if (!passport) {
      /* Was a default allow labelled "graceful fallback". With the seeded ids
       * matching no caller, that fallback is the only reason any action ever
       * passed this check — the layer gated nothing. An identity the registry
       * does not know is now refused, which is what fail-closed means; every
       * real caller (the lead and each delegated seat) is issued a passport. */
      return {
        allowed: false,
        reason: `No passport is issued for agent "${agentId}"; refusing rather than defaulting to trust.`
      }
    }

    if (passport.revoked) {
      return { allowed: false, reason: `Agent passport revoked: ${passport.revocationReason ?? 'Security revocation'}` }
    }

    const now = Date.now()
    if (now > new Date(passport.validUntil).getTime()) {
      return { allowed: false, reason: `Agent passport expired on ${passport.validUntil}` }
    }

    if (!passport.capabilities.includes(requiredCapability as AgentCapability)) {
      return {
        allowed: false,
        reason: `Agent "${agentId}" lacks required capability "${requiredCapability}" in passport (holds: ${passport.capabilities.join(', ')})`
      }
    }

    /* Cryptographic verification is part of the hot path, not an optional
       cold-path extra: a passport file edited to add capabilities must not
       pass on string matching alone. verifyPassport re-checks revocation,
       the validity window (incl. validFrom), payload hash, signer key, and
       signature — any failure denies here. */
    const verification = await this.verifyPassport(passport.passportId)
    if (!verification.valid) {
      return {
        allowed: false,
        reason: `Agent "${agentId}" passport failed verification: ${verification.reason ?? 'invalid passport'}`
      }
    }

    /* Target confinement when the caller names a path: the passport's
       allowedRoots bound where this capability may act. An empty root list
       means unrestricted (legacy passports), anything else must contain
       the target after lexical resolution (so `root/../elsewhere` cannot
       ride a prefix check out of the root). */
    if (_targetPath && passport.allowedRoots.length > 0) {
      const withinRoots = passport.allowedRoots.some((root) => confinedByRoot(root, _targetPath))
      if (!withinRoots) {
        return {
          allowed: false,
          reason: `Agent "${agentId}" passport does not permit acting on "${_targetPath}" (allowed roots: ${passport.allowedRoots.join(', ')})`
        }
      }
    }

    return { allowed: true }
  }
}

export const passportManager = new PassportManager()
