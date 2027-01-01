/**
 * SelfImpulse Enterprise Audit Ledger: Cryptographically Verifiable Hash Chain.
 * Every governed action, policy decision, and tool execution is sealed with:
 * hash = sha256(prevHash + canonicalJson(event)) and signed with the device key.
 *
 * Persistence: the chain is an append-only JSONL file under the app's
 * `userData` directory and the HMAC device key is sealed with the OS keychain
 * (`safeStorage`) — never written as plaintext. On construction the existing
 * file is loaded and its chain re-verified; a broken chain is reported through
 * the runtime audit channel and the console error channel. When the caller
 * supplies an explicit signing key the ledger stays in memory (caller-managed
 * key, no keychain), which keeps the public API unchanged.
 */

import { createHash, createHmac, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, safeStorage } from 'electron'
import { AuditEvent } from '../../../shared/selfimpulseCowork/contracts'
import { runtimeAudit } from '../../audit/runtime'

export const GENESIS_HASH = '0'.repeat(64)

function canEncrypt(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

export class SelfImpulseAuditLedger {
  private events: AuditEvent[] = []
  private deviceSigningKey: string
  /** When true, every appended event is mirrored to the on-disk JSONL file. */
  private persist: boolean
  private file?: string
  private keyFile?: string

  constructor(signingKey?: string) {
    if (signingKey) {
      // Caller-managed key: stay in memory, never touch the keychain or disk.
      this.deviceSigningKey = signingKey
      this.persist = false
      return
    }

    this.persist = true
    try {
      const base = join(app.getPath('userData'), 'selfimpulse-cowork')
      this.file = join(base, 'audit-ledger.jsonl')
      this.keyFile = join(base, 'audit-ledger.key')
      mkdirSync(base, { recursive: true })
      this.deviceSigningKey = this.loadOrCreateKey()
      this.load()
    } catch (error) {
      // No keychain / no userData: degrade to an in-memory chain rather than
      // crash the subsystem, and make the gap visible.
      this.persist = false
      this.deviceSigningKey = randomBytes(32).toString('hex')
      console.error('[selfimpulse-audit] ledger persistence unavailable, using in-memory chain:', error)
    }
  }

  /**
   * Deterministic canonical JSON serialization (sorted keys, stable formatting).
   */
  public canonicalJson(obj: unknown): string {
    if (obj === null || typeof obj !== 'object') {
      return JSON.stringify(obj)
    }
    if (Array.isArray(obj)) {
      return '[' + obj.map((item) => this.canonicalJson(item)).join(',') + ']'
    }
    const record = obj as Record<string, unknown>
    const keys = Object.keys(record).sort()
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + this.canonicalJson(record[k])).join(',') + '}'
  }

  public sha256(content: string): string {
    return createHash('sha256').update(content, 'utf8').digest('hex')
  }

  public signHash(hash: string): string {
    return createHmac('sha256', this.deviceSigningKey).update(hash, 'utf8').digest('hex')
  }

  public appendEvent(params: {
    runId: string
    actor: { type: 'user' | 'agent' | 'system'; id: string }
    type: string
    payload: Record<string, unknown>
  }): AuditEvent {
    const seq = this.events.length
    const ts = new Date().toISOString()
    const prevHash = seq === 0 ? GENESIS_HASH : this.events[seq - 1].hash
    const payloadHash = this.sha256(this.canonicalJson(params.payload))

    const eventCore = {
      seq,
      ts,
      runId: params.runId,
      actor: params.actor,
      type: params.type,
      payloadHash
    }
    const hash = this.sha256(prevHash + this.canonicalJson(eventCore))
    const signature = this.signHash(hash)

    const event: AuditEvent = {
      seq,
      ts,
      runId: params.runId,
      actor: params.actor,
      type: params.type,
      payload: params.payload,
      payloadHash,
      prevHash,
      hash,
      signature
    }

    this.events.push(event)
    if (this.persist && this.file) {
      try {
        appendFileSync(this.file, JSON.stringify(event) + '\n', 'utf8')
      } catch (error) {
        // The in-memory chain stays intact; the write gap is made visible.
        console.error('[selfimpulse-audit] failed to persist audit event:', error)
      }
    }
    return event
  }

  public verifyChain(): {
    valid: boolean
    verifiedCount: number
    brokenSeq?: number
    reason?: string
  } {
    for (let i = 0; i < this.events.length; i++) {
      const current = this.events[i]
      const expectedPrev = i === 0 ? GENESIS_HASH : this.events[i - 1].hash

      if (current.prevHash !== expectedPrev) {
        return {
          valid: false,
          verifiedCount: i,
          brokenSeq: i,
          reason: `Chain broken at seq ${i}: prevHash mismatch. Expected ${expectedPrev.slice(0, 12)}..., found ${current.prevHash.slice(0, 12)}...`
        }
      }

      const recomputedPayloadHash = this.sha256(this.canonicalJson(current.payload))
      if (recomputedPayloadHash !== current.payloadHash) {
        return {
          valid: false,
          verifiedCount: i,
          brokenSeq: i,
          reason: `Tampering detected at seq ${i}: payload hash mismatch`
        }
      }

      const eventCore = {
        seq: current.seq,
        ts: current.ts,
        runId: current.runId,
        actor: current.actor,
        type: current.type,
        payloadHash: current.payloadHash
      }
      const recomputedHash = this.sha256(current.prevHash + this.canonicalJson(eventCore))
      if (recomputedHash !== current.hash) {
        return {
          valid: false,
          verifiedCount: i,
          brokenSeq: i,
          reason: `Block hash mismatch at seq ${i}`
        }
      }

      const expectedSig = this.signHash(current.hash)
      if (expectedSig !== current.signature) {
        return {
          valid: false,
          verifiedCount: i,
          brokenSeq: i,
          reason: `Invalid device signature at seq ${i}`
        }
      }
    }

    return {
      valid: true,
      verifiedCount: this.events.length
    }
  }

  public query(filter?: { runId?: string; type?: string; limit?: number }): AuditEvent[] {
    let result = this.events
    if (filter?.runId) {
      result = result.filter((e) => e.runId === filter.runId)
    }
    if (filter?.type) {
      result = result.filter((e) => e.type === filter.type)
    }
    if (filter?.limit && filter.limit > 0) {
      result = result.slice(-filter.limit)
    }
    return [...result]
  }

  public exportSiemJsonl(): string {
    return this.events.map((e) => JSON.stringify(e)).join('\n')
  }

  public getLength(): number {
    return this.events.length
  }

  /** Load the on-disk chain and verify it, reporting any tampering. */
  private load(): void {
    if (!this.file) return
    let text: string
    try {
      text = readFileSync(this.file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      // A transient read failure must not fork the chain: stay in memory.
      this.persist = false
      console.error('[selfimpulse-audit] failed to read ledger, starting in memory:', error)
      return
    }

    const events: AuditEvent[] = []
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue
      try {
        events.push(JSON.parse(raw) as AuditEvent)
      } catch {
        /* A torn final line (a crash mid-append) is skipped, not fatal. */
      }
    }
    this.events = events

    const verification = this.verifyChain()
    if (!verification.valid) {
      this.reportTampering(verification)
    }
  }

  /** Seal the device key with the OS keychain, or create a fresh one. */
  private loadOrCreateKey(): string {
    if (!this.keyFile) throw new Error('ledger key path is not configured')
    if (!canEncrypt()) {
      throw new Error('secure storage is unavailable; the audit device key cannot be sealed')
    }

    let sealed: string | null = null
    try {
      sealed = readFileSync(this.keyFile, 'utf8').trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // An unreadable key must not be silently replaced: a fresh key would make
        // every prior signature unverifiable. Fail closed to an in-memory chain.
        throw new Error(`failed to unseal the audit device key: ${String(error)}`, { cause: error })
      }
      /* First run: no key on disk yet. Fall through and create one. */
    }

    if (sealed !== null) {
      if (!sealed.startsWith('enc:')) {
        // A present-but-unsealed key file is damage, not a fresh start.
        throw new Error('the audit device key file is not in the sealed format')
      }
      const key = safeStorage.decryptString(Buffer.from(sealed.slice(4), 'base64'))
      if (key) return key
      throw new Error('the audit device key could not be decrypted')
    }

    const key = randomBytes(32).toString('hex')
    writeFileSync(this.keyFile, `enc:${safeStorage.encryptString(key).toString('base64')}`, 'utf8')
    return key
  }

  /** Report a broken chain through the runtime audit and error channels. */
  private reportTampering(verification: { brokenSeq?: number; reason?: string }): void {
    const detail = `brokenSeq=${verification.brokenSeq}; ${verification.reason ?? 'chain verification failed'}`
    console.error('[selfimpulse-audit] LEDGER TAMPERING DETECTED:', detail)
    void runtimeAudit
      .record({
        actor: 'system',
        actorId: 'selfimpulse-audit-ledger',
        action: 'audit.ledger_tampering_detected',
        outcome: 'error',
        target: this.file,
        detail
      })
      .catch((error) => console.error('[selfimpulse-audit] failed to report ledger tampering:', error))
  }
}