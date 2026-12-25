import { nativeImage } from 'electron'
import type { ChatMessage } from '@shared/types'
import { store, openSecret } from '../store'
import { newId, nowIso } from '../util'
import { streamCompletion } from './providers'

/**
 * The execution engine's tool results are text. A screenshot handed back as a
 * path is therefore invisible to the model that asked for it. This module is
 * the eyes: one provider call that reads the image and answers in words, so
 * any tool that captures pixels can hand the model something it can reason
 * about.
 */

const EYES =
  'You are the eyes of a desktop agent. Read the attached screenshot and answer precisely. ' +
  'Name the app and window that is in front and what is actually visible. ' +
  'When asked for a target, give its centre in image pixels as x,y measured from the top-left corner. ' +
  'Never invent content you cannot see. If the image is blank, say so plainly.'

export interface LookOptions {
  /** What this call should report. A short phrase per line works best. */
  question?: string
  timeoutMs?: number
}

interface VisionTarget {
  kind: 'anthropic' | 'openai' | 'compatible'
  apiKey: string
  baseUrl?: string
  model: string
}

function visionTarget(): VisionTarget | null {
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
}

/** Describe an image on disk. Returns null when no provider can look at it. */
export async function lookAtImage(
  filePath: string,
  name: string,
  options: LookOptions = {}
): Promise<string | null> {
  /* An empty or corrupt file must never reach the provider: without pixels the
   * model invents a plausible screen, which is worse than saying nothing. */
  if (nativeImage.createFromPath(filePath).isEmpty()) return null
  const target = visionTarget()
  if (!target) return null
  const message: ChatMessage = {
    id: newId('msg'),
    role: 'user',
    content:
      options.question?.trim() ||
      'What is on this screen? Name the app in front, then describe what is visible.',
    createdAt: nowIso(),
    hidden: true,
    attachments: [{ id: newId('att'), name, path: filePath, mimeType: 'image/png' }]
  }
  try {
    const result = await streamCompletion({
      kind: target.kind,
      apiKey: target.apiKey,
      baseUrl: target.baseUrl,
      model: target.model,
      system: EYES,
      messages: [message],
      tools: [],
      signal: AbortSignal.timeout(options.timeoutMs ?? 45_000),
      onText: () => {}
    })
    const text = result.text.trim()
    return text || null
  } catch {
    return null
  }
}
