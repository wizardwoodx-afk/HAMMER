/**
 * The address bar's one pure decision: is this text a page to open, or a
 * phrase to search for? Real browsers answer that the same way this does —
 * an address with a host navigates, anything else (spaces, a bare word) is a
 * search. Kept in shared/ so the rule is unit-testable without the renderer.
 */

export type AddressCheck = { url: string } | { error: string }

/** The built-in search page the omnibox hands phrases to. */
export const SEARCH_PAGE_URL = 'https://html.duckduckgo.com/html/?q='

export function searchUrlFor(query: string): string {
  return `${SEARCH_PAGE_URL}${encodeURIComponent(query)}`
}

/**
 * Is the first segment of `value` (before any `/`, `?` or `#`) host-like:
 * a dotted name, `localhost`, or either with a `:port`? A bare word is not —
 * it is a search phrase, the way a real omnibox reads it.
 */
function looksLikeHost(value: string): boolean {
  const firstSegment = value.split(/[/?#]/, 1)[0] ?? ''
  const host = firstSegment.split(':', 1)[0] ?? ''
  if (!host) return false
  if (host.toLowerCase() === 'localhost') return true
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true
  return host.includes('.')
}

export function normalizeAddress(raw: string): AddressCheck {
  const value = raw.trim()
  if (!value) return { error: 'Enter a web address or a search.' }
  if (value.length > 4096) return { error: 'That web address is too long.' }
  /* A page address never contains raw spaces; a phrase does. The omnibox
     reads a spaced phrase as a search instead of refusing it. */
  if (/\s/.test(value)) return { url: searchUrlFor(value) }
  /* A scheme only when it reads like one: `example.com:8080` and
     `localhost:3000` are hosts with ports, not schemes named after the host. */
  const scheme = /^([a-z][a-z0-9+.-]*):(.*)$/is.exec(value)
  const explicit =
    scheme && !scheme[1].includes('.') && !/^\d/.test(scheme[2])
      ? scheme[1].toLowerCase()
      : null
  if (explicit) {
    if (explicit !== 'http' && explicit !== 'https') {
      return { error: `Only http and https pages open here (not ${explicit}:).` }
    }
    try {
      const parsed = new URL(value)
      if (!parsed.hostname) return { error: 'That address has no host.' }
      /* Credentials in a typed address are never rendered back, bookmarked,
         or persisted: userinfo is dropped before the URL goes anywhere. */
      parsed.username = ''
      parsed.password = ''
      return { url: parsed.href }
    } catch {
      return { error: 'That is not a valid URL.' }
    }
  }
  if (!looksLikeHost(value)) return { url: searchUrlFor(value) }
  try {
    const parsed = new URL(`https://${value}`)
    if (!parsed.hostname) return { error: 'That is not a web address.' }
    parsed.username = ''
    parsed.password = ''
    return { url: parsed.href }
  } catch {
    return { error: 'That is not a web address.' }
  }
}

/* the lock tells the truth about the URL, not about hope */
export function addressSecurity(url: string): 'secure' | 'insecure' | 'none' {
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'https:') return 'secure'
    if (parsed.protocol === 'http:') return 'insecure'
  } catch {
    /* not a URL yet */
  }
  return 'none'
}
