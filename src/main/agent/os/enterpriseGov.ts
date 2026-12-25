import { createHash, createPublicKey, randomBytes, randomUUID, verify as cryptoVerify } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  EnterprisePolicyBundle,
  EnterpriseRole,
  HumanOnlyTask,
  NhiManifest,
  OidcSessionInfo,
  SpanRecord,
  VaultMode,
} from '@shared/osContracts'
import { APP_VERSION } from '@shared/constants'
import type { ModeController } from './modeController'
import type { ProvenanceHashLedger } from './temporalMemory'
import { Ed25519Keyring, verifyWithEd25519 } from './vaultCrypto'
import type { VaultStore } from './vaultStore'

const ROLE_CAPABILITIES: Record<EnterpriseRole, ReadonlySet<string>> = {
  viewer: new Set(['vault.read', 'audit.read', 'memory.read']),
  operator: new Set(['vault.read', 'audit.read', 'memory.read', 'task.run', 'tool.execute', 'cow.diff']),
  approver: new Set([
    'vault.read',
    'audit.read',
    'memory.read',
    'task.run',
    'tool.execute',
    'cow.diff',
    'proposal.approve',
    'human_task.sign_off',
    'cow.commit',
    'cow.rollback',
  ]),
  security_admin: new Set([
    'vault.read',
    'audit.read',
    'memory.read',
    'task.run',
    'tool.execute',
    'cow.diff',
    'proposal.approve',
    'human_task.sign_off',
    'cow.commit',
    'cow.rollback',
    'policy.apply',
    'airgap.toggle',
    'source.unlearn',
    'work.wipe',
    'audit.export',
  ]),
}

export interface PkceChallenge {
  state: string
  codeVerifier: string
  codeChallenge: string
  authUrl: string
}

export interface JwtClaims {
  sub: string
  email?: string
  role?: EnterpriseRole
  org_id?: string
  iss?: string
  aud?: string | string[]
  exp?: number
  nbf?: number
  [key: string]: unknown
}

export interface JwkKey {
  kid?: string
  kty: string
  crv?: string
  x?: string
  n?: string
  e?: string
  alg?: string
}

function base64UrlToBuf(input: string): Buffer {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4))
  return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64')
}

export class OidcWorkAuthManager {
  private readonly pendingPkce = new Map<string, PkceChallenge>()

  constructor(private readonly getWorkStore: () => VaultStore | undefined) {}

