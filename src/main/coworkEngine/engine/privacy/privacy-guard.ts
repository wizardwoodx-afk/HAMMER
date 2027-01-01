// The enforcement funnel every other module calls.
//
//   detect -> policy -> consent -> redact -> ledger -> retain
//
// Four entry points cover the trust boundaries: tool output reads, outbound
// egress, archival memory writes, and structured external SaaS results. Every
// scan lands in the ledger — an unrecorded PII scan is a compliance breach, so
// ledger failures fail the whole operation. Callers always receive sanitized
// copies; inputs are never mutated.
//
// Effect mapping: block -> withhold spans / PRIVACY_POLICY_BLOCKED,
// redact -> mask, ask -> mask plus a consent gate, allow -> pass.

import type { PiiEntityKind, RiskTier } from '../shared/domainConstants'
import { domainError, attempt } from './types'
import type { Result } from './types'
import { detectAll, DETECTOR_META } from './pii/detectors'
import type { PiiFinding } from './pii/detectors'
import { redactText, redactRecord, riskTierForFindings } from './pii/redactor'
import { privacyRepositories } from './types'
import { policyEngine } from './policy-engine'
import { consent, consentError } from './consent'

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function uniqueKinds(findings: ReadonlyArray<PiiFinding>): PiiEntityKind[] {
  return [...new Set(findings.map((f) => f.kind))]
}

function highSeverityKinds(kinds: ReadonlyArray<PiiEntityKind>): PiiEntityKind[] {
  return kinds.filter((kind) => DETECTOR_META[kind].severity === 'high')
}

/** Replace finding spans with a withheld marker, applied last-to-first. */
function withholdSpans(text: string, findings: ReadonlyArray<PiiFinding>): string {
  let out = text
  for (let i = findings.length - 1; i >= 0; i--) {
    const finding = findings[i]
    if (finding === undefined) continue
    out = out.slice(0, finding.start) + '[withheld by privacy policy]' + out.slice(finding.end)
  }
  return out
}

/** Record a scan without persisting raw finding values. */
async function recordScan(
  subject: string,
  subjectRef: string,
  findings: ReadonlyArray<PiiFinding>,
  redactionApplied: boolean,
  riskTier: RiskTier,
): Promise<void> {
  const masked = findings.map((finding) => ({
    kind: finding.kind,
    start: finding.start,
    end: finding.end,
    masked: finding.masked,
    confidence: finding.confidence,
    // The context window can contain adjacent PII that belongs to a different
    // finding, so it must pass through the canonical redactor before it is
    // written to the compliance ledger.
    context: redactText(finding.context).redacted,
  }))
  const recorded = await privacyRepositories().scanLedger.record({
    subject,
    subjectRef,
    findingsJson: JSON.stringify(masked),
    redactionApplied,
    riskTier,
  })
  if (!recorded.ok) throw recorded.error
}

// ---------------------------------------------------------------------------
// 1. scanToolOutput — agent-visible tool results
// ---------------------------------------------------------------------------

export interface ToolOutputScanResult {
  readonly safeOutput: string
  readonly findings: PiiFinding[]
  readonly tier: RiskTier
  readonly reason: string
}

/** Scan a tool result before the agent reads it. */
export async function scanToolOutput(
  toolName: string,
  output: string,
): Promise<Result<ToolOutputScanResult>> {
  return attempt(async () => {
    const findings = detectAll(output)
    const tier = riskTierForFindings(findings)
    let safeOutput = output
    let reason = 'no entity kinds detected — passed through'
    let redactionApplied = false
    const kinds = uniqueKinds(findings)
    if (kinds.length > 0) {
      const decision = await policyEngine.evaluate({
        principal: 'agent',
        resource: 'pii.*',
        action: 'read',
        entityKinds: kinds,
      })
      if (!decision.ok) throw decision.error
      reason = decision.value.reason
      if (decision.value.effect === 'block') {
        safeOutput = withholdSpans(output, findings)
        redactionApplied = true
      } else if (decision.value.effect === 'redact' || decision.value.effect === 'ask') {
        safeOutput = redactText(output).redacted
        redactionApplied = safeOutput !== output
      }
    }
    await recordScan('tool_output', toolName, findings, redactionApplied, tier)
    return { safeOutput, findings, tier, reason }
  })
}

// ---------------------------------------------------------------------------
// 2. scanEgress — payloads leaving the system boundary
// ---------------------------------------------------------------------------

export interface EgressScanResult {
  readonly allowed: boolean
  readonly sanitized: string
  readonly reason: string
  readonly findings: PiiFinding[]
  readonly tier: RiskTier
}

/**
 * Scan a payload about to leave the trust boundary. A block fails closed with
 * PRIVACY_POLICY_BLOCKED after recording. Non-allow effects mask the payload and
 * gate high-severity kinds on live consent for purpose 'egress'.
 */
