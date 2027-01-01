/**
 * SelfImpulse anti-tamper - Content-Security-Policy construction and audit.
 *
 * The app is a desktop shell served from `app://selfimpulse`, so the policy is
 * written for local documents, not a public website:
 *
 *  - `default-src 'self'`, `script-src 'self'` - never `unsafe-inline`,
 *    `unsafe-eval` or `strict-dynamic` (strict-dynamic exists for nonce-served
 *    pages and only weakens a desktop lock).
 *  - `connect-src` starts from the app's own schemes and adds only hosts from
 *    an explicit allowlist, normalized to https, deduplicated and sorted so
 *    the policy is byte-stable for a given allowlist.
 *  - `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`,
 *    `frame-ancestors 'none'` - plugins, base hijacks, form exfiltration and
 *    clickjacking are all closed.
 *  - `style-src` keeps `'unsafe-inline'` by default because the UI framework
 *    injects inline styles; styles cannot execute script, and the strict
 *    option drops it anyway.
 *
 * `inspectCsp` is the audit half: it parses a policy and flags the tokens that
 * quietly undo the lock (wildcards, script inline/eval, remote script hosts).
 */

import { SelfImpulseError } from '@shared/contracts'

export const CSP_BUILDER_VERSION = 1 as const

export const CSP_HEADER_NAMES = {
  enforce: 'Content-Security-Policy',
  reportOnly: 'Content-Security-Policy-Report-Only'
} as const

// ---------------------------------------------------------------------------
// Host normalization
// ---------------------------------------------------------------------------

export interface HostAllowlistResult {
  readonly sources: readonly string[]
  readonly rejected: readonly string[]
}

