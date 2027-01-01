/**
 * Merchant identity: the normalization that makes "the same merchant"
 * spellable in exactly one way, plus the small payload guards the rest of
 * the service shares.
 *
 * Identity is host + optional payee pin. Hosts are canonicalized
 * (lowercase, punycode for internationalized labels, root dot and `www.`
 * stripped) so `WWW.Bücher.de`, `bücher.de` and `xn--bcher-kva.de` are one
 * allowlist entry; payee pins are casefolded so `ACME LLC` and `  acme llc `
 * compare equal without depending on the machine's locale.
 */
import { domainToASCII } from 'node:url'
import { CommerceGateError } from './errors'

/**
 * Approximate Unicode casefold: NFKC, trim, lowercase. Deterministic across
 * processes and good enough for payee-name pins and category labels - it never
 * consults the locale.
 */
export function casefold(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase()
}

/** Guard: a string with at least one non-whitespace character. */
export function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

/**
 * Canonical merchant host: trim, lowercase, punycode, strip the trailing root
 * dot, then strip leading `www.` labels while a registrable remainder remains
 * (`www.com` survives as itself). A full URL is tolerated and reduced to its
 * hostname. Throws `commerceGate.host_invalid` for empty input, embedded
 * spaces/slashes, an empty punycode result or a host with no dot - garbage
 * hosts never reach the ledger.
 */
export function normalizeMerchantHost(raw: string): string {
  if (!isNonEmptyString(raw)) {
    throw new CommerceGateError('commerceGate.host_invalid', 'merchant host must be a non-empty string', {
      host: raw
    })
  }
  let host = raw.trim().toLowerCase()
  if (host.includes('://')) {
    try {
      host = new URL(raw.trim()).hostname
    } catch {
      throw new CommerceGateError(
        'commerceGate.host_invalid',
        `merchant host '${raw}' is not a parsable host`,
        { host: raw }
      )
    }
  }
  host = host.replace(/\.$/, '')
  if (host.includes(' ') || host.includes('/') || host.includes('\\')) {
    throw new CommerceGateError(
      'commerceGate.host_invalid',
      `merchant host '${raw}' contains forbidden characters`,
      { host: raw }
    )
  }
  const ascii = domainToASCII(host)
  if (ascii === '') {
    throw new CommerceGateError(
      'commerceGate.host_invalid',
      `merchant host '${raw}' has no punycode form`,
      { host: raw }
    )
  }
  host = ascii.replace(/\.$/, '')
  while (host.startsWith('www.') && host.slice(4).includes('.')) {
    host = host.slice(4)
  }
  if (!host.includes('.')) {
    throw new CommerceGateError(
      'commerceGate.host_invalid',
      `merchant host '${raw}' has no registrable domain`,
      { host: raw }
    )
  }
  return host
}

/**
 * Canonical payee pin: casefolded and non-empty. A pin that matches
 * everything protects nothing, so an empty pin is `commerceGate.host_invalid`.
 */
export function normalizePayeeNamePin(raw: string): string {
  const folded = casefold(raw)
  if (folded.length === 0) {
    throw new CommerceGateError(
      'commerceGate.host_invalid',
      'payeeNamePin must be a non-empty string after trim',
      { payeeNamePin: raw }
    )
  }
  return folded
}

/**
 * Unknown-field refusal for every external command payload: the object may
 * carry exactly the allowed keys. Silent defaults invent policy, so an extra
 * key is the caller's typed error instead.
 */
export function assertOnlyKeys(
  where: string,
  code:
    | 'commerceGate.intent_invalid'
    | 'commerceGate.merchant_invalid'
    | 'commerceGate.cap_invalid'
    | 'commerceGate.hold_invalid',
  obj: object,
  allowed: ReadonlyArray<string>
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new CommerceGateError(code, `${where}: unknown field '${key}' (allowed: ${allowed.join(', ')})`, {
        field: key,
        allowed
      })
    }
  }
}

/** Host comparison that never throws: full normalization, lowercase fallback. */
export function safeMerchantHost(raw: string): string {
  try {
    return normalizeMerchantHost(raw)
  } catch {
    return String(raw ?? '').trim().toLowerCase()
  }
}
