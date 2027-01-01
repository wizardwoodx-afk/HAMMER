import { describe, expect, it } from 'vitest'
import { SelfImpulseError } from '@shared/contracts'
import {
  CSP_HEADER_NAMES,
  buildContentSecurityPolicy,
  buildReportToGroups,
  inspectCsp,
  normalizeHostSources
} from './csp'

describe('host normalization', () => {
  it('normalizes bare and wildcard hosts to https, deduped and sorted', () => {
    const result = normalizeHostSources([
      'API.Example.com',
      'https://api.example.com',
      '*.example.com',
      'api.example.com'
    ])
    expect(result.rejected).toEqual([])
    expect(result.sources).toEqual(['https://*.example.com', 'https://api.example.com'])
  })

  it('keeps explicit https hosts with ports', () => {
    expect(normalizeHostSources(['https://api.example.com:8443']).sources).toEqual([
      'https://api.example.com:8443'
    ])
  })

  it('rejects insecure, path-bearing and malformed entries', () => {
    const result = normalizeHostSources([
      'http://insecure.example.com',
      'example.com/path',
      '//protocol-relative.example.com',
      'has space.example.com',
      'quote".example.com',
      'no-dot',
      'https://ok.example.com'
    ])
    expect(result.sources).toEqual(['https://ok.example.com'])
    expect(result.rejected).toHaveLength(6)
  })

  it('admits plain http only when asked', () => {
    expect(normalizeHostSources(['http://local.example.com']).rejected).toHaveLength(1)
    expect(
      normalizeHostSources(['http://local.example.com'], { allowInsecureHttp: true }).sources
    ).toEqual(['http://local.example.com'])
  })

  it('allows localhost and rejects out-of-range ports', () => {
    expect(normalizeHostSources(['localhost']).sources).toEqual(['https://localhost'])
    expect(normalizeHostSources(['https://example.com:99999']).rejected).toHaveLength(1)
  })
})

describe('buildContentSecurityPolicy', () => {
  it('builds the desktop baseline', () => {
    const policy = buildContentSecurityPolicy()
    expect(policy).toContain("default-src 'self'")
    expect(policy).toContain("script-src 'self'")
    expect(policy).toContain("style-src 'self' 'unsafe-inline'")
    expect(policy).toContain("connect-src 'self' selfimpulse-file:")
    expect(policy).toContain("object-src 'none'")
    expect(policy).toContain("base-uri 'none'")
    expect(policy).toContain("form-action 'none'")
    expect(policy).toContain("frame-ancestors 'none'")
    expect(policy).not.toContain('upgrade-insecure-requests')
  })

  it('passes its own audit', () => {
    const audit = inspectCsp(buildContentSecurityPolicy())
    expect(audit.ok).toBe(true)
    expect(audit.problems.every((problem) => problem.severity === 'warning')).toBe(true)
  })

  it('adds connector hosts to connect-src', () => {
    const policy = buildContentSecurityPolicy({ connectHosts: ['api.example.com', '*.example.org'] })
    expect(policy).toContain('https://*.example.org')
    expect(policy).toContain('https://api.example.com')
    expect(inspectCsp(policy).ok).toBe(true)
  })

  it('rejects invalid connect hosts instead of dropping them silently', () => {
    expect(() => buildContentSecurityPolicy({ connectHosts: ['http://plain.example.com'] })).toThrow(
      SelfImpulseError
    )
  })

  it('can drop unsafe-inline styles', () => {
    expect(buildContentSecurityPolicy({ strictStyles: true })).toContain("style-src 'self'")
    expect(buildContentSecurityPolicy({ strictStyles: true })).not.toContain("'unsafe-inline'")
  })

  it('carries reporting directives when configured', () => {
    const policy = buildContentSecurityPolicy({
      reportTo: 'csp-endpoint',
      reportUri: 'https://reports.example.com/csp',
      upgradeInsecureRequests: true
    })
    expect(policy).toContain('report-to csp-endpoint')
    expect(policy).toContain('report-uri https://reports.example.com/csp')
    expect(policy).toContain('upgrade-insecure-requests')
  })
})

describe('inspectCsp', () => {
  it('flags inline and remote script as critical', () => {
    const audit = inspectCsp(
      "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.example.com; object-src 'none'; base-uri 'none'"
    )
    expect(audit.ok).toBe(false)
    const critical = audit.problems.filter((problem) => problem.severity === 'critical')
    expect(critical.map((problem) => problem.token)).toEqual(["'unsafe-inline'", 'https://cdn.example.com'])
  })

  it('flags a missing default-src as critical', () => {
    const audit = inspectCsp("script-src 'self'")
    expect(audit.ok).toBe(false)
    expect(audit.problems.some((problem) => problem.directive === 'default-src')).toBe(true)
  })

  it('warns about missing object-src and base-uri', () => {
    const audit = inspectCsp("default-src 'self'; script-src 'self'")
    const warned = audit.problems.filter((problem) => problem.severity === 'warning').map((problem) => problem.directive)
    expect(warned).toContain('object-src')
    expect(warned).toContain('base-uri')
  })

  it('rejects empty policies and duplicate directives', () => {
    expect(() => inspectCsp('')).toThrow(SelfImpulseError)
    expect(() => inspectCsp("default-src 'self'; default-src 'none'")).toThrow(SelfImpulseError)
  })
})

describe('reporting groups', () => {
  it('serializes a Report-To group', () => {
    const json = JSON.parse(buildReportToGroups('csp-endpoint', 'https://reports.example.com/csp'))
    expect(json[0].group).toBe('csp-endpoint')
    expect(json[0].endpoints[0].url).toBe('https://reports.example.com/csp')
  })

  it('requires a name and an https endpoint', () => {
    expect(() => buildReportToGroups('', 'https://x.example.com')).toThrow(SelfImpulseError)
    expect(() => buildReportToGroups('g', 'http://x.example.com')).toThrow(SelfImpulseError)
  })

  it('exposes the header names the host sets', () => {
    expect(CSP_HEADER_NAMES.enforce).toBe('Content-Security-Policy')
    expect(CSP_HEADER_NAMES.reportOnly).toBe('Content-Security-Policy-Report-Only')
  })
})