  startOidcPkce(issuer: string, clientId: string, redirectUri: string, scope = 'openid profile email'): PkceChallenge {
    const state = randomBytes(16).toString('hex')
    const codeVerifier = randomBytes(32).toString('base64url')
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url')
    const base = issuer.replace(/\/+$/, '')
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope,
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    })
    const ch: PkceChallenge = {
      state,
      codeVerifier,
      codeChallenge,
      authUrl: `${base}/authorize?${params.toString()}`,
    }
    this.pendingPkce.set(state, ch)
    return ch
  }

  consumePkceState(state: string): PkceChallenge | null {
    const ch = this.pendingPkce.get(state) ?? null
    if (ch) this.pendingPkce.delete(state)
    return ch
  }

  verifyJwt(
    jwt: string,
    keyOrJwks: string | { keys: JwkKey[] },
    expectedIssuer: string,
    expectedAudience: string,
    nowSec = Math.floor(Date.now() / 1000)
  ): { ok: boolean; claims?: JwtClaims; reason?: string } {
    const parts = jwt.split('.')
    if (parts.length !== 3) return { ok: false, reason: 'Malformed JWT' }
    const [hdrB64, payB64, sigB64] = parts as [string, string, string]
    let header: { alg?: string; kid?: string }
    let claims: JwtClaims
    try {
      header = JSON.parse(base64UrlToBuf(hdrB64).toString('utf8')) as { alg?: string; kid?: string }
      claims = JSON.parse(base64UrlToBuf(payB64).toString('utf8')) as JwtClaims
    } catch {
      return { ok: false, reason: 'Invalid JWT JSON' }
    }

    const signingInput = Buffer.from(`${hdrB64}.${payB64}`, 'utf8')
    const sigBuf = base64UrlToBuf(sigB64)

    let verified = false
    try {
      if (typeof keyOrJwks === 'string') {
        const keyObj = createPublicKey(keyOrJwks)
        if (header.alg === 'EdDSA') {
          verified = cryptoVerify(null, signingInput, keyObj, sigBuf)
        } else if (header.alg === 'RS256') {
          verified = cryptoVerify('RSA-SHA256', signingInput, keyObj, sigBuf)
        }
      } else {
        const candidate =
          keyOrJwks.keys.find((k) => !header.kid || k.kid === header.kid) ?? keyOrJwks.keys[0]
        if (candidate) {
          const keyObj = createPublicKey({ key: candidate as unknown as JsonWebKey, format: 'jwk' })
          if (header.alg === 'EdDSA') {
            verified = cryptoVerify(null, signingInput, keyObj, sigBuf)
          } else if (header.alg === 'RS256') {
            verified = cryptoVerify('RSA-SHA256', signingInput, keyObj, sigBuf)
          }
        }
      }
    } catch {
      verified = false
    }

    if (!verified) return { ok: false, reason: 'Invalid JWT signature' }
    if (claims.iss !== expectedIssuer) return { ok: false, reason: 'Issuer mismatch' }
    const audOk = Array.isArray(claims.aud)
      ? claims.aud.includes(expectedAudience)
      : claims.aud === expectedAudience
    if (!audOk) return { ok: false, reason: 'Audience mismatch' }
    if (typeof claims.exp !== 'number' || claims.exp <= nowSec) return { ok: false, reason: 'Token expired' }
    if (typeof claims.nbf === 'number' && claims.nbf > nowSec) return { ok: false, reason: 'Token not yet valid' }
    if (!claims.sub) return { ok: false, reason: 'Missing subject' }

    return { ok: true, claims }
  }

  setSession(session: OidcSessionInfo): void {
    this.getWorkStore()?.setKv('oidc_session', session)
  }

  getSession(nowMs = Date.now()): OidcSessionInfo | null {
    const s = this.getWorkStore()?.getKv<OidcSessionInfo>('oidc_session') ?? null
    if (!s) return null
    const expMs = Date.parse(s.expiresAtIso)
    const timedOut = s.idleTimeoutMs > 0 && nowMs - s.lastActivityAtMs > s.idleTimeoutMs
    const expired = !Number.isFinite(expMs) || expMs <= nowMs
    if (timedOut || expired) {
      return { ...s, locked: true }
    }
    return s
  }

  touchActivity(nowMs = Date.now()): void {
    const s = this.getSession(nowMs)
    if (!s || s.locked) return
    this.setSession({ ...s, lastActivityAtMs: nowMs })
  }

  lockWork(nowMs = Date.now()): void {
    const s = this.getWorkStore()?.getKv<OidcSessionInfo>('oidc_session')
    if (!s) return
    this.setSession({ ...s, locked: true, lastActivityAtMs: nowMs })
  }

  unlockWithVerifiedJwt(
    jwt: string,
    keyOrJwks: string | { keys: JwkKey[] },
    expectedIssuer: string,
    expectedAudience: string,
    idleTimeoutMs = 15 * 60_000,
    nowMs = Date.now()
  ): { ok: boolean; session?: OidcSessionInfo; reason?: string } {
    const res = this.verifyJwt(jwt, keyOrJwks, expectedIssuer, expectedAudience, Math.floor(nowMs / 1000))
    if (!res.ok || !res.claims) return { ok: false, reason: res.reason }
    const role: EnterpriseRole =
      res.claims.role && Object.hasOwn(ROLE_CAPABILITIES, res.claims.role) ? res.claims.role : 'operator'
    const session: OidcSessionInfo = {
      authenticated: true,
      subject: res.claims.sub,
      email: res.claims.email ?? `${res.claims.sub}@enterprise.local`,
      role,
      orgId: res.claims.org_id ?? 'default-org',
      expiresAtIso: new Date((res.claims.exp ?? 0) * 1000).toISOString(),
      locked: false,
      idleTimeoutMs,
      lastActivityAtMs: nowMs,
    }
    this.setSession(session)
    return { ok: true, session }
  }
}

export class RbacNhiEnforcer {
  private readonly manifests = new Map<string, NhiManifest>()

  registerNhi(manifest: NhiManifest): void {
    this.manifests.set(manifest.nhiId, {
      ...manifest,
      allowedCapabilities: [...manifest.allowedCapabilities],
    })
  }

  authorize(
    role: EnterpriseRole,
    nhiId: string,
    capability: string,
    spendUsd = 0
  ): { allowed: boolean; reason?: string } {
    const roleSet = ROLE_CAPABILITIES[role]
    if (!roleSet || !roleSet.has(capability)) {
      return { allowed: false, reason: `RBAC denied: role "${role}" lacks "${capability}"` }
    }
    const nhi = this.manifests.get(nhiId)
    if (nhi) {
      if (!nhi.allowedCapabilities.includes(capability)) {
        return { allowed: false, reason: `NHI denied: "${nhiId}" lacks "${capability}"` }
      }
      if (spendUsd > nhi.maxSpendUsd) {
        return { allowed: false, reason: `NHI spend cap ($${nhi.maxSpendUsd}) exceeded` }
      }
    }
    return { allowed: true }
  }
}

