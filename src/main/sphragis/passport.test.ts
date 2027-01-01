import { describe, expect, it, beforeAll } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassportManager } from './passport'
import { ephemeralSigner } from './signer'

describe('Diabaterion Agent Passport System (APS)', () => {
  const testSigner = ephemeralSigner()
  /* The manager falls back to the working directory when Electron is absent,
   * so the suite gets its own file rather than inheriting whatever a previous
   * run left in the repo. */
  const passportManager = new PassportManager(
    testSigner,
    join(mkdtempSync(join(tmpdir(), 'si-passports-')), 'agent_passports.json')
  )

  beforeAll(() => {
    passportManager.setSigner(testSigner)
  })

  it('initializes and lists default core squad passports', async () => {
    const list = await passportManager.listPassports()
    expect(list.length).toBeGreaterThanOrEqual(4)
    const agentIds = list.map((p) => p.agentId)
    expect(agentIds).toContain('agent')
    expect(agentIds).toContain('coder')
    expect(agentIds).toContain('auditor')
  })

  it('issues a cryptographically signed passport with scoped capabilities', async () => {
    const passport = await passportManager.issuePassport({
      agentId: 'test_runner',
      agentRole: 'E2E Testing Agent',
      principalName: 'Dev Lead',
      capabilities: ['fs.read', 'fs.write'],
      validityHours: 48
    })

    expect(passport.passportId).toBeDefined()
    expect(passport.agentId).toBe('test_runner')
    expect(passport.signature).toBeDefined()
    expect(passport.revoked).toBe(false)
    expect(passport.capabilities).toEqual(['fs.read', 'fs.write'])

    // Verification check
    const verify = await passportManager.verifyPassport(passport.passportId)
    expect(verify.valid).toBe(true)
    expect(verify.reason).toBeUndefined()
  })

  it('permits authorized capabilities and rejects missing capabilities', async () => {
    // Has fs.read, fs.write
    const checkRead = await passportManager.checkAuthority('test_runner', 'fs.read')
    expect(checkRead.allowed).toBe(true)

    // Lacks shell.exec
    const checkShell = await passportManager.checkAuthority('test_runner', 'shell.exec')
    expect(checkShell.allowed).toBe(false)
    expect(checkShell.reason).toContain('lacks required capability')
  })

  it('instantly enforces passport revocation', async () => {
    const passport = await passportManager.getPassport('test_runner')
    expect(passport).not.toBeNull()

    const revoked = await passportManager.revokePassport(
      passport!.passportId,
      'Exceeded error threshold'
    )
    expect(revoked).toBe(true)

    // Verify should fail
    const verify = await passportManager.verifyPassport(passport!.passportId)
    expect(verify.valid).toBe(false)
    expect(verify.reason).toContain('Passport has been revoked')

    // Authority check should block
    const checkAgain = await passportManager.checkAuthority('test_runner', 'fs.read')
    expect(checkAgain.allowed).toBe(false)
    expect(checkAgain.reason).toContain('revoked')
  })

  it('enforces that tool.other does NOT authorize fs.delete or shell.exec for auditor (PROOF for P0 #2)', async () => {
    // Auditor holds ['fs.read', 'tool.other']
    const checkRead = await passportManager.checkAuthority('auditor', 'fs.read')
    expect(checkRead.allowed).toBe(true)

    // Allowed an unmapped non-execute tool (resolves to tool.other)
    const checkOther = await passportManager.checkAuthority('auditor', 'tool.other')
    expect(checkOther.allowed).toBe(true)

    // REFUSED fs.delete
    const checkDelete = await passportManager.checkAuthority('auditor', 'fs.delete')
    expect(checkDelete.allowed).toBe(false)
    expect(checkDelete.reason).toContain('lacks required capability "fs.delete"')

    // REFUSED shell.exec
    const checkShell = await passportManager.checkAuthority('auditor', 'shell.exec')
    expect(checkShell.allowed).toBe(false)
    expect(checkShell.reason).toContain('lacks required capability "shell.exec"')
  })

  it('refuses a hand-edited passport whose capabilities were inflated on disk', async () => {
    const passport = await passportManager.issuePassport({
      agentId: 'tamperer',
      agentRole: 'Test Agent',
      principalName: 'Dev Lead',
      capabilities: ['fs.read'],
      validityHours: 48
    })
    // January-2026-style attack: edit the stored record to add a capability.
    // The capability STRING check passes; cryptographic verification must not.
    passport.capabilities.push('shell.exec')
    passport.allowedRoots = ['*']
    const check = await passportManager.checkAuthority('tamperer', 'shell.exec')
    expect(check.allowed).toBe(false)
    expect(check.reason).toContain('failed verification')
  })

  it('confines named target paths to the passport allowed roots', async () => {
    await passportManager.issuePassport({
      agentId: 'rooted',
      agentRole: 'Test Agent',
      principalName: 'Dev Lead',
      capabilities: ['fs.read'],
      allowedRoots: ['/ws/project'],
      validityHours: 48
    })
    expect((await passportManager.checkAuthority('rooted', 'fs.read', '/ws/project/src/a.ts')).allowed).toBe(true)
    expect((await passportManager.checkAuthority('rooted', 'fs.read', '/ws/other/a.ts')).allowed).toBe(false)
    expect((await passportManager.checkAuthority('rooted', 'fs.read', '/ws/project-evil/a.ts')).allowed).toBe(false)
  })

  it('confines a named target after resolving . and .. segments', async () => {
    await passportManager.issuePassport({
      agentId: 'rooted-traversal',
      agentRole: 'Test Agent',
      principalName: 'Dev Lead',
      capabilities: ['fs.read'],
      allowedRoots: ['/ws/project'],
      validityHours: 48
    })
    /* A raw prefix check accepts these: they START with the root even though
     * they resolve outside it. */
    expect((await passportManager.checkAuthority('rooted-traversal', 'fs.read', '/ws/project/../other/a.ts')).allowed).toBe(false)
    expect((await passportManager.checkAuthority('rooted-traversal', 'fs.read', '/ws/project/sub/../../other/a.ts')).allowed).toBe(false)
    // Segments that stay inside still pass.
    expect((await passportManager.checkAuthority('rooted-traversal', 'fs.read', '/ws/project/src/../src/a.ts')).allowed).toBe(true)
  })
})
