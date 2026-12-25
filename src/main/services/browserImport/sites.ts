/**
 * Site filters for browser-profile import ("Only sites I choose").
 *
 * A site is a bare hostname (`github.com`). Matching is suffix-aware on label
 * boundaries, so a chosen site covers its own subdomains but never a
 * look-alike: `notgithub.com` is not `github.com`, and `github.com.evil.test`
 * is not either. Nothing here reads a browser file; the SQLite readers apply
 * the filter to the host they already parsed.
 */

const MAX_SITES = 100
const MAX_SITE_LENGTH = 253

/**
 * Normalize one pasted value into a site host: accepts a full URL, a
 * `host:port`, a leading dot (cookie domain form) and mixed case; returns null
 * for anything that is not a plain ASCII hostname.
 */
export function normalizeSite(raw: string): string | null {
  if (typeof raw !== 'string') return null
  let value = raw.trim().toLowerCase()
  if (!value) return null
  // A pasted URL: drop the scheme, credentials, port, path, query and hash.
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  value = value.replace(/^.*@/, '')
  value = value.split(/[/?#]/, 1)[0] ?? ''
  value = value.replace(/:\d+$/, '')
  value = value.replace(/^\.+/, '').replace(/\.+$/, '')
  if (!value || value.length > MAX_SITE_LENGTH) return null
  // Hostname or IPv4 shape only: labels of letters/digits/hyphens, no empties.
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(value)) {
    return null
  }
  if (value.includes('..')) return null
  return value
}

/**
 * Parse the dialog's site input into a deduped, bounded list. Accepts one
 * string (comma/space/semicolon/newline separated) or an array of strings.
 * Entries that are not hostnames are dropped, never guessed at.
 */
export function parseSitesList(raw: unknown): string[] {
  const parts: string[] = []
  const push = (value: string): void => {
    parts.push(...value.split(/[\s,;]+/))
  }
  if (typeof raw === 'string') push(raw)
  else if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === 'string') push(item)
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const part of parts) {
    const site = normalizeSite(part)
    if (!site || seen.has(site)) continue
    seen.add(site)
    out.push(site)
    if (out.length >= MAX_SITES) break
  }
  return out
}

/**
 * Does `host` fall under one of the chosen sites? An empty list matches
 * nothing on purpose: "only sites I choose" with no sites chosen must import
 * nothing, never silently import everything.
 */
export function hostMatchesSites(host: string, sites: readonly string[]): boolean {
  const clean = host.trim().toLowerCase().replace(/^\.+/, '')
  if (!clean) return false
  for (const site of sites) {
    if (clean === site || clean.endsWith(`.${site}`)) return true
  }
  return false
}

/** A cookie history/bookmark URL's hostname, or '' when unparseable. */
export function hostOfUrl(url: string): string {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    return parsed.hostname.toLowerCase()
  } catch {
    return ''
  }
}
