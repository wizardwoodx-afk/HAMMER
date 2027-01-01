import { randomBytes, timingSafeEqual } from 'node:crypto'

/**
 * The per-session bearer token for the local API.
 *
 * Minted when the app starts, held only in memory, and rotated every launch:
 * a token that leaks from a previous run is worthless. It is deliberately not
 * the gateway's durable per-install token — that one answers to channels that
 * must survive restarts; this one answers to whoever is watching this process.
 */
export class SessionToken {
  readonly value: string

  constructor() {
    this.value = randomBytes(32).toString('base64url')
  }

  /** Constant-time compare. A wrong length is answered before Buffer work. */
  matches(presented: string): boolean {
    const a = Buffer.from(this.value, 'utf8')
    const b = Buffer.from(presented, 'utf8')
    if (a.length !== b.length || a.length === 0) return false
    return timingSafeEqual(a, b)
  }
}

/** Pulls the bearer value out of an Authorization header. No match, no token. */
export function bearerFrom(header: string | undefined): string {
  if (!header) return ''
  const [scheme, ...rest] = header.trim().split(/\s+/)
  if (scheme?.toLowerCase() !== 'bearer') return ''
  return rest.join('')
}
