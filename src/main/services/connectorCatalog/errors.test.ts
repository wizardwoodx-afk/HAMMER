import { describe, expect, it } from 'vitest'
import {
  ConnectorAuthError,
  ConnectorCircuitOpenError,
  ConnectorConfigError,
  ConnectorError,
  ConnectorRateLimitError,
  ConnectorResponseError,
  ConnectorStateError,
  ConnectorTokenMissingError,
  ConnectorVaultCorruptError,
  ConnectorVaultLockedError,
  ConnectorWebhookError,
  connectorErrorKindForStatus,
  containsSecretMaterial,
  isConnectorError,
  redactSecrets
} from './errors'

describe('connector error taxonomy', () => {
  it('maps each typed error to a stable kind and class name', () => {
    const cases: Array<[ConnectorError, string, string]> = [
      [new ConnectorAuthError('x'), 'auth-expired', 'ConnectorAuthError'],
      [new ConnectorTokenMissingError('x'), 'token-missing', 'ConnectorTokenMissingError'],
      [new ConnectorResponseError('x'), 'response-invalid', 'ConnectorResponseError'],
      [new ConnectorRateLimitError('x'), 'rate-limited', 'ConnectorRateLimitError'],
      [new ConnectorCircuitOpenError('x'), 'circuit-open', 'ConnectorCircuitOpenError'],
      [new ConnectorWebhookError('x'), 'webhook-invalid', 'ConnectorWebhookError'],
      [new ConnectorStateError('x'), 'state-invalid', 'ConnectorStateError'],
      [new ConnectorConfigError('x'), 'config-invalid', 'ConnectorConfigError'],
      [new ConnectorVaultLockedError(), 'vault-locked', 'ConnectorVaultLockedError'],
      [new ConnectorVaultCorruptError('x'), 'vault-corrupt', 'ConnectorVaultCorruptError']
    ]
    for (const [error, kind, name] of cases) {
      expect(error).toBeInstanceOf(ConnectorError)
      expect(error).toBeInstanceOf(Error)
      expect(error.kind).toBe(kind)
      expect(error.name).toBe(name)
    }
  })

  it('marks only transient kinds retryable by default', () => {
    expect(new ConnectorAuthError('expired').retryable).toBe(false)
    expect(new ConnectorConfigError('bad').retryable).toBe(false)
    expect(new ConnectorWebhookError('bad').retryable).toBe(false)
    expect(new ConnectorRateLimitError('slow down').retryable).toBe(true)
    expect(new ConnectorCircuitOpenError('open').retryable).toBe(true)
  })

  it('honors an explicit retryable override and carries retryAfterMs', () => {
    const error = new ConnectorAuthError('provider said wait', { retryable: true, retryAfterMs: 1500, provider: 'slack', status: 429 })
    expect(error.retryable).toBe(true)
    expect(error.retryAfterMs).toBe(1500)
    expect(error.provider).toBe('slack')
    expect(error.status).toBe(429)
  })

  it('freezes caller details so they cannot be mutated after construction', () => {
    const details = { code: 'ratelimited' }
    const error = new ConnectorRateLimitError('slow down', { details })
    details.code = 'changed'
    expect(error.details).toEqual({ code: 'ratelimited' })
    expect(Object.isFrozen(error.details)).toBe(true)
  })

  it('redacts token-shaped material from messages at construction', () => {
    const error = new ConnectorAuthError('rejected Bearer abcdefghijklmnopqrstuvwxyz012345')
    expect(error.message).not.toContain('abcdefghijklmnopqrstuvwxyz012345')
    expect(error.message).toContain('[REDACTED]')
  })

  it('isConnectorError narrows only real instances', () => {
    expect(isConnectorError(new ConnectorAuthError('x'))).toBe(true)
    expect(isConnectorError(new Error('x'))).toBe(false)
    expect(isConnectorError(null)).toBe(false)
  })

  it('maps HTTP statuses to the actionable kinds', () => {
    expect(connectorErrorKindForStatus(401)).toBe('auth-expired')
    expect(connectorErrorKindForStatus(403)).toBe('auth-expired')
    expect(connectorErrorKindForStatus(429)).toBe('rate-limited')
    expect(connectorErrorKindForStatus(500)).toBe('response-invalid')
    expect(connectorErrorKindForStatus(404)).toBe('response-invalid')
  })
})

describe('secret redaction', () => {
  it('masks common provider token shapes and bearer headers', () => {
    const text = [
      'authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln',
      'slack xoxb-123456789012-abcdefghijkl',
      'github ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      'openai sk-abcdefghijklmnopqrstuvwxyz012345',
      'stripe whsec_abcdefghijklmnop',
      'aws AKIAIOSFODNN7EXAMPLE',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl'
    ].join('\n')
    const redacted = redactSecrets(text)
    for (const secret of ['xoxb-123456789012', 'ghp_abcdefghijklmnop', 'sk-abcdefghijklmnop', 'whsec_abcdefghijklmnop', 'AKIAIOSFODNN7EXAMPLE']) {
      expect(redacted).not.toContain(secret)
    }
    expect(redacted.match(/\[REDACTED\]/g)?.length).toBeGreaterThanOrEqual(6)
  })

  it('leaves ordinary diagnostics untouched', () => {
    const text = 'HTTP 500 from slack: channel_not_found (attempt 2)'
    expect(redactSecrets(text)).toBe(text)
    expect(containsSecretMaterial(text)).toBe(false)
  })

  it('detects material that survived a custom message', () => {
    expect(containsSecretMaterial('token sk-abcdefghijklmnopqrstuvwxyz012345')).toBe(true)
  })

  it('masks private key blocks whole', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBgkq\n-----END PRIVATE KEY-----'
    expect(redactSecrets(`key: ${pem}`)).toBe('key: [REDACTED]')
  })
})
