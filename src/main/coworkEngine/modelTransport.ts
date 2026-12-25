/**
 * The model bridge: the Work engine's `LlmTransport` port backed by
 * SelfImpulse's own provider layer.
 *
 * The engine owns routing, retries, structured-output repair and budgets. It
 * only needs one thing from the app: "complete these messages with this
 * model". That is exactly what `streamCompletion` already does for Home,
 * with the stored provider, the keychain-sealed credential, the SSRF guard and
 * the egress-redaction gateway already in front of it. No second HTTP client
 * is introduced here.
 */

import type { ChatMessage, ProviderKind } from '@shared/types'
import { newId, nowIso } from '../util'
import { streamCompletion } from '../agent/providers'
import type { LlmTransport, LlmTransportRequest, LlmTransportResponse } from './engine/host/llm'

export interface CoWorkModel {
  providerId: string
  model: string
  kind: ProviderKind
  baseUrl?: string
  apiKey: string
}

export type CoWorkModelResolver = () => CoWorkModel

function toChatMessages(request: LlmTransportRequest): { system: string; messages: ChatMessage[] } {
  const systemParts: string[] = []
  const messages: ChatMessage[] = []
  for (const message of request.messages) {
    if (message.role === 'system') {
      if (message.content.trim()) systemParts.push(message.content)
      continue
    }
    messages.push({
      id: newId('cowork-msg'),
      role: message.role,
      content: message.content,
      createdAt: nowIso()
    })
  }

  /* The engine's adapters hoist system instructions into a leading assistant
   * message (see `gateway/providers/zai.ts`). Recover that shape as a real
   * system prompt so every provider receives the instructions in the role it
   * expects. A genuine assistant prefill later in the list is untouched. */
  if (!systemParts.length && messages[0]?.role === 'assistant' && messages.length > 1) {
    const instructions = messages.shift()
    if (instructions?.content.trim()) systemParts.push(instructions.content)
  }

  return { system: systemParts.join('\n\n'), messages }
}

export class SelfImpulseLlmTransport implements LlmTransport {
  readonly id = 'zai'
  readonly label = 'SelfImpulse providers'

  constructor(private readonly resolve: CoWorkModelResolver) {}

  ready(): boolean {
    try {
      const model = this.resolve()
      return Boolean(model.model) && (model.kind === 'compatible' || Boolean(model.apiKey))
    } catch {
      return false
    }
  }

  async complete(request: LlmTransportRequest): Promise<LlmTransportResponse> {
    const model = this.resolve()
    if (!model.model) throw new Error('No model is selected for this Work task.')
    if (model.kind !== 'compatible' && !model.apiKey) {
      throw new Error(`Add an API key for ${model.providerId} before running Work.`)
    }
    // An already-aborted signal must never reach the provider: dispatch would
    // start billable work the caller explicitly cancelled before asking.
    if (request.signal?.aborted) throw new Error('The Work request was aborted before dispatch.')

    const { system, messages } = toChatMessages(request)
    const controller = new AbortController()
    const onAbort = (): void => controller.abort()
    request.signal?.addEventListener('abort', onAbort, { once: true })
    try {
      const result = await streamCompletion({
        kind: model.kind,
        apiKey: model.apiKey,
        baseUrl: model.baseUrl,
        model: model.model,
        system,
        messages,
        tools: [],
        signal: controller.signal,
        onText: (delta) => request.onDelta?.(delta)
      })
      return {
        text: result.text,
        usage: {
          inputTokens: result.usage?.input,
          outputTokens: result.usage?.output
        },
        raw: result
      }
    } finally {
      request.signal?.removeEventListener('abort', onAbort)
    }
  }
}