export function loadMdmPolicyBundle(
  mode: ModeController,
  verifyingPublicKeyPem: string,
  explicitPath?: string
): { loaded: boolean; path?: string; reason?: string } {
  const candidates = [
    explicitPath,
    process.env.SI_MDM_POLICY_PATH,
    process.platform === 'win32'
      ? join(process.env.ProgramData || 'C:\\ProgramData', 'SelfImpulse', 'enterprise-policy.json')
      : '/Library/Managed Preferences/com.selfimpulse.policy.json',
  ].filter((p): p is string => Boolean(p))

  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const bundle = JSON.parse(readFileSync(p, 'utf8')) as EnterprisePolicyBundle
      const applied = mode.applyEnterprisePolicy(bundle, verifyingPublicKeyPem)
      if (!applied) return { loaded: false, path: p, reason: 'Invalid Ed25519 signature or rollback version' }
      return { loaded: true, path: p }
    } catch (err) {
      return { loaded: false, path: p, reason: err instanceof Error ? err.message : String(err) }
    }
  }
  return { loaded: false, reason: 'No MDM policy file found' }
}

export class EnterpriseAuditExporter {
  constructor(
    private readonly getStore: (vault: VaultMode) => VaultStore | undefined,
    private readonly keyring: Ed25519Keyring
  ) {}

  recordSpan(span: SpanRecord): void {
    const store = this.getStore(span.vault)
    if (!store) return
    store
      .getDatabase()
      .prepare(
        `INSERT INTO otlp_spans (span_id, trace_id, vault, ts, payload_enc) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(span_id) DO NOTHING`
      )
      .run(span.spanId, span.traceId, span.vault, new Date(span.startedAtMs).toISOString(), store.encryptJson(span))
  }

  listSpans(vault: VaultMode): SpanRecord[] {
    const store = this.getStore(vault)
    if (!store) return []
    const rows = store
      .getDatabase()
      .prepare(`SELECT payload_enc FROM otlp_spans WHERE vault = ? ORDER BY ts ASC`)
      .all(vault) as Array<{ payload_enc: string }>
    return rows.map((r) => store.decryptJson<SpanRecord>(r.payload_enc))
  }

  exportOtlpJson(vault: VaultMode): string {
    const spans = this.listSpans(vault)
    return JSON.stringify(
      {
        resourceSpans: [
          {
            resource: {
              attributes: [
                { key: 'service.name', value: { stringValue: 'selfimpulse-desktop' } },
                { key: 'selfimpulse.vault', value: { stringValue: vault } },
              ],
            },
            scopeSpans: [
              {
                scope: { name: 'selfimpulse.os', version: APP_VERSION },
                spans: spans.map((s) => ({
                  traceId: s.traceId,
                  spanId: s.spanId,
                  parentSpanId: s.parentSpanId,
                  name: s.name,
                  startTimeUnixNano: String(s.startedAtMs * 1_000_000),
                  endTimeUnixNano: String((s.startedAtMs + s.durationMs) * 1_000_000),
                  status: { code: s.status === 'ok' ? 1 : 2 },
                  attributes: [
                    ...(s.tokens !== undefined ? [{ key: 'llm.tokens', value: { intValue: s.tokens } }] : []),
                    ...(s.costUsd !== undefined ? [{ key: 'llm.cost_usd', value: { doubleValue: s.costUsd } }] : []),
                    ...(s.errorClass ? [{ key: 'error.class', value: { stringValue: s.errorClass } }] : []),
                  ],
                })),
              },
            ],
          },
        ],
      },
      null,
      2
    )
  }

  exportSiemCef(vault: VaultMode, ledger: ProvenanceHashLedger): string {
    const entries = ledger.getEntries(vault)
    return entries
      .map(
        (e) =>
          `CEF:0|SelfImpulse|DesktopOS|${APP_VERSION}|${e.action}|${e.action}|3|rt=${e.ts} suser=${e.actorNhId} cs1=${e.vault} cs1Label=Vault cs2=${e.hash} cs2Label=LedgerHash`
      )
      .join('\n')
  }

