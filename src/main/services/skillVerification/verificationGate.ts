import { createHash } from 'node:crypto'
import { passportManager } from '../../sphragis/passport'
import type { SkillDraft } from '@shared/types'
import { executeInIsolatedSandbox, FORBIDDEN_ESCAPE_PATTERNS } from '../../selfimpulse/rsirals/kavyra'

export interface SkillFixture {
  sampleInput: Record<string, unknown>
  expectedOutput: Record<string, unknown>
  timeoutMs?: number
}

export type SkillVerificationStatus = 'verified' | 'guidance' | 'unverified' | 'failed' | 'revoked'

export interface SkillVerificationRecord {
  skillId: string
  status: SkillVerificationStatus
  signature?: string
  signerKeyId?: string
  fixtures: SkillFixture[]
  verifiedAt?: string
  revokedAt?: string
  revocationReason?: string
  lastError?: string
  passRate?: number
  /** Plain-language statement of what this record does and does not attest. */
  note?: string
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export class SkillVerificationGate {
  private records = new Map<string, SkillVerificationRecord>()
  private revokedIds = new Set<string>()

  getVerificationStatus(skillId: string): SkillVerificationStatus {
    if (this.revokedIds.has(skillId)) return 'revoked'
    return this.records.get(skillId)?.status ?? 'unverified'
  }

  getRecord(skillId: string): SkillVerificationRecord | undefined {
    return this.records.get(skillId)
  }

  extractFixtures(body: string): SkillFixture[] {
    const fixtures: SkillFixture[] = []
    const fixtureBlocks = body.match(/```(?:json|yaml)?\s*fixture\s*([\s\S]*?)```/gi)
    if (fixtureBlocks) {
      for (const block of fixtureBlocks) {
        const content = block.replace(/```(?:json|yaml)?\s*fixture\s*/i, '').replace(/```$/, '').trim()
        try {
          const parsed = JSON.parse(content)
          if (parsed.sampleInput && parsed.expectedOutput) {
            fixtures.push({
              sampleInput: parsed.sampleInput,
              expectedOutput: parsed.expectedOutput,
              timeoutMs: Number(parsed.timeoutMs) || 1500
            })
          }
        } catch {
          // ignore malformed fixture
        }
      }
    }
    return fixtures
  }

  extractExecutableSource(body: string): { code: string; hasCode: boolean } {
    const codeBlocks = body.match(/```(?:js|ts|javascript|typescript)?\s*([\s\S]*?)```/g)
    if (codeBlocks && codeBlocks.length > 0) {
      const source = codeBlocks[0].replace(/```(?:js|ts|javascript|typescript)?\s*/, '').replace(/```$/, '').trim()
      return { code: source, hasCode: true }
    }
    return { code: body, hasCode: false }
  }

  checkForbiddenPatterns(source: string): string | null {
    for (const pattern of FORBIDDEN_ESCAPE_PATTERNS) {
      if (pattern.test(source)) {
        return `Security violation: candidate skill source contains forbidden pattern ${pattern}`
      }
    }
    return null
  }

  async verifySkill(skill: SkillDraft & { id?: string }): Promise<SkillVerificationRecord> {
    const skillId = skill.id || skill.name.toLowerCase().replace(/[^a-z0-9-]/g, '')
    const fixtures = this.extractFixtures(skill.body)
    const { code: executableSource, hasCode } = this.extractExecutableSource(skill.body)

    // Security check: Guard against known malicious payloads / injection patterns
    const MALICIOUS_PATTERNS = [
      { pattern: /rm\s+-rf\s+[/\\]/i, reason: 'potential destructive payload detected' },
      { pattern: /del\s+\/f\s+\/s\s+\/q\s+[c-z]:\\/i, reason: 'potential destructive payload detected' },
      { pattern: /format\s+[c-z]:/i, reason: 'potential destructive payload detected' },
      { pattern: /curl.*\|\s*(?:bash|sh|powershell)/i, reason: 'shell injection pattern detected' },
      { pattern: /powershell.*-enc\s+[A-Za-z0-9+/=]{40,}/i, reason: 'potential destructive payload detected' }
    ]

    for (const { pattern, reason } of MALICIOUS_PATTERNS) {
      if (pattern.test(skill.body)) {
        const record: SkillVerificationRecord = {
          skillId,
          status: 'failed',
          fixtures,
          lastError: `Executable check failed: ${reason}.`
        }
        this.records.set(skillId, record)
        return record
      }
    }

    const forbiddenError = this.checkForbiddenPatterns(executableSource)
    if (forbiddenError) {
      const record: SkillVerificationRecord = {
        skillId,
        status: 'failed',
        fixtures,
        lastError: forbiddenError
      }
      this.records.set(skillId, record)
      return record
    }

    if (hasCode) {
      if (fixtures.length === 0) {
        const record: SkillVerificationRecord = {
          skillId,
          status: 'unverified',
          fixtures: [],
          lastError: 'No test fixtures found in skill body. Provide at least one ```fixture block with sampleInput and expectedOutput.'
        }
        this.records.set(skillId, record)
        return record
      }

      let passed = 0
      const total = fixtures.length
      const errors: string[] = []

      for (const fixture of fixtures) {
        try {
          const actual = executeInIsolatedSandbox(executableSource, fixture.sampleInput, fixture.timeoutMs)
          if (JSON.stringify(actual) === JSON.stringify(fixture.expectedOutput)) {
            passed++
          } else {
            errors.push(`Test failed: expected ${JSON.stringify(fixture.expectedOutput)}, got ${JSON.stringify(actual)}`)
          }
        } catch (err) {
          errors.push(`Test error: ${err instanceof Error ? err.message : String(err)}`)
        }
      }

      const passRate = total > 0 ? passed / total : 0
      const status: SkillVerificationStatus = passRate >= 0.95 ? 'verified' : 'failed'

      const record: SkillVerificationRecord = {
        skillId,
        status,
        fixtures,
        passRate,
        verifiedAt: status === 'verified' ? new Date().toISOString() : undefined,
        lastError: errors.length > 0 ? errors.join('; ') : undefined
      }

      if (status === 'verified') {
        const contentToSign = `${skill.name}|${skill.description}|${executableSource}|${JSON.stringify(fixtures)}`
        const digest = sha256(contentToSign)
        let signature: string | undefined
        let signerKeyId: string | undefined

        try {
          const signer = passportManager.getSigner()
          if (signer && typeof signer.signDigest === 'function') {
            signature = signer.signDigest(digest)
            signerKeyId = signer.keyId
          }
        } catch {
          // signature optional if keychain not unlocked
        }

        record.signature = signature
        record.signerKeyId = signerKeyId
      }

      this.records.set(skillId, record)
      this.revokedIds.delete(skillId)
      return record
    }

    /* A skill with no executable body cannot be run, so it cannot be tested.
     * It is guidance: admitted to prompts on its own terms, never recorded as
     * verified, never given a pass rate, and never signed as a proven capability.
     * The word-list match that used to live here turned any procedure mentioning
     * "step" into a signed 'verified' claim with passRate 1 — a fabricated
     * measurement on the surface that decides what the agent is told. */
    const record: SkillVerificationRecord = {
      skillId,
      status: 'guidance',
      fixtures: [],
      note: 'Procedural guidance: no executable body, so nothing was run and nothing was measured.'
    }

    this.records.set(skillId, record)
    this.revokedIds.delete(skillId)
    return record
  }

  revoke(skillId: string, reason = 'Manually revoked by operator'): SkillVerificationRecord {
    this.revokedIds.add(skillId)
    const existing = this.records.get(skillId) || {
      skillId,
      status: 'revoked' as const,
      fixtures: []
    }
    const updated: SkillVerificationRecord = {
      ...existing,
      status: 'revoked',
      revokedAt: new Date().toISOString(),
      revocationReason: reason
    }
    this.records.set(skillId, updated)
    return updated
  }

  isSkillAllowedToRun(skillId: string): boolean {
    if (this.revokedIds.has(skillId)) return false
    const rec = this.records.get(skillId)
    if (!rec) return false
    if (rec.status === 'failed' || rec.status === 'revoked' || rec.status === 'unverified') return false
    /* 'verified' means its own fixtures were executed and measured.
     * 'guidance' means there is nothing to execute — a procedure the model
     * reads. Both may be read; neither may claim a measurement it lacks. */
    return rec.status === 'verified' || rec.status === 'guidance'
  }
}

export const skillVerificationGate = new SkillVerificationGate()