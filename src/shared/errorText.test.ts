import { describe, expect, it } from 'vitest'
import { humanizeProviderErrorText, isSensitivityBlockMessage } from './errorText'

describe('humanizeProviderErrorText', () => {
  it('turns the completions-only model 400 into one actionable sentence', () => {
    const raw = `provider 400: {"error":{"message":"Model 'subq-snap-1.3' does not support completions requests.","type":"invalid_request_error","code":"validation_error"}}`
    expect(humanizeProviderErrorText(raw)).toBe(
      'Model “subq-snap-1.3” can\'t answer chats — it only supports completions. Pick a chat model and try again.'
    )
  })

  it('extracts the provider message from JSON without leaking the body', () => {
    const raw = `provider 429: {"error":{"message":"Too many requests, slow down"}}`
    const out = humanizeProviderErrorText(raw)
    expect(out).toBe('Provider error 429: Too many requests, slow down')
    expect(out).not.toContain('{')
  })

  it('passes ordinary errors through untouched', () => {
    expect(humanizeProviderErrorText('Something went wrong')).toBe('Something went wrong')
  })
})

describe('isSensitivityBlockMessage', () => {
  it('recognises the block by its stable marker, wrapped or not', () => {
    expect(
      isSensitivityBlockMessage(
        'Sensitivity routing blocked this request (S2 pii): this data class requires a local endpoint.'
      )
    ).toBe(true)
    expect(
      isSensitivityBlockMessage(
        'provider 400: {"message":"Sensitivity routing blocked this request (S3 credential)"}'
      )
    ).toBe(true)
  })

  it('leaves ordinary provider failures alone', () => {
    expect(isSensitivityBlockMessage('Provider error 429: slow down')).toBe(false)
    expect(isSensitivityBlockMessage('')).toBe(false)
  })
})
