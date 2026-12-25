import Anthropic from '@anthropic-ai/sdk'
import OpenAI from 'openai'
import type { ProviderInput, TestProviderResult } from '@shared/types'
import { humanizeProviderErrorText } from '@shared/errorText'
import { store } from '../../store'
import type { CompletionRequest, CompletionResult } from '../types'
import { streamAnthropic } from './anthropic'
import { streamOpenAI } from './openai'
import { egressGateway } from '../../services/egressRedaction/gatewayServer'
import { assertPublicHttpTarget } from '../../egressGuard'
import { assertAirGapAllowed } from '../../airGap'
import { MODEL_LIST_TIMEOUT_MS, providerClientOptions } from './limits'

export async function streamCompletion(request: CompletionRequest): Promise<CompletionResult> {
  /* Shared with the main turn path in `backend/provider.ts` so the rule cannot
     drift between the two. */
  assertAirGapAllowed(request.baseUrl, request.kind)

  if (!request.apiKey && request.kind !== 'compatible') {
    throw new Error('No API key configured for this provider.')
  }

  if (!egressGateway.isEnabled()) {
    if (request.kind === 'anthropic') return streamAnthropic(request)
    return streamOpenAI(request)
  }

  // Egress Redaction Gateway active:
  // Reversibly mask API keys, file paths, and private emails before egress
  const reverseMap = new Map<string, string>()
  const redactedMessages = request.messages.map((m) => {
    if (typeof m.content === 'string') {
      const red = egressGateway.redactContent(m.content)
      for (const [k, v] of red.reverseMap.entries()) {
        reverseMap.set(k, v)
      }
      return { ...m, content: red.redactedText }
    }
    return m
  })

  const originalOnText = request.onText
  const wrappedOnText = reverseMap.size > 0
    ? (delta: string) => {
        const restored = egressGateway.restoreContent(delta, reverseMap)
        originalOnText(restored)
      }
    : originalOnText

  const redactedRequest: CompletionRequest = {
    ...request,
    messages: redactedMessages,
    onText: wrappedOnText
  }

  const result = request.kind === 'anthropic'
    ? await streamAnthropic(redactedRequest)
    : await streamOpenAI(redactedRequest)

  if (reverseMap.size > 0) {
    if (result.text) {
      result.text = egressGateway.restoreContent(result.text, reverseMap)
    }
    if (result.toolCalls?.length) {
      result.toolCalls = result.toolCalls.map((call) => {
        if (!call.arguments) return call
        try {
          const rawArgs = JSON.stringify(call.arguments)
          const restoredArgs = egressGateway.restoreContent(rawArgs, reverseMap)
          return { ...call, arguments: JSON.parse(restoredArgs) }
        } catch {
          return call
        }
      })
    }
  }

  return result
}

function resolveKey(input: ProviderInput): string | undefined {
  return input.apiKey?.trim() || (input.id ? store.getProviderSecret(input.id) : undefined)
}

/**
 * Bind a renderer-supplied provider input to the stored provider it names.
 * A stored API key must only ever travel to the endpoint it was stored for:
 * when the caller asks to test a different base URL for an existing
 * provider we refuse (save the endpoint first) instead of pairing the key
 * with an attacker-chosen host. An explicitly supplied key is the caller's
 * own secret, so its endpoint choice is the caller's.
 *
 * Exported for its own unit test; not part of the provider surface.
 */
export function bindProviderEndpoint(input: ProviderInput): ProviderInput {
  if (!input.id) return input
  const stored = store.getProvider(input.id)
  if (!stored) return input
  const requested = input.baseUrl?.trim() || undefined
  const storedBase = stored.baseUrl?.trim() || undefined
  if (requested !== undefined && requested !== storedBase) {
    if (!input.apiKey?.trim()) {
      throw new Error(
        'The base URL does not match the saved provider. Save the new endpoint before testing it with its stored key.'
      )
    }
    return input
  }
  return { ...input, baseUrl: storedBase }
}

/** Local servers (Ollama, LM Studio) speak the OpenAI shape but do not authenticate. */
function needsKey(input: ProviderInput): boolean {
  return input.kind !== 'compatible'
}

function friendlyError(error: unknown): string {
  if (error instanceof Error) {
    const anyError = error as Error & { status?: number }
    if (anyError.status === 401) return 'Authentication failed. Check the API key.'
    if (anyError.status === 403) return 'Access denied for this key or model.'
    if (anyError.status === 404) return 'Endpoint or model not found. Check the base URL and model id.'
    if (anyError.status === 429) return 'Rate limited by the provider. Try again shortly.'
    if (/ENOTFOUND|ECONNREFUSED|fetch failed/i.test(error.message)) {
      return 'Could not reach the provider. Check your network and base URL.'
    }
    /* Wire-shaped provider failures ("provider 400: {…}") become one
     * actionable sentence — raw JSON never reaches the thread. */
    if (anyError.status === 400 || /^provider \d{3}:/.test(error.message)) {
      return humanizeProviderErrorText(error.message)
    }
    return error.message
  }
  return String(error)
}

async function listModels(input: ProviderInput, key: string | undefined): Promise<string[]> {
  if (input.baseUrl?.trim()) {
    // Guard every kind — Anthropic/OpenAI clients honour baseURL too.
    await assertPublicHttpTarget(input.baseUrl.trim(), undefined, { allowLoopback: true })
  }
  if (input.kind === 'anthropic') {
    const client = new Anthropic({ apiKey: key || '', baseURL: input.baseUrl || undefined, ...providerClientOptions() })
    const result = await client.models.list({ limit: 100 })
    return result.data.map((model) => model.id)
  }

  if (input.kind === 'openai') {
    const client = new OpenAI({ apiKey: key || '', baseURL: input.baseUrl || undefined, ...providerClientOptions() })
    const result = await client.models.list()
    return result.data.map((model) => model.id).sort()
  }

  const base = (input.baseUrl || '').replace(/\/+$/, '')
  if (!base) throw new Error('A base URL is required for chat-completion providers.')
  // baseUrl already vetted above (SSRF guard, loopback allowed for local models).
  const response = await fetch(`${base}/models`, {
    headers: key ? { Authorization: `Bearer ${key}` } : undefined,
    signal: AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`Models request failed (${response.status}).`)
  const json = (await response.json()) as { data?: Array<{ id?: string }> }
  return (json.data ?? []).map((item) => item.id).filter((id): id is string => Boolean(id))
}

export async function verifyProvider(input: ProviderInput): Promise<TestProviderResult> {
  const bound = bindProviderEndpoint(input)
  const key = resolveKey(bound)
  if (!key && needsKey(bound)) return { ok: false, message: 'Add an API key first.' }
  if (bound.kind === 'compatible' && !bound.baseUrl?.trim()) {
    return { ok: false, message: 'Add a base URL for this provider.' }
  }
  try {
    const models = await listModels(bound, key)
    return {
      ok: true,
      message: models.length
        ? `Connected · ${models.length} models available`
        : 'Connected successfully',
      models
    }
  } catch (error) {
    return { ok: false, message: friendlyError(error) }
  }
}

export async function fetchProviderModels(input: ProviderInput): Promise<string[]> {
  const bound = bindProviderEndpoint(input)
  const key = resolveKey(bound)
  if (!key && needsKey(bound)) throw new Error('Add an API key first.')
  return listModels(bound, key)
}

export function providerError(error: unknown): string {
  return friendlyError(error)
}
