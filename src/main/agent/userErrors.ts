/**
 * SelfImpulse User-Facing Error Normalizer.
 *
 * Translates raw provider, network, sandbox, and runtime errors into concise,
 * plain-language diagnostics with actionable recovery hints.
 */

export type NormalizedErrorCode =
  | 'auth_invalid'
  | 'rate_limited'
  | 'context_overflow'
  | 'network_unreachable'
  | 'timeout'
  | 'permission_denied'
  | 'provider_unavailable'
  | 'unknown'

export interface NormalizedUserError {
  code: NormalizedErrorCode
  title: string
  message: string
  recoveryHint: string
  retryable: boolean
}

export function normalizeAgentError(raw: unknown): NormalizedUserError {
  const text =
    raw instanceof Error
      ? raw.message
      : typeof raw === 'string'
        ? raw
        : String(raw ?? 'Unknown error')
  const lower = text.toLowerCase()

  if (/\b(401|403|unauthorized|invalid api key|authentication|forbidden)\b/.test(lower)) {
    return {
      code: 'auth_invalid',
      title: 'Model credentials rejected',
      message: 'The configured model provider rejected the API key or credentials.',
      recoveryHint: 'Open Settings → Models and verify or re-enter your API key.',
      retryable: false
    }
  }

  if (/\b(429|rate limit|too many requests|quota exceeded)\b/.test(lower)) {
    return {
      code: 'rate_limited',
      title: 'Rate limit reached',
      message: 'The model provider temporarily throttled requests.',
      recoveryHint: 'Wait a moment and retry, or switch to another configured model.',
      retryable: true
    }
  }

  if (/\b(context length|maximum context|token limit|too many tokens|prompt is too long)\b/.test(lower)) {
    return {
      code: 'context_overflow',
      title: 'Context window full',
      message: 'The conversation exceeded the selected model’s context limit.',
      recoveryHint: 'Compact the task context or switch to a larger-context model.',
      retryable: true
    }
  }

  if (/\b(etimedout|timeout|timed out|aborted)\b/.test(lower)) {
    return {
      code: 'timeout',
      title: 'Request timed out',
      message: 'The operation did not finish within the allowed time window.',
      recoveryHint: 'Retry the step or check if the local/remote endpoint is busy.',
      retryable: true
    }
  }

  if (/\b(econnrefused|enotfound|network|fetch failed|socket hang up|econnreset)\b/.test(lower)) {
    return {
      code: 'network_unreachable',
      title: 'Connection unavailable',
      message: 'Could not reach the model endpoint or network service.',
      recoveryHint: 'Check your network connection or local model server status.',
      retryable: true
    }
  }

  if (/\b(eacces|eperm|permission denied|outside.*grant|denied path)\b/.test(lower)) {
    return {
      code: 'permission_denied',
      title: 'Access blocked by policy',
      message: 'The action was stopped because it falls outside granted workspace permissions.',
      recoveryHint: 'Grant access to the required folder or approve the action.',
      retryable: false
    }
  }

  if (/\b(500|502|503|504|service unavailable|overloaded)\b/.test(lower)) {
    return {
      code: 'provider_unavailable',
      title: 'Provider temporarily unavailable',
      message: 'The upstream model service returned a temporary server error.',
      recoveryHint: 'Retry in a few seconds.',
      retryable: true
    }
  }

  return {
    code: 'unknown',
    title: 'Task interrupted',
    message: text.trim() || 'An unexpected error interrupted this step.',
    recoveryHint: 'Review the step output and retry when ready.',
    retryable: true
  }
}