/** One DNS label: letters, digits, hyphens, or a lone leading `*`. */
const LABEL = /^(?:\*|[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)$/i
const PORT = /^\d{1,5}$/

function normalizeHostCore(host: string): string | null {
  const portSplit = host.split(':')
  if (portSplit.length > 2) return null
  const [name, port] = portSplit as [string, string | undefined]
  if (port !== undefined && (!PORT.test(port) || Number(port) > 65535)) return null
  if (name.length === 0 || name.length > 253) return null
  if (name === 'localhost') return port === undefined ? name : `${name}:${port}`
  const labels = name.split('.')
  if (labels.length < 2) return null
  for (let i = 0; i < labels.length; i++) {
    const label = labels[i] as string
    if (!LABEL.test(label)) return null
    // A wildcard is only meaningful as the leftmost label.
    if (label === '*' && i !== 0) return null
  }
  return port === undefined ? name : `${name}:${port}`
}

/**
 * Turns an allowlist into CSP host sources:
 *  - `api.example.com`  -> `https://api.example.com`
 *  - `*.example.com`    -> `https://*.example.com`
 *  - `https://example.com[:port]` -> kept (host[:port] only - a path is
 *    rejected because a connector host is an origin, not a route)
 *  - `http://...` is rejected unless `allowInsecureHttp`
 *  - anything with a path, whitespace, quote, semicolon or protocol-relative
 *    form is rejected.
 */
export function normalizeHostSources(
  hosts: readonly string[],
  opts: { allowInsecureHttp?: boolean } = {}
): HostAllowlistResult {
  if (!Array.isArray(hosts)) {
    throw new SelfImpulseError('INVALID_INPUT', 'host allowlist must be an array')
  }
  const accepted = new Set<string>()
  const rejected: string[] = []
  for (const raw of hosts) {
    if (typeof raw !== 'string') {
      rejected.push(String(raw))
      continue
    }
    const candidate = raw.trim().toLowerCase()
    if (
      candidate === '' ||
      /[\s"'`;,\\]/.test(candidate) ||
      candidate.startsWith('//')
    ) {
      rejected.push(raw)
      continue
    }
    let scheme: 'https' | 'http' | null = null
    let rest = candidate
    if (candidate.startsWith('https://')) {
      scheme = 'https'
      rest = candidate.slice('https://'.length)
    } else if (candidate.startsWith('http://')) {
      scheme = 'http'
      rest = candidate.slice('http://'.length)
    } else if (candidate.includes('://')) {
      rejected.push(raw)
      continue
    }
    if (rest.includes('/')) {
      rejected.push(raw)
      continue
    }
    if (scheme === 'http' && !opts.allowInsecureHttp) {
      rejected.push(raw)
      continue
    }
    const normalized = normalizeHostCore(rest)
    if (normalized === null) {
      rejected.push(raw)
      continue
    }
    accepted.add(`${scheme ?? 'https'}://${normalized}`)
  }
  return { sources: [...accepted].sort(), rejected }
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

export interface CspOptions {
  /** Extra hosts for fetch/XHR/websocket egress (connector APIs). */
  readonly connectHosts?: readonly string[]
  /** Extra script hosts; keep empty unless unavoidable. */
  readonly scriptHosts?: readonly string[]
  readonly styleHosts?: readonly string[]
  readonly imgHosts?: readonly string[]
  readonly fontHosts?: readonly string[]
  readonly mediaHosts?: readonly string[]
  /** Include the task-workspace file scheme (default true). */
  readonly selfimpulseFile?: boolean
  /** Drop `'unsafe-inline'` from style-src. */
  readonly strictStyles?: boolean
  /** Emit `upgrade-insecure-requests` (default false: local schemes only). */
  readonly upgradeInsecureRequests?: boolean
  /** Reporting API group wired into `report-to`. */
  readonly reportTo?: string
  /** Legacy `report-uri` endpoint. */
  readonly reportUri?: string
}

function appendHosts(base: readonly string[], hosts: readonly string[], option: string): string[] {
  const normalized = normalizeHostSources(hosts)
  if (normalized.rejected.length > 0) {
    throw new SelfImpulseError('INVALID_INPUT', `${option} contains invalid hosts`, {
      details: { rejected: normalized.rejected }
    })
  }
  return [...base, ...normalized.sources]
}

/** Builds the production CSP string for the app's own document. */
export function buildContentSecurityPolicy(opts: CspOptions = {}): string {
  const fileScheme = opts.selfimpulseFile === false ? [] : ['selfimpulse-file:']
  const connect = appendHosts(["'self'", ...fileScheme], opts.connectHosts ?? [], 'connectHosts')
  const script = appendHosts(["'self'"], opts.scriptHosts ?? [], 'scriptHosts')
  const style = appendHosts(
    ["'self'", ...(opts.strictStyles ? [] : ["'unsafe-inline'"])],
    opts.styleHosts ?? [],
    'styleHosts'
  )
  const img = appendHosts(["'self'", 'data:', 'blob:', ...fileScheme], opts.imgHosts ?? [], 'imgHosts')
  const font = appendHosts(["'self'", 'data:'], opts.fontHosts ?? [], 'fontHosts')
  const media = appendHosts(["'self'", 'blob:', ...fileScheme], opts.mediaHosts ?? [], 'mediaHosts')

  const directives: string[] = [
    `default-src 'self'`,
    `script-src ${script.join(' ')}`,
    `style-src ${style.join(' ')}`,
    `img-src ${img.join(' ')}`,
    `font-src ${font.join(' ')}`,
    `connect-src ${connect.join(' ')}`,
    `frame-src ${fileScheme.length > 0 ? fileScheme.join(' ') : "'none'"}`,
    `media-src ${media.join(' ')}`,
    `worker-src 'self'`,
    `object-src 'none'`,
    `base-uri 'none'`,
    `form-action 'none'`,
    `frame-ancestors 'none'`
  ]
  if (opts.upgradeInsecureRequests) directives.push('upgrade-insecure-requests')
  if (opts.reportTo !== undefined && opts.reportTo.length > 0) directives.push(`report-to ${opts.reportTo}`)
  if (opts.reportUri !== undefined && opts.reportUri.length > 0) directives.push(`report-uri ${opts.reportUri}`)
  return directives.join('; ')
}

/** Serializes a Reporting-API `Report-To` group for a named https endpoint. */
export function buildReportToGroups(groupName: string, endpointUrl: string): string {
  if (groupName.length === 0 || !/^https:\/\//.test(endpointUrl)) {
    throw new SelfImpulseError('INVALID_INPUT', 'report-to needs a group name and an https endpoint')
  }
  return JSON.stringify([
    { group: groupName, max_age: 86400, endpoints: [{ url: endpointUrl }] }
  ])
}

// ---------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------

export interface CspProblem {
  readonly directive: string
  readonly token?: string
  readonly severity: 'critical' | 'warning'
  readonly detail: string
}

export interface CspAudit {
  readonly ok: boolean
  readonly directives: Readonly<Record<string, readonly string[]>>
  readonly problems: readonly CspProblem[]
}

const SCRIPT_HOSTILE = new Set(["'unsafe-inline'", "'unsafe-eval'", '*', 'data:', 'http:', 'https:'])

function isRemoteSource(token: string): boolean {
  return /^(?:https?|wss?):\/\//i.test(token) || token === 'http:' || token === 'https:'
}

/** Parses and audits a CSP string against the desktop baseline. */
export function inspectCsp(policy: string): CspAudit {
  if (typeof policy !== 'string' || policy.trim() === '') {
    throw new SelfImpulseError('INVALID_INPUT', 'CSP policy must be a non-empty string')
  }
  const directives: Record<string, string[]> = {}
  for (const part of policy.split(';')) {
    const tokens = part.trim().split(/\s+/).filter((token) => token.length > 0)
    if (tokens.length === 0) continue
    const name = (tokens.shift() as string).toLowerCase()
    if (directives[name] !== undefined) {
      throw new SelfImpulseError('INVALID_INPUT', 'CSP repeats a directive', { details: { name } })
    }
    directives[name] = tokens
  }
  const problems: CspProblem[] = []
  const push = (directive: string, severity: 'critical' | 'warning', detail: string, token?: string): void => {
    problems.push({ directive, severity, detail, token })
  }

  const defaultSrc = directives['default-src']
  if (!defaultSrc) {
    push('default-src', 'critical', 'missing default-src: every other directive falls back to nothing')
  } else {
    for (const token of defaultSrc) {
      if (token === '*' || token === "'unsafe-inline'" || token === "'unsafe-eval'" || isRemoteSource(token)) {
        push('default-src', 'critical', 'default-src must stay local', token)
      }
    }
  }

  const scriptSrc = directives['script-src']
  if (!scriptSrc) {
    push('script-src', 'warning', 'missing script-src: script falls back to default-src')
  } else {
    for (const token of scriptSrc) {
      if (SCRIPT_HOSTILE.has(token) || isRemoteSource(token)) {
        push('script-src', 'critical', 'script-src must not allow inline, eval or remote script', token)
      }
    }
  }

  const objectSrc = directives['object-src']
  if (!objectSrc) {
    push('object-src', 'warning', "missing object-src: plugin content falls back to default-src")
  } else if (!(objectSrc.length === 1 && (objectSrc[0] === "'none'" || objectSrc[0] === 'none'))) {
    push('object-src', 'warning', "object-src should be 'none' on a desktop shell")
  }

  const baseUri = directives['base-uri']
  if (!baseUri) {
    push('base-uri', 'warning', "missing base-uri: a <base> tag can redirect every relative URL")
  } else if (baseUri[0] !== "'none'") {
    push('base-uri', 'warning', "base-uri should be 'none'")
  }

  for (const required of ['frame-ancestors', 'form-action']) {
    if (!directives[required]) push(required, 'warning', `missing ${required}`)
  }

  const styleSrc = directives['style-src']
  if (styleSrc?.includes("'unsafe-inline'")) {
    push('style-src', 'warning', 'unsafe-inline styles are allowed by design but should be justified')
  }

  return { ok: problems.every((problem) => problem.severity !== 'critical'), directives, problems }
}