export async function scanEgress(
  destination: string,
  payload: string,
): Promise<Result<EgressScanResult>> {
  return attempt(async () => {
    const findings = detectAll(payload)
    const tier = riskTierForFindings(findings)
    const kinds = uniqueKinds(findings)
    if (kinds.length === 0) {
      await recordScan('channel_dispatch', destination, findings, false, tier)
      return { allowed: true, sanitized: payload, reason: 'no entity kinds detected', findings, tier }
    }
    const decision = await policyEngine.evaluate({
      principal: 'agent',
      resource: 'pii.*',
      action: 'egress',
      entityKinds: kinds,
    })
    if (!decision.ok) throw decision.error
    const effect = decision.value.effect
    let sanitized = payload
    let redactionApplied = false
    if (effect === 'block') {
      sanitized = withholdSpans(payload, findings)
      redactionApplied = true
    } else if (effect === 'redact' || effect === 'ask') {
      sanitized = redactText(payload).redacted
      redactionApplied = sanitized !== payload
    }
    await recordScan('channel_dispatch', destination, findings, redactionApplied, tier)
    if (effect === 'block') {
      throw domainError(
        'PRIVACY_POLICY_BLOCKED',
        `Egress to '${destination}' was blocked by privacy policy: ${decision.value.reason}`,
        { details: { destination, kinds: kinds.join(',') } },
      )
    }
    if (effect !== 'allow') {
      const askKinds = effect === 'ask' ? kinds : []
      const needed = [...new Set([...highSeverityKinds(kinds), ...askKinds])]
      if (needed.length > 0) {
        const check = await consent.check('agent', 'egress', needed)
        if (!check.ok) throw check.error
        if (!check.value.allowed) throw consentError(check.value.missingKinds)
      }
    }
    return { allowed: true, sanitized, reason: decision.value.reason, findings, tier }
  })
}

// ---------------------------------------------------------------------------
// 3. scanMemoryWrite — persistence into archival memory
// ---------------------------------------------------------------------------

export interface MemoryWriteScanResult {
  readonly safeContent: string
  readonly findings: PiiFinding[]
  readonly tier: RiskTier
}

/** Soft scan for memory persistence; high-severity kinds are always masked. */
export async function scanMemoryWrite(
  workspaceId: string,
  content: string,
): Promise<Result<MemoryWriteScanResult>> {
  return attempt(async () => {
    const findings = detectAll(content)
    const tier = riskTierForFindings(findings)
    const kinds = uniqueKinds(findings)
    const alwaysMask = highSeverityKinds(kinds)
    let safeContent = content
    let redactionApplied = false
    if (alwaysMask.length > 0) {
      safeContent = redactText(content, { kinds: alwaysMask }).redacted
      redactionApplied = true
    }
    if (kinds.length > 0) {
      const decision = await policyEngine.evaluate({
        principal: 'agent',
        resource: 'pii.*',
        action: 'write',
        entityKinds: kinds,
      })
      if (!decision.ok) throw decision.error
      if (decision.value.effect === 'block') {
        safeContent = withholdSpans(safeContent, detectAll(safeContent))
        redactionApplied = true
      } else if (decision.value.effect === 'redact' || decision.value.effect === 'ask') {
        const secondPass = redactText(safeContent).redacted
        if (secondPass !== safeContent) {
          safeContent = secondPass
          redactionApplied = true
        }
      }
    }
    await recordScan('memory_write', workspaceId, findings, redactionApplied, tier)
    return { safeContent, findings, tier }
  })
}

// ---------------------------------------------------------------------------
// 4. scanComposioResult — structured external SaaS results
// ---------------------------------------------------------------------------

export interface ComposioScanResult {
  readonly redacted: Record<string, unknown>
  readonly findings: PiiFinding[]
  readonly tier: RiskTier
  readonly reason: string
}

/** Sanitize a structured external result before it is shown or persisted. */
export async function scanComposioResult(
  actionSlug: string,
  data: Record<string, unknown>,
): Promise<Result<ComposioScanResult>> {
  return attempt(async () => {
    const { redacted, findings } = redactRecord(data)
    const tier = riskTierForFindings(findings)
    const kinds = uniqueKinds(findings)
    await recordScan('composio_result', actionSlug, findings, findings.length > 0, tier)
    if (kinds.length > 0) {
      const decision = await policyEngine.evaluate({
        principal: 'agent',
        resource: 'pii.*',
        action: 'egress',
        entityKinds: kinds,
      })
      if (!decision.ok) throw decision.error
      if (decision.value.effect === 'block') {
        throw domainError(
          'PRIVACY_POLICY_BLOCKED',
          `Composio result for '${actionSlug}' was blocked by privacy policy: ${decision.value.reason}`,
          { details: { actionSlug, kinds: kinds.join(',') } },
        )
      }
      return { redacted, findings, tier, reason: decision.value.reason }
    }
    return { redacted, findings, tier, reason: 'no entity kinds detected' }
  })
}

export { consentError } from './consent'

export const privacyGuard = {
  scanToolOutput,
  scanEgress,
  scanMemoryWrite,
  scanComposioResult,
} as const
