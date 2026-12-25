import { randomUUID } from 'node:crypto'

export interface RedactionSession {
  id: string
  forward: Map<string, string>
  reverse: Map<string, string>
  counters: Record<string, number>
}

const NEVER_REHYDRATE_KINDS = new Set(['APIKEY', 'CARD', 'SSN'])

export class PiiVaultProxy {
  private readonly sessions = new Map<string, RedactionSession>()

  createSession(id: string = randomUUID()): RedactionSession {
    const s: RedactionSession = {
      id,
      forward: new Map(),
      reverse: new Map(),
      counters: {},
    }
    this.sessions.set(id, s)
    return s
  }

  private tokenFor(session: RedactionSession, kind: string, raw: string): string {
    const existing = session.forward.get(raw)
    if (existing) return existing
    const next = (session.counters[kind] ?? 0) + 1
    session.counters[kind] = next
    const placeholder = `[PII_${kind}_${next}]`
    session.forward.set(raw, placeholder)
    session.reverse.set(placeholder, raw)
    return placeholder
  }

  redact(sessionId: string, text: string): string {
    const session = this.sessions.get(sessionId) ?? this.createSession(sessionId)
    let out = text

    // API keys, JWTs & secret tokens
    out = out.replace(
      /\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g,
      (m) => this.tokenFor(session, 'APIKEY', m)
    )
    // Email addresses
    out = out.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, (m) =>
      this.tokenFor(session, 'EMAIL', m)
    )
    // SSNs
    out = out.replace(/\b\d{3}-\d{2}-\d{4}\b/g, (m) => this.tokenFor(session, 'SSN', m))
    // Credit card numbers (13-19 digits with optional spaces/dashes)
    out = out.replace(/\b(?:\d[ -]*?){13,19}\b/g, (m) => {
      const digits = m.replace(/\D/g, '')
      if (digits.length < 13 || digits.length > 19) return m
      return this.tokenFor(session, 'CARD', m)
    })
    // Phone numbers
    out = out.replace(/(?:\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, (m) =>
      this.tokenFor(session, 'PHONE', m)
    )
    // Local file paths (non-ReDoS Windows drive paths & POSIX home/system paths)
    out = out.replace(/\b[A-Za-z]:\\[^\s"'<>|*?]+/g, (m) => this.tokenFor(session, 'PATH', m))
    out = out.replace(/(?:^|\s)(\/(?:Users|home|var|etc|tmp)\/[^\s"'<>]+)/g, (m, p1: string) =>
      m.replace(p1, this.tokenFor(session, 'PATH', p1))
    )

    return out
  }

  /**
   * Rehydrates safe placeholders (EMAIL, PHONE, PATH) on return; never restores
   * raw API keys, cards, or SSNs into untrusted LLM text unless explicitly allowed.
   */
  rehydrate(sessionId: string, text: string, options: { allowSensitiveKinds?: boolean } = {}): string {
    const session = this.sessions.get(sessionId)
    if (!session) return text
    let out = text
    for (const [placeholder, raw] of session.reverse.entries()) {
      const kindMatch = placeholder.match(/^\[PII_([A-Z]+)_\d+\]$/)
      const kind = kindMatch?.[1] ?? ''
      if (!options.allowSensitiveKinds && NEVER_REHYDRATE_KINDS.has(kind)) continue
      out = out.split(placeholder).join(raw)
    }
    return out
  }

  clearSession(sessionId: string): void {
    this.sessions.delete(sessionId)
  }
}
