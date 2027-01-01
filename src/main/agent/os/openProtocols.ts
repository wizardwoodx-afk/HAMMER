import { createHmac, randomUUID } from 'node:crypto'
import { signWithEd25519, verifyWithEd25519 } from './vaultCrypto'
import type { VaultStore } from './vaultStore'

export interface WebBotAuthHeaders {
  Signature: string
  'Signature-Input': string
  'Signature-Agent': string
}

/**
 * IETF Web Bot Auth request-signing helper with bounded expiry window.
 * Uses Ed25519 when an Ed25519 private key PEM is provided, or HMAC-SHA256 for legacy callers.
 */
export function signWebBotAuthHeaders(
  method: string,
  url: string,
  agentUri: string,
  keyId: string,
  secretOrEd25519PrivatePem: string,
  nowSec = Math.floor(Date.now() / 1000),
  ttlSec = 60
): WebBotAuthHeaders {
  const expires = nowSec + Math.max(1, Math.min(300, ttlSec))
  const isEd25519 = secretOrEd25519PrivatePem.includes('BEGIN PRIVATE KEY')
  const alg = isEd25519 ? 'ed25519' : 'hmac-sha256'
  const sigInput = `sig1=("@method" "@target-uri" "signature-agent");created=${nowSec};expires=${expires};keyid="${keyId}";alg="${alg}"`
  const base = `${method.toUpperCase()} ${url} ${agentUri} ${nowSec} ${expires}`
  const sig = isEd25519
    ? signWithEd25519(base, secretOrEd25519PrivatePem)
    : createHmac('sha256', secretOrEd25519PrivatePem).update(base).digest('base64')
  return {
    Signature: `sig1=:${sig}:`,
    'Signature-Input': sigInput,
    'Signature-Agent': agentUri,
  }
}

export interface SignedCommerceMandate {
  mandateId: string
  merchant: string
  amountUsd: number
  currency: string
  issuedAtIso: string
  sigEd25519: string
  publicKeyPem: string
}

/**
 * AP2 / UCP / x402 capped machine commerce & micropayment broker.
 * Persists daily spend in SQLite WAL when a VaultStore is attached.
 */
export class CommerceMandateBroker {
  private dailySpentUsd = 0
  private spendDateUtc = new Date().toISOString().slice(0, 10)

  constructor(
    private readonly dailyCapUsd: number,
    private readonly getStore?: () => VaultStore | undefined
  ) {}

  private loadSpentForToday(): number {
    const today = new Date().toISOString().slice(0, 10)
    const store = this.getStore?.()
    if (store) {
      const saved = store.getKv<{ dateUtc: string; spentUsd: number }>('x402_daily_spend')
      if (!saved || saved.dateUtc !== today) return 0
      return Number.isFinite(saved.spentUsd) ? saved.spentUsd : 0
    }
    if (this.spendDateUtc !== today) {
      this.spendDateUtc = today
      this.dailySpentUsd = 0
    }
    return this.dailySpentUsd
  }

  private saveSpentForToday(spentUsd: number): void {
    const today = new Date().toISOString().slice(0, 10)
    const store = this.getStore?.()
    if (store) {
      store.setKv('x402_daily_spend', { dateUtc: today, spentUsd })
      return
    }
    this.spendDateUtc = today
    this.dailySpentUsd = spentUsd
  }

  authorizeX402(amountUsd: number): { authorized: boolean; remainingDailyUsd: number; reason?: string } {
    const current = this.loadSpentForToday()
    if (!Number.isFinite(amountUsd) || amountUsd <= 0) {
      return {
        authorized: false,
        remainingDailyUsd: Math.max(0, this.dailyCapUsd - current),
        reason: 'Invalid amount',
      }
    }
    if (current + amountUsd > this.dailyCapUsd) {
      return {
        authorized: false,
        remainingDailyUsd: Math.max(0, this.dailyCapUsd - current),
        reason: `Daily x402 cap ($${this.dailyCapUsd}) exceeded`,
      }
    }
    const next = current + amountUsd
    this.saveSpentForToday(next)
    return {
      authorized: true,
      remainingDailyUsd: Number((this.dailyCapUsd - next).toFixed(6)),
    }
  }

  authorizeX402Signed(
    merchant: string,
    amountUsd: number,
    currency: string,
    privateKeyPem: string,
    publicKeyPem: string
  ): { authorized: boolean; remainingDailyUsd: number; mandate?: SignedCommerceMandate; reason?: string } {
    const auth = this.authorizeX402(amountUsd)
    if (!auth.authorized) return auth
    const mandateId = `ap2_${randomUUID().slice(0, 12)}`
    const issuedAtIso = new Date().toISOString()
    const payload = JSON.stringify({ mandateId, merchant, amountUsd, currency, issuedAtIso })
    const sigEd25519 = signWithEd25519(payload, privateKeyPem)
    return {
      ...auth,
      mandate: { mandateId, merchant, amountUsd, currency, issuedAtIso, sigEd25519, publicKeyPem },
    }
  }

  static verifyCommerceMandate(mandate: SignedCommerceMandate): boolean {
    const payload = JSON.stringify({
      mandateId: mandate.mandateId,
      merchant: mandate.merchant,
      amountUsd: mandate.amountUsd,
      currency: mandate.currency,
      issuedAtIso: mandate.issuedAtIso,
    })
    return verifyWithEd25519(payload, mandate.sigEd25519, mandate.publicKeyPem)
  }
}
