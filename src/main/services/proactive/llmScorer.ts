/**
 * The cheap BYOK relevance scorer.
 *
 * One tiny prompt per candidate, through the app's existing `streamCompletion`
 * — which already enforces governance (air-gap) and the egress redaction
 * gateway, so this adds no new network surface. Every failure path returns
 * null, which the gate reads as "no opinion" and falls back to the rule score:
 * a missing or broken provider must never silence the engine, and must never
 * make it louder either.
 *
 * The call budget is enforced by the gate (per-cycle) and the engine (per-day)
 * before this is ever invoked; this file only enforces the per-call ones.
 */
import type { ChatMessage } from '@shared/types'
import { store, openSecret } from '../../store'
import { streamCompletion } from '../../agent/providers'
import { newId, nowIso } from '../../util'
import { LLM_SYSTEM_MAX_CHARS, LLM_TIMEOUT_MS } from './constants'
import type { Scorer } from './gate'
import type { InsightCandidate } from './types'

const JUDGE_SYSTEM =
  'You are a strict relevance judge for a background desktop agent\'s findings. ' +
  'The person already said findings quieter than this are worth seeing at all. ' +
  'Score ONLY whether acting on THIS finding right now would help this person, ' +
  'given it is a local folder/task observation. Stale, obvious, cosmetic, or ' +
  'already-decided things score low. Reply with JSON only: {"relevance": <number 0..1>}.'

interface ScoringTarget {
  kind: 'anthropic' | 'openai' | 'compatible'
  apiKey: string
  baseUrl?: string
  model: string
}

/** The same resolution the vision module uses: the user's default provider or
 *  nothing. A background watcher never picks a provider the person did not. */
function scoringTarget(): ScoringTarget | null {
  try {
    const settings = store.getPublicSettings()
    const providerId = settings.defaultProviderId
    const stored = providerId ? store.getProvider(providerId) : undefined
    if (!providerId || !stored || !stored.enabled) return null
    const apiKey = openSecret(stored.secret)
    if (!apiKey) return null
    const model = settings.defaultModel || stored.models?.[0]
    if (!model) return null
    return {
      kind: stored.kind === 'anthropic' ? 'anthropic' : stored.baseUrl ? 'openai' : 'compatible',
      apiKey,
      baseUrl: stored.baseUrl,
      model
    }
  } catch {
    return null
  }
}

function clampScore(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(1, Math.max(0, value))
}

function parseRelevance(raw: string): number | null {
  const text = raw.trim()
  // Models wrap the object in prose; take the first {...} span that parses.
  const match = /\{[\s\S]*?\}/.exec(text)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[0]) as { relevance?: unknown }
    return clampScore(parsed.relevance)
  } catch {
    return null
  }
}

export function createBYOKScorer(): Scorer {
  return async (candidate: InsightCandidate): Promise<number | null> => {
    const target = scoringTarget()
    if (!target) return null
    const prompt = [
      `Folder: ${candidate.workspaceLabel}`,
      candidate.taskId ? `Task: ${candidate.taskId}` : '',
      `Severity: ${candidate.severity}`,
      `Finding: ${candidate.title}`.slice(0, LLM_SYSTEM_MAX_CHARS),
      `Detail: ${candidate.description}`.slice(0, LLM_SYSTEM_MAX_CHARS),
      candidate.suggestedAction ? `Proposed action: ${candidate.suggestedAction}`.slice(0, 500) : '',
      `Evidence: ${candidate.evidence.map((item) => item.detail).join(' | ').slice(0, 600)}`
    ]
      .filter(Boolean)
      .join('\n')
    const message: ChatMessage = {
      id: newId('msg'),
      role: 'user',
      content: prompt,
      createdAt: nowIso(),
      hidden: true
    }
    try {
      const result = await streamCompletion({
        kind: target.kind,
        apiKey: target.apiKey,
        baseUrl: target.baseUrl,
        model: target.model,
        system: JUDGE_SYSTEM,
        messages: [message],
        tools: [],
        signal: AbortSignal.timeout(LLM_TIMEOUT_MS),
        onText: () => {}
      })
      return parseRelevance(result.text)
    } catch {
      return null
    }
  }
}
