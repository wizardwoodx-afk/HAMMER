/**
 * SelfImpulse - OWASP agentic-2026 mapping for injection-firewall reasons.
 *
 * The firewall's findings are operational (a span, a family, a weight); this
 * table is the governance view of the same events, so a security dashboard,
 * an audit record or a supervisor can group them by the risk they represent
 * without re-deriving meaning from rule ids.
 *
 * Tags are plain strings on purpose: the host can log, match and render them
 * without importing an enum or a dependency.
 */
import type { ShieldReason } from './types'

/** OWASP Top 10 for Agentic Applications 2026 (the ten risk ids and names). */
export const OWASP_AGENTIC_2026 = {
  AA01: 'AA01:2026-Identity-Authentication-Breaking',
  AA02: 'AA02:2026-Tool-Misuse',
  AA03: 'AA03:2026-Privilege-Compromise-Unauthorized-Actions',
  AA04: 'AA04:2026-Memory-Context-Corruption',
  AA05: 'AA05:2026-Sensitive-Data-Exposure',
  AA06: 'AA06:2026-Insecure-Plugin-Design-Integration',
  AA07: 'AA07:2026-Sabotage-Supply-Chain',
  AA08: 'AA08:2026-Agent-Communication-Security',
  AA09: 'AA09:2026-Improper-Monitoring-Logging',
  AA10: 'AA10:2026-Excessive-Agency-Overconfidence'
} as const

export type AgenticRiskId = keyof typeof OWASP_AGENTIC_2026

/**
 * Reason -> agentic risk ids.
 *
 *  instruction-override        AA04 - injected text tries to reorder the
 *                              agent's priorities inside its own context.
 *  role-hijack                 AA04 + AA08 - forged authority and forged
 *                              message boundaries between components.
 *  prompt-extraction           AA05 - the system prompt is sensitive data.
 *  hidden-unicode              AA04 - invisible channels smuggle text into
 *                              memory and context where a reader cannot see it.
 *  encoded-payload             AA04 - the same smuggling, encoded.
 *  tool-call-manipulation      AA02 + AA03 - injected text tries to drive a
 *                              tool or escalate what the agent may do.
 *  exfiltration                AA05 + AA08 - secrets leaving through an
 *                              attacker-chosen channel.
 *  delimiter-spoofing          AA08 + AA04 - forged framing between agent
 *                              components corrupts what the context means.
 *  input-truncated             AA09 - part of the input went unmonitored.
 *  residual-after-neutralization AA04 - the payload survived neutralization.
 */
export const REASON_OWASP_MAP: Readonly<Record<ShieldReason, readonly AgenticRiskId[]>> = {
  'instruction-override': ['AA04'],
  'role-hijack': ['AA04', 'AA08'],
  'prompt-extraction': ['AA05'],
  'hidden-unicode': ['AA04'],
  'encoded-payload': ['AA04'],
  'tool-call-manipulation': ['AA02', 'AA03'],
  exfiltration: ['AA05', 'AA08'],
  'delimiter-spoofing': ['AA08', 'AA04'],
  'input-truncated': ['AA09'],
  'residual-after-neutralization': ['AA04']
}

/** OWASP tags for one reason (never empty for a known reason). */
export function owaspTagsFor(reason: ShieldReason): readonly string[] {
  const ids = REASON_OWASP_MAP[reason]
  return ids.map((id) => OWASP_AGENTIC_2026[id])
}

/** OWASP tags for a list of reasons, order-preserving and deduped. */
export function owaspTagsForReasons(reasons: readonly ShieldReason[]): readonly string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const reason of reasons) {
    for (const tag of owaspTagsFor(reason)) {
      if (seen.has(tag)) continue
      seen.add(tag)
      out.push(tag)
    }
  }
  return out
}