  exportEuAiActBundle(vault: VaultMode, ledger: ProvenanceHashLedger): string {
    const verification = ledger.verifyChain()
    const entries = ledger.getEntries(vault)
    const spans = this.listSpans(vault)
    const body = {
      standard: 'EU-AI-Act-Article-12',
      exportedAtIso: new Date().toISOString(),
      vault,
      chainVerified: verification.ok,
      brokenAtSeq: verification.brokenAtSeq ?? null,
      ledgerCount: entries.length,
      spanCount: spans.length,
      entries,
      spans,
    }
    const serialized = JSON.stringify(body)
    const kp = this.keyring.getOrCreateKeypair()
    const manifestSigEd25519 = this.keyring.sign(serialized)
    return JSON.stringify({ ...body, manifestSigEd25519, publicKeyPem: kp.publicKeyPem }, null, 2)
  }
}

export function verifyEnterpriseSkillPack(
  manifestJson: string,
  sigEd25519: string,
  orgPublicKeyPem: string
): boolean {
  return verifyWithEd25519(manifestJson, sigEd25519, orgPublicKeyPem)
}

export class HumanSignOffBoard {
  constructor(
    private readonly getStore: (vault: VaultMode) => VaultStore | undefined,
    private readonly keyring: Ed25519Keyring
  ) {}

  createTask(vault: VaultMode, title: string, assigneeRole: EnterpriseRole = 'approver'): HumanOnlyTask {
    const task: HumanOnlyTask = {
      id: `htask_${randomUUID().slice(0, 10)}`,
      vault,
      title,
      status: 'pending',
      assigneeRole,
      createdAt: new Date().toISOString(),
    }
    this.getStore(vault)
      ?.getDatabase()
      .prepare(
        `INSERT INTO human_tasks (id, vault, title, status, assignee_role, created_at) VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(task.id, vault, title, task.status, assigneeRole, task.createdAt)
    return task
  }

  signOff(
    vault: VaultMode,
    taskId: string,
    actorId: string,
    actorRole: EnterpriseRole,
    decision: 'signed_off' | 'rejected'
  ): HumanOnlyTask | null {
    if (actorRole !== 'approver' && actorRole !== 'security_admin') {
      throw new Error(`Role "${actorRole}" cannot sign off human-only tasks`)
    }
    const store = this.getStore(vault)
    if (!store) return null
    const sigEd25519 = this.keyring.sign(JSON.stringify({ taskId, actorId, actorRole, decision }))
    store
      .getDatabase()
      .prepare(`UPDATE human_tasks SET status = ?, signed_off_by = ?, sig_ed25519 = ? WHERE id = ? AND vault = ?`)
      .run(decision, actorId, sigEd25519, taskId, vault)
    const row = store
      .getDatabase()
      .prepare(
        `SELECT id, vault, title, status, assignee_role AS assigneeRole, created_at AS createdAt, signed_off_by AS signedOffBy, sig_ed25519 AS sigEd25519
         FROM human_tasks WHERE id = ?`
      )
      .get(taskId) as HumanOnlyTask | undefined
    return row ?? null
  }

  listTasks(vault: VaultMode): HumanOnlyTask[] {
    const store = this.getStore(vault)
    if (!store) return []
    return store
      .getDatabase()
      .prepare(
        `SELECT id, vault, title, status, assignee_role AS assigneeRole, created_at AS createdAt, signed_off_by AS signedOffBy, sig_ed25519 AS sigEd25519
         FROM human_tasks WHERE vault = ? ORDER BY created_at DESC`
      )
      .all(vault) as unknown as HumanOnlyTask[]
  }
}

export interface SignedWipeCommand {
  orgId: string
  action: 'selective_wipe_work'
  issuedAt: string
  nonce: string
  sigEd25519: string
}

export async function executeSignedSelectiveWorkWipe(
  mode: ModeController,
  command: SignedWipeCommand,
  adminPublicKeyPem: string
): Promise<{ wipedVault: 'work'; personalIntact: boolean }> {
  const payload = JSON.stringify({
    orgId: command.orgId,
    action: command.action,
    issuedAt: command.issuedAt,
    nonce: command.nonce,
  })
  if (!verifyWithEd25519(payload, command.sigEd25519, adminPublicKeyPem)) {
    throw new Error('Invalid Ed25519 admin wipe signature')
  }
  const result = mode.selectiveEnterpriseRemoteWipe()
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { session?: { fromPartition: (p: string) => { clearStorageData: () => Promise<void> } } }
    if (electron?.session?.fromPartition) {
      await electron.session.fromPartition('persist:work').clearStorageData()
    }
  } catch {
    // Non-Electron test/CLI runtime
  }
  return result
}
