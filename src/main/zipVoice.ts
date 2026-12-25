/**
 * Product activation of the merged voice-classifier engine.
 *
 * The classifier itself lives in the grafted Home tree; this module is the
 * reviewed, app-facing door. It keeps the deterministic heuristic behind a
 * small interface so the rest of the app never depends on the grafted paths.
 */

import {
  classifyResponse,
  type VoiceClassifierFiles,
  type VoiceDimensionScores
} from './selfimpulse/lib/brand/classifier'

export type VoiceScore = VoiceDimensionScores

/** The app's house identity files, kept in code so a check has no I/O. */
const HOUSE_FILES: VoiceClassifierFiles = {
  soul: 'Be concrete and concise. Prefer reading real files over guessing. Verify facts before reporting them.',
  style: 'calm, concrete, quiet, precise, direct, honest, careful, measured\nnever: hype, magic, revolutionize, effortless, guaranteed, amazing',
  skill: 'Use tools to verify claims. Leave finished files behind.',
  memory: 'Local-first. Files and keys stay on this machine.'
}

/** Score an outbound message on tone, values, persona drift and overall. */
export function scoreVoice(text: string, files?: Partial<VoiceClassifierFiles>): VoiceScore {
  const safeText = typeof text === 'string' ? text : ''
  return classifyResponse(safeText, { ...HOUSE_FILES, ...files })
}
