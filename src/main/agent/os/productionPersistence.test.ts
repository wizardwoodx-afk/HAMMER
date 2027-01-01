import { createSign, generateKeyPairSync } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CommerceMandateBroker,
  createHostOs,
  executeSignedSelectiveWorkWipe,
  generateStandaloneEd25519Keypair,
  signAgentCard,
  signWebBotAuthHeaders,
  signWithEd25519,
  verifyAgentCard,
  verifyEnterpriseSkillPack,
} from './index'

function makeEd25519Jwt(claims: Record<string, unknown>, privateKeyPem: string): string {
  const hdr = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url')
  const pay = Buffer.from(JSON.stringify(claims)).toString('base64url')
  const sig = createSign('sha512') // unused placeholder
  void sig
  const sigB64 = signWithEd25519(`${hdr}.${pay}`, privateKeyPem)
  const urlSafeSig = Buffer.from(sigB64, 'base64').toString('base64url')
  return `${hdr}.${pay}.${urlSafeSig}`
}

describe('Phase 1 & 2 Production Persistence, Ed25519 Cryptography & Enterprise Governance', () => {
  it('persists facts, ledger, CoW backups, and active vault across full SQLite WAL close + reopen', () => {
    const root = mkdtempSync(join(tmpdir(), 'si-prod-persist-'))
    const targetDir = join(root, 'workspace')
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'config.json'), '{"v":1}', 'utf8')

    let commitId: string
    {
      const os1 = createHostOs(root)
      os1.mode.switchVault('work')
      os1.memory.upsertFact({
        vault: 'work',
        subject: 'project-x',
        predicate: 'deadline',
        object: '2026-12-31',
        sourceId: 'client:acme',
        taint: 'USER_DIRECT',
      })
      os1.ledger.append('work', 'nhi:captain:01', 'fact.upsert', ['client:acme'])

      // CoW fork -> modify -> diff -> commit
      os1.cow.forkFile('sh1', targetDir, 'config.json')
      os1.cow.writeShadow('sh1', 'config.json', '{"v":2}')
      const diffs = os1.cow.diffShadow('sh1', targetDir, ['config.json'])
      expect(diffs[0]?.status).toBe('modified')
      expect(diffs[0]?.unifiedDiff).toContain('-{"v":1}')
      expect(diffs[0]?.unifiedDiff).toContain('+{"v":2}')
      commitId = os1.cow.commitShadow('work', 'sh1', targetDir, ['config.json']).commitId
      expect(readFileSync(join(targetDir, 'config.json'), 'utf8')).toBe('{"v":2}')
      os1.mode.closeAll()
    }

    // Reopen fresh instance (simulating full app restart)
    const os2 = createHostOs(root)
    expect(os2.mode.getActiveVault()).toBe('work')
    expect(os2.memory.queryActive('work')).toHaveLength(1)
    expect(os2.ledger.verifyChain().ok).toBe(true)
    expect(os2.ledger.getEntries('work').length).toBeGreaterThanOrEqual(1)

    // Rollback must still work after restart!
    expect(os2.cow.rollback(commitId, 'work')).toBe(true)
    expect(readFileSync(join(targetDir, 'config.json'), 'utf8')).toBe('{"v":1}')

    // 1-Click Unlearning writes Ed25519-signed DeletionCertificate
    const unlearn = os2.memory.unlearnBySourceWithCert('work', 'client:acme')
    expect(unlearn.removed).toBe(1)
    expect(unlearn.certificate?.sigEd25519).toBeTruthy()
    expect(os2.memory.queryActive('work')).toHaveLength(0)

    os2.mode.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  it('aborts CoW commit on 3-way external file conflict', () => {
    const root = mkdtempSync(join(tmpdir(), 'si-cow-conflict-'))
    const targetDir = join(root, 'ws')
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'app.ts'), 'const a = 1', 'utf8')

    const os = createHostOs(root)
    os.cow.forkFile('sh_conflict', targetDir, 'app.ts')
    os.cow.writeShadow('sh_conflict', 'app.ts', 'const a = 2')
    // External mutation happens after fork
    writeFileSync(join(targetDir, 'app.ts'), 'const a = 999', 'utf8')

    expect(() => os.cow.commitShadow('personal', 'sh_conflict', targetDir, ['app.ts'])).toThrow(/3-way conflict/)
    os.mode.closeAll()
    rmSync(root, { recursive: true, force: true })
  })

  it('enforces real Ed25519 signatures across Trusted Surface, Policy anti-rollback, A2A, Web Bot Auth, AP2, and OIDC', async () => {
    const root = mkdtempSync(join(tmpdir(), 'si-ed25519-'))
    const os = createHostOs(root)
    const adminKp = generateStandaloneEd25519Keypair()

    // 1. Trusted Surface Ed25519 + persistent replay protection
    const proposal = os.trustedSurface.signProposal({
      proposalId: 'prop_ed_1',
      taskId: 't1',
      vault: 'work',
      action: 'deploy.production',
      cowDiffSummary: '1 file',
      preMortemRisks: ['downtime'],
      planB: 'rollback',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    })
    expect(proposal.signatureAlg).toBe('ed25519')
    expect(os.trustedSurface.verifyProposal(proposal)).toBe(true)
    expect(os.trustedSurface.verifyProposal(proposal)).toBe(false)

    // 2. Ed25519 Enterprise Policy + anti-rollback version check
    const policyV2 = {
      bundleId: 'ent-pol-2',
      policyVersion: 2,
      allowedDomains: ['api.corp.example'],
      allowedMcpServers: ['corp-jira'],
      requirePiiRedaction: true,
      enforceAirgap: false,
      autonomousSpendCapUsd: 10,
      auditRetentionDays: 180,
      signatureAlg: 'ed25519' as const,
      publicKeyPem: adminKp.publicKeyPem,
      signature: '',
    }
    const payloadV2 = JSON.stringify({
      bundleId: policyV2.bundleId,
      policyVersion: policyV2.policyVersion,
      allowedDomains: policyV2.allowedDomains,
      allowedMcpServers: policyV2.allowedMcpServers,
      requirePiiRedaction: policyV2.requirePiiRedaction,
      enforceAirgap: policyV2.enforceAirgap,
      autonomousSpendCapUsd: policyV2.autonomousSpendCapUsd,
      auditRetentionDays: policyV2.auditRetentionDays,
    })
    policyV2.signature = signWithEd25519(payloadV2, adminKp.privateKeyPem)
    expect(os.mode.applyEnterprisePolicy(policyV2, adminKp.publicKeyPem)).toBe(true)

    // Rollback to v1 must be rejected
    const policyV1 = { ...policyV2, bundleId: 'ent-pol-1', policyVersion: 1, signature: '' }
    policyV1.signature = signWithEd25519(
      JSON.stringify({
        bundleId: policyV1.bundleId,
        policyVersion: policyV1.policyVersion,
        allowedDomains: policyV1.allowedDomains,
        allowedMcpServers: policyV1.allowedMcpServers,
        requirePiiRedaction: policyV1.requirePiiRedaction,
        enforceAirgap: policyV1.enforceAirgap,
        autonomousSpendCapUsd: policyV1.autonomousSpendCapUsd,
        auditRetentionDays: policyV1.auditRetentionDays,
      }),
      adminKp.privateKeyPem
    )
    expect(os.mode.applyEnterprisePolicy(policyV1, adminKp.publicKeyPem)).toBe(false)

    // 3. A2A Card & Web Bot Auth & AP2 Commerce Mandate (Ed25519)
    const card = signAgentCard(
      {
        protocolVersion: '1.0',
        id: 'agent-1',
        name: 'CorpBot',
        capabilities: ['summarize'],
        endpoint: 'https://corp.example/a2a',
        issuedAtIso: new Date().toISOString(),
      },
      adminKp.privateKeyPem,
      adminKp.publicKeyPem
    )
    expect(card.signatureAlg).toBe('ed25519')
    expect(verifyAgentCard(card, adminKp.publicKeyPem)).toBe(true)

    const wba = signWebBotAuthHeaders('POST', 'https://api.corp.example/v1', 'https://selfimpulse.local/bot', adminKp.keyId, adminKp.privateKeyPem)
    expect(wba['Signature-Input']).toContain('alg="ed25519"')

    const ap2 = os.commerce.authorizeX402Signed('cloud-api', 4.5, 'USD', adminKp.privateKeyPem, adminKp.publicKeyPem)
    expect(ap2.authorized).toBe(true)
    expect(CommerceMandateBroker.verifyCommerceMandate(ap2.mandate!)).toBe(true)

    // 4. OIDC EdDSA JWT + RBAC + EU AI Act Art. 12 export
    const idpKp = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const nowSec = Math.floor(Date.now() / 1000)
    const jwt = makeEd25519Jwt(
      {
        sub: 'user-42',
        email: 'ciso@corp.example',
        role: 'security_admin',
        org_id: 'org-acme',
        iss: 'https://idp.corp.example',
        aud: 'selfimpulse-desktop',
        exp: nowSec + 3600,
      },
      idpKp.privateKey
    )
    const oidcRes = os.oidc.unlockWithVerifiedJwt(jwt, idpKp.publicKey, 'https://idp.corp.example', 'selfimpulse-desktop')
    expect(oidcRes.ok).toBe(true)
    expect(os.rbac.authorize('security_admin', 'nhi:host:00', 'work.wipe').allowed).toBe(true)
    expect(os.rbac.authorize('viewer', 'nhi:host:00', 'work.wipe').allowed).toBe(false)

    // 5. Skill Pack Ed25519 & OTLP / CEF / EU AI Act exports
    const skillManifest = JSON.stringify({ name: 'corp-skill', version: '1.0.0' })
    const skillSig = signWithEd25519(skillManifest, adminKp.privateKeyPem)
    expect(verifyEnterpriseSkillPack(skillManifest, skillSig, adminKp.publicKeyPem)).toBe(true)

    const euBundle = JSON.parse(os.auditExporter.exportEuAiActBundle('work', os.ledger)) as { standard: string; chainVerified: boolean }
    expect(euBundle.standard).toBe('EU-AI-Act-Article-12')
    expect(euBundle.chainVerified).toBe(true)

    // 6. Signed Selective Work Wipe leaves Personal intact
    os.memory.upsertFact({
      vault: 'personal',
      subject: 'family',
      predicate: 'trip',
      object: 'June',
      sourceId: 'user:home',
      taint: 'USER_DIRECT',
    })
    const wipeCmd = {
      orgId: 'org-acme',
      action: 'selective_wipe_work' as const,
      issuedAt: new Date().toISOString(),
      nonce: 'n-1',
      sigEd25519: '',
    }
    wipeCmd.sigEd25519 = signWithEd25519(
      JSON.stringify({ orgId: wipeCmd.orgId, action: wipeCmd.action, issuedAt: wipeCmd.issuedAt, nonce: wipeCmd.nonce }),
      adminKp.privateKeyPem
    )
    const wipeRes = await executeSignedSelectiveWorkWipe(os.mode, wipeCmd, adminKp.publicKeyPem)
    expect(wipeRes.wipedVault).toBe('work')
    expect(wipeRes.personalIntact).toBe(true)
    expect(os.memory.queryActive('personal')).toHaveLength(1)
    expect(existsSync(os.mode.getHandle('personal').rootDir)).toBe(true)

    os.mode.closeAll()
    rmSync(root, { recursive: true, force: true })
  })
})
